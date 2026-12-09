// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import en from "@/locales/en.json";
import { TOOLS, toolForKey, WhiteboardToolbar } from "./WhiteboardToolbar";
import type { ToolId } from "./whiteboard-model";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function show(readOnly: boolean, tool: ToolId = "select") {
  const picked = vi.fn();
  await act(async () => root.render(createElement(WhiteboardToolbar, { tool, readOnly, onTool: picked })));
  return { picked, buttons: [...host.querySelectorAll<HTMLButtonElement>("[data-wb-tool]")] };
}

it("offers the ten tools, each with an accessible name and a one-key shortcut (AC-31)", async () => {
  const { buttons } = await show(false);
  expect(buttons.map((button) => button.dataset.wbTool)).toEqual(["select", "hand", "sticky", "shape", "arrow", "text", "pen", "frame", "image", "eraser"]);
  for (const button of buttons) {
    expect(button.getAttribute("aria-label")).toBeTruthy();
    expect(button.getAttribute("aria-keyshortcuts")).toMatch(/^[A-Z]$/);
  }
  expect(host.querySelector('[role="toolbar"]')?.getAttribute("aria-label")).toBe(en["whiteboard.tools"]);
  expect(TOOLS.map((tool) => tool.key).join("")).toBe("vhsratpfie");
  expect(new Set(TOOLS.map((tool) => tool.key)).size).toBe(TOOLS.length);
});

it("maps each shortcut key to its tool, in either case", () => {
  for (const tool of TOOLS) {
    expect(toolForKey(tool.key)).toBe(tool.id);
    expect(toolForKey(tool.key.toUpperCase())).toBe(tool.id);
  }
  expect(toolForKey("z")).toBeUndefined();
});

it("marks the chosen tool as pressed and reports a click", async () => {
  const { picked, buttons } = await show(false, "pen");
  expect(buttons.filter((button) => button.getAttribute("aria-pressed") === "true").map((button) => button.dataset.wbTool)).toEqual(["pen"]);
  await act(async () => buttons.find((button) => button.dataset.wbTool === "shape")!.click());
  expect(picked).toHaveBeenCalledWith("shape");
});

it("disables every editing tool with a one-line reason for a person who can only look (AC-08)", async () => {
  const { picked, buttons } = await show(true);
  const disabled = buttons.filter((button) => button.getAttribute("aria-disabled") === "true").map((button) => button.dataset.wbTool);
  expect(disabled).toEqual(["sticky", "shape", "arrow", "text", "pen", "frame", "image", "eraser"]);
  for (const button of buttons.filter((one) => one.getAttribute("aria-disabled") === "true")) {
    expect(button.title).toBe(en["whiteboard.tool.viewOnly"]);
    expect(host.querySelector(`#${CSS.escape(button.getAttribute("aria-describedby")!)}`)?.textContent).toBe(en["whiteboard.tool.viewOnly"]);
  }
  await act(async () => buttons.find((button) => button.dataset.wbTool === "sticky")!.click());
  expect(picked).not.toHaveBeenCalled();
  await act(async () => buttons.find((button) => button.dataset.wbTool === "hand")!.click());
  expect(picked).toHaveBeenCalledWith("hand");
});

it("lets a person who can edit pick the Image tool", async () => {
  const { picked, buttons } = await show(false);
  const image = buttons.find((button) => button.dataset.wbTool === "image")!;
  expect(image.getAttribute("aria-disabled")).toBeNull();
  await act(async () => image.click());
  expect(picked).toHaveBeenCalledWith("image");
});
