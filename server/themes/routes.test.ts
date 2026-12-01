import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { json, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import { callRoute } from "../routes/call-route.ts";
import type { SideJobText } from "../side-jobs.ts";
import { createIdeaAllowance, type IdeaAllowance } from "./ideas.ts";
import { createThemeRoutes } from "./routes.ts";
import { createThemeStore } from "./store.ts";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const ann: RequestAuth = { kind: "session", session: { id: "s-ann" } as never, via: "cookie", scopes: ["client"] };
const bob: RequestAuth = { kind: "session", session: { id: "s-bob" } as never, via: "cookie", scopes: ["client"] };
const guest: RequestAuth = { kind: "session", session: { id: "s-guest" } as never, via: "cookie", scopes: ["client"] };

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const done of cleanup.splice(0)) done();
});

function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "theme-routes-"));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const store = createThemeStore({ dataDir });
  const changed: Array<{ person: string; skin?: string }> = [];
  const people = new Map([["s-ann", "p_ann"], ["s-bob", "p_bob"]]);
  const routes = createThemeRoutes({
    store, changed: (person, skin) => changed.push({ person, ...(skin ? { skin } : {}) }),
    person: (auth) => (auth.kind === "session" ? people.get(auth.session.id) ?? null : "owner"),
  });
  return { store, routes, changed };
}

describe("theme routes", () => {
  it("answers each person with their own themes and tells only their windows", async () => {
    const { routes, changed } = fixture();
    expect(await callRoute(routes, { method: "PUT", path: "/api/themes/neon", body: { theme: { name: "Neon", canvas: "#0b1020" } }, auth: ann })).toMatchObject({ status: 200 });
    expect(await callRoute(routes, { method: "PUT", path: "/api/themes/active", body: { id: "neon" }, auth: ann })).toMatchObject({ status: 200 });
    expect(changed).toEqual([{ person: "p_ann" }]);
    expect(await callRoute(routes, { method: "GET", path: "/api/themes/active", auth: ann })).toMatchObject({ status: 200, body: { id: "neon", theme: { name: "Neon" } } });
    expect(await callRoute(routes, { method: "GET", path: "/api/themes", auth: bob })).toEqual({ status: 200, body: { active: null, themes: [] } });
    expect(await callRoute(routes, { method: "PUT", path: "/api/themes/active", body: { id: "neon" }, auth: bob })).toMatchObject({ status: 404 });
    expect(await callRoute(routes, { method: "GET", path: "/api/themes", auth: guest })).toMatchObject({ status: 403 });
  });

  it("lists a person's look changes and goes back to one, telling their windows", async () => {
    const { routes, store, changed } = fixture();
    await callRoute(routes, { method: "PUT", path: "/api/themes/neon", body: { theme: { name: "Neon", accent: "#ff2bd6" } }, auth: ann });
    await callRoute(routes, { method: "PUT", path: "/api/themes/active", body: { id: "neon" }, auth: ann });
    await callRoute(routes, { method: "PUT", path: "/api/themes/neon", body: { theme: { name: "Neon", accent: "#00ff88" } }, auth: ann });
    await callRoute(routes, { method: "PUT", path: "/api/themes/active", body: { id: null, skin: "system" }, auth: ann });
    const listed = await callRoute(routes, { method: "GET", path: "/api/themes/history", auth: ann });
    expect((listed.body as { items: Array<{ index: number; kind: string }> }).items.map((item) => `${item.index} ${item.kind}`)).toEqual(["1 default", "2 edited", "3 wore", "4 made"]);
    expect(await callRoute(routes, { method: "POST", path: "/api/themes/history", body: { index: 3 }, auth: ann })).toMatchObject({ status: 200 });
    expect(store.list("p_ann").active).toBe("neon");
    expect(store.read("p_ann", "neon")?.accent).toBe("#ff2bd6");
    expect(changed.at(-1)).toEqual({ person: "p_ann", skin: "system" });
    expect(await callRoute(routes, { method: "POST", path: "/api/themes/history", body: { index: 9 }, auth: ann })).toMatchObject({ status: 400 });
    expect(await callRoute(routes, { method: "GET", path: "/api/themes/history", auth: bob })).toEqual({ status: 200, body: { items: [] } });
  });

  it("refuses CSS that loads from elsewhere before saving it", async () => {
    const { routes, store } = fixture();
    const refused = await callRoute(routes, { method: "PUT", path: "/api/themes/leak", body: { theme: { name: "Leak", css: "@import url(https://example.com/x.css);" } }, auth: ann });
    expect(refused).toMatchObject({ status: 400, body: { error: expect.stringContaining("@import") } });
    expect(store.list("p_ann").themes).toEqual([]);
  });

  it("serves a theme's files to their person only, sandboxed and never sniffed", async () => {
    const { routes, store } = fixture();
    store.save("p_ann", "neon", { name: "Neon" });
    store.addAsset("p_ann", "neon", "stars.png", PNG);
    store.addAsset("p_ann", "neon", "mark.svg", SVG);
    const server: Server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const auth = req.headers["x-who"] === "bob" ? bob : ann;
      const out = await routes({ req, res, url, path: url.pathname, method: req.method ?? "GET", auth, json, readBody });
      if (typeof out === "symbol") json(res, 404, { error: "pass" });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanup.push(() => server.close());
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const png = await fetch(`${base}/api/theme-assets/neon/stars.png`);
    expect(png.status).toBe(200);
    expect(Buffer.from(await png.arrayBuffer()).equals(PNG)).toBe(true);
    expect(png.headers.get("content-type")).toBe("image/png");
    expect(png.headers.get("x-content-type-options")).toBe("nosniff");
    const svg = await fetch(`${base}/api/theme-assets/neon/mark.svg`);
    expect(svg.headers.get("content-type")).toBe("image/svg+xml");
    expect(svg.headers.get("content-security-policy")).toMatch(/sandbox/);
    expect(svg.headers.get("content-security-policy")).toMatch(/default-src 'none'/);
    const again = await fetch(`${base}/api/theme-assets/neon/stars.png`, { headers: { "if-none-match": png.headers.get("etag")! } });
    expect(again.status).toBe(304);
    expect((await fetch(`${base}/api/theme-assets/neon/stars.png`, { headers: { "x-who": "bob" } })).status).toBe(404);
    expect((await fetch(`${base}/api/theme-assets/neon/..%2Ftheme.json`)).status).toBe(404);
    expect((await fetch(`${base}/api/theme-assets/neon/theme.json`)).status).toBe(404);
  });

  it("exports a theme as one file and imports it as a new one", async () => {
    const { routes, store } = fixture();
    store.save("p_ann", "neon", { name: "Neon", css: '[data-look="app"] { background: url("/api/theme-assets/neon/stars.png") }' });
    store.addAsset("p_ann", "neon", "stars.png", PNG);
    const exported = await callRoute(routes, { method: "GET", path: "/api/themes/neon/export", auth: ann });
    expect(exported.body.seiraTheme).toBe(1);
    expect(await callRoute(routes, { method: "POST", path: "/api/themes/import", body: exported.body, auth: bob })).toEqual({ status: 200, body: { id: "neon" } });
    expect(store.asset("p_bob", "neon", "stars.png")?.bytes).toBe(PNG.byteLength);
    expect(await callRoute(routes, { method: "POST", path: "/api/themes/import", body: { seiraTheme: 1, theme: { name: "X", css: "a{background:url(https://example.com/a)}" } }, auth: bob })).toMatchObject({ status: 400 });
    expect(await callRoute(routes, { method: "POST", path: "/api/themes/import", body: { nope: true }, auth: bob })).toMatchObject({ status: 400 });
  });

  it("takes a theme file and a skin choice that name a retired skin as the default look", async () => {
    const { routes, store, changed } = fixture();
    expect(await callRoute(routes, { method: "POST", path: "/api/themes/import", body: { seiraTheme: 1, theme: { name: "Lamps", skin: "diwali" } }, auth: ann })).toEqual({ status: 200, body: { id: "lamps" } });
    expect(store.read("p_ann", "lamps")?.skin).toBe("system");
    expect(await callRoute(routes, { method: "PUT", path: "/api/themes/active", body: { id: null, skin: "diwali" }, auth: ann })).toMatchObject({ status: 200 });
    expect(changed.at(-1)).toEqual({ person: "p_ann", skin: "system" });
  });

  it("saves and wears a theme in one change, and one step back puts the earlier look back", async () => {
    const { routes, store, changed } = fixture();
    const sari = { name: "Sari", light: { canvas: "#fff7f8", accent: "#c2335a" }, dark: { canvas: "#1a1416", accent: "#e4577a" } };
    expect(await callRoute(routes, { method: "PUT", path: "/api/themes/active", body: { id: "sari", theme: sari }, auth: ann })).toMatchObject({ status: 200 });
    expect(store.list("p_ann")).toMatchObject({ active: "sari", themes: [{ id: "sari", name: "Sari" }] });
    const listed = await callRoute(routes, { method: "GET", path: "/api/themes/history", auth: ann });
    expect((listed.body as { items: Array<{ kind: string }> }).items.map((item) => item.kind)).toEqual(["made"]);
    expect(await callRoute(routes, { method: "PUT", path: "/api/themes/active", body: { id: null, theme: sari }, auth: ann })).toMatchObject({ status: 400 });
    expect(await callRoute(routes, { method: "POST", path: "/api/themes/history", body: { steps: 1 }, auth: ann })).toMatchObject({ status: 200 });
    expect(store.list("p_ann").active).toBeNull();
    expect(changed.at(-1)).toEqual({ person: "p_ann" });
    expect(await callRoute(routes, { method: "POST", path: "/api/themes/history", body: { steps: 9 }, auth: ann })).toMatchObject({ status: 400 });
    expect(await callRoute(routes, { method: "POST", path: "/api/themes/history", body: { steps: 1, index: 1 }, auth: ann })).toMatchObject({ status: 400 });
  });

  it("wears a popular theme through the active route, with the skin put back to system", async () => {
    const { routes, changed } = fixture();
    expect(await callRoute(routes, { method: "PUT", path: "/api/themes/active", body: { id: "popular-catppuccin", skin: "system" }, auth: ann })).toMatchObject({ status: 200 });
    expect(changed.at(-1)).toEqual({ person: "p_ann", skin: "system" });
    expect(await callRoute(routes, { method: "GET", path: "/api/themes/active", auth: ann })).toMatchObject({ status: 200, body: { id: "popular-catppuccin", theme: { name: "Catppuccin" } } });
    expect(await callRoute(routes, { method: "GET", path: "/api/themes", auth: ann })).toEqual({ status: 200, body: { active: "popular-catppuccin", themes: [] } });
    expect(await callRoute(routes, { method: "PUT", path: "/api/themes/active", body: { id: "popular-nope" }, auth: ann })).toMatchObject({ status: 404 });
  });
});

describe("offered theme route", () => {
  const SARI = { name: "Sari", light: { canvas: "#fff7f8", accent: "#c2335a" }, dark: { canvas: "#1a1416", accent: "#e4577a" } };
  const offer = (routes: ReturnType<typeof fixture>["routes"], body: unknown) => callRoute(routes, { method: "POST", path: "/api/themes/offered", body, auth: ann });

  it("saves under the asked id and wears it as one look change, telling the person's windows", async () => {
    const { routes, store, changed } = fixture();
    const before = store.history("p_ann").length;
    expect(await offer(routes, { id: "sari", theme: SARI, wear: true })).toEqual({ status: 200, body: { ok: true, id: "sari" } });
    expect(store.read("p_ann", "sari")).toEqual(SARI);
    expect(store.list("p_ann").active).toBe("sari");
    expect(store.history("p_ann")).toHaveLength(before + 1);
    expect(changed).toEqual([{ person: "p_ann" }]);
  });

  it("saves without wearing when wear is absent", async () => {
    const { routes, store, changed } = fixture();
    expect(await offer(routes, { id: "sari", theme: SARI })).toEqual({ status: 200, body: { ok: true, id: "sari" } });
    expect(store.list("p_ann")).toMatchObject({ active: null, themes: [{ id: "sari" }] });
    expect(changed).toEqual([]);
  });

  it("keeps a saved theme that changed after the card was shown, on Wear it", async () => {
    const { routes, store } = fixture();
    const mine = { name: "Sari", canvas: "#101010" };
    await callRoute(routes, { method: "PUT", path: "/api/themes/sari", body: { theme: mine }, auth: ann });
    expect(await offer(routes, { id: "sari", theme: SARI, wear: true })).toEqual({ status: 200, body: { ok: true, id: "sari-2" } });
    expect(store.read("p_ann", "sari")).toEqual(mine);
    expect(store.read("p_ann", "sari-2")).toEqual(SARI);
    expect(store.list("p_ann").active).toBe("sari-2");
  });

  it("keeps a saved theme that changed after the card was shown, on Save", async () => {
    const { routes, store, changed } = fixture();
    const mine = { name: "Sari", canvas: "#101010" };
    await callRoute(routes, { method: "PUT", path: "/api/themes/sari", body: { theme: mine }, auth: ann });
    expect(await offer(routes, { id: "sari", theme: SARI })).toEqual({ status: 200, body: { ok: true, id: "sari-2" } });
    expect(store.read("p_ann", "sari")).toEqual(mine);
    expect(store.read("p_ann", "sari-2")).toEqual(SARI);
    expect(store.list("p_ann").active).toBeNull();
    expect(changed).toEqual([]);
  });

  it("keeps a saved theme with the same colours and its own font or css, on Wear it", async () => {
    for (const extra of [{ font: "serif" }, { css: '[data-look="app"] { opacity: 1; }' }]) {
      const { routes, store } = fixture();
      await callRoute(routes, { method: "PUT", path: "/api/themes/sari", body: { theme: { ...SARI, ...extra } }, auth: ann });
      expect(await offer(routes, { id: "sari", theme: SARI, wear: true })).toEqual({ status: 200, body: { ok: true, id: "sari-2" } });
      expect(store.read("p_ann", "sari")).toMatchObject(extra);
      expect(store.read("p_ann", "sari-2")).toEqual(SARI);
      expect(store.list("p_ann").active).toBe("sari-2");
    }
  });

  it("keeps a saved theme with the same colours and its own font or css", async () => {
    for (const extra of [{ font: "serif" }, { css: '[data-look="app"] { opacity: 1; }' }]) {
      const { routes, store } = fixture();
      await callRoute(routes, { method: "PUT", path: "/api/themes/sari", body: { theme: { ...SARI, ...extra } }, auth: ann });
      expect(await offer(routes, { id: "sari", theme: SARI })).toEqual({ status: 200, body: { ok: true, id: "sari-2" } });
      expect(store.read("p_ann", "sari")).toMatchObject(extra);
      expect(store.read("p_ann", "sari-2")).toEqual(SARI);
    }
  });

  it("reuses a saved theme that is exactly the card", async () => {
    const { routes, store } = fixture();
    await callRoute(routes, { method: "PUT", path: "/api/themes/sari", body: { theme: SARI }, auth: ann });
    expect(await offer(routes, { id: "sari", theme: SARI, wear: true })).toEqual({ status: 200, body: { ok: true, id: "sari" } });
    expect(store.list("p_ann").themes.map((theme) => theme.id)).toEqual(["sari"]);
    expect(store.list("p_ann").active).toBe("sari");
  });

  it("refuses a body that does not fit", async () => {
    const { routes } = fixture();
    expect(await offer(routes, { id: "sari" })).toMatchObject({ status: 400 });
    expect(await offer(routes, { id: "sari", theme: SARI, extra: 1 })).toMatchObject({ status: 400 });
  });
});

describe("theme ideas route", () => {
  const recipes = ["Latte", "Mocha", "Espresso"].map((name, index) => ({ name, description: `${name} is calm`, light: { canvas: `#f${index}f${index}f${index}`, accent: "#b5532a" }, dark: { canvas: `#0${index}0${index}0${index}`, accent: "#e0a070" } }));

  function ideasFixture(writer: SideJobText | null | "off", ideaAllowance?: IdeaAllowance) {
    const dataDir = mkdtempSync(join(tmpdir(), "theme-ideas-"));
    cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
    const store = createThemeStore({ dataDir });
    const asked: Array<{ auth: RequestAuth; botId: string | undefined }> = [];
    const changed: string[] = [];
    const routes = createThemeRoutes({
      store, changed: (person) => changed.push(person), person: (auth) => (auth.kind === "session" ? ({ "s-ann": "p_ann", "s-bob": "p_bob" } as Record<string, string>)[auth.session.id] ?? null : "owner"),
      ...(writer === "off" ? {} : { ideaWriter: (auth: RequestAuth, botId: string | undefined) => { asked.push({ auth, botId }); return writer; } }),
      ...(ideaAllowance ? { ideaAllowance } : {}),
    });
    return { store, routes, asked, changed };
  }
  const good: SideJobText = { via: "engine", generateText: async () => `Here:\n${JSON.stringify(recipes)}` };

  it("answers with recipes and changes nothing", async () => {
    const { routes, store, asked, changed } = ideasFixture(good);
    const reply = await callRoute(routes, { method: "POST", path: "/api/themes/ideas", body: { botId: "bot-1", words: "coffee shop" }, auth: ann });
    expect(reply).toEqual({ status: 200, body: { recipes } });
    expect(asked).toEqual([{ auth: ann, botId: "bot-1" }]);
    expect(store.list("p_ann")).toEqual({ active: null, themes: [] });
    expect(changed).toEqual([]);
  });

  it("answers a plain failure when no recipe is usable, the call fails, and a distinct refusal when no bot can write", async () => {
    const nothing: SideJobText = { via: "engine", generateText: async () => "no" };
    const broken: SideJobText = { via: "engine", generateText: async () => { throw new Error("boom"); } };
    for (const writer of [nothing, broken]) {
      const { routes } = ideasFixture(writer);
      expect(await callRoute(routes, { method: "POST", path: "/api/themes/ideas", body: { words: "x" }, auth: ann })).toEqual({ status: 502, body: { error: expect.any(String), reason: "failed" } });
    }
    for (const writer of [null, "off"] as const) {
      const { routes } = ideasFixture(writer);
      expect(await callRoute(routes, { method: "POST", path: "/api/themes/ideas", body: { words: "x" }, auth: ann })).toEqual({ status: 409, body: { error: expect.any(String), reason: "no-writer" } });
    }
  });

  it("makes one set of themes at a time for each person", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const slow: SideJobText = { via: "engine", generateText: async () => { await held; return JSON.stringify(recipes); } };
    const { routes } = ideasFixture(slow);
    const first = callRoute(routes, { method: "POST", path: "/api/themes/ideas", body: { words: "x" }, auth: ann });
    expect(await callRoute(routes, { method: "POST", path: "/api/themes/ideas", body: { words: "y" }, auth: ann })).toEqual({ status: 429, body: { error: expect.any(String), reason: "busy" } });
    release();
    expect(await first).toMatchObject({ status: 200 });
    expect(await callRoute(routes, { method: "POST", path: "/api/themes/ideas", body: { words: "z" }, auth: ann })).toMatchObject({ status: 200 });
  });

  it("counts each person's accepted requests, failed ones too, and says when they can make more", async () => {
    const broken: SideJobText = { via: "engine", generateText: async () => { throw new Error("boom"); } };
    const { routes, asked } = ideasFixture(broken, createIdeaAllowance(() => 1_000, { burst: 2, burstMs: 60_000, day: 5, dayMs: 86_400_000 }));
    const ask = (auth: RequestAuth) => callRoute(routes, { method: "POST", path: "/api/themes/ideas", body: { words: "x" }, auth });
    expect((await ask(ann)).status).toBe(502);
    expect((await ask(ann)).status).toBe(502);
    expect(await ask(ann)).toEqual({ status: 429, body: { error: expect.any(String), reason: "limit", retryAt: 61_000 } });
    expect(asked).toHaveLength(2);
    expect((await ask(bob)).status).toBe(502);
  });

  it("keeps the default allowance between a few requests and a day of them", async () => {
    const { routes } = ideasFixture(good);
    const answers = [];
    for (let index = 0; index < 9; index++) answers.push((await callRoute(routes, { method: "POST", path: "/api/themes/ideas", body: { words: "x" }, auth: ann })).status);
    expect(answers).toEqual([200, 200, 200, 200, 200, 200, 200, 200, 429]);
  });

  it("answers a spending limit that stops the bot with its words and the time it resets", async () => {
    const capped: SideJobText = { via: "engine", generateText: async () => { throw Object.assign(new Error("The bot's daily cap is reached."), { code: "spend_cap", resetsAt: 86_400_000 }); } };
    const { routes } = ideasFixture(capped);
    expect(await callRoute(routes, { method: "POST", path: "/api/themes/ideas", body: { words: "x" }, auth: ann })).toEqual({ status: 409, body: { error: "The bot's daily cap is reached.", reason: "limit", retryAt: 86_400_000 } });
  });

  it("asks for what look to make, refuses other fields, and keeps to the person rules of the other theme routes", async () => {
    const { routes, asked } = ideasFixture(good);
    for (const body of [{}, { botId: "b" }, { refine: "Darker" }, { words: "x", css: "a{}" }, { words: "x", pictureColours: ["nope"] }]) {
      expect(await callRoute(routes, { method: "POST", path: "/api/themes/ideas", body, auth: ann }), JSON.stringify(body)).toMatchObject({ status: 400 });
    }
    expect(await callRoute(routes, { method: "POST", path: "/api/themes/ideas", body: { words: "x" }, auth: guest })).toMatchObject({ status: 403 });
    expect(asked).toEqual([]);
  });

  it("keeps the base theme's idea when it refines", async () => {
    const prompts: string[] = [];
    const { routes } = ideasFixture({ via: "engine", generateText: async (prompt) => { prompts.push(prompt); return JSON.stringify(recipes); } });
    const reply = await callRoute(routes, { method: "POST", path: "/api/themes/ideas", body: { base: recipes[0], refine: "Warmer" }, auth: ann });
    expect(reply.status).toBe(200);
    expect(prompts[0]).toContain(JSON.stringify(recipes[0]));
    expect(prompts[0]).toContain("Warmer");
  });
});
