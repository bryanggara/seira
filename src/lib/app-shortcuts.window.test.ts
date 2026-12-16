import { describe, expect, it, vi } from "vitest";
import { makeBot, makeRoom } from "@/testing/palette-fixtures";
import { initialState, reducer, type Action, type AppState } from "@/state/store";
import { handleAppShortcut } from "./app-shortcuts";

const key = (init: Partial<KeyboardEvent> = {}) =>
  ({ key: "N", code: "KeyN", ctrlKey: true, metaKey: false, shiftKey: true, altKey: false, repeat: false, ...init }) as KeyboardEvent;

const pepper = { ...makeBot("pepper", "Pepper"), yourAccess: "edit" };
const basil = { ...makeBot("basil", "Basil"), yourAccess: "view" };
const room = (id: string, memberIds: string[], dm = false) => ({ ...makeRoom(id, id), threadId: `${id}-main`, memberIds, dm, messages: [] });
const inRoom: AppState = {
  ...initialState, activeView: "chat", selectedId: "launch",
  bots: [pepper, basil] as AppState["bots"],
  groups: [room("launch", ["pepper"]), room("review", ["pepper", "basil"]), room("dm-pepper", ["pepper"], true)] as AppState["groups"],
};

function press(state: AppState, event = key()) {
  const dispatch = vi.fn<(action: Action) => void>();
  const taken = handleAppShortcut(event, { state, dispatch, showThreads: false, sidebar: null });
  return { taken, actions: dispatch.mock.calls.map(([action]) => action) };
}

describe("Ctrl/⌘+Shift+N in the app shell", () => {
  it("starts a thread in the selected room while its chat is on screen", () => {
    expect(press(inRoom)).toEqual({ taken: true, actions: [{ type: "newGroupTask", groupId: "launch" }] });
    expect(press(inRoom, key({ ctrlKey: false, metaKey: true }))).toEqual({ taken: true, actions: [{ type: "newGroupTask", groupId: "launch" }] });
  });

  it.each([["Board", { type: "showBoard" }], ["Files", { type: "showFiles" }], ["Automations", { type: "showRoutines" }]] as const)(
    "starts no room thread on %s, where the room is still selected", (_view, show) => {
      const away = reducer(inRoom, show);
      expect(away.selectedId).toBe("launch");
      expect(away.activeView).not.toBe("chat");
      expect(press(away).actions).toEqual([]);
    },
  );

  it("starts one again once the room's chat is back on screen", () => {
    const back = reducer(reducer(inRoom, { type: "showBoard" }), { type: "showChat" });
    expect(press(back).actions).toEqual([{ type: "newGroupTask", groupId: "launch" }]);
  });

  it("starts nothing in a room with a view-only bot, in a direct message, or on a key repeat", () => {
    expect(press({ ...inRoom, selectedId: "review" })).toEqual({ taken: true, actions: [] });
    expect(press({ ...inRoom, selectedId: "dm-pepper" })).toEqual({ taken: true, actions: [] });
    expect(press(inRoom, key({ repeat: true }))).toEqual({ taken: true, actions: [] });
  });

  it("keeps a selected bot's shortcut on every view", () => {
    const onBot = { ...inRoom, selectedId: "pepper" };
    expect(press(onBot).actions).toEqual([{ type: "newTask", botId: "pepper" }]);
    expect(press(reducer(onBot, { type: "showBoard" })).actions).toEqual([{ type: "newTask", botId: "pepper" }]);
  });

  it("leaves a key without Ctrl or ⌘ to the page", () => {
    expect(press(inRoom, key({ ctrlKey: false }))).toEqual({ taken: false, actions: [] });
  });
});
