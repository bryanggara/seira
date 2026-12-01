import { createReadStream } from "node:fs";
import { z } from "zod";

import { storedSkinSchema } from "../../shared/app-settings.ts";
import { THEME_IDEAS_PATH, themeIdeasRequestSchema, type ThemeIdeasFailure, type ThemeIdeasReply } from "../../shared/theme-ideas.ts";
import { THEME_ID, THEME_LIMITS, themeExportSchema, themeFileSchema, type ThemeHistoryItem } from "../../shared/theme.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { SideJobText } from "../side-jobs.ts";
import { PASS, type RouteHandler } from "../routes/table.ts";
import { createIdeaAllowance, makeThemeIdeas, type IdeaAllowance } from "./ideas.ts";
import { isRefusal, type ThemeStore } from "./store.ts";

const THEME_PATH = /^\/api\/themes\/([a-z0-9][a-z0-9-]{0,47})(\/duplicate|\/export)?$/;
const ASSET_PATH = /^\/api\/theme-assets\/([a-z0-9][a-z0-9-]{0,47})\/([a-z0-9][a-z0-9._-]{0,99})$/;
const IMPORT_LIMIT = Math.ceil(THEME_LIMITS.themeBytes * 1.4) + THEME_LIMITS.cssChars * 4 + 100_000;

const activeBody = z.object({ id: z.string().regex(THEME_ID).nullable(), skin: storedSkinSchema.optional(), theme: themeFileSchema.optional() }).strict();
const offeredBody = z.object({ id: z.string().regex(THEME_ID), theme: themeFileSchema, wear: z.boolean().optional(), skin: storedSkinSchema.optional() }).strict();
const saveBody = z.object({ theme: themeFileSchema }).strict();
const nameBody = z.object({ name: z.string().trim().min(1).max(60) }).strict();
const historyBody = z.union([z.object({ index: z.number().int().positive() }).strict(), z.object({ steps: z.number().int().positive() }).strict()]);

export interface ThemeRoutesDeps {
  store: ThemeStore;
  /** Whose themes a request reaches: the workspace's owner on their own server, each signed-in person on a Team Cloud; null for no one. */
  person(auth: RequestAuth): string | null;
  /** Tells that person's open windows to load their theme again, and to wear `skin` when given. */
  changed(person: string, skin?: string): void;
  /** The one-off writer of the bot that makes theme ideas for this request: `botId` when this person may use it, else their Seira.
   * Null: no bot can write. Absent: the route is off. */
  ideaWriter?(auth: RequestAuth, botId: string | undefined): SideJobText | null;
  /** How many theme idea requests each person may make. */
  ideaAllowance?: IdeaAllowance;
}

export function createThemeRoutes(deps: ThemeRoutesDeps): RouteHandler {
  const { store } = deps;
  const makingFor = new Set<string>();
  const allowance = deps.ideaAllowance ?? createIdeaAllowance();
  return async ({ req, res, path, method, auth, json, readBody }) => {
    const asset = method === "GET" || method === "HEAD" ? ASSET_PATH.exec(path) : null;
    if (!asset && path !== "/api/themes" && !path.startsWith("/api/themes/")) return PASS;
    const person = deps.person(auth);
    if (!person) return json(res, 403, { error: "Themes belong to a signed-in person." });

    if (asset) {
      const file = store.asset(person, asset[1]!, asset[2]!);
      if (!file) return json(res, 404, { error: "No such theme file." });
      const etag = `"${file.bytes.toString(36)}-${Math.floor(file.mtimeMs).toString(36)}"`;
      // Security: an SVG opened on its own would run as a page of this origin; sandboxed with nothing allowed, it cannot.
      const headers = {
        "Content-Type": file.type, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-cache", ETag: etag,
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; sandbox", "Cross-Origin-Resource-Policy": "same-origin",
      };
      if (req.headers["if-none-match"] === etag) {
        res.writeHead(304, headers);
        res.end();
        return;
      }
      res.writeHead(200, { ...headers, "Content-Length": String(file.bytes) });
      if (method === "HEAD") return void res.end();
      createReadStream(file.path).pipe(res);
      return;
    }

    if (path === "/api/themes" && method === "GET") return json(res, 200, store.list(person));
    if (path === "/api/themes/active") {
      if (method === "GET") {
        const id = store.active(person);
        return json(res, 200, { id, theme: id ? store.read(person, id) : null });
      }
      if (method !== "PUT") return json(res, 405, { error: "GET or PUT" });
      const parsed = activeBody.safeParse(await readBody(req));
      if (!parsed.success) return json(res, 400, { error: "id must be a saved theme's id or null" });
      if (parsed.data.theme && !parsed.data.id) return json(res, 400, { error: "id must be a saved theme's id or null" });
      const done = store.change(person, { ...(parsed.data.theme ? { saves: [{ id: parsed.data.id!, file: parsed.data.theme }] } : {}), wear: parsed.data.id, ...(parsed.data.skin ? { skin: parsed.data.skin } : {}) });
      if (isRefusal(done)) return json(res, 404, { error: done.refusal });
      deps.changed(person, done.skin);
      return json(res, 200, { ok: true });
    }
    if (path === THEME_IDEAS_PATH && method === "POST") {
      const parsed = themeIdeasRequestSchema.safeParse(await readBody(req));
      if (!parsed.success) return json(res, 400, { error: parsed.error.issues.map((issue) => issue.message).join("; ") });
      const { botId, ...request } = parsed.data;
      if (makingFor.has(person)) return json(res, 429, { error: "Themes are already being made. Wait for them to finish.", reason: "busy" } satisfies ThemeIdeasFailure);
      const wait = allowance.take(person);
      if (wait) return json(res, 429, { error: "You can make more themes later.", reason: "limit", retryAt: wait.retryAt } satisfies ThemeIdeasFailure);
      makingFor.add(person);
      const stop = new AbortController();
      const leave = () => { if (!res.writableEnded) stop.abort(); };
      if (typeof res.on === "function") res.on("close", leave);
      try {
        const outcome = await makeThemeIdeas(deps.ideaWriter ? deps.ideaWriter(auth, botId) : null, request, stop.signal);
        if (stop.signal.aborted) return;
        if ("recipes" in outcome) return json(res, 200, { recipes: outcome.recipes } satisfies ThemeIdeasReply);
        if ("noWriter" in outcome) return json(res, 409, { error: "No bot can make themes right now.", reason: "no-writer" } satisfies ThemeIdeasFailure);
        if ("limited" in outcome) return json(res, 409, { error: outcome.limited.message, reason: "limit", ...(outcome.limited.retryAt ? { retryAt: outcome.limited.retryAt } : {}) } satisfies ThemeIdeasFailure);
        return json(res, 502, { error: "No theme came out of that.", reason: "failed" } satisfies ThemeIdeasFailure);
      } finally {
        makingFor.delete(person);
        if (typeof res.off === "function") res.off("close", leave);
      }
    }
    if (path === "/api/themes/history") {
      const items = store.history(person);
      if (method === "GET") return json(res, 200, { items: items.map(({ index, at, kind, name, count }) => ({ index, at, kind, name, count })) satisfies ThemeHistoryItem[] });
      if (method !== "POST") return json(res, 405, { error: "GET or POST" });
      const parsed = historyBody.safeParse(await readBody(req));
      const ask = parsed.success ? parsed.data : undefined;
      const byIndex = ask !== undefined && "index" in ask ? ask.index : undefined;
      const target = !ask ? undefined : byIndex !== undefined ? items.find((item) => item.index === byIndex) : items[("steps" in ask ? ask.steps : 0) - 1];
      if (!target) return json(res, 400, { error: "index must be one of the changes listed." });
      const done = store.restore(person, byIndex === undefined ? target.seq - 1 : target.seq);
      if (isRefusal(done)) return json(res, 409, { error: done.refusal });
      deps.changed(person, done.skin);
      return json(res, 200, { ok: true });
    }
    if (path === "/api/themes/import" && method === "POST") {
      const parsed = themeExportSchema.safeParse(await readBody(req, IMPORT_LIMIT));
      if (!parsed.success) return json(res, 400, { error: "This is not a Seira theme file." });
      const imported = store.importTheme(person, parsed.data);
      return isRefusal(imported) ? json(res, 400, { error: imported.refusal }) : json(res, 200, imported);
    }

    if (path === "/api/themes/offered" && method === "POST") {
      const parsed = offeredBody.safeParse(await readBody(req, THEME_LIMITS.cssChars * 4 + 50_000));
      if (!parsed.success) return json(res, 400, { error: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ") });
      const { id: offeredId, theme, wear, skin } = parsed.data;
      const done = store.keepOffered(person, offeredId, theme, wear === true, skin);
      if (isRefusal(done)) return json(res, 409, { error: done.refusal });
      if (wear === true) deps.changed(person, done.skin);
      return json(res, 200, { ok: true, id: done.id });
    }

    const match = THEME_PATH.exec(path);
    if (!match) return json(res, 404, { error: "No such theme route." });
    const id = match[1]!;
    if (match[2] === "/export" && method === "GET") {
      const data = store.exportTheme(person, id);
      return data ? json(res, 200, data) : json(res, 404, { error: "No such theme." });
    }
    if (match[2] === "/duplicate" && method === "POST") {
      const parsed = nameBody.safeParse(await readBody(req));
      if (!parsed.success) return json(res, 400, { error: "name is required" });
      const copy = store.duplicate(person, id, parsed.data.name);
      return isRefusal(copy) ? json(res, 400, { error: copy.refusal }) : json(res, 200, copy);
    }
    if (match[2]) return json(res, 405, { error: "Method not allowed." });
    if (method === "GET") {
      const theme = store.read(person, id);
      return theme ? json(res, 200, { id, theme }) : json(res, 404, { error: "No such theme." });
    }
    if (method === "PUT") {
      const parsed = saveBody.safeParse(await readBody(req, THEME_LIMITS.cssChars * 4 + 50_000));
      if (!parsed.success) return json(res, 400, { error: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ") });
      const done = store.change(person, { saves: [{ id, file: parsed.data.theme }] });
      if (isRefusal(done)) return json(res, 400, { error: done.refusal });
      if (store.active(person) === id) deps.changed(person);
      return json(res, 200, { ok: true });
    }
    if (method === "PATCH") {
      const parsed = nameBody.safeParse(await readBody(req));
      const theme = store.read(person, id);
      if (!parsed.success || !theme) return json(res, parsed.success ? 404 : 400, { error: parsed.success ? "No such theme." : "name is required" });
      const refusal = store.save(person, id, { ...theme, name: parsed.data.name });
      if (refusal) return json(res, 400, { error: refusal.refusal });
      return json(res, 200, { ok: true });
    }
    if (method === "DELETE") {
      const wasActive = store.active(person) === id;
      store.remove(person, id);
      if (wasActive) deps.changed(person);
      return json(res, 200, { ok: true });
    }
    return json(res, 405, { error: "Method not allowed." });
  };
}
