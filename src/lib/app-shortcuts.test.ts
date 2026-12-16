import { describe, expect, it } from "vitest";
import { appShortcut } from "./app-shortcuts";

const bots = [{ id: "a" }, { id: "b" }, { id: "c" }];
const state = { bots, selectedId: "a", selected: { id: "a", yourAccess: "edit" } };
const key = (init: Partial<Parameters<typeof appShortcut>[0]>) =>
  ({ metaKey: false, ctrlKey: true, shiftKey: false, altKey: false, repeat: false, key: "", ...init });

describe("the window shortcuts", () => {
  it("makes a new bot on Ctrl+т, the N key of a Russian layout", () => {
    expect(appShortcut(key({ key: "т", code: "KeyN" }), state)).toEqual({ kind: "newBot" });
  });

  it("starts a new thread on Ctrl+Shift+Т for the selected bot, and not for a view-only bot or a repeat", () => {
    const chord = key({ key: "Т", code: "KeyN", shiftKey: true });
    expect(appShortcut(chord, state)).toEqual({ kind: "newTask", botId: "a" });
    expect(appShortcut(chord, { ...state, selected: { id: "a", yourAccess: "view" } })).toEqual({ kind: "swallow" });
    expect(appShortcut({ ...chord, repeat: true }, state)).toEqual({ kind: "swallow" });
  });

  it("starts a new thread on Ctrl+Shift+N in the selected room, and not in a view-only room or on a repeat", () => {
    const chord = key({ key: "N", code: "KeyN", shiftKey: true });
    const inRoom = { bots, selectedId: "launch", selected: undefined, room: { id: "launch", canWrite: true } };
    expect(appShortcut(chord, inRoom)).toEqual({ kind: "newGroupTask", groupId: "launch" });
    expect(appShortcut(chord, { ...inRoom, room: { id: "launch", canWrite: false } })).toEqual({ kind: "swallow" });
    expect(appShortcut({ ...chord, repeat: true }, inRoom)).toEqual({ kind: "swallow" });
    expect(appShortcut(chord, { ...inRoom, room: undefined })).toEqual({ kind: "swallow" });
  });

  it("opens bot 1 on Ctrl+& and bot 3 on Ctrl+3", () => {
    expect(appShortcut(key({ key: "&", code: "Digit1" }), state)).toEqual({ kind: "openBot", bot: bots[0] });
    expect(appShortcut(key({ key: "3", code: "Digit3" }), state)).toEqual({ kind: "openBot", bot: bots[2] });
    expect(appShortcut(key({ key: "9", code: "Digit9" }), state)).toBeNull();
  });

  it("cycles the bots with Ctrl+Shift+]", () => {
    expect(appShortcut(key({ key: "}", shiftKey: true }), state)).toEqual({ kind: "openBot", bot: bots[1] });
  });

  it.each([
    { name: "Alt", init: { altKey: true } },
    { name: "AltGraph", init: { getModifierState: (name: string) => name === "AltGraph" } },
  ])("leaves AltGr text on the number row alone ($name)", ({ init }) => {
    expect(appShortcut(key({ key: "#", code: "Digit3", ...init }), state)).toBeNull();
    expect(appShortcut(key({ key: "@", code: "KeyN", ...init }), state)).toBeNull();
  });

  it("leaves a key without Ctrl or ⌘ alone", () => {
    expect(appShortcut(key({ ctrlKey: false, key: "т", code: "KeyN" }), state)).toBeNull();
    expect(appShortcut(key({ ctrlKey: false, key: "&", code: "Digit1" }), state)).toBeNull();
  });
});
