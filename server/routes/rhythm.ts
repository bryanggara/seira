import type { RhythmView } from "../../shared/briefing.ts";
import type { OwnerRhythm } from "../host/owner-rhythm.ts";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface RhythmRouteDeps {
  isOwner(auth: RequestAuth): boolean;
  rhythm: Pick<OwnerRhythm, "view" | "forget" | "restore" | "restorable"> & {
    /** False when the change could not be saved. */
    setLearning(on: boolean): boolean;
  };
  /** The brief's next time and why. */
  morning(): RhythmView["morning"];
}

/** GET /api/rhythm: what Seira learned of when the owner is around. DELETE /api/rhythm: forget all of it at once and say in `undo` whether anything can be put back, or 500 when that could not be saved. PUT /api/rhythm with { learning: boolean }: turn learning off or on, 400 for any other body, or 500 when that could not be saved. POST /api/rhythm/restore: put back what
 * was forgotten in the last 30 seconds, else 409, or 500 when what was put back could not be saved. Only the owner; a place that records no rhythm (a Team Cloud, a hosted workspace) answers 404. */
export function createRhythmRoutes(deps: RhythmRouteDeps): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    const restoring = path === "/api/rhythm/restore" && method === "POST";
    if (!restoring && (path !== "/api/rhythm" || (method !== "GET" && method !== "DELETE" && method !== "PUT"))) return PASS;
    if (deps.rhythm.view() === null) return json(res, 404, { error: "Not found" });
    if (!deps.isOwner(auth)) return json(res, 403, { error: "Only the owner can see this" });
    if (method === "PUT") {
      const body: unknown = await readBody(req, 1024);
      const learning = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).learning : undefined;
      if (typeof learning !== "boolean") return json(res, 400, { error: "Send learning as true or false" });
      return deps.rhythm.setLearning(learning) ? json(res, 200, { ok: true }) : json(res, 500, { ok: false });
    }
    if (restoring) {
      const result = deps.rhythm.restore();
      if (result === "restored") return json(res, 200, { ok: true });
      return result === "none" ? json(res, 409, { error: "Nothing to restore" }) : json(res, 500, { ok: false });
    }
    if (method === "DELETE") {
      return deps.rhythm.forget() ? json(res, 200, { ok: true, undo: deps.rhythm.restorable() }) : json(res, 500, { ok: false });
    }
    const view = deps.rhythm.view()!, morning = deps.morning();
    return json(res, 200, { ...view, ...(morning ? { morning } : {}) });
  };
}
