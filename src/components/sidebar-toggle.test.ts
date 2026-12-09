// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const setSidebarDensity = vi.hoisted(() => vi.fn());
vi.mock("@/lib/sidebar-preferences", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/sidebar-preferences")>()), setSidebarDensity }));

import { clearPageRequests, requestPage, usePageReceiver } from "@/lib/page-requests";
import { useSidebarToggle } from "./sidebar-toggle";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let receiver = false;
const Side = ({ enabled }: { enabled: boolean }) => {
  useSidebarToggle("comfortable", enabled);
  receiver = usePageReceiver("toggle-sidebar");
  return null;
};
const show = (enabled: boolean) => act(async () => { root.render(createElement(Side, { enabled })); });
const ctrlBackslash = () => act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "\\", ctrlKey: true, cancelable: true })); });

beforeEach(() => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  setSidebarDensity.mockClear();
  clearPageRequests();
});
afterEach(() => act(() => root.unmount()));

describe("the sidebar toggle", () => {
  it("takes the palette request and Ctrl+\\ while the sidebar can collapse", async () => {
    await show(true);
    expect(receiver).toBe(true);
    await act(async () => { requestPage("toggle-sidebar"); });
    await ctrlBackslash();
    expect(setSidebarDensity.mock.calls).toEqual([["icons"], ["icons"]]);
  });

  it("takes neither in a narrow desktop window with the side panel open", async () => {
    await show(false);
    expect(receiver).toBe(false);
    await ctrlBackslash();
    expect(setSidebarDensity).not.toHaveBeenCalled();
  });
});
