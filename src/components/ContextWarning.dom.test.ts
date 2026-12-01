// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadLocale, setLocale } from "@/lib/i18n";
import { ThreadContextWarningView } from "./ContextWarning";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  setLocale("en");
});

const show = (props: Partial<Parameters<typeof ThreadContextWarningView>[0]> = {}) => {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  const onCompact = vi.fn();
  act(() => root!.render(createElement(ThreadContextWarningView, {
    name: "Pepper", tokens: 162_000, window: 200_000, percent: 81, busy: false, pending: false, onCompact, ...props,
  })));
  return { host, onCompact };
};

describe("the context warning in a phone header", () => {
  it("shows only a gauge and the percent, so the header keeps its More button on screen", () => {
    const { host } = show({ compact: true });
    const toggle = host.querySelector<HTMLButtonElement>("[data-context-warning-toggle]")!;
    expect(toggle.textContent).toBe("81%");
    expect(toggle.getAttribute("aria-label")).toBe("Context 162k (81% of 200k)");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(host.textContent, "the long reading and Compact now wait behind the gauge").not.toContain("Compact now");
    expect(host.querySelector("[data-context-warning-compact]")!.className.split(" ")).toContain("shrink-0");
  });

  it("opens the reading and Compact now from the gauge, and closes on Escape", () => {
    const { host, onCompact } = show({ compact: true });
    const toggle = host.querySelector<HTMLButtonElement>("[data-context-warning-toggle]")!;
    act(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const details = host.querySelector<HTMLElement>("[data-context-warning-details]")!;
    expect(details.textContent).toContain("Context 162k (81% of 200k)");
    expect(details.className.split(" "), "the sheet stays inside a phone screen").toContain("max-w-[calc(100vw-2rem)]");
    const compactNow = [...details.querySelectorAll("button")].find((button) => button.textContent === "Compact now")!;
    act(() => compactNow.click());
    expect(onCompact).toHaveBeenCalledTimes(1);
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(host.querySelector("[data-context-warning-details]")).toBeNull();
  });

  it("writes the percent the way the person's language does", async () => {
    await loadLocale("tr");
    const { host } = show({ compact: true });
    expect(host.querySelector("[data-context-warning-toggle]")!.textContent).toBe("%81");
  });

  it("keeps the full reading and Compact now in one line on a wide screen", () => {
    const { host } = show();
    expect(host.querySelector("[data-context-warning-toggle]")).toBeNull();
    expect(host.textContent).toBe("Context 162k (81% of 200k)Compact now");
  });
});
