import { fromMarkdown, type Options as ParseOptions } from "mdast-util-from-markdown";
import remarkGfm from "remark-gfm";
import { isMentionBoundary } from "../../shared/mention-boundary";
import { EMOJI_SHORTCODES } from "./emoji-data";

/** One row of the `:` list: the emoji and the code that matched what was typed. */
export type EmojiChoice = { emoji: string; code: string };

const BY_CODE: ReadonlyMap<string, string> = new Map(EMOJI_SHORTCODES.flatMap(([emoji, ...codes]) => codes.map((code) => [code, emoji] as const)));
const QUERY = /^[a-z]{2}[a-z0-9_+-]{0,30}$/i;
const WORD_CHAR = /^[\p{L}\p{M}\p{N}_+-]/u;
const TYPED = new Set(["insertText", "insertReplacementText"]);
const MAX_CHOICES = 8;
const USES_KEY = "seira.emoji.uses";
const KEPT_USES = 48;

const gfm: { micromarkExtensions?: ParseOptions["extensions"]; fromMarkdownExtensions?: ParseOptions["mdastExtensions"] } = {};
remarkGfm.call({ data: () => gfm }, { singleTilde: false });
const PARSE: ParseOptions = { extensions: gfm.micromarkExtensions, mdastExtensions: gfm.fromMarkdownExtensions };

type MarkdownNode = { type: string; position?: { start: { offset?: number }; end: { offset?: number } }; children?: MarkdownNode[] };
const from = (node: MarkdownNode) => node.position?.start.offset ?? 0;
const to = (node: MarkdownNode) => node.position?.end.offset ?? 0;
const isCode = (node: MarkdownNode) => node.type === "code" || node.type === "inlineCode";
const holds = (node: MarkdownNode, at: number) => from(node) <= at && at < to(node);
const LINKS = new Set(["link", "image", "definition"]);
const isLink = (node: MarkdownNode) => LINKS.has(node.type);
const nodesIn = (node: MarkdownNode, pick: (node: MarkdownNode) => boolean): MarkdownNode[] => (pick(node) ? [node] : (node.children ?? []).flatMap((one) => nodesIn(one, pick)));
const SCHEME_URL = /(?:^|[^\w+.-])[a-z][\w+.-]*:\/\//i;

function pathTo(text: string, at: number): MarkdownNode[] {
  const nodes: MarkdownNode[] = [];
  for (let node: MarkdownNode | undefined = fromMarkdown(text, PARSE); node; node = node.children?.find((one) => holds(one, at))) nodes.push(node);
  return nodes;
}
const inAddress = (text: string, node: MarkdownNode, at: number) => isLink(node) && (text[from(node)] !== "[" || !node.children?.some((one) => holds(one, at)));
const addressFrom = (text: string, node: MarkdownNode) => (isLink(node) && text[from(node)] === "[" && node.children?.length ? to(node.children[node.children.length - 1]) : from(node));

function inSchemeUrl(text: string, colon: number): boolean {
  let start = colon;
  while (start > 0 && !/\s/.test(text[start - 1])) start--;
  return SCHEME_URL.test(text.slice(start, colon));
}

function inOpenTarget(typed: string): boolean {
  for (let open = typed.indexOf("]("); open !== -1; open = typed.indexOf("](", open + 2)) {
    let at = open + 2;
    if (typed[at] === "<" && (at = typed.indexOf(">", at)) === -1) return true;
    for (let depth = 1; depth > 0; at++) {
      if (at >= typed.length) return true;
      if (typed[at] === "\\") at++;
      else if (typed[at] === "(") depth++;
      else if (typed[at] === ")") depth--;
    }
  }
  return false;
}

/** Whether the colon at `colon` starts a word of prose as the chat renders the draft with GFM: not in a link's address
 * (a bare or `<…>` link, any `scheme://` word, or the target of `[text](…)`, also one closed on a later line or not
 * closed yet), not in a code block or inline code, and not after an unescaped backtick still open in its paragraph
 * outside a link's address, where code may be being typed. Code is read only up to the end of the colon's line, so the
 * lines below it cannot change whether it counts as code. */
function opensShortcode(text: string, colon: number): boolean {
  if (!isMentionBoundary(text, colon) || inSchemeUrl(text, colon)) return false;
  const whole = pathTo(text, colon);
  if (whole.some((node) => inAddress(text, node, colon))) return false;
  const lineEnd = text.indexOf("\n", colon);
  let prose: MarkdownNode | undefined;
  for (const node of lineEnd < 0 ? whole : pathTo(text.slice(0, lineEnd), colon)) {
    if (isCode(node) || inAddress(text, node, colon)) return false;
    if (!prose && ["paragraph", "heading", "tableCell"].includes(node.type)) prose = node;
  }
  if (!prose) return true;
  let typed = text.slice(from(prose), colon);
  for (const node of [...nodesIn(prose, isCode), ...nodesIn(prose, isLink)]) {
    const start = addressFrom(text, node);
    if (to(node) <= colon) typed = typed.slice(0, start - from(prose)) + " ".repeat(to(node) - start) + typed.slice(to(node) - from(prose));
  }
  return !inOpenTarget(typed) && !typed.replace(/\\[\\`]/g, "").includes("`");
}

/** The shortcode being typed before the caret: a colon at the start of a word, then two letters or more, with the caret at
 * its end. */
export function emojiQueryAt(text: string, caret: number): { start: number; query: string } | null {
  if (WORD_CHAR.test(text.slice(caret, caret + 2))) return null;
  const upto = text.slice(0, caret);
  const start = upto.lastIndexOf(":");
  if (start === -1) return null;
  const query = upto.slice(start + 1);
  return QUERY.test(query) && opensShortcode(text, start) ? { start, query } : null;
}

function matchRank(code: string, query: string): number {
  if (code.startsWith(query)) return 0;
  if (code.split(/[_-]/).some((word) => word.startsWith(query))) return 1;
  return code.includes(query) ? 2 : 3;
}

export function emojiChoicesForQuery(query: string, uses: Readonly<Record<string, number>> = {}): EmojiChoice[] {
  const wanted = query.toLowerCase();
  const found: { choice: EmojiChoice; rank: number; order: number }[] = [];
  EMOJI_SHORTCODES.forEach(([emoji, ...codes], order) => {
    let best = { code: codes[0], rank: 3 };
    for (const code of codes) {
      const rank = matchRank(code, wanted);
      if (rank < best.rank) best = { code, rank };
    }
    if (best.rank < 3) found.push({ choice: { emoji, code: best.code }, rank: best.rank, order });
  });
  return found
    .sort((a, b) => (uses[b.choice.emoji] ?? 0) - (uses[a.choice.emoji] ?? 0) || a.rank - b.rank || a.order - b.order)
    .slice(0, MAX_CHOICES)
    .map(({ choice }) => choice);
}

/** Whether `next` is `text` with a `:` typed just before `caret`, alone or over a selection, and the rest kept. Only
 * typing counts (`inputType` of the input event): a pasted, dropped, undone or redone colon stays text. */
export function typedColonAt(text: string, next: string, caret: number, inputType = "insertText"): boolean {
  if (!TYPED.has(inputType) || caret < 1 || next[caret - 1] !== ":") return false;
  const after = next.slice(caret);
  if (!text.endsWith(after)) return false;
  const was = text.slice(0, text.length - after.length);
  return was.startsWith(next.slice(0, caret - 1)) && was[caret - 1] !== ":";
}

/** `text` with the `:shortcode:` that ends at the caret turned into its emoji, or null when none ends there. */
export function convertShortcodeAt(text: string, caret: number): { text: string; caret: number; emoji: string } | null {
  if (caret < 2 || text[caret - 1] !== ":") return null;
  const start = text.lastIndexOf(":", caret - 2);
  if (start === -1) return null;
  const emoji = BY_CODE.get(text.slice(start + 1, caret - 1).toLowerCase());
  if (!emoji || !opensShortcode(text, start)) return null;
  return { text: text.slice(0, start) + emoji + text.slice(caret), caret: start + emoji.length, emoji };
}

/** How often each emoji was put in from the `:` list on this device. */
export function emojiUses(): Record<string, number> {
  try {
    const stored = JSON.parse(localStorage.getItem(USES_KEY) ?? "{}") as unknown;
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
    return Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1])));
  } catch {
    return {};
  }
}

export function recordEmojiUse(emoji: string): void {
  const uses = emojiUses();
  const others = Object.entries(uses).filter(([one]) => one !== emoji).sort((a, b) => b[1] - a[1]).slice(0, KEPT_USES - 1);
  try {
    localStorage.setItem(USES_KEY, JSON.stringify(Object.fromEntries([[emoji, (uses[emoji] ?? 0) + 1], ...others])));
  } catch {
  }
}
