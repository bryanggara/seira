// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fullFacts } from "@/testing/palette-fixtures";
import { clearPageRequests, usePageRequest, type PageRequestKind } from "./page-requests";
import { actionState, PALETTE_ACTIONS } from "./palette-actions";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = actionState({ facts: fullFacts(), advanced: true, view: "chat", bot: null, group: null, inviteUrl: "https://cloud.example/invite", mcpAllowed: true, sidebarToggles: true });
const heard = vi.fn();
const KINDS: PageRequestKind[] = ["new-group", "new-todo", "new-automation", "new-workflow", "add-mcp", "toggle-sidebar"];
const Screen = ({ kind }: { kind: PageRequestKind }) => { usePageRequest(kind, () => heard(kind)); return null; };
const Screens = () => createElement("div", null, KINDS.map((kind) => createElement(Screen, { key: kind, kind })));

let root: Root;
beforeEach(() => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  heard.mockClear();
  clearPageRequests();
});
afterEach(() => act(() => root.unmount()));

const CASES: Array<[string, Array<Record<string, unknown>>, PageRequestKind]> = [
  ["new-group", [], "new-group"],
  ["new-todo", [{ type: "showBoard" }], "new-todo"],
  ["new-automation", [{ type: "showRoutines", view: "list" }], "new-automation"],
  ["new-workflow", [{ type: "showRoutines", view: "workflows" }], "new-workflow"],
  ["add-mcp", [{ type: "togglePlugins", open: true, surface: "mcp" }], "add-mcp"],
  ["toggle-sidebar", [], "toggle-sidebar"],
];

describe("the actions that act on a screen", () => {
  it.each(CASES)("%s switches the page and asks the screen, before or after it is mounted", async (id, actions, kind) => {
    const run = PALETTE_ACTIONS.find((action) => action.id === id)!.run;
    const dispatch = vi.fn();
    run(dispatch, state);
    expect(dispatch.mock.calls.map((call) => call[0])).toEqual(actions);
    await act(async () => { root.render(createElement(Screens)); });
    expect(heard.mock.calls).toEqual([[kind]]);
    run(dispatch, state);
    expect(heard.mock.calls).toEqual([[kind], [kind]]);
  });
});
