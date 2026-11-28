import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import { closeMessageDb, closeMessageSearch, insertMessage, searchMessages, searchMessagesAsync, transaction } from "./message-db.ts";
import { FORMAT_BUDGET, markdownToPlain, searchMessagesInDatabase } from "./message-search-query.ts";

beforeEach(async () => {
  await closeMessageSearch();
  closeMessageDb();
  rmSync(DATA_DIR, { recursive: true, force: true });
  mkdirSync(DATA_DIR, { recursive: true });
});
afterEach(async () => { await closeMessageSearch(); closeMessageDb(); });

describe("case-insensitive message search outside ASCII", () => {
  it.each([
    ["ÉCOLE", "école"], ["МОСКВА", "москва"], ["ΑΘΉΝΑ", "αθήνα"], ["ÜBER", "über"],
  ])("finds %s with %s in text and tool names", async (stored, query) => {
    insertMessage("text", { id: "m1", at: 1, role: "user", kind: "text", text: `Discuss ${stored} today` });
    insertMessage("tools", { id: "m2", at: 2, role: "bot", kind: "activity", tool: { name: `Search ${stored}`, ok: true } });
    const hits = searchMessages(query);
    expect(hits.map((one) => one.messageId)).toEqual(["m2", "m1"]);
    expect(hits.map((one) => one.snippet.slice(one.matchStart, one.matchStart + one.matchLength))).toEqual([stored, stored]);
    expect(await searchMessagesAsync(query)).toEqual(hits);
    expect(searchMessages(query, 1, "text").map((one) => one.messageId)).toEqual(["m1"]);
  });

  it("keeps highlights in original string coordinates when lowercasing expands a character", async () => {
    insertMessage("text", { id: "m", at: 1, role: "user", kind: "text", text: "İ prefix İSTANBUL after" });
    for (const [query, match] of [["prefix", "prefix"], ["İSTANBUL", "İSTANBUL"], ["after", "after"]]) {
      const hits = await searchMessagesAsync(query!);
      expect(hits).toHaveLength(1);
      const hit = hits[0]!;
      expect(hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength)).toBe(match);
    }
  });

  it("preserves literal wildcard matching and limits for non-ASCII text", async () => {
    insertMessage("text", { id: "literal", at: 1, role: "user", kind: "text", text: "ÉCOLE 10%_\\ fee" });
    insertMessage("text", { id: "decoy", at: 2, role: "user", kind: "text", text: "ÉCOLE 100xx fee" });
    expect((await searchMessagesAsync("école 10%_\\")).map((one) => one.messageId)).toEqual(["literal"]);
    expect((await searchMessagesAsync("école", 1)).map((one) => one.messageId)).toEqual(["decoy"]);
  });
});

describe("search snippets", () => {
  it("show the words of a Markdown reply, not its markup", async () => {
    insertMessage("text", { id: "md", at: 1, role: "bot", kind: "text", text: "## Hasil\n- Ada **2 masalah serius** di `server.ts`, lihat [laporan](https://example.com/r)" });
    const [hit] = await searchMessagesAsync("masalah");
    expect(hit!.snippet).toBe("Hasil Ada 2 masalah serius di server.ts, lihat laporan");
    expect(hit!.snippet.slice(hit!.matchStart, hit!.matchStart + hit!.matchLength)).toBe("masalah");
  });

  it("still finds a query that spells out Markdown", async () => {
    insertMessage("text", { id: "raw", at: 1, role: "user", kind: "text", text: "why does **bold** stay" });
    const [hit] = await searchMessagesAsync("**bold");
    expect(hit!.snippet.slice(hit!.matchStart, hit!.matchStart + hit!.matchLength)).toBe("**bold");
  });
});

describe("search snippets of large and malformed Markdown", () => {
  const highlighted = (hit: { snippet: string; matchStart: number; matchLength: number }) =>
    hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength);
  const words = (word: string, count: number) => `${word} `.repeat(count);
  // The search the worker runs, with the formatter counted: every slice it reads, in order.
  const formatted = (query: string, threadId?: string, formatBudget?: number) => {
    const slices: number[] = [];
    const database = new DatabaseSync(join(DATA_DIR, "messages.db"), { readOnly: true });
    try {
      const format = (text: string) => { slices.push(text.length); return markdownToPlain(text); };
      return { hits: searchMessagesInDatabase(database, query, 1_000, threadId, { formatBudget, format }), slices };
    } finally {
      database.close();
    }
  };
  const total = (slices: number[]) => slices.reduce((sum, one) => sum + one, 0);

  it("stay fast on one long line of unpaired emphasis, open links and stray backticks", async () => {
    const noise = "**a __b ~~c [d `e ".repeat(5_000);
    const text = `${noise}needle **x ${noise}`;
    insertMessage("text", { id: "bad", at: 1, role: "bot", kind: "text", text });
    // A line over the limit never reaches the formatter.
    expect(formatted("needle").slices).toEqual([]);
    const [hit] = await searchMessagesAsync("needle");
    expect(highlighted(hit!)).toBe("needle");
    expect(hit!.snippet.startsWith("…") && hit!.snippet.endsWith("…")).toBe(true);
  });

  it("cut a plain snippet around a hit deep inside a message of hundreds of KB", async () => {
    const paragraph = "## Notes\n- See **item** in `file.ts` and [the docs](https://example.com/docs)\n";
    const filler = paragraph.repeat(4_000);
    insertMessage("text", { id: "big", at: 1, role: "bot", kind: "text", text: `${filler}Found **zebra crossing** near [the map](https://example.com/m)\n${filler}` });
    insertMessage("text", { id: "tail", at: 2, role: "bot", kind: "text", text: `${filler}last **zebra** here` });
    const hits = await searchMessagesAsync("zebra");
    expect(hits.map((one) => one.messageId)).toEqual(["tail", "big"]);
    const [tail, big] = hits;
    expect(highlighted(tail!)).toBe("zebra");
    expect(tail!.snippet.startsWith("…")).toBe(true);
    expect(tail!.snippet.endsWith("last zebra here")).toBe(true);
    expect(highlighted(big!)).toBe("zebra");
    expect(big!.snippet).toContain("Found zebra crossing near the map");
    expect(big!.snippet).not.toMatch(/\*\*|\]\(|`/);
    expect(big!.snippet.startsWith("…") && big!.snippet.endsWith("…")).toBe(true);
  });

  it("convert a whole line under the limit, so a long link target never shows", async () => {
    insertMessage("text", { id: "url", at: 1, role: "bot", kind: "text", text: `See [the file](https://example.com/${"a".repeat(1_000)}) then the target word` });
    const [hit] = await searchMessagesAsync("target");
    expect(hit!.snippet).toBe("See the file then the target word");
    expect(highlighted(hit!)).toBe("target");
  });

  it("never show half a link, with a long label or a quoted title", async () => {
    const label = `${words("pad", 120)}[a long label ${words("x", 150)}target](https://example.com/manual) ${words("tail", 120)}`;
    const title = `${words("pad", 60)}[a long label ${words("x", 150)}target](https://example.com/manual "long title ${words("t", 200)}end") ${words("tail", 60)}`;
    insertMessage("text", { id: "label", at: 2, role: "bot", kind: "text", text: label });
    insertMessage("text", { id: "title", at: 1, role: "bot", kind: "text", text: title });
    const hits = await searchMessagesAsync("target");
    expect(hits.map((one) => one.messageId)).toEqual(["label", "title"]);
    for (const hit of hits) {
      expect(highlighted(hit)).toBe("target");
      expect(hit.snippet).not.toMatch(/[[\]"]|\(https?:|example\.com/);
    }
  });

  it("highlight the visible word when the same word first appears in link targets", async () => {
    const lines = `See [the map](https://example.com/zebra)\n${"filler line\n".repeat(100)}Mind the zebra crossing`;
    const longTarget = `See [the map](https://example.com/${"a".repeat(600)}zebra${"b".repeat(600)}) Mind the zebra crossing`;
    const manyTargets = `${`[map](https://example.com/zebra/${"p".repeat(40)}) `.repeat(20)}Mind the zebra crossing`;
    insertMessage("text", { id: "lines", at: 3, role: "bot", kind: "text", text: lines });
    insertMessage("text", { id: "longTarget", at: 2, role: "bot", kind: "text", text: longTarget });
    insertMessage("text", { id: "manyTargets", at: 1, role: "bot", kind: "text", text: manyTargets });
    const hits = await searchMessagesAsync("zebra");
    expect(hits.map((one) => one.messageId)).toEqual(["lines", "longTarget", "manyTargets"]);
    for (const hit of hits) {
      expect(highlighted(hit)).toBe("zebra");
      expect(hit.snippet).toContain("Mind the zebra crossing");
      expect(hit.snippet).not.toMatch(/example\.com|\]\(/);
    }
  });

  it("skip a line over the limit and highlight the word a later line shows", async () => {
    insertMessage("text", { id: "long", at: 2, role: "bot", kind: "text", text: `See [the map](https://example.com/${"a".repeat(2_100)}zebra) here\nMind the **zebra** crossing` });
    insertMessage("text", { id: "alone", at: 1, role: "bot", kind: "text", text: `See [the map](https://example.com/${"a".repeat(2_100)}zebra) here` });
    const [long, alone] = await searchMessagesAsync("zebra");
    expect(highlighted(long!)).toBe("zebra");
    expect(long!.snippet).toContain("Mind the zebra crossing");
    expect(long!.snippet).not.toMatch(/example\.com|\]\(|\*\*/);
    // With no line to convert, the snippet shows the raw text around the first match.
    expect(highlighted(alone!)).toBe("zebra");
    expect(alone!.snippet).toMatch(/^…a+zebra\) here$/);
  });

  it("keep inline code and stray brackets as written", async () => {
    insertMessage("text", { id: "code", at: 1, role: "bot", kind: "text", text: `${words("lead", 120)}call \`foo__bar\` and read arr[ ${words("tail", 120)}` });
    const [hit] = await searchMessagesAsync("call");
    expect(highlighted(hit!)).toBe("call");
    expect(hit!.snippet).toContain("call foo__bar and read arr[ tail");
  });

  it("bound what the formatter reads for one message, whatever the message", () => {
    const cases = [
      "[l](https://e.com/zz)\n".repeat(50) + "zz",
      `${"**a ".repeat(499)}zz\n`.repeat(50),
      `${"y".repeat(1_999)}\n`.repeat(20) + "zz\n" + `${"y".repeat(1_999)}\n`.repeat(20),
      "[](https://e.com/q)\n".repeat(5_000) + "zz\n" + "[](https://e.com/q)\n".repeat(5_000),
      `${"[x](https://e.com/zz) ".repeat(200)}\n`.repeat(20) + "zz",
      "\n".repeat(100_000) + "zz" + "\n".repeat(100_000),
    ];
    cases.forEach((text, index) => insertMessage(`case${index}`, { id: "m", at: 1, role: "bot", kind: "text", text }));
    cases.forEach((_, index) => {
      const { hits, slices } = formatted("zz", `case${index}`);
      expect(highlighted(hits[0]!)).toBe("zz");
      expect(slices.length).toBeLessThanOrEqual(10);
      expect(Math.max(0, ...slices)).toBeLessThanOrEqual(2_000);
    });
  });

  it("share one formatter budget across a whole search, then show raw snippets", async () => {
    const hidden = `[x](https://e.com/zebra) ${"[".repeat(500)}\n`;
    transaction(() => {
      for (let at = 0; at < 1_000; at++) {
        insertMessage("many", { id: `m${at}`, at, role: "bot", kind: "text", text: `${hidden.repeat(3)}Mind the zebra crossing` });
      }
    });
    const small = formatted("zebra", undefined, 10_000);
    expect(small.hits).toHaveLength(1_000);
    expect(total(small.slices)).toBeLessThanOrEqual(10_000);
    const full = formatted("zebra");
    expect(total(full.slices)).toBeLessThanOrEqual(FORMAT_BUDGET);
    expect(total(full.slices)).toBeGreaterThan(total(small.slices));
    for (const { hits } of [small, full]) {
      expect(hits.every((hit) => highlighted(hit) === "zebra")).toBe(true);
      // Newest first: the first hits are plain text, the hits after the budget runs out show the raw link.
      expect(hits[0]!.snippet).toContain("Mind the zebra crossing");
      expect(hits[0]!.snippet).not.toMatch(/\]\(/);
      expect(hits[999]!.snippet).toContain("](https://e.com/zebra)");
    }
    expect(await searchMessagesAsync("zebra", 1_000)).toEqual(full.hits);
  });
});
