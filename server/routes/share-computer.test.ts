import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";

import type { RequestAuth } from "../request-auth.ts";
import { ShareAccountError, type ShareComputer, type ShareSnapshot } from "../share-computer-runtime.ts";
import { createShareComputerRoutes } from "./share-computer.ts";
import { PASS, type RouteContext } from "./table.ts";

const OFF: ShareSnapshot = { enabled: false, state: "off", address: null };

function fakeShare(over: Partial<ShareComputer> = {}): ShareComputer {
  return {
    snapshot: () => OFF,
    address: () => null,
    requestCode: vi.fn(async () => undefined),
    verifyCode: vi.fn(async () => ({ ...OFF, accountEmail: "o@example.test" })),
    start: vi.fn(async () => ({ ...OFF, enabled: true, state: "on" as const, address: "https://c-a.seira.run" })),
    stop: vi.fn(async () => OFF),
    resume: async () => undefined,
    shutdown: async () => undefined,
    ...over,
  };
}

async function call(path: string, method: string, opts: { auth?: Partial<RequestAuth>; proxied?: boolean; body?: unknown; desktop?: boolean; share?: ShareComputer } = {}) {
  const sent: { status?: number; body?: any } = {};
  const share = opts.share ?? fakeShare();
  const headers: Record<string, string> = opts.proxied ? { "x-forwarded-for": "203.0.113.9" } : {};
  const result = await createShareComputerRoutes({ desktop: opts.desktop ?? true, share: () => share })({
    req: { headers, socket: { remoteAddress: opts.proxied ? undefined : "127.0.0.1" } } as unknown as IncomingMessage,
    res: {} as ServerResponse,
    path, method,
    auth: { kind: "loopback", scopes: ["admin", "client"], ...opts.auth } as RequestAuth,
    readBody: (async () => opts.body ?? {}) as RouteContext["readBody"],
    json: ((_res: ServerResponse, status: number, body: unknown) => { sent.status = status; sent.body = body; return undefined; }) as RouteContext["json"],
  } as unknown as RouteContext);
  return { result, sent, share };
}

describe("share this computer: routes", () => {
  it("passes every other path and every non-desktop server", async () => {
    expect((await call("/api/config", "GET")).result).toBe(PASS);
    expect((await call("/api/share-computer", "GET", { desktop: false })).result).toBe(PASS);
  });

  it("AC-03 refuses a session, a companion device and a proxied request", async () => {
    for (const opts of [
      { auth: { kind: "session" as const } },
      { auth: { companionDevice: { id: "x" } as never } },
      { auth: { trust: "service" as const } },
      { proxied: true },
    ]) {
      const { sent, share } = await call("/api/share-computer/start", "POST", opts);
      expect(sent.status).toBe(403);
      expect(share.start).not.toHaveBeenCalled();
    }
  });

  it("answers status, start and stop to the owner's own page", async () => {
    expect((await call("/api/share-computer", "GET")).sent).toEqual({ status: 200, body: OFF });
    const started = await call("/api/share-computer/start", "POST");
    expect(started.sent.body.state).toBe("on");
    await call("/api/share-computer/stop", "POST");
    expect(started.share.start).toHaveBeenCalled();
  });

  it("rejects the wrong method", async () => {
    expect((await call("/api/share-computer/start", "GET")).sent.status).toBe(405);
    expect((await call("/api/share-computer", "POST")).sent.status).toBe(405);
  });

  it("checks the email and the code before the account service sees them", async () => {
    expect((await call("/api/share-computer/account/code", "POST", { body: { email: "nope" } })).sent.body.code).toBe("email");
    expect((await call("/api/share-computer/account/verify", "POST", { body: { email: "o@example.test", code: "12" } })).sent.body.code).toBe("codeFormat");
  });

  it("sends a code, verifies it and maps a failure to a plain code", async () => {
    const share = fakeShare();
    expect((await call("/api/share-computer/account/code", "POST", { body: { email: "O@Example.test" }, share })).sent.status).toBe(200);
    expect(share.requestCode).toHaveBeenCalledWith("o@example.test");
    expect((await call("/api/share-computer/account/verify", "POST", { body: { email: "o@example.test", code: "1234 5678" }, share })).sent.body.accountEmail).toBe("o@example.test");
    expect(share.verifyCode).toHaveBeenCalledWith("o@example.test", "12345678");
    const failing = fakeShare({ verifyCode: async () => { throw new ShareAccountError("codeWrong", "x"); } });
    const bad = await call("/api/share-computer/account/verify", "POST", { body: { email: "o@example.test", code: "12345678" }, share: failing });
    expect(bad.sent).toMatchObject({ status: 400, body: { code: "codeWrong" } });
  });
});
