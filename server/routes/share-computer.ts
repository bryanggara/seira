import { normalizeAccountEmail } from "../../electron/control-plane-client.mjs";
import { isProxied, type RequestAuth } from "../request-auth.ts";
import { ShareAccountError, type ShareComputer } from "../share-computer-runtime.ts";
import { PASS, type RouteHandler } from "./table.ts";

export const SHARE_COMPUTER_PATH = "/api/share-computer";

/** Only the desktop's own page may answer to these routes: a loopback caller with the owner's trust. A session of any scope, a
 * phone, a request that came through a proxy and a request on the public address's listener all get a refusal. */
function ownerPage(auth: RequestAuth, proxied: boolean): boolean {
  return auth.kind === "loopback" && auth.trust !== "service" && auth.companionDevice === undefined && !proxied;
}

export function createShareComputerRoutes(deps: { desktop: boolean; share: () => ShareComputer }): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (!deps.desktop || (path !== SHARE_COMPUTER_PATH && !path.startsWith(`${SHARE_COMPUTER_PATH}/`))) return PASS;
    if (!ownerPage(auth, isProxied(req))) return json(res, 403, { error: "Only this computer's own app can change sharing." });
    const share = deps.share();
    const sub = path.slice(SHARE_COMPUTER_PATH.length);
    if (sub === "") {
      if (method !== "GET") return json(res, 405, { error: "Use GET." });
      return json(res, 200, share.snapshot());
    }
    if (method !== "POST") return json(res, 405, { error: "Use POST." });
    if (sub === "/start") return json(res, 200, await share.start());
    if (sub === "/stop") return json(res, 200, await share.stop());
    if (sub === "/account/code" || sub === "/account/verify") {
      const body = await readBody(req);
      const email = typeof body?.email === "string" ? normalizeAccountEmail(body.email) : "";
      if (!email) return json(res, 400, { error: "Enter a valid email address.", code: "email" });
      try {
        if (sub === "/account/code") {
          await share.requestCode(email);
          return json(res, 200, { ok: true });
        }
        const code = typeof body?.code === "string" ? body.code : "";
        if (!/^\d{8}$/.test(code.replace(/[\s-]/g, ""))) return json(res, 400, { error: "Enter the 8-digit code.", code: "codeFormat" });
        return json(res, 200, await share.verifyCode(email, code.replace(/[\s-]/g, "")));
      } catch (error) {
        if (error instanceof ShareAccountError) return json(res, error.code === "unavailable" ? 503 : 400, { error: error.message, code: error.code });
        throw error;
      }
    }
    return json(res, 404, { error: "Not found." });
  };
}
