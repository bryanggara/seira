// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "@/lib/i18n";
import type { RhythmView } from "../../../shared/briefing";

const api = vi.hoisted(() => vi.fn());
vi.mock("@/state/store", async (original) => ({ ...(await original<typeof import("@/state/store")>()), api }));
const { ApiError } = await import("@/state/store");
const { YourRhythmSection } = await import("./YourRhythmSection");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const heatmap = Array.from({ length: 7 }, (_, day) => Array.from({ length: 24 }, (_, hour) => (day >= 1 && day <= 5 && hour >= 8 && hour < 18 ? 0.8 : 0)));
const ready = (over: Partial<RhythmView> = {}): RhythmView => ({
  timeZone: "Asia/Jakarta", daysCounted: 9, daysLeft: 0,
  firstActive: { weekday: 430, weekend: 520, weekdayDays: 6, weekendDays: 3 },
  lastActive: { weekday: 1320, weekdayDays: 6, weekendDays: 1 },
  quickHours: [9, 10], busyHours: [14], meetingHours: [10, 11, 15],
  heatmap, today: `aaat--m${"-".repeat(89)}`, morning: { at: Date.UTC(2026, 11, 3, 0, 5), basis: "rhythm" },
  ...over,
});
const learning = (): RhythmView => ({ daysCounted: 2, daysLeft: 3, heatmap, today: "-".repeat(96), morning: { at: Date.UTC(2026, 11, 3, 1, 0), basis: "default" } });

let host: HTMLDivElement;
let root: Root;
let serving: RhythmView | Error;
let undoOffered = true;
const find = (selector: string) => host.querySelector<HTMLElement>(selector);
const click = (element: Element | null) => act(async () => { (element as HTMLElement).click(); });
const show = async () => { await act(async () => { root.render(createElement(YourRhythmSection)); }); };
const calls = (method: string) => api.mock.calls.filter(([, init]) => (init as { method?: string } | undefined)?.method === method);
const deletes = () => calls("DELETE");
const restores = () => calls("POST");

beforeEach(() => {
  setLocale("en");
  api.mockReset();
  serving = ready();
  undoOffered = true;
  api.mockImplementation(async (_path: string, init?: { method?: string; body?: string }) => {
    if (init?.method === "DELETE") { serving = { ...learning(), daysCounted: 0, daysLeft: 5 }; return { ok: true, undo: undoOffered }; }
    if (init?.method === "POST") { serving = ready(); return { ok: true }; }
    if (init?.method === "PUT") { serving = (JSON.parse(init.body as string) as { learning: boolean }).learning ? ready() : ready({ paused: true }); return { ok: true }; }
    if (serving instanceof Error) throw serving;
    return serving;
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("Your rhythm", () => {
  it("AC-31 shows first and last active, quick, busy and meeting hours, the brief time with its reason, the week and today", async () => {
    await show();
    expect(api).toHaveBeenCalledWith("/api/rhythm");
    const text = (id: string) => find(`[data-rhythm-row="${id}"]`)!.textContent!.replaceAll(" ", " ");
    expect(find("[data-settings-block='your-rhythm']")!.textContent).toContain(t("rhythm.page.title"));
    expect(text("first")).toContain(t("rhythm.page.firstActive"));
    expect(text("first")).toContain("7:10 AM weekdays, 8:40 AM weekends");
    expect(text("last")).toContain("10:00 PM weekdays");
    expect(text("quick")).toContain("9 AM to 11 AM");
    expect(text("busy")).toContain("2 PM to 3 PM");
    expect(text("meetings")).toContain("10 AM to 12 PM, 3 PM to 4 PM");
    expect(text("brief")).toContain("7:05 AM · from when you usually start");
    const days = host.querySelectorAll("[data-rhythm-heatmap] [role='img']");
    expect(days).toHaveLength(7);
    expect(days[1]!.getAttribute("aria-label")!.replaceAll(" ", " ")).toBe("Mon: most active around 8 AM");
    expect(days[0]!.getAttribute("aria-label")).toBe("Sun: no use yet");
    expect(host.querySelectorAll("[data-rhythm-heatmap] [data-heat='4']").length).toBe(5 * 10);
    expect(host.querySelectorAll("[data-rhythm-today] [data-slot]")).toHaveLength(96);
    expect(host.querySelectorAll("[data-rhythm-today] [data-slot='typing']")).toHaveLength(1);
    expect(host.querySelectorAll("[data-rhythm-today] [data-slot='meeting']")).toHaveLength(1);
    expect(find("[data-rhythm-today]")!.textContent).toContain(t("rhythm.page.legendMeeting"));
    expect(find("[data-rhythm-learning]")).toBeNull();
  });

  it("says why a value is what it is, one row at a time", async () => {
    await show();
    const row = find("[data-rhythm-row='first']")!;
    const why = row.querySelector<HTMLButtonElement>("button")!;
    expect(why.getAttribute("aria-expanded")).toBe("false");
    expect(row.querySelector("[data-rhythm-why]")).toBeNull();
    await click(why);
    expect(why.getAttribute("aria-expanded")).toBe("true");
    expect(why.getAttribute("aria-controls")).toBe(row.querySelector("[data-rhythm-why]")!.id);
    expect(row.querySelector("[data-rhythm-why]")!.textContent).toBe("Weekdays counted: 6. Weekend days counted: 3.");
    expect(find("[data-rhythm-row='busy'] [data-rhythm-why]")).toBeNull();
    await click(find("[data-rhythm-row='busy'] button"));
    expect(find("[data-rhythm-row='busy'] [data-rhythm-why]")!.textContent).toBe("Days counted: 9 of the last 14.");
  });

  it("says in one line what the data is and who sees it", async () => {
    await show();
    expect(find("[data-settings-block='your-rhythm']")!.textContent).toContain("Seira learns this from when you use it. It stays with your Seira, and bots see a one-line summary.");
  });

  it("says under that line that the AI service of a bot receives the summary, that turned-down suggestions stay down, and that Forget cannot take back what was sent", async () => {
    await show();
    const line = find("[data-rhythm-privacy-model]")!;
    expect(line.textContent).toBe("Bots get a one-line summary of these times with each message, so the AI service a bot uses receives it. Suggestions you turned down stay turned down after Forget. Forget erases what Seira keeps. It can't take back what bots and their AI service already received.");
    expect(find("[data-settings-block='your-rhythm']")!.querySelectorAll("input[type='checkbox'], [role='switch']")).toHaveLength(1);
  });

  it("AC-32 says how many more days it needs while it is not ready, with the default brief time", async () => {
    serving = learning();
    await show();
    expect(find("[data-rhythm-learning]")!.textContent).toBe("Learning your rhythm · 3 more days of use");
    expect(find("[data-rhythm-row='first']")).toBeNull();
    expect(find("[data-rhythm-row='brief']")!.textContent!.replaceAll(" ", " ")).toContain("until Seira learns your rhythm");
    serving = { ...learning(), daysLeft: 1 };
    await act(async () => root.unmount());
    root = createRoot(host);
    await show();
    expect(find("[data-rhythm-learning]")!.textContent).toBe("Learning your rhythm · 1 more day of use");
  });

  it.each([403, 404])("shows nothing when the place answers %i", async (status) => {
    serving = new ApiError("no", status);
    await show();
    expect(host.innerHTML).toBe("");
  });

  it("says it could not load on another failure, and tries again", async () => {
    serving = new ApiError("down", 500);
    await show();
    expect(find("[role='alert']")!.textContent).toContain(t("rhythm.page.loadFailed"));
    serving = ready();
    await click(find("[role='alert'] button"));
    expect(find("[data-rhythm-row='first']")).not.toBeNull();
  });

  it("AC-33 forgets at once, shows it learning again, and offers Undo", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await show();
    await click(find("[data-rhythm-forget-button]"));
    expect(deletes()).toHaveLength(1);
    expect(deletes()[0]![0]).toBe("/api/rhythm");
    expect(find("[data-rhythm-forget] [role='status']")!.textContent).toBe("Seira forgot your rhythm.");
    expect(find("[data-rhythm-learning]")).not.toBeNull();
    expect(find("[data-rhythm-undo]")).not.toBeNull();
    expect(find("[data-rhythm-forget-button]")).toBeNull();
  });

  it("AC-33 puts the rhythm back when Undo is pressed within 30 seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await show();
    await click(find("[data-rhythm-forget-button]"));
    await act(async () => { vi.advanceTimersByTime(29_000); });
    await click(find("[data-rhythm-undo]"));
    expect(restores()).toHaveLength(1);
    expect(restores()[0]![0]).toBe("/api/rhythm/restore");
    expect(find("[data-rhythm-row='first']")).not.toBeNull();
    expect(find("[data-rhythm-forget-button]")!.textContent).toBe("Forget my rhythm");
  });

  it("shows no Undo when the server says there is nothing to put back", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    undoOffered = false;
    await show();
    await click(find("[data-rhythm-forget-button]"));
    expect(find("[data-rhythm-forget] [role='status']")!.textContent).toBe("Seira forgot your rhythm.");
    expect(find("[data-rhythm-undo]")).toBeNull();
    expect(restores()).toHaveLength(0);
  });

  it("says so when Undo does not put the rhythm back", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await show();
    await click(find("[data-rhythm-forget-button]"));
    api.mockImplementation(async (_path: string, init?: { method?: string }) => { if (init?.method === "POST") throw new ApiError("no", 500); return serving; });
    await click(find("[data-rhythm-undo]"));
    expect(find("[data-rhythm-forget] [role='status']")!.textContent).toBe(t("rhythm.page.undoFailed"));
    expect(find("[data-rhythm-undo]")).toBeNull();
    expect(find("[data-rhythm-forget-button]")).not.toBeNull();
  });

  it("AC-33 takes Undo away after 30 seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await show();
    await click(find("[data-rhythm-forget-button]"));
    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(find("[data-rhythm-undo]")).toBeNull();
    expect(find("[data-rhythm-forget-button]")).not.toBeNull();
    expect(restores()).toHaveLength(0);
  });

  it("sends nothing more when the person leaves the page after forgetting", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await show();
    await click(find("[data-rhythm-forget-button]"));
    await act(async () => root.unmount());
    expect(deletes()).toHaveLength(1);
    expect(restores()).toHaveLength(0);
    root = createRoot(host);
  });

  it("says so when forgetting did not go through", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await show();
    api.mockImplementation(async (_path: string, init?: { method?: string }) => { if (init?.method === "DELETE") throw new ApiError("no", 500); return serving; });
    await click(find("[data-rhythm-forget-button]"));
    expect(find("[data-rhythm-forget] [role='status']")!.textContent).toBe(t("rhythm.page.forgetFailed"));
    expect(find("[data-rhythm-undo]")).toBeNull();
  });

  it("shows the Learn my rhythm switch on by default", async () => {
    await show();
    const learn = find("[data-rhythm-learn-switch]")!;
    expect(learn.getAttribute("role")).toBe("switch");
    expect(learn.getAttribute("aria-checked")).toBe("true");
    expect(learn.getAttribute("aria-label")).toBe(t("rhythm.page.learn"));
    expect(find("[data-rhythm-paused]")).toBeNull();
  });

  it("turns learning off with one request, then reads the view again", async () => {
    await show();
    await click(find("[data-rhythm-learn-switch]"));
    const puts = calls("PUT");
    expect(puts).toHaveLength(1);
    expect(puts[0]![0]).toBe("/api/rhythm");
    expect((puts[0]![1] as { body: string }).body).toBe('{"learning":false}');
    expect(find("[data-rhythm-learn-switch]")!.getAttribute("aria-checked")).toBe("false");
    expect(find("[data-rhythm-paused]")!.textContent).toBe(t("rhythm.page.paused"));
    await click(find("[data-rhythm-learn-switch]"));
    expect((calls("PUT")[1]![1] as { body: string }).body).toBe('{"learning":true}');
    expect(find("[data-rhythm-learn-switch]")!.getAttribute("aria-checked")).toBe("true");
    expect(find("[data-rhythm-paused]")).toBeNull();
  });

  it("hides the times, the week and today while paused, and keeps Forget", async () => {
    serving = ready({ paused: true });
    await show();
    expect(find("[data-rhythm-paused]")).not.toBeNull();
    expect(find("[data-rhythm-row]")).toBeNull();
    expect(find("[data-rhythm-heatmap]")).toBeNull();
    expect(find("[data-rhythm-today]")).toBeNull();
    expect(find("[data-rhythm-learning]")).toBeNull();
    expect(find("[data-rhythm-forget-button]")).not.toBeNull();
    expect(find("[data-rhythm-learn-switch]")!.getAttribute("aria-checked")).toBe("false");
  });

  it("shows an alert when the change fails, and the switch shows the server state", async () => {
    await show();
    api.mockImplementation(async (_path: string, init?: { method?: string }) => { if (init?.method === "PUT") throw new ApiError("no", 500); return serving; });
    await click(find("[data-rhythm-learn-switch]"));
    expect(find("[role='alert']")!.textContent).toBe(t("rhythm.page.learnFailed"));
    expect(find("[data-rhythm-learn-switch]")!.getAttribute("aria-checked")).toBe("true");
    expect(find("[data-rhythm-learn-switch]")!.hasAttribute("disabled")).toBe(false);
  });

  it("shows an unsaved line with a retry, not the paused line or the alert, then the paused line once saved", async () => {
    await show();
    api.mockImplementation(async (_path: string, init?: { method?: string; body?: string }) => {
      if (init?.method === "PUT") throw new ApiError("no", 500);
      return serving;
    });
    serving = ready({ paused: true, pausedUnsaved: true });
    await click(find("[data-rhythm-learn-switch]"));
    expect(find("[data-rhythm-paused-unsaved]")!.textContent).toContain(t("rhythm.page.pausedUnsaved"));
    expect(find("[data-rhythm-pause-retry]")!.textContent).toBe(t("common.tryAgain"));
    expect(find("[data-rhythm-paused]")).toBeNull();
    expect(find("[role='alert']")).toBeNull();
    expect(find("[data-rhythm-learn-switch]")!.getAttribute("aria-checked")).toBe("false");
    api.mockImplementation(async (_path: string, init?: { method?: string; body?: string }) => {
      if (init?.method === "PUT") { serving = ready({ paused: true }); return { ok: true }; }
      return serving;
    });
    await click(find("[data-rhythm-pause-retry]"));
    const puts = calls("PUT");
    expect((puts.at(-1)![1] as { body: string }).body).toBe('{"learning":false}');
    expect(find("[data-rhythm-paused-unsaved]")).toBeNull();
    expect(find("[data-rhythm-paused]")).not.toBeNull();
  });
});
