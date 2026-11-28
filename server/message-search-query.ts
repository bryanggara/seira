import type { DatabaseSync } from "node:sqlite";

export interface SearchHit {
  threadId: string;
  messageId: string;
  at: number;
  role: string;
  kind: string;
  snippet: string;
  matchStart: number;
  matchLength: number;
  from?: string;
}

function matchSpan(text: string, needle: string): { start: number; length: number } | null {
  const folded = text.toLowerCase();
  const hit = folded.indexOf(needle);
  if (hit < 0) return null;
  if (folded.length === text.length) return { start: hit, length: needle.length };
  let at = 0, foldedAt = 0, start: number | undefined;
  for (const character of text) {
    const next = at + character.length;
    const foldedNext = foldedAt + character.toLowerCase().length;
    if (start === undefined && hit < foldedNext) start = at;
    if (hit + needle.length <= foldedNext) return { start: start!, length: next - start! };
    at = next;
    foldedAt = foldedNext;
  }
  return null;
}

// Snippets show text, not Markdown: keep link labels and drop emphasis, code ticks and line markers.
export function markdownToPlain(text: string): string {
  return text
    .replace(/!?\[([^\]\n]*)\]\([^)\s]*(?:[ \t]+"[^"\n]*")?\)/g, "$1")
    .replace(/(\*\*|__|~~)(?=\S)([^\n]*?\S)\1/g, "$2")
    .replace(/`+([^`\n]+)`+/g, "$1")
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?)/gm, "");
}

// Every rule above stays inside one line, so Markdown is converted a few whole lines at a time: one message formats at
// most PLAIN_LINES + 2 slices of up to PLAIN_LINE_LIMIT characters, and one search at most FORMAT_BUDGET characters.
const PLAIN_LINES = 8;
const PLAIN_LINE_LIMIT = 2_000;
// Malformed Markdown costs the formatter up to ~3.5 µs a character, so the worst search spends under a second on it.
export const FORMAT_BUDGET = 200_000;
const SNIPPET_BEFORE = 60;
const SNIPPET_AFTER = 90;

interface FormatBudget {
  chars: number;
}

interface PlainHaystack {
  text: string;
  hit: { start: number; length: number };
  cutBefore: boolean;
  cutAfter: boolean;
}

// The first line that shows the query, as plain text with up to PLAIN_LINE_LIMIT characters of whole lines on each side.
// A line over the limit or over what is left of the budget is not converted but skipped: when no converted line shows the
// query, the snippet shows the raw text around its first match, as before snippets were converted.
function plainHaystack(raw: string, needle: string, budget: FormatBudget, format = markdownToPlain): PlainHaystack | null {
  const convert = (text: string) => {
    if (text.length > budget.chars) return null;
    budget.chars -= text.length;
    return format(text);
  };
  for (let lineStart = 0, converted = 0; converted < PLAIN_LINES && budget.chars > 0;) {
    const newline = raw.indexOf("\n", lineStart);
    const lineEnd = newline < 0 ? raw.length : newline;
    const line = raw.slice(lineStart, lineEnd);
    let text = line.length <= PLAIN_LINE_LIMIT && line.toLowerCase().includes(needle) ? convert(line) : null;
    if (text !== null) {
      converted++;
      const span = matchSpan(text, needle);
      if (span) {
        let start = lineStart, end = lineEnd, hitStart = span.start;
        if (hitStart < SNIPPET_BEFORE && lineStart > 0) {
          const from = Math.max(0, lineStart - 1 - PLAIN_LINE_LIMIT);
          const contextStart = from === 0 ? 0 : raw.indexOf("\n", from - 1) + 1;
          const before = contextStart < lineStart ? convert(raw.slice(contextStart, lineStart - 1)) : null;
          if (before !== null) {
            start = contextStart;
            text = `${before}\n${text}`;
            hitStart += before.length + 1;
          }
        }
        if (text.length - hitStart - span.length < SNIPPET_AFTER && lineEnd < raw.length) {
          const to = Math.min(raw.length, lineEnd + 1 + PLAIN_LINE_LIMIT);
          const contextEnd = to === raw.length ? to : raw.lastIndexOf("\n", to);
          const after = contextEnd > lineEnd ? convert(raw.slice(lineEnd + 1, contextEnd)) : null;
          if (after !== null) {
            end = contextEnd;
            text = `${text}\n${after}`;
          }
        }
        return { text, hit: { start: hitStart, length: span.length }, cutBefore: start > 0, cutAfter: end < raw.length };
      }
    }
    if (newline < 0) break;
    lineStart = newline + 1;
  }
  return null;
}

export interface SearchOptions {
  /** Characters the formatter may read in this whole search: FORMAT_BUDGET unless a test sets it. */
  formatBudget?: number;
  format?: (text: string) => string;
}

export function searchMessagesInDatabase(
  database: DatabaseSync, query: string, limit = 40, threadId?: string, options: SearchOptions = {},
): SearchHit[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const budget: FormatBudget = { chars: options.formatBudget ?? FORMAT_BUDGET };
  // SQLite's built-in lower() folds ASCII only; match the query and snippet's Unicode lowercase rules.
  database.function("seira_search_lower", { deterministic: true }, (value) => typeof value === "string" ? value.toLowerCase() : null);
  const pattern = `%${needle.replace(/([\\%_])/g, "\\$1")}%`;
  const scope = threadId ? "thread_id = ? AND " : "";
  const statement = database.prepare(
    "SELECT thread_id, id, at, role, kind, text, json_extract(json, '$.tool.name') AS tool_name, json_extract(json, '$.from.name') AS from_name FROM messages " +
      `WHERE ${scope}((kind = 'text' AND text IS NOT NULL AND seira_search_lower(text) LIKE ? ESCAPE '\\') ` +
      "   OR (kind = 'activity' AND tool_name IS NOT NULL AND seira_search_lower(tool_name) LIKE ? ESCAPE '\\')) " +
      "ORDER BY at DESC LIMIT ?",
  );
  const rows = (threadId
    ? statement.all(threadId, pattern, pattern, limit)
    : statement.all(pattern, pattern, limit)) as Array<{
    thread_id: string;
    id: string;
    at: number;
    role: string;
    kind: string;
    text: string | null;
    tool_name: string | null;
    from_name: string | null;
  }>;
  return rows.map((row) => {
    const raw = row.kind === "activity" ? (row.tool_name ?? "") : (row.text ?? "");
    // A query that names Markdown itself ("**bold") still finds its place in the raw text.
    const plain = row.kind === "activity" ? null : plainHaystack(raw, needle, budget, options.format);
    const haystack = plain?.text ?? raw;
    const hit = plain?.hit ?? matchSpan(raw, needle) ?? { start: 0, length: 0 };
    const start = Math.max(0, hit.start - SNIPPET_BEFORE);
    const end = Math.min(haystack.length, hit.start + hit.length + SNIPPET_AFTER);
    const head = start > 0 || plain?.cutBefore ? "…" : "";
    const body = haystack.slice(start, end).replace(/\s+/g, " ").trim();
    const snippet = head + body + (end < haystack.length || plain?.cutAfter ? "…" : "");
    const folded = needle.replace(/\s+/g, " ");
    const match = matchSpan(snippet, folded);
    return {
      threadId: row.thread_id,
      messageId: row.id,
      at: row.at,
      role: row.role,
      kind: row.kind,
      snippet,
      matchStart: match?.start ?? head.length,
      matchLength: match?.length ?? 0,
      ...(row.from_name ? { from: row.from_name } : {}),
    };
  });
}
