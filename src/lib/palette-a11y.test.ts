import { describe, expect, it } from "vitest";
import { paletteKeyWord, paletteOptionId, paletteRowLabel } from "./palette-a11y";

describe("paletteRowLabel", () => {
  it("joins label and section when there are no keys", () => {
    expect(paletteRowLabel({ label: "Board", section: "Go to", mac: false })).toBe("Board, Go to");
    expect(paletteRowLabel({ label: "Board", section: "Go to", keys: [], mac: true })).toBe("Board, Go to");
  });

  it("speaks the keys after the section", () => {
    expect(paletteRowLabel({ label: "New bot", section: "Go to", keys: ["Ctrl", "N"], mac: false })).toBe("New bot, Go to, Control N");
    expect(paletteRowLabel({ label: "New bot", section: "Go to", keys: ["⌘", "⇧", "N"], mac: true })).toBe("New bot, Go to, Command Shift N");
    expect(paletteRowLabel({ label: "Open", section: "Actions", keys: ["↵"], mac: true })).toBe("Open, Actions, Enter");
  });
});

describe("paletteKeyWord", () => {
  it("says Option on a Mac and Alt elsewhere", () => {
    expect(paletteKeyWord("⌥", true)).toBe("Option");
    expect(paletteKeyWord("⌥", false)).toBe("Alt");
    expect(paletteKeyWord("Alt", true)).toBe("Option");
    expect(paletteKeyWord("Alt", false)).toBe("Alt");
  });

  it("maps the other modifiers and keeps a letter", () => {
    expect(paletteKeyWord("Shift", false)).toBe("Shift");
    expect(paletteKeyWord("⇧", false)).toBe("Shift");
    expect(paletteKeyWord("Ctrl", true)).toBe("Control");
    expect(paletteKeyWord("K", true)).toBe("K");
  });
});

describe("paletteOptionId", () => {
  it("keeps a valid id and escapes the rest without a collision", () => {
    expect(paletteOptionId("place:sidebar.board")).toBe("palette-option-place_3a_sidebar_2e_board");
    expect(paletteOptionId("a:b")).not.toBe(paletteOptionId("a.b"));
    expect(paletteOptionId("message:t 1:m/2")).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});
