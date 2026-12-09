// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HTML_PREVIEW_MAX_BYTES, HtmlFileButton } from "./HtmlFilePreview";

const message = { threadId: "t", messageId: "m" };
let host: HTMLDivElement, root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.replaceChildren(); vi.unstubAllGlobals(); });

/** Opens the preview of `report.html` the way a person does: with the eye button. */
async function open(answer: () => Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn(answer));
  await act(async () => root.render(createElement(HtmlFileButton, { path: "/workspace/report.html", name: "report.html", message })));
  await act(async () => { host.querySelector<HTMLButtonElement>("button")?.click(); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
}
const alertText = () => document.body.querySelector("[role=alert]")?.textContent ?? "";
const labels = () => [...document.body.querySelectorAll("button")].map(button => button.getAttribute("aria-label") ?? button.textContent ?? "");
const refusal = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("HTML file preview", () => {
  it("opens a 1 MB UTF-8 page with multibyte text and one very long line, sent in small chunks", async () => {
    // Like the page in the bug report: about 1 MB, a 178,000 character line, text outside ASCII. The chunk size of 7 bytes
    // cuts many 2-, 3- and 4-byte characters in half.
    const line = "Relatório de ações 数据报告 🚀 ".repeat(8_000);
    const bytes = new TextEncoder().encode(`<h1>Relatório</h1><p>${line}</p>\n`.repeat(4));
    expect(bytes.byteLength).toBeGreaterThan(900_000);
    expect(bytes.byteLength).toBeLessThan(HTML_PREVIEW_MAX_BYTES);
    let offset = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= bytes.byteLength) return controller.close();
        const size = offset % 3 === 0 ? 7 : 65_536;
        controller.enqueue(bytes.slice(offset, offset + size));
        offset += size;
      },
    });
    await open(async () => new Response(body, { headers: { "content-length": String(bytes.byteLength) } }));
    expect(alertText()).toBe("");
    const frame = document.body.querySelector("iframe");
    expect(frame?.getAttribute("srcdoc")).toContain("<h1>Relatório</h1>");
    expect(frame?.getAttribute("srcdoc")).toContain("数据报告 🚀");
    expect(frame?.getAttribute("srcdoc")?.length).toBeGreaterThan(400_000);
  });

  it("shows the reason the server gave, not a connection problem", async () => {
    await open(async () => refusal(500, { error: "The file could not be read." }));
    expect(alertText()).toBe("Could not open this page: The file could not be read.");
    expect(alertText()).not.toContain("Check your connection");
  });

  it("keeps Download and Retry on screen when the server refuses", async () => {
    await open(async () => refusal(404, { error: "That file is no longer in the bot's folder.", code: "not_found" }));
    expect(alertText()).toContain("no longer in the bot's folder");
    expect(labels()).toEqual(expect.arrayContaining(["Save a copy of report.html", "Retry"].map(text => expect.stringContaining(text))));
  });

  it("names the close button of the page preview for the preview", async () => {
    await open(async () => refusal(404, { error: "Gone.", code: "not_found" }));
    expect(labels()).toContain("Close preview");
    expect(labels()).not.toContain("Close table");
  });

  it("keeps the connection hint, and Download, when the request itself fails", async () => {
    await open(async () => { throw new TypeError("Failed to fetch"); });
    expect(alertText()).toContain("Check your connection");
    expect(labels().some(label => label.includes("Save a copy of report.html"))).toBe(true);
  });

  it("says when the page is not valid UTF-8", async () => {
    await open(async () => new Response(new Uint8Array([0x3c, 0x70, 0x3e, 0xe7, 0xe3, 0x6f, 0x3c, 0x2f, 0x70, 0x3e])));
    expect(alertText()).toContain("not valid UTF-8");
    expect(alertText()).not.toContain("Check your connection");
    expect(labels().some(label => label.includes("Save a copy of report.html"))).toBe(true);
  });

  it("keeps the size notice for a page over 2 MB only", async () => {
    await open(async () => new Response(new Uint8Array(HTML_PREVIEW_MAX_BYTES + 1)));
    expect(alertText()).toContain("too large");
    expect(alertText()).toContain("2 MB");
    expect(labels().some(label => label.includes("Save a copy of report.html"))).toBe(true);
  });
});
