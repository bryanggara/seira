import { afterEach, describe, expect, it, vi } from "vitest";
import { convertShortcodeAt, emojiChoicesForQuery, emojiQueryAt, emojiUses, recordEmojiUse, typedColonAt } from "./emoji-shortcodes";
import { EMOJI_SHORTCODES } from "./emoji-data";

const at = (text: string) => emojiQueryAt(text, text.length);
const emojis = (query: string, uses?: Record<string, number>) => emojiChoicesForQuery(query, uses).map(({ emoji }) => emoji);

describe("when : opens the emoji list", () => {
  it("opens on a colon and two letters, at the start or after a space or an opening mark", () => {
    expect(at(":th")).toEqual({ start: 0, query: "th" });
    expect(at("nice :fi")).toEqual({ start: 5, query: "fi" });
    expect(at("(:thumb")).toEqual({ start: 1, query: "thumb" });
    expect(at("line\n:heart_e")).toEqual({ start: 5, query: "heart_e" });
    expect(emojiQueryAt("so :fi and more", 6), "reads the words before the caret").toEqual({ start: 3, query: "fi" });
  });

  it("stays shut for a lone colon, one letter, a space or digits after it", () => {
    for (const text of [":", ":f", ": ", ": fi", ":1", ":10", "ratio 3:2", ":12ab"]) expect(at(text), text).toBeNull();
  });

  it("never opens for a time, a link or inline code", () => {
    for (const text of ["10:30", "meet at 10:30", "at 10:ab", "https://x", "https://example.com", "mailto:ab", "a:b", "`a:b`", "a:bc"]) {
      expect(at(text), text).toBeNull();
    }
  });

  it("never opens inside code, closed or still being typed", () => {
    for (const text of ["`x :fi", "run `npm :fi", "```\n:fi", "~~~js\nconst a = :fi", "    :fire"]) expect(at(text), text).toBeNull();
    expect(emojiQueryAt("`a :fi` b", 6), "inside a closed span").toBeNull();
    expect(at("`code` :fi"), "after a closed span").toEqual({ start: 7, query: "fi" });
    expect(at("```\ncode\n```\n:fi"), "after a closed block").toEqual({ start: 13, query: "fi" });
  });

  it("never opens inside a code block in a quote", () => {
    for (const text of ["> ~~~\n> :fi", "> ```\n> :fi", "> > ~~~\n> > :fi", ">~~~js\n>:fi"]) expect(at(text), text).toBeNull();
    expect(at("> :fi"), "in a plain quote").toEqual({ start: 2, query: "fi" });
    expect(at("> ~~~\n> x\n> ~~~\n> :fi"), "after a closed block in a quote").toEqual({ start: 18, query: "fi" });
  });

  it("never opens inside a code block in a list item", () => {
    for (const text of ["- ~~~\n  :fi", "* ```\n  :fi", "1. ~~~\n   :fi", "- a\n  - ~~~\n    :fi", "- ~~~\n\n  :fi", "> - ~~~\n>   :fi"]) expect(at(text), text).toBeNull();
    expect(at("- :fi"), "in a plain list item").toEqual({ start: 2, query: "fi" });
  });

  it("opens again once the quote or list item holding a code block ends", () => {
    expect(at("> ~~~\n> example\n\n:fi"), "after the quote").toEqual({ start: 17, query: "fi" });
    expect(at("> ~~~\n:fi"), "on a line without a quote mark").toEqual({ start: 6, query: "fi" });
    expect(at("- ~~~\n  a\n:fi"), "after the list item").toEqual({ start: 10, query: "fi" });
    expect(at("- ~~~\n  a\n- :fi"), "in the next list item").toEqual({ start: 12, query: "fi" });
    expect(at("```\n- a\n:fi"), "a list item inside a code block ends nothing").toBeNull();
  });

  it("reads a quote mark inside a code block as the block's text", () => {
    for (const text of ["> ~~~\n> > ~~~\n> :fi", "- ~~~\n  > ~~~\n  :fi"]) expect(at(text), text).toBeNull();
  });

  it("opens in prose the chat shows outside a code block", () => {
    expect(at("> ```\n:fi"), "after a quote that held a fence").toEqual({ start: 6, query: "fi" });
    expect(at("- ```\n  x\n:fi"), "after a list item that held a fence").toEqual({ start: 10, query: "fi" });
    expect(at("10. a\n    :fi"), "a list item's next line").toEqual({ start: 10, query: "fi" });
  });

  it("stays shut with the caret inside a word, so a pick never leaves half of it", () => {
    expect(emojiQueryAt("Try :fireworks", 7)).toBeNull();
    expect(emojiQueryAt("Try :fi reworks", 7)).toEqual({ start: 4, query: "fi" });
    expect(emojiQueryAt("Try :fi, ok", 7)).toEqual({ start: 4, query: "fi" });
    for (const word of ["Try :fiñ", "Try :fié", "Try :fi日本", "Try :fi٣", "Try :fi𝒜"]) expect(emojiQueryAt(word, 7), word).toBeNull();
  });

  it("never opens in a link's address, bare, in <…> or after [text], with the caret mid-draft", () => {
    for (const text of ["<https://example.com/(:fi)>", "https://example.com/(:fi)", "see www.example.com/(:fi) ok", "[a](https://x.com/(:fi))", "![a](https://x.com/(:fi))", "[a](<x (:fi)>)", "[x]: https://x.com/(:fi", "[docs](\n  /files/(:fi)\n)", "[x]:\n  /files/(:fi)", "ftp://example.com/(:fi)", "see git+ssh://h/(:fi ok"]) {
      expect(emojiQueryAt(text, text.indexOf(":fi") + 3), text).toBeNull();
    }
    for (const text of ["[docs](/files/(:fi", "[docs](\n  /files/(:fi", "![a](/x (:fi", "[a](<x (:fi"]) expect(at(text), `still typed: ${text}`).toBeNull();
    for (const text of ["[:fi", "[a](/x) (:fi", "[a](/x(y)) b (:fi"]) expect(at(text), text).toEqual({ start: text.indexOf(":fi"), query: "fi" });
    expect(emojiQueryAt("a (:fi) b", 6), "in prose").toEqual({ start: 3, query: "fi" });
    expect(emojiQueryAt("[docs](\n  /files/\n) see (:fi) ok", 28), "after a link closed on a later line").toEqual({ start: 25, query: "fi" });
    expect(emojiQueryAt("[ok :fi](https://x.com)", 7), "in a link's words").toEqual({ start: 4, query: "fi" });
  });

  it("opens after an escaped backtick, and stays shut after an open one", () => {
    expect(at("\\` literal :fi")).toEqual({ start: 11, query: "fi" });
    expect(at("x\\\\\\` :fi"), "an escaped backslash, then an escaped backtick").toEqual({ start: 6, query: "fi" });
    expect(at("[ref](/file`) :fi"), "a backtick in a link's address").toEqual({ start: 14, query: "fi" });
    for (const text of ["`open :fi", "\\\\`open :fi"]) expect(at(text), text).toBeNull();
  });

  it("stops at a line break inside the query", () => {
    expect(at(":fi\nre")).toBeNull();
  });
});

describe("the emoji the list offers", () => {
  it("offers 🔥 first for :fi", () => {
    expect(emojis("fi")[0]).toBe("🔥");
  });

  it("matches the shortcode name and common aliases", () => {
    expect(emojis("th")).toEqual(expect.arrayContaining(["👍", "🤔"]));
    expect(emojis("love")).toContain("❤️");
    expect(emojis("party")).toContain("🎉");
    expect(emojiChoicesForQuery("lov")[0], "shows the code that matched").toEqual({ emoji: "❤️", code: "love" });
  });

  it("puts a match at a word inside a name before a match anywhere else", () => {
    const found = emojis("eyes");
    expect(found.indexOf("👀")).toBeLessThan(found.indexOf("😍"));
    const zz = emojis("zz");
    expect(zz).toEqual(expect.arrayContaining(["💤", "🍕"]));
    expect(zz.indexOf("💤")).toBeLessThan(zz.indexOf("🍕"));
  });

  it("puts the emoji used most first", () => {
    expect(emojis("fi", { "🎆": 3, "🐟": 1 }).slice(0, 3)).toEqual(["🎆", "🐟", "🔥"]);
  });

  it("offers at most eight, and nothing for an unknown name", () => {
    expect(emojis("a").length).toBe(8);
    expect(emojis("qqqq")).toEqual([]);
  });

  it("has one emoji per code", () => {
    const codes = EMOJI_SHORTCODES.flatMap(([, ...names]) => names);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) expect(code).toMatch(/^[a-z0-9_+-]+$/);
  });
});

describe("a typed :shortcode:", () => {
  it("turns :fire: into 🔥 and puts the caret after it", () => {
    expect(convertShortcodeAt(":fire:", 6)).toEqual({ text: "🔥", caret: 2, emoji: "🔥" });
    expect(convertShortcodeAt("so hot :fire: today", 13)).toEqual({ text: "so hot 🔥 today", caret: 9, emoji: "🔥" });
    expect(convertShortcodeAt("ok :+1:", 7)?.text).toBe("ok 👍");
    expect(convertShortcodeAt(":Fire:", 6)?.text).toBe("🔥");
  });

  it("leaves everything else alone", () => {
    for (const text of [":fire", "fire:", "10:30:", "a:fire:", "https://x:fire:", ":not_an_emoji:", "::", ":", "`:fire:", "```\n:fire:"]) {
      expect(convertShortcodeAt(text, text.length), text).toBeNull();
    }
    expect(convertShortcodeAt(":fire: x", 3), "caret not after the closing colon").toBeNull();
  });

  it("leaves a code block in a quote alone", () => {
    for (const text of ["> ~~~\n> :fire:", "> ```\n> :fire:", "> > ~~~\n> > :fire:"]) expect(convertShortcodeAt(text, text.length), text).toBeNull();
    expect(convertShortcodeAt("> :fire:", 8)?.text, "in a plain quote").toBe("> 🔥");
    expect(convertShortcodeAt("> ~~~\n> x\n\n:fire:", 17)?.text, "after the quote").toBe("> ~~~\n> x\n\n🔥");
  });

  it("leaves a code block in a list item alone", () => {
    for (const text of ["- ~~~\n  :fire:", "1. ```\n   :fire:"]) expect(convertShortcodeAt(text, text.length), text).toBeNull();
    expect(convertShortcodeAt("- :fire:", 8)?.text, "in a plain list item").toBe("- 🔥");
    for (const text of ["> ~~~\n> > ~~~\n> :fire:", "- ~~~\n  > ~~~\n  :fire:"]) expect(convertShortcodeAt(text, text.length), text).toBeNull();
  });

  it("leaves a link's address alone, and turns one in its words or after an escaped backtick", () => {
    for (const text of ["<https://example.com/(:fire:)>", "https://example.com/(:fire:)", "see www.example.com/(:fire:) ok", "[a](https://x.com/(:fire:))", "[docs](\n  /files/(:fire:)\n)", "ftp://example.com/(:fire:)", "[docs](/files/(:fire:", "[docs](\n  /files/(:fire:"]) {
      expect(convertShortcodeAt(text, text.indexOf(":fire:") + 6), text).toBeNull();
    }
    expect(convertShortcodeAt("[ref](/file`) :fire:", 20)?.text).toBe("[ref](/file`) 🔥");
    expect(convertShortcodeAt("[ok :fire:](https://x.com)", 10)?.text).toBe("[ok 🔥](https://x.com)");
    expect(convertShortcodeAt("[docs](\n  /files/\n) see (:fire:) ok", 31)?.text).toBe("[docs](\n  /files/\n) see (🔥) ok");
    expect(convertShortcodeAt("\\` literal :fire:", 17)?.text).toBe("\\` literal 🔥");
    expect(convertShortcodeAt("`open :fire:", 12), "after an open backtick").toBeNull();
  });

  it("turns a shortcode in prose outside a code block into its emoji", () => {
    for (const block of ["> ```\n", "- ```\n  x\n", "10. a\n    "]) {
      expect(convertShortcodeAt(`${block}:fire:`, block.length + 6)?.text, block).toBe(`${block}🔥`);
    }
  });

  it("knows a closing colon was just put in at the caret, typed or over a selection", () => {
    expect(typedColonAt(":fire", ":fire:", 6)).toBe(true);
    expect(typedColonAt(":fireX", ":fire:", 6), "typed over a selected X").toBe(true);
    expect(typedColonAt(":fire x", ":fire: x", 6), "typed before more words").toBe(true);
    expect(typedColonAt(":fire:x", ":fire:", 6), "Backspace or Delete after the colon").toBe(false);
    expect(typedColonAt("", ":fire:", 6), "a paste").toBe(false);
    expect(typedColonAt(":fire", ":fires", 6), "another letter").toBe(false);
    expect(typedColonAt(":fire", ":fire:", 6, "insertText"), "typed").toBe(true);
    expect(typedColonAt(":fireX", ":fire:", 6, "insertText"), "typed over a selection").toBe(true);
    expect(typedColonAt(":fireX", ":fire:", 6, "insertReplacementText"), "a replacement over a selection").toBe(true);
    expect(typedColonAt(":fire", ":fire:", 6, "historyRedo"), "a redone colon").toBe(false);
    expect(typedColonAt(":fire", ":fire:", 6, "historyUndo"), "an undone deletion").toBe(false);
    expect(typedColonAt(":fire", ":fire:", 6, "insertFromPaste"), "a pasted colon").toBe(false);
    expect(typedColonAt(":fire", ":fire:", 6, "insertFromDrop"), "a dropped colon").toBe(false);
  });
});

describe("emoji use on this device", () => {
  afterEach(() => vi.unstubAllGlobals());
  const memory = () => {
    const items = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => items.set(key, value) });
    return items;
  };

  it("counts each pick and keeps the counts", () => {
    memory();
    recordEmojiUse("🔥");
    recordEmojiUse("🔥");
    recordEmojiUse("👍");
    expect(emojiUses()).toEqual({ "🔥": 2, "👍": 1 });
  });

  it("keeps the most used, and room for the one just used", () => {
    const items = memory();
    items.set("seira.emoji.uses", JSON.stringify(Object.fromEntries(EMOJI_SHORTCODES.slice(0, 60).map(([emoji]) => [emoji, 2]))));
    recordEmojiUse("🦒");
    const uses = emojiUses();
    expect(Object.keys(uses).length).toBeLessThanOrEqual(48);
    expect(uses["🦒"]).toBe(1);
  });

  it("reads nothing from a broken or missing store", () => {
    memory().set("seira.emoji.uses", "not json");
    expect(emojiUses()).toEqual({});
    vi.stubGlobal("localStorage", undefined);
    expect(emojiUses()).toEqual({});
    expect(() => recordEmojiUse("🔥")).not.toThrow();
  });
});
