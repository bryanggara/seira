import { describe, expect, it } from "vitest";
import { emojiMenuAnchor, emojiMenuPlace, picksEmoji } from "./EmojiMenu";

describe("where the : list sits", () => {
  const frame = { left: 100, bottom: 800 };

  it("starts at the caret, just above its line", () => {
    expect(emojiMenuPlace({ x: 300, y: 760 }, frame, 256, 1440)).toEqual({ left: 200, bottom: 48, maxHeight: 288 });
  });

  it("stays inside the window's width", () => {
    expect(emojiMenuPlace({ x: 1400, y: 760 }, frame, 256, 1440).left, "near the right edge").toBe(1440 - 8 - 256 - 100);
    expect(emojiMenuPlace({ x: 2, y: 760 }, { left: 0, bottom: 800 }, 256, 390).left, "near the left edge").toBe(8);
    expect(emojiMenuPlace({ x: 370, y: 700 }, { left: 0, bottom: 760 }, 256, 390).left, "on a phone").toBe(390 - 8 - 256);
  });

  it("ends at the caret in right-to-left text, still inside the window", () => {
    expect(emojiMenuPlace({ x: 900, y: 760 }, frame, 256, 1440, true).left).toBe(900 - 256 - 100);
    expect(emojiMenuPlace({ x: 100, y: 700 }, { left: 0, bottom: 760 }, 256, 390, true).left, "near the left edge").toBe(8);
  });

  it("is never taller than the room above the caret", () => {
    expect(emojiMenuPlace({ x: 300, y: 200 }, frame, 256, 1440).maxHeight).toBe(184);
  });
});

describe("what the : list hangs from", () => {
  it("hangs from the colon while the shortcode is on one line", () => {
    expect(emojiMenuAnchor({ x: 120, y: 760 }, { x: 150, y: 760 })).toEqual({ x: 120, y: 760 });
  });

  it("hangs from the caret's line once the shortcode wraps past the colon's line", () => {
    const caret = { x: 20, y: 784 };
    expect(emojiMenuAnchor({ x: 380, y: 760 }, caret)).toEqual(caret);
    expect(emojiMenuPlace(emojiMenuAnchor({ x: 380, y: 760 }, caret), { left: 0, bottom: 820 }, 256, 390)).toEqual({ left: 20, bottom: 44, maxHeight: 288 });
  });
});

describe("which Enter the : list takes", () => {
  const enter = { key: "Enter", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false };

  it("takes Enter alone", () => {
    expect(picksEmoji(enter)).toBe(true);
  });

  it("leaves Enter with Shift, Ctrl, ⌘ or Alt to the composer, for a new line or sending", () => {
    for (const held of ["shiftKey", "ctrlKey", "metaKey", "altKey"] as const) {
      expect(picksEmoji({ ...enter, [held]: true }), held).toBe(false);
    }
    expect(picksEmoji({ ...enter, key: "a" })).toBe(false);
  });
});
