// @vitest-environment happy-dom
import { act, createElement, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "@/lib/i18n";
import { tableFromText, useWhiteboardDrop } from "./use-whiteboard-drop";
import { WhiteboardDropNotices } from "./WhiteboardDropNotices";
import type { WhiteboardEditor } from "./use-whiteboard-undo";

const editor = { add: vi.fn((inputs: readonly unknown[]) => inputs.map((_, i) => `new${i}`)), patch: vi.fn(), remove: vi.fn(), undo: vi.fn(), typing: vi.fn() };
const select = vi.fn();
let readOnly = false;

function Harness() {
  const ref = useRef<HTMLDivElement>(null);
  const drop = useWhiteboardDrop({ boardId: "wb1", readOnly, viewport: ref, camera: () => ({ x: 100, y: 50, scale: 2 }), editor: editor as unknown as WhiteboardEditor, select });
  return createElement("div", { ref, "data-area": "", ...drop.handlers }, createElement("textarea", { "data-field": "" }), createElement(WhiteboardDropNotices, { notices: drop.notices, dismiss: drop.dismiss, inputRef: drop.inputRef, onPicked: drop.onPicked }));
}

let host: HTMLDivElement;
let root: Root;
const area = () => host.querySelector<HTMLElement>("[data-area]")!;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const png = (bytes: number, name = "map.png", type = "image/png") => new File([new Uint8Array(bytes)], name, { type });
async function drop(files: File[], at = { x: 300, y: 150 }) {
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { files, types: ["Files"] } });
  Object.defineProperty(event, "clientX", { value: at.x });
  Object.defineProperty(event, "clientY", { value: at.y });
  await act(async () => { area().dispatchEvent(event); });
  await settle();
}
async function paste(text: string, target: Element = area(), files: File[] = []) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { files, getData: () => text } });
  await act(async () => { target.dispatchEvent(event); });
  await settle();
  return event;
}
const notice = () => host.querySelector("[data-wb-drop-notice]")?.textContent ?? null;
const fetchMock = vi.fn();

beforeEach(() => {
  setLocale("en");
  readOnly = false;
  editor.add.mockClear(); select.mockClear(); fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ attachment: "pic-1.png" }), { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("image drop and paste (AC-41, AC-42)", () => {
  it("uploads a picture of 10 MB or less and puts it at the drop point", async () => {
    await act(async () => { root.render(createElement(Harness)); });
    await drop([png(1_000)]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(/^\/api\/whiteboards\/wb1\/images\?uploadId=[0-9a-f-]{36}$/);
    expect(init).toMatchObject({ method: "POST", headers: { "content-type": "image/png" } });
    expect(editor.add).toHaveBeenCalledTimes(1);
    const element = editor.add.mock.calls[0]![0][0] as { type: string; x: number; y: number; w: number; h: number; attachment: string; alt: string };
    expect(element).toMatchObject({ type: "image", attachment: "pic-1.png", alt: "map.png", w: 320, h: 240 });
    expect(element.x + element.w / 2).toBe((300 - 100) / 2);
    expect(element.y + element.h / 2).toBe((150 - 50) / 2);
    expect(select).toHaveBeenCalledWith(["new0"]);
    expect(notice()).toBeNull();
  });

  it("accepts a picture of exactly 10 MB", async () => {
    await act(async () => { root.render(createElement(Harness)); });
    await drop([png(10 * 1024 * 1024)]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(editor.add).toHaveBeenCalledTimes(1);
  });

  it("shows an inline error at the drop point and adds nothing for a picture over 10 MB", async () => {
    await act(async () => { root.render(createElement(Harness)); });
    await drop([png(10 * 1024 * 1024 + 1)]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(editor.add).not.toHaveBeenCalled();
    expect(notice()).toBe("This picture is over 10 MB. Use a smaller one.");
    expect(host.querySelector<HTMLElement>("[data-wb-drop-notice]")!.style.left).toBe("300px");
    expect(host.querySelector<HTMLElement>("[data-wb-drop-notice]")!.style.top).toBe("150px");
  });

  it("shows an inline error and adds nothing when the store is full", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: "x" }), { status: 507 }));
    await act(async () => { root.render(createElement(Harness)); });
    await drop([png(1_000)]);
    expect(editor.add).not.toHaveBeenCalled();
    expect(notice()).toBe("There is no room left for new pictures.");
  });

  it("shows an inline error and adds nothing when the server refuses the picture or cannot be reached", async () => {
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 413 }));
    await act(async () => { root.render(createElement(Harness)); });
    await drop([png(1_000)]);
    expect(notice()).toBe("This picture is over 10 MB. Use a smaller one.");
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    await drop([png(1_000)]);
    expect(host.querySelectorAll("[data-wb-drop-notice]")).toHaveLength(2);
    expect(editor.add).not.toHaveBeenCalled();
  });

  it("refuses a file that is not a picture and leaves the page as it is", async () => {
    await act(async () => { root.render(createElement(Harness)); });
    await drop([png(100, "notes.pdf", "application/pdf")]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(notice()).toBe("Only PNG, JPEG, GIF and WebP pictures can go here.");
  });

  it("puts a pasted picture in the middle of the view", async () => {
    await act(async () => { root.render(createElement(Harness)); });
    await paste("", area(), [png(500, "shot.png")]);
    expect(editor.add).toHaveBeenCalledTimes(1);
    expect((editor.add.mock.calls[0]![0][0] as { alt: string }).alt).toBe("shot.png");
  });

  it("does nothing for a person who can only look, and does not take a paste meant for a text field", async () => {
    readOnly = true;
    await act(async () => { root.render(createElement(Harness)); });
    await drop([png(1_000)]);
    await paste("", area(), [png(500)]);
    expect(editor.add).not.toHaveBeenCalled();
    readOnly = false;
    await act(async () => { root.render(createElement(Harness)); });
    const event = await paste("a\tb\nc\td", host.querySelector("[data-field]")!);
    expect(event.defaultPrevented).toBe(false);
    expect(editor.add).not.toHaveBeenCalled();
  });
});

describe("pasted spreadsheet cells (AC-43)", () => {
  it("reads rows and cells from tab-separated text", () => {
    expect(tableFromText("Plan\tPrice\nFree\t0\r\nTeam\t9\n")).toEqual([["Plan", "Price"], ["Free", "0"], ["Team", "9"]]);
    expect(tableFromText("just a sentence")).toBeNull();
    expect(tableFromText("one\ttwo")).toBeNull();
  });

  it("adds a table for pasted cells", async () => {
    await act(async () => { root.render(createElement(Harness)); });
    await paste("Plan\tPrice\nFree\t0");
    expect(editor.add).toHaveBeenCalledTimes(1);
    expect(editor.add.mock.calls[0]![0][0]).toMatchObject({ type: "table", w: 280, rows: [["Plan", "Price"], ["Free", "0"]] });
  });

  it("adds a table of 30 rows and 8 columns, and tells the person about one that is larger", async () => {
    await act(async () => { root.render(createElement(Harness)); });
    const rows = (count: number, columns: number) => Array.from({ length: count }, () => Array.from({ length: columns }, () => "x").join("\t")).join("\n");
    await paste(rows(30, 8));
    expect(editor.add).toHaveBeenCalledTimes(1);
    await paste(rows(31, 8));
    expect(notice()).toBe("A table can have up to 30 rows and 8 columns.");
    await paste(rows(5, 9));
    expect(editor.add).toHaveBeenCalledTimes(1);
  });
});
