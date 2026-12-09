import { describe, expect, it, vi } from "vitest";

import type { RequestAuth } from "../request-auth.ts";
import { createRhythmRoutes } from "./rhythm.ts";
import { PASS } from "./table.ts";

const OWNER: RequestAuth = { kind: "loopback", scopes: ["admin", "client"] };
const GUEST: RequestAuth = { kind: "loopback", scopes: ["client"], trust: "service" };
const VIEW = { daysCounted: 6, daysLeft: 0, heatmap: [], today: "-" };

function call(method: string, options: { auth?: RequestAuth; view?: unknown; morning?: unknown; path?: string; restored?: "restored" | "none" | "unsaved"; forgot?: boolean; undo?: boolean; body?: unknown; saved?: boolean } = {}) {
  const answers: Array<[number, unknown]> = [];
  const forget = vi.fn(() => options.forgot ?? true);
  const restore = vi.fn(() => options.restored ?? "none");
  const restorable = vi.fn(() => options.undo ?? true);
  const setLearning = vi.fn(() => options.saved ?? true);
  const path = options.path ?? "/api/rhythm";
  const view = "view" in options ? options.view : VIEW;
  const route = createRhythmRoutes({ isOwner: (who) => who.scopes.includes("admin"), rhythm: { view: () => view, forget, restore, restorable, setLearning } as never, morning: () => options.morning as never });
  const done = route({
    req: {} as never, res: {} as never, url: new URL(`http://x${path}`), path, method, auth: options.auth ?? OWNER,
    json: ((_res: unknown, status: number, value: unknown) => { answers.push([status, value]); }) as never, readBody: (async () => options.body) as never,
  });
  return { done, answers, forget, restore, setLearning };
}

describe("the rhythm routes", () => {
  it("answers GET with the view and the brief's next time", async () => {
    const one = call("GET", { morning: { at: 1, basis: "rhythm" } });
    await one.done;
    expect(one.answers).toEqual([[200, { ...VIEW, morning: { at: 1, basis: "rhythm" } }]]);
    const bare = call("GET");
    await bare.done;
    expect(bare.answers).toEqual([[200, VIEW]]);
  });
  it("forgets on DELETE", async () => {
    const one = call("DELETE");
    await one.done;
    expect(one.forget).toHaveBeenCalledOnce();
    expect(one.answers).toEqual([[200, { ok: true, undo: true }]]);
  });
  it("says there is no Undo when forgetting held nothing to put back", async () => {
    const one = call("DELETE", { undo: false });
    await one.done;
    expect(one.answers).toEqual([[200, { ok: true, undo: false }]]);
  });
  it("answers 500 when forgetting could not be saved", async () => {
    const one = call("DELETE", { forgot: false });
    await one.done;
    expect(one.forget).toHaveBeenCalledOnce();
    expect(one.answers).toEqual([[500, { ok: false }]]);
  });
  it("answers 404 where nothing is recorded and 403 to a guest, without forgetting", async () => {
    const none = call("DELETE", { view: null });
    await none.done;
    expect(none.answers[0]![0]).toBe(404);
    expect(none.forget).not.toHaveBeenCalled();
    const guest = call("DELETE", { auth: GUEST });
    await guest.done;
    expect(guest.answers[0]![0]).toBe(403);
    expect(guest.forget).not.toHaveBeenCalled();
  });
  it("restores on POST /api/rhythm/restore within the window and answers 409 later", async () => {
    const put = call("POST", { path: "/api/rhythm/restore", restored: "restored" });
    await put.done;
    expect(put.answers).toEqual([[200, { ok: true }]]);
    const late = call("POST", { path: "/api/rhythm/restore", restored: "none" });
    await late.done;
    expect(late.answers[0]![0]).toBe(409);
  });
  it("answers 500 on restore when what was put back could not be saved", async () => {
    const lost = call("POST", { path: "/api/rhythm/restore", restored: "unsaved" });
    await lost.done;
    expect(lost.answers).toEqual([[500, { ok: false }]]);
  });
  it("answers 404 and 403 on restore like the other routes, without restoring", async () => {
    const none = call("POST", { path: "/api/rhythm/restore", view: null });
    await none.done;
    expect(none.answers[0]![0]).toBe(404);
    const guest = call("POST", { path: "/api/rhythm/restore", auth: GUEST });
    await guest.done;
    expect(guest.answers[0]![0]).toBe(403);
    expect(none.restore).not.toHaveBeenCalled();
    expect(guest.restore).not.toHaveBeenCalled();
  });
  it("turns learning off and on with PUT", async () => {
    for (const learning of [false, true]) {
      const one = call("PUT", { body: { learning } });
      await one.done;
      expect(one.setLearning).toHaveBeenCalledWith(learning);
      expect(one.answers).toEqual([[200, { ok: true }]]);
    }
  });
  it("answers 500 on PUT when the change could not be saved", async () => {
    const one = call("PUT", { body: { learning: false }, saved: false });
    await one.done;
    expect(one.answers).toEqual([[500, { ok: false }]]);
  });
  it("answers 400 to a PUT body without a boolean learning, and changes nothing", async () => {
    for (const body of [undefined, null, [], "x", {}, { learning: "no" }, { learning: 1 }]) {
      const one = call("PUT", { body });
      await one.done;
      expect(one.answers[0]![0]).toBe(400);
      expect(one.setLearning).not.toHaveBeenCalled();
    }
  });
  it("answers 404 and 403 on PUT, without changing anything", async () => {
    const none = call("PUT", { view: null, body: { learning: false } });
    await none.done;
    expect(none.answers[0]![0]).toBe(404);
    const guest = call("PUT", { auth: GUEST, body: { learning: false } });
    await guest.done;
    expect(guest.answers[0]![0]).toBe(403);
    expect(none.setLearning).not.toHaveBeenCalled();
    expect(guest.setLearning).not.toHaveBeenCalled();
  });
  it("passes other methods on", async () => {
    await expect(call("POST").done).resolves.toBe(PASS);
    await expect(call("GET", { path: "/api/rhythm/restore" }).done).resolves.toBe(PASS);
  });
});
