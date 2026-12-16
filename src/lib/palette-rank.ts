export function rankByName<T extends { name: string }>(items: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...items];
  const prefix: T[] = [];
  const substring: T[] = [];
  for (const item of items) {
    const name = item.name.toLowerCase();
    if (name.startsWith(q)) prefix.push(item);
    else if (name.includes(q)) substring.push(item);
  }
  return [...prefix, ...substring];
}

export interface PaletteCandidate {
  id: string;
  name: string;
  /** Synonyms and other words that find the row after its name. */
  words?: readonly string[];
  /** Words for which the row comes first among the synonym matches. */
  top?: readonly string[];
  /** Whole queries the row answers to as if they started its name. */
  lead?: readonly string[];
  /** Whole queries the row answers to as if they were its name. */
  alias?: readonly string[];
}

export const TIER = { exact: 1, starts: 2, wordStarts: 3, everyWord: 4, contains: 5, synonym: 6, letters: 7, typo: 8 } as const;

export interface PaletteMatch<T> {
  item: T;
  tier: number;
  /** Order inside a tier: lower is better. */
  sub: number;
}

const normalize = (text: string) => text.toLocaleLowerCase().replace(/\s+/g, " ").trim();
const WORD_SPLIT = /[^\p{L}\p{N}]+/u;
const wordsOf = (text: string) => normalize(text).split(WORD_SPLIT).filter(Boolean);

function isSubsequence(letters: string, text: string): boolean {
  let at = 0;
  for (const char of text) if (char === letters[at] && ++at === letters.length) return true;
  return letters.length === 0;
}

/** True when `a` becomes `b` by one insert, delete, replace, or swap of two neighbours (or they are equal). */
export function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let at = 0;
  while (at < a.length && at < b.length && a[at] === b[at]) at++;
  if (a.length === b.length) {
    if (a.slice(at + 1) === b.slice(at + 1)) return true;
    return a[at] === b[at + 1] && a[at + 1] === b[at] && a.slice(at + 2) === b.slice(at + 2);
  }
  return a.length < b.length ? a.slice(at) === b.slice(at + 1) : a.slice(at + 1) === b.slice(at);
}

const TYPO_MIN = 4;
const LETTERS_MIN = 3;

function matchWord(queryWord: string, word: string): "prefix" | "typo" | null {
  if (word.startsWith(queryWord)) return "prefix";
  if (queryWord.length < TYPO_MIN) return null;
  if (withinOneEdit(queryWord, word)) return "typo";
  if (queryWord.length > TYPO_MIN && withinOneEdit(queryWord, word.slice(0, queryWord.length))) return "typo";
  return null;
}

interface PreparedQuery {
  text: string;
  words: string[];
  joined: string;
  compact: string;
}

function prepare(query: string): PreparedQuery {
  const text = normalize(query);
  const words = text.split(WORD_SPLIT).filter(Boolean);
  return { text, words, joined: words.join(" "), compact: words.join("") };
}

function tierOf(candidate: PaletteCandidate, q: PreparedQuery): { tier: number; sub: number } | null {
  const name = normalize(candidate.name);
  const nameWords = wordsOf(candidate.name);
  const top = (candidate.top ?? []).map(normalize);
  const extra = [...(candidate.words ?? []).map(normalize), ...top];
  const extraWords = extra.flatMap((entry) => entry.split(WORD_SPLIT).filter(Boolean));
  if (name === q.text || (candidate.alias ?? []).some((entry) => normalize(entry) === q.text)) return { tier: TIER.exact, sub: 0 };
  if (name.startsWith(q.text) || (candidate.lead ?? []).some((entry) => normalize(entry) === q.text)) return { tier: TIER.starts, sub: 0 };
  if (` ${nameWords.join(" ")}`.includes(` ${q.joined}`)) return { tier: TIER.wordStarts, sub: 0 };
  if (q.words.length > 1) {
    const pool = [...nameWords, ...extraWords];
    if (q.words.every((word) => pool.some((candidateWord) => candidateWord.startsWith(word)))) return { tier: TIER.everyWord, sub: 0 };
  }
  if (name.includes(q.text)) return { tier: TIER.contains, sub: 0 };
  if (top.includes(q.text)) return { tier: TIER.synonym, sub: 0 };
  if (extra.includes(q.text)) return { tier: TIER.synonym, sub: 1 };
  if (extra.some((entry) => entry.startsWith(q.text))) return { tier: TIER.synonym, sub: 2 };
  if (q.text.length >= LETTERS_MIN && extra.some((entry) => entry.includes(q.text))) return { tier: TIER.synonym, sub: 3 };
  if (q.compact.length >= 2) {
    const initials = nameWords.map((word) => word[0]).join("");
    if (nameWords.length > 1 && (q.compact.length >= LETTERS_MIN ? isSubsequence(q.compact, initials) : initials.startsWith(q.compact))) return { tier: TIER.letters, sub: 0 };
    if (q.compact.length >= LETTERS_MIN && nameWords.some((word) => word[0] === q.compact[0] && isSubsequence(q.compact, word))) return { tier: TIER.letters, sub: 1 };
  }
  const kinds = q.words.map((word) => {
    for (const [pool, words] of [nameWords, extraWords].entries()) {
      let best: "prefix" | "typo" | null = null;
      for (const one of words) {
        const found = matchWord(word, one);
        if (found === "prefix") return { found, pool };
        if (found) best = found;
      }
      if (best) return { found: best, pool };
    }
    return null;
  });
  if (kinds.every(Boolean) && kinds.some((kind) => kind!.found === "typo")) return { tier: TIER.typo, sub: Math.max(...kinds.map((kind) => kind!.pool)) };
  return null;
}

/** The rows that match the query, best tier first. Inside a tier the rows picked lately come first (`recent` lists their
 * ids, newest first), then the order of `items`. An empty query matches nothing: the caller shows its own list. */
export function rankPalette<T extends PaletteCandidate>(items: readonly T[], query: string, recent: readonly string[] = []): PaletteMatch<T>[] {
  const q = prepare(query);
  if (!q.compact) return [];
  const order = new Map(recent.map((id, index) => [id, index]));
  const matches: Array<PaletteMatch<T> & { recent: number; at: number }> = [];
  items.forEach((item, at) => {
    const found = tierOf(item, q);
    if (found) matches.push({ item, ...found, recent: order.get(item.id) ?? Infinity, at });
  });
  matches.sort((a, b) => a.tier - b.tier || a.sub - b.sub || a.recent - b.recent || a.at - b.at);
  return matches.map(({ item, tier, sub }) => ({ item, tier, sub }));
}
