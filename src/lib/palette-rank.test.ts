import { describe, expect, it } from "vitest";

import { rankByName, rankPalette, TIER, withinOneEdit } from "./palette-rank";

const names = (items: Array<{ name: string }>) => items.map((i) => i.name);

describe("rankByName", () => {
  it("puts prefix matches above substring matches", () => {
    const items = [{ name: "Big Momo" }, { name: "Momo" }, { name: "Lemon Momo" }];
    expect(names(rankByName(items, "mo"))).toEqual(["Momo", "Big Momo", "Lemon Momo"]);
  });

  it("matches case-insensitively on both sides", () => {
    const items = [{ name: "MOSS" }, { name: "quiet moss" }];
    expect(names(rankByName(items, "Moss"))).toEqual(["MOSS", "quiet moss"]);
  });

  it("keeps input order within a tier", () => {
    const items = [{ name: "Miso One" }, { name: "Miso Two" }, { name: "A Miso" }, { name: "B Miso" }];
    expect(names(rankByName(items, "miso"))).toEqual(["Miso One", "Miso Two", "A Miso", "B Miso"]);
  });

  it("filters out non-matches", () => {
    const items = [{ name: "Momo" }, { name: "Moss" }];
    expect(rankByName(items, "zebra")).toEqual([]);
    expect(names(rankByName(items, "oss"))).toEqual(["Moss"]);
  });

  it("returns everything in input order for an empty or whitespace query", () => {
    const items = [{ name: "Momo" }, { name: "Moss" }];
    expect(names(rankByName(items, ""))).toEqual(["Momo", "Moss"]);
    expect(names(rankByName(items, "   "))).toEqual(["Momo", "Moss"]);
  });
});

describe("rankPalette", () => {
  const rows = (query: string, items: Array<{ id: string; name: string; words?: string[]; top?: string[] }>, recent: string[] = []) =>
    rankPalette(items, query, recent).map((match) => match.item.id);

  const items = [
    { id: "board", name: "Board", words: ["kanban", "tasks"] },
    { id: "boards", name: "Boards of trade" },
    { id: "pair", name: "Pair a phone", words: ["qr", "mobile"] },
    { id: "meti", name: "Meti" },
    { id: "settings", name: "Settings", words: ["preferences"] },
    { id: "files", name: "Files" },
  ];

  it("orders the tiers: exact, starts with, a word starts with, every word, contains, synonym, letters, typo", () => {
    const tiers = rankPalette([
      { id: "typo", name: "Baord" },
      { id: "letters", name: "Big old almost row doll" },
      { id: "synonym", name: "Other", words: ["board games"] },
      { id: "contains", name: "Keyboard" },
      { id: "word", name: "My board" },
      { id: "starts", name: "Boards" },
      { id: "exact", name: "Board" },
    ], "board");
    expect(tiers.map((match) => match.item.id)).toEqual(["exact", "starts", "word", "contains", "synonym", "letters", "typo"]);
    expect(tiers.map((match) => match.tier)).toEqual([TIER.exact, TIER.starts, TIER.wordStarts, TIER.contains, TIER.synonym, TIER.letters, TIER.typo]);
  });

  it("finds a row by every word of the query in any order", () => {
    expect(rows("pair phone", items)).toEqual(["pair"]);
    expect(rows("phone pair", items)).toEqual(["pair"]);
    expect(rows("mobile pair", items)).toEqual(["pair"]);
  });

  it("finds a row by a synonym", () => {
    expect(rows("kanban", items)).toEqual(["board"]);
    expect(rows("preferences", items)).toEqual(["settings"]);
  });

  it("finds a row by its initials or by letters in order", () => {
    expect(rows("mti", items)).toEqual(["meti"]);
    expect(rows("pap", items)).toEqual(["pair"]);
  });

  it("forgives one typo in a word of four letters or more", () => {
    expect(rows("bord", items)).toEqual(["board", "boards"]);
    expect(rows("setings", items)).toEqual(["settings"]);
    expect(rows("setttings", items)).toEqual(["settings"]);
    expect(rows("sttings", items)).toEqual(["settings"]);
    expect(rows("settigns", items)).toEqual(["settings"]);
    expect(rows("setxxngs", items)).toEqual([]);
  });

  it("allows a swapped pair of letters in a word of four letters or more, and no typo in a shorter word", () => {
    expect(rows("flies", items)).toEqual(["files"]);
    expect(rows("fyl", items)).toEqual([]);
  });

  it("puts rows picked lately first inside one tier, newest first, and never above a better tier", () => {
    const same = [{ id: "a", name: "Note one" }, { id: "b", name: "Note two" }, { id: "c", name: "Note three" }, { id: "d", name: "Note" }];
    expect(rows("note", same)).toEqual(["d", "a", "b", "c"]);
    expect(rows("note", same, ["c", "b"])).toEqual(["d", "c", "b", "a"]);
  });

  it("matches nothing for an empty query and ignores case", () => {
    expect(rows("  ", items)).toEqual([]);
    expect(rows("BOARD", items)).toEqual(["board", "boards"]);
  });

  it("ranks a row whose alias is the whole query as an exact match, and its alias no further", () => {
    const action = { id: "action", name: "New thread in Launch", alias: ["New thread"] };
    const thread = { id: "thread", name: "New thread" };
    expect(rankPalette([thread, action], "new  THREAD").map((match) => [match.item.id, match.tier])).toEqual([["thread", TIER.exact], ["action", TIER.exact]]);
    expect(rankPalette([thread, action], "new thr").map((match) => [match.item.id, match.tier])).toEqual([["thread", TIER.starts], ["action", TIER.starts]]);
  });

  it("reads words of any script", () => {
    expect(rows("设计", [{ id: "room", name: "设计评审" }])).toEqual(["room"]);
  });
});

describe("withinOneEdit", () => {
  it.each([
    ["board", "bord", true], ["board", "boad", true], ["board", "baord", true], ["board", "bxard", true], ["board", "boaxrd", true],
    ["board", "boxxd", false], ["board", "brd", false], ["same", "same", true],
  ])("%s ~ %s is %s", (a, b, expected) => {
    expect(withinOneEdit(a, b)).toBe(expected);
  });
});
