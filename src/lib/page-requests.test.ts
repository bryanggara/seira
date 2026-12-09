// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPageRequests, PENDING_REQUEST_MS, requestPage, usePageReceiver, usePageRequest, type PageRequestKind } from "./page-requests";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
const handler = vi.fn();
const Screen = ({ kind, active = true }: { kind: PageRequestKind; active?: boolean }) => { usePageRequest(kind, handler, active); return null; };
const heard: boolean[] = [];
const Probe = () => { heard.push(usePageReceiver("toggle-sidebar")); return null; };
const mount = (kind: PageRequestKind = "new-todo") => act(async () => { root.render(createElement(Screen, { kind })); });

beforeEach(() => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  handler.mockClear();
  clearPageRequests();
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

describe("page requests", () => {
  it("reach a screen that is on the screen", async () => {
    await mount();
    await act(async () => { requestPage("new-todo"); requestPage("new-todo"); });
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("wait for a screen that is not mounted yet, and run once", async () => {
    requestPage("new-todo");
    await mount();
    expect(handler).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await mount();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("do not reach a screen of another kind", async () => {
    requestPage("add-mcp");
    await mount("new-todo");
    await act(async () => { requestPage("new-group"); });
    expect(handler).not.toHaveBeenCalled();
  });

  it("skip a screen that does not take them now, and wait for one that does", async () => {
    await act(async () => { root.render(createElement(Screen, { kind: "add-mcp", active: false })); });
    await act(async () => { requestPage("add-mcp"); });
    expect(handler).not.toHaveBeenCalled();
    await act(async () => { root.render(createElement(Screen, { kind: "add-mcp", active: true })); });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("tell whether a screen takes them now", async () => {
    heard.length = 0;
    const both = (active: boolean) => createElement("div", null, createElement(Screen, { kind: "toggle-sidebar", active }), createElement(Probe));
    await act(async () => { root.render(both(false)); });
    expect(heard.at(-1)).toBe(false);
    await act(async () => { root.render(both(true)); });
    expect(heard.at(-1)).toBe(true);
    await act(async () => { root.render(createElement(Probe)); });
    expect(heard.at(-1)).toBe(false);
  });

  it("are dropped when the screen comes too late", async () => {
    requestPage("new-todo", Date.now() - PENDING_REQUEST_MS - 1);
    await mount();
    expect(handler).not.toHaveBeenCalled();
  });
});
