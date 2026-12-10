import { describe, expect, it, vi } from "vitest";

const inbox = vi.hoisted(() => ({ openInbox: vi.fn() }));
vi.mock("@/state/inbox", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/state/inbox")>()), openInbox: inbox.openInbox }));

import { UI_PLACES } from "../../shared/ui-places";
import { fullContext, SETTINGS_INDEX } from "@/components/settings/settings-index";
import { fullFacts } from "@/testing/palette-fixtures";
import { buildPaletteSections } from "./palette-model";
import { rankPalette, TIER } from "./palette-rank";
import { activateGoTo, goToIdOfPlace, goToIdOfSetting, goToItems, ONLY_PREDICATES, type GoToEnv, type GoToItem, type PaletteFacts } from "./palette-places";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";

const goTo = (items: readonly GoToItem[], query: string) =>
  buildPaletteSections({ query, bots: [], groups: [], actions: [], boards: [], boardWords: [], goTo: items, messageHits: [], recent: [], onScreenThread: null }).find((section) => section.id === "goto")?.rows.map((row) => row.id) ?? [];

const BROWSER_ADMIN = fullContext({ desktop: false, here: false, home: false, cloud: true, plan: false, organization: true, installations: true, skills: true });

const variants: PaletteFacts[] = [fullFacts(), fullFacts({ settings: BROWSER_ADMIN })];
const placeName = (place: { label: string; labelKey?: string }) => (place.labelKey ? t(place.labelKey as LocaleKey) : place.label);

describe("the Go to rows", () => {
  it("has one predicate for each distinct only string of the UI map, and none left over", () => {
    const used = new Set<string>(UI_PLACES.flatMap((place) => ("only" in place ? [place.only] : [])));
    expect([...used].filter((only) => !ONLY_PREDICATES[only])).toEqual([]);
    expect(Object.keys(ONLY_PREDICATES).filter((only) => !used.has(only))).toEqual([]);
  });

  it("lists each page once", () => {
    const ids = goToItems(fullFacts()).map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const page of ["sidebar.inbox", "sidebar.board", "sidebar.automations", "sidebar.files", "sidebar.apps", "sidebar.published-apps", "page.team-map"]) {
      expect(ids.filter((id) => id === `place:${page}`)).toHaveLength(1);
    }
    expect(ids).not.toContain("place:board.page");
    expect(ids).not.toContain("place:automations.page");
    expect(ids).not.toContain("setting:apps");
  });

  it("puts the label of every UI place in the top 3 and each of its words in the top 5", () => {
    const items = goToItems(fullFacts());
    const shared = (word: string) => rankPalette(items, word).filter((match) => match.tier <= TIER.synonym).length;
    const misses: string[] = [];
    for (const place of UI_PLACES) {
      const id = goToIdOfPlace(place.id);
      const label = placeName(place);
      if (!goTo(items, label).slice(0, 3).includes(id)) misses.push(`label "${label}" -> ${id}`);
      for (const word of "words" in place ? place.words : []) {
        if (shared(word) > 5) continue;
        if (!goTo(items, word).includes(id)) misses.push(`word "${word}" -> ${id}`);
      }
    }
    expect(misses).toEqual([]);
  });

  it("puts the label of every Settings row in the top 3 and each synonym in the top 5", () => {
    const misses: string[] = [];
    const covered = new Set<string>();
    for (const facts of variants) {
      const items = goToItems(facts);
      const shared = (word: string) => rankPalette(items, word).filter((match) => match.tier <= TIER.synonym).length;
      for (const entry of SETTINGS_INDEX) {
        const id = goToIdOfSetting(entry.id);
        const item = items.find((one) => one.id === id);
        if (!item || covered.has(entry.id)) continue;
        covered.add(entry.id);
        const label = t(entry.labelKey, { app: "Seira", helper: "" });
        if (!goTo(items, item.name).slice(0, 3).includes(id)) misses.push(`label "${item.name}" -> ${id}`);
        for (const word of [...(entry.synonyms ?? []), ...(entry.topFor ?? [])]) {
          if (shared(word.toLowerCase()) > 5) continue;
          if (!goTo(items, word).includes(id)) misses.push(`word "${word}" of "${label}" -> ${id}`);
        }
      }
    }
    expect(misses).toEqual([]);
    expect(SETTINGS_INDEX.map((entry) => entry.id).filter((id) => !covered.has(id))).toEqual([]);
  });

  it("shows a Settings row as a path", () => {
    const item = goToItems(fullFacts()).find((one) => one.id === "setting:theme");
    expect(item?.path).toBe("Settings → Appearance → Theme");
  });

  it("leaves out a Settings row whose when() is false", () => {
    const here = goToItems(fullFacts()).map((item) => item.id);
    const away = goToItems(fullFacts({ settings: fullContext({ here: false }) })).map((item) => item.id);
    expect(here).toContain("setting:wifi");
    expect(away).not.toContain("setting:wifi");
    const noSkills = goToItems(fullFacts({ settings: fullContext({ skills: false }) })).map((item) => item.id);
    expect(noSkills).not.toContain("setting:skills");
  });

  it("leaves out a UI place whose predicate is false", () => {
    const off = goToItems(fullFacts({ sharedFiles: false, inbox: false, phone: true, workflows: false, chat: null })).map((item) => item.id);
    for (const id of ["sidebar.files", "files.add", "sidebar.inbox", "sidebar.search", "chat.screen", "automations.workflows", "composer.call", "chat.new-thread"]) {
      expect(off).not.toContain(goToIdOfPlace(id));
    }
    expect(off).toContain("place:sidebar.board");
  });

  it("leaves out the places inside a place whose predicate is false", () => {
    const inWorkflows = UI_PLACES.filter((place) => place.id.startsWith("workflow.")).map((place) => goToIdOfPlace(place.id));
    expect(inWorkflows.length).toBeGreaterThan(0);
    const off = goToItems(fullFacts({ workflows: false })).map((item) => item.id);
    for (const id of inWorkflows) expect(off).not.toContain(id);
    expect(off).toContain(goToIdOfPlace("automations.list"));
    const on = goToItems(fullFacts({ workflows: true })).map((item) => item.id);
    for (const id of inWorkflows) expect(on).toContain(id);
  });

  it("shows the team rows only to a team", () => {
    const solo = goToItems(fullFacts({ teamPeople: 1, teamInvite: false })).map((item) => item.id);
    expect(solo).not.toContain("place:sidebar.people");
    expect(solo).not.toContain("place:sidebar.people-invite");
    const noAdmin = goToItems(fullFacts({ teamInvite: false })).map((item) => item.id);
    expect(noAdmin).toContain("place:sidebar.people");
    expect(noAdmin).not.toContain("place:sidebar.people-invite");
  });

  it("shows the thread rows only where the screen does", () => {
    const sidebarThreads = goToItems(fullFacts({ threadsInSidebar: true })).map((item) => item.id);
    expect(sidebarThreads).not.toContain("place:chat.new-thread");
    const few = goToItems(fullFacts({ chat: { kind: "bot", threads: 1, teamSide: false } })).map((item) => item.id);
    expect(few).not.toContain("place:chat.all-threads");
    expect(goToItems(fullFacts()).map((item) => item.id)).toContain("place:chat.all-threads");
  });

  it("shows no goal row in a one-on-one chat with a person", () => {
    const dm = goToItems(fullFacts({ chat: { kind: "group", dm: true } })).map((item) => item.id);
    expect(dm).not.toContain("place:composer.goal");
  });
});

function env(over: Partial<GoToEnv> = {}): GoToEnv & { dispatch: ReturnType<typeof vi.fn>; setAdvanced: ReturnType<typeof vi.fn> } {
  return { dispatch: vi.fn(), advanced: true, settings: fullContext(), setAdvanced: vi.fn(), ...over } as never;
}

const item = (id: string, facts: PaletteFacts = fullFacts()) => {
  const found = goToItems(facts).find((one) => one.id === id);
  if (!found) throw new Error(`no row ${id}`);
  return found;
};

describe("opening a Go to row", () => {
  it.each([
    ["place:sidebar.board", { type: "showBoard" }],
    ["place:sidebar.automations", { type: "showRoutines", view: "list" }],
    ["place:sidebar.files", { type: "showFiles" }],
    ["place:sidebar.apps", { type: "togglePlugins", open: true }],
    ["place:sidebar.published-apps", { type: "showPublishedApps" }],
    ["place:page.team-map", { type: "showTeamMap" }],
  ])("%s runs its page action", (id, action) => {
    const e = env();
    expect(activateGoTo(item(id), e)).toBeNull();
    expect(e.dispatch).toHaveBeenCalledTimes(1);
    expect(e.dispatch).toHaveBeenCalledWith(action);
  });

  it("opens the inbox panel", () => {
    const e = env();
    expect(activateGoTo(item("place:sidebar.inbox"), e)).toBeNull();
    expect(inbox.openInbox).toHaveBeenCalledTimes(1);
    expect(e.dispatch).not.toHaveBeenCalled();
  });

  it("opens the page of another place and then puts the spotlight on it", () => {
    const e = env();
    expect(activateGoTo(item("place:board.new-todo"), e)).toBeNull();
    expect(e.dispatch.mock.calls.map((call) => call[0])).toEqual([{ type: "showBoard" }, { type: "lookForPlace", id: "board.new-todo" }]);
  });

  it("shows the steps of a place that Simple has no button for", () => {
    const simple = fullFacts({ settings: fullContext({ advanced: false }) });
    const e = env({ advanced: false });
    const shown = activateGoTo(item("place:chat.model", simple), e);
    expect(shown?.name).toBe("Model");
    expect(shown?.steps.join(" ")).toContain("Details");
    expect(e.dispatch).not.toHaveBeenCalled();
  });

  it("opens Settings on the page and block of a setting", () => {
    const e = env();
    expect(activateGoTo(item("setting:theme"), e)).toBeNull();
    expect(e.dispatch).toHaveBeenCalledWith({ type: "toggleAppSettings", open: true, section: "appearance", anchor: "look" });
    expect(e.setAdvanced).not.toHaveBeenCalled();
  });

  it("turns Advanced on for a setting that only Advanced shows", () => {
    const simple = fullFacts({ settings: fullContext({ advanced: false }) });
    const e = env({ advanced: false, settings: simple.settings });
    activateGoTo(item("setting:layout", simple), e);
    expect(e.setAdvanced).toHaveBeenCalledWith(true);
    expect(e.dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "toggleAppSettings", section: "appearance" }));
  });

  it.each([
    ["setting:wake-automations", { type: "showRoutines", view: "list" }],
    ["setting:shortcuts", { type: "toggleShortcuts", open: true }],
    ["setting:bot-settings", { type: "toggleSettings", open: true }],
  ])("%s opens what the Settings search opens", (id, action) => {
    const e = env();
    activateGoTo(item(id), e);
    expect(e.dispatch).toHaveBeenCalledWith(action);
  });
});
