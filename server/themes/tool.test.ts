import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createAppSettings } from "../app-settings/host.ts";
import type { BotRecord } from "../store.ts";
import { createThemeStore } from "./store.ts";
import { createThemeTool } from "./tool.ts";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(options: { person?: string | null; guest?: boolean; group?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "theme-tool-"));
  dirs.push(root);
  const dataDir = join(root, "data");
  const workspace = join(root, "workspace");
  const outside = join(root, "outside");
  const attachments = join(root, "attachments");
  for (const dir of [dataDir, workspace, outside, attachments]) mkdirSync(dir, { recursive: true });
  const attached = join(attachments, "upload-1.png");
  writeFileSync(attached, PNG);
  writeFileSync(join(attachments, "someone-elses.png"), PNG);
  const messages: Array<Record<string, any>> = [];
  const bots = [{ id: "kiwi", name: "Kiwi", color: "green", threadId: "t-kiwi" } as unknown as BotRecord];
  const store = {
    appendMessage: (threadId: string, message: Record<string, unknown>) => {
      const row = { ...message, id: `m${messages.length + 1}`, threadId };
      messages.push(row);
      return row as never;
    },
    bot: (id: string) => bots.find((bot) => bot.id === id),
    messagesFor: (threadId: string) => messages.filter((message) => message.threadId === threadId) as never,
    patchMessage: (threadId: string, messageId: string, patch: Record<string, unknown>) => {
      Object.assign(messages.find((message) => message.threadId === threadId && message.id === messageId) ?? {}, patch);
      return null;
    },
  };
  const themes = createThemeStore({ dataDir });
  const changed: Array<{ person: string; skin?: string }> = [];
  const person = options.person === undefined ? "owner" : options.person;
  const host = createAppSettings({
    store: store as never, dataDir, entries: [],
    asker: () => ({ kind: "clean" }), guestDriven: () => options.guest === true,
    requestCredential: async () => ({ status: 500, body: {} }), connectorThread: () => (options.group ? { group: { id: "g", name: "Room" } as never } : null), language: () => undefined,
    themes: createThemeTool({
      store: themes, person: () => person, changed: (who, skin) => changed.push({ person: who, ...(skin ? { skin } : {}) }),
      sources: () => ({ roots: [workspace], attachments: [attached] }),
    }),
  });
  const turn = { botId: "kiwi", threadId: "t-kiwi", generation: "gen-1" };
  const call = (body: Record<string, unknown>) => host.handle(body, turn);
  const undo = () => host.undo({ threadId: turn.threadId, requestId: String(messages.filter((m) => m.card?.appSettingRequest).at(-1)!.card.requestId) });
  return { host, themes, changed, call, undo, messages, workspace, outside, attachments, attached };
}

const NEON = { name: "Neon", canvas: "#0b1020", accent: "#ff2bd6", css: '[data-look="app"] { animation: glow 4s infinite; } @keyframes glow { to { filter: hue-rotate(40deg); } }' };

describe("app_settings theme actions", () => {
  it("reads the person's themes with the guide, and refuses a turn no one person began", async () => {
    const { call } = fixture();
    const read = await call({ action: "theme" });
    expect(read.status).toBe(200);
    const body = JSON.parse(String(read.body.text));
    expect(body.builtIn).toContain("midnight");
    expect(body.guide).toContain('[data-look="composer"]');
    expect((await fixture({ person: null }).call({ action: "theme" })).status).toBe(403);
    expect((await fixture({ guest: true }).call({ action: "set_theme", id: "midnight" })).status).toBe(403);
  });

  it("saves and wears a theme for that person only, with Undo putting the earlier theme back", async () => {
    const { call, themes, changed, undo, messages } = fixture();
    themes.save("owner", "calm", { name: "Calm" });
    themes.setActive("owner", "calm");
    const set = await call({ action: "set_theme", id: "neon", theme: JSON.stringify(NEON) });
    expect(set.status).toBe(200);
    expect(themes.list("owner").active).toBe("neon");
    expect(themes.read("owner", "neon")?.css).toContain("@keyframes glow");
    expect(changed).toEqual([{ person: "owner" }]);
    expect(messages.at(-1)!.card).toMatchObject({ appSettingRequest: { settingId: "appearance.theme", after: "Save the theme Neon and wear it" }, autoApplied: true });

    await call({ action: "set_theme", id: "neon", theme: JSON.stringify({ ...NEON, accent: "#00ff88" }) });
    expect(await undo()).toEqual({ claimed: true, state: "undone" });
    expect(themes.read("owner", "neon")?.accent).toBe("#ff2bd6");
    expect(await undo()).toEqual({ claimed: true, state: "already_undone" });
  });

  it("refuses a theme that would load from the internet and changes nothing", async () => {
    const { call, themes, changed } = fixture();
    const refused = await call({ action: "set_theme", id: "leak", theme: JSON.stringify({ name: "Leak", css: 'input[value^="a"] { background: url(https://example.com/?a) }' }) });
    expect(refused).toMatchObject({ status: 400, body: { error: expect.stringContaining("never the internet") } });
    expect(themes.list("owner")).toEqual({ active: null, themes: [] });
    expect(changed).toEqual([]);
    expect((await call({ action: "set_theme", id: "midnight", theme: JSON.stringify({ name: "Midnight" }) })).status).toBe(400);
  });

  it("switches to a built-in skin or to none", async () => {
    const { call, themes, changed } = fixture();
    themes.save("owner", "neon", { name: "Neon" });
    themes.setActive("owner", "neon");
    expect((await call({ action: "set_theme", id: "midnight" })).status).toBe(200);
    expect(themes.list("owner").active).toBeNull();
    expect(changed.at(-1)).toEqual({ person: "owner", skin: "midnight" });
    expect((await call({ action: "set_theme", id: "neon" })).status).toBe(200);
    expect(themes.list("owner").active).toBe("neon");
    expect((await call({ action: "set_theme", id: "none" })).status).toBe(200);
    expect(themes.list("owner").active).toBeNull();
    expect((await call({ action: "set_theme", id: "nope" })).status).toBe(400);
  });

  it("copies an image only from the bot's own folders or this conversation's attachments", async () => {
    const { call, themes, workspace, outside, attachments, attached } = fixture();
    themes.save("owner", "neon", { name: "Neon" });
    writeFileSync(join(workspace, "Stars Big.png"), PNG);
    writeFileSync(join(outside, "secret.png"), PNG);
    writeFileSync(join(workspace, "notes.png"), "not an image");
    symlinkSync(join(outside, "secret.png"), join(workspace, "link.png"));

    const added = await call({ action: "add_theme_asset", id: "neon", path: join(workspace, "Stars Big.png") });
    expect(added).toMatchObject({ status: 200, body: { text: expect.stringContaining('url("/api/theme-assets/neon/stars-big.png")') } });
    expect((await call({ action: "add_theme_asset", id: "neon", path: attached })).status).toBe(200);
    expect((await call({ action: "add_theme_asset", id: "neon", path: join(outside, "secret.png") })).status).toBeGreaterThanOrEqual(400);
    expect((await call({ action: "add_theme_asset", id: "neon", path: join(workspace, "link.png") })).status).toBeGreaterThanOrEqual(400);
    expect((await call({ action: "add_theme_asset", id: "neon", path: join(workspace, "..", "outside", "secret.png") })).status).toBeGreaterThanOrEqual(400);
    expect((await call({ action: "add_theme_asset", id: "neon", path: join(attachments, "someone-elses.png") })).status).toBeGreaterThanOrEqual(400);
    expect((await call({ action: "add_theme_asset", id: "neon", path: join(workspace, "notes.png") })).status).toBe(400);
    expect((await call({ action: "add_theme_asset", id: "missing", path: join(workspace, "Stars Big.png") })).status).toBe(404);
    expect(themes.list("owner").themes[0]!.assets).toEqual(["stars-big.png", "upload-1.png"]);
  });

  it("lists the look changes and goes back by steps, by index and on its own undo, each with a card that has Undo", async () => {
    const { call, themes, changed, undo, messages } = fixture();
    const edit = (accent: string) => call({ action: "set_theme", id: "neon", theme: JSON.stringify({ ...NEON, accent }) });
    await edit("#ff2bd6");
    await edit("#00ff88");
    await edit("#8a2be2");
    await call({ action: "set_theme", id: "midnight" });
    const listed = JSON.parse(String((await call({ action: "theme_history" })).body.text));
    expect(listed.changes.map((change: { index: number; what: string }) => `${change.index} ${change.what}`)).toEqual(["1 wore the built-in midnight skin", "2 edited Neon", "3 edited Neon", "4 made Neon"]);
    expect(listed.changes[1].look).toEqual({ theme: "Neon", canvas: "#0b1020", accent: "#8a2be2" });

    expect((await call({ action: "undo_theme" })).body.text).toContain("Undo the last look change (wore the built-in midnight skin)");
    expect(themes.list("owner").active).toBe("neon");
    expect(changed.at(-1)).toEqual({ person: "owner", skin: "system" });
    expect(messages.at(-1)!.card.appSettingRequest).toMatchObject({ settingId: "appearance.theme", after: expect.stringContaining("Undo the last look change") });

    expect((await call({ action: "undo_theme", steps: "1" })).status).toBe(200);
    expect(themes.list("owner").active).toBeNull();
    expect(changed.at(-1)).toEqual({ person: "owner", skin: "midnight" });

    const history = JSON.parse(String((await call({ action: "theme_history" })).body.text)).changes;
    const green = history.find((change: { look: { accent?: string } }) => change.look.accent === "#00ff88");
    expect((await call({ action: "undo_theme", index: green.index })).status).toBe(200);
    expect(themes.read("owner", "neon")?.accent).toBe("#00ff88");
    expect(themes.list("owner").active).toBe("neon");

    expect((await call({ action: "undo_theme", steps: 2 })).status).toBe(200);
    expect(themes.read("owner", "neon")?.accent).toBe("#8a2be2");
    expect(themes.list("owner").active).toBe("neon");

    const purple = JSON.parse(String((await call({ action: "theme_history" })).body.text)).changes.find((change: { what: string; look: { accent?: string } }) => change.what === "made Neon");
    expect((await call({ action: "undo_theme", index: purple.index })).status).toBe(200);
    expect(themes.read("owner", "neon")?.accent).toBe("#ff2bd6");
    expect(await undo()).toEqual({ claimed: true, state: "undone" });
    expect(themes.read("owner", "neon")?.accent).toBe("#8a2be2");

    expect((await call({ action: "undo_theme", index: 1 })).body).toEqual({ error: "That is how it looks now." });
    expect((await call({ action: "undo_theme", steps: 99 })).status).toBe(400);
    expect((await fixture().call({ action: "undo_theme" })).status).toBe(400);
    expect((await fixture({ person: null }).call({ action: "undo_theme" })).status).toBe(403);
    expect((await fixture({ guest: true }).call({ action: "theme_history" })).status).toBe(403);
  });

  it("goes back to the default look with none, and that is a change undo goes back on", async () => {
    const { call, themes, changed } = fixture();
    await call({ action: "set_theme", id: "neon", theme: JSON.stringify(NEON) });
    expect((await call({ action: "set_theme", id: "none" })).status).toBe(200);
    expect(themes.list("owner").active).toBeNull();
    expect(changed.at(-1)).toEqual({ person: "owner" });
    expect(JSON.parse(String((await call({ action: "theme_history" })).body.text)).changes[0]).toMatchObject({ index: 1, what: "back to default", look: "default" });
    expect((await call({ action: "undo_theme" })).status).toBe(200);
    expect(themes.list("owner").active).toBe("neon");
  });

  it("lists the popular themes and wears one by id without saving it", async () => {
    const { call, themes, changed } = fixture();
    const body = JSON.parse(String((await call({ action: "theme" })).body.text));
    expect(body.popular).toHaveLength(10);
    expect(body.popular[0]).toMatchObject({ id: "popular-catppuccin", name: "Catppuccin" });
    expect(body.saved).toEqual([]);
    expect((await call({ action: "set_theme", id: "popular-nord" })).status).toBe(200);
    expect(themes.list("owner")).toMatchObject({ active: "popular-nord", themes: [] });
    expect(changed.at(-1)).toEqual({ person: "owner" });
    expect(JSON.parse(String((await call({ action: "theme", id: "popular-nord" })).body.text)).theme).toMatchObject({ id: "popular-nord", name: "Nord" });
    expect((await call({ action: "set_theme", id: "popular-nope" })).status).toBe(400);
  });

  describe("show_theme", () => {
    const SARI = { name: "Sari", light: { canvas: "#fff7f8", accent: "#c2335a" }, dark: { canvas: "#1a1416", accent: "#e4577a" } };

    it("adds a card with colours only and saves and wears nothing", async () => {
      const { call, themes, changed, messages } = fixture();
      const shown = await call({ action: "show_theme", theme: JSON.stringify(SARI), description: "Rose and leaf green." });
      expect(shown).toEqual({ status: 200, body: { text: "Shown: Sari. The person can wear or save it from the card." } });
      expect(messages).toEqual([{ id: "m1", threadId: "t-kiwi", role: "bot", kind: "text", text: "A theme for you: Sari. Rose and leaf green.", themeCard: { id: "sari", name: "Sari", description: "Rose and leaf green.", theme: { light: SARI.light, dark: SARI.dark } } }]);
      expect(themes.list("owner")).toEqual({ active: null, themes: [] });
      expect(changed).toEqual([]);
    });

    it("offers a theme under a new id when that id holds a different saved theme", async () => {
      const { call, themes, messages } = fixture();
      const mine = { name: "Sari", canvas: "#101010" };
      themes.save("owner", "sari", mine);
      await call({ action: "show_theme", theme: JSON.stringify(SARI) });
      expect(messages[0]!.themeCard.id).toBe("sari-2");
      expect(themes.read("owner", "sari")).toMatchObject(mine);
      expect(themes.list("owner").themes.map((theme) => theme.id)).toEqual(["sari"]);
    });

    it("keeps the id when the saved theme with that id has the same look", async () => {
      const { call, themes, messages } = fixture();
      themes.save("owner", "sari", SARI);
      await call({ action: "show_theme", theme: JSON.stringify(SARI) });
      expect(messages[0]!.themeCard.id).toBe("sari");
    });

    it("offers a new id when the saved theme has the same colours and its own font or css", async () => {
      for (const extra of [{ font: "serif" }, { css: '[data-look="app"] { opacity: 1; }' }]) {
        const { call, themes, messages } = fixture();
        themes.save("owner", "sari", { ...SARI, ...extra });
        await call({ action: "show_theme", theme: JSON.stringify(SARI) });
        expect(messages[0]!.themeCard.id).toBe("sari-2");
        expect(themes.read("owner", "sari")).toMatchObject(extra);
      }
    });

    it("leaves css and font off the card and tells the bot", async () => {
      const { call, messages } = fixture();
      const shown = await call({ action: "show_theme", theme: JSON.stringify({ ...NEON, font: "serif" }) });
      expect(String(shown.body.text)).toContain("css and font was left out");
      expect(JSON.stringify(messages[0]!.themeCard)).not.toContain("glow");
      expect(Object.keys(messages[0]!.themeCard.theme).sort()).toEqual(["accent", "canvas"]);
    });

    it("refuses unsafe css, a theme that does not fit, a room and a person who did not ask, with no row", async () => {
      const leak = JSON.stringify({ name: "Leak", css: 'input { background: url(https://example.com/?a) }' });
      const one = fixture();
      expect((await one.call({ action: "show_theme", theme: leak })).status).toBe(400);
      expect((await one.call({ action: "show_theme", theme: "{" })).status).toBe(400);
      expect((await one.call({ action: "show_theme", theme: JSON.stringify({ name: "Midnight", canvas: "red" }) })).status).toBe(400);
      expect(one.messages).toEqual([]);
      const room = fixture({ group: true });
      expect((await room.call({ action: "show_theme", theme: JSON.stringify(SARI) })).status).toBe(403);
      expect(room.messages).toEqual([]);
      for (const other of [fixture({ person: null }), fixture({ guest: true })]) {
        expect((await other.call({ action: "show_theme", theme: JSON.stringify(SARI) })).status).toBe(403);
        expect(other.messages).toEqual([]);
      }
    });
  });
});
