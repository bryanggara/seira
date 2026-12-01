import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import test from "node:test";
import vm from "node:vm";

import { createCloudAccountClient } from "./cloud-account.mjs";
import { cleanEmails, createCloudTeam } from "./cloud-team.mjs";

const accessToken = `omc_${"T".repeat(43)}`;
const NOW = 1_800_000_000_000;
const paid = { plan: "pro", tier: "pro", status: "active", expiresAt: NOW + 30 * 86400_000, version: 1 };
const seats = { included: 5, used: 3, pending: 1, max: 20 };
const nextSeat = { monthly: 50_000, prorated: 24_000, periodEnd: NOW + 15 * 86400_000 };
const people = (teamId = "team-acme") => ({ cloudContractVersion: 1, teamId, planStatus: "active", payer: true, price: { currency: "IDR", interval: "month", amount: 250_000, extraSeatAmount: 50_000 },
  seats, nextSeat, invites: [{ id: "inv-1", email: "new@acme.test", role: "member", invitedBy: "boss@acme.test", invitedAt: NOW - 1000, expiresAt: NOW + 86400_000 }],
  members: [{ accountId: "acct-1", email: "person@example.test", role: "owner", joinedAt: NOW - 5000 }] });

async function admin(t, teams = [{ id: "team-acme", name: "Acme", role: "admin", machine: null }, { id: "team-quiet", name: "Quiet", role: "member", machine: null }, { id: "team-old", name: "Old" }]) {
  const f = { requests: [], answer: null };
  const server = createServer(async (req, res) => {
    let body = ""; for await (const chunk of req) body += chunk;
    const parsed = body ? JSON.parse(body) : undefined;
    const send = ([status, data]) => { res.writeHead(status, { "content-type": "application/json" }); res.end(typeof data === "string" ? data : JSON.stringify(data)); };
    if (req.headers.authorization !== `Bearer ${accessToken}`) return send([401, { error: "invalid_token" }]);
    if (req.url === "/api/cloud/desktop/session") return send([200, { cloudContractVersion: 1, expiresAt: NOW + 86400_000, device: { id: "device-1" }, account: { id: "acct-1", email: "person@example.test" }, entitlement: paid, teams }]);
    f.requests.push({ route: req.url, method: req.method, body: parsed });
    send(f.answer?.(req.method, req.url, parsed) ?? [404, { error: "not_found" }]);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const saved = { origin, token: accessToken, expiresAt: NOW + 86400_000, device: { id: "device-1" }, account: { id: "acct-1", email: "person@example.test" } };
  const client = createCloudAccountClient({ origin, fixture: true, deviceName: "Fixture computer", platform: "darwin", appVersion: "0.1.fixture", now: () => NOW,
    store: { read: async () => saved, write: async () => {} }, openBrowser: async () => {}, setTimer: () => 1, clearTimer: () => {} });
  await client.start();
  f.team = createCloudTeam({ account: client });
  t.after(async () => { client.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  return f;
}

test("get, invite in one batch, cancel and remove go to the team's own routes with the sign-in, and the answers carry no token", async t => {
  const f = await admin(t);
  f.answer = (method, url) => url.endsWith("/invites") && method === "GET" ? [200, people()]
    : method === "POST" ? [201, { cloudContractVersion: 1, invites: people().invites, refused: [{ email: "in@acme.test", error: "already_member" }, { email: "x@acme.test", error: "something_new" }], seats, nextSeat }]
    : [200, { cloudContractVersion: 1, seats, nextSeat }];
  const got = await f.team.get("team-acme");
  assert.equal(got.outcome, "ok"); assert.equal(got.members[0].role, "owner"); assert.deepEqual(got.nextSeat, nextSeat);
  const invited = await f.team.invite("team-acme", [" New@Acme.test ", "new@acme.test", "b@acme.test"], "member");
  assert.equal(invited.outcome, "ok");
  assert.deepEqual(invited.refused, [{ email: "in@acme.test", error: "already_member" }, { email: "x@acme.test", error: "failed" }]);
  assert.equal((await f.team.revoke("team-acme", "inv-1")).outcome, "ok");
  assert.equal((await f.team.remove("team-acme", "acct-2")).outcome, "ok");
  assert.deepEqual(f.requests.map(row => `${row.method} ${row.route}`), [
    "GET /api/cloud/desktop/teams/team-acme/invites", "POST /api/cloud/desktop/teams/team-acme/invites",
    "DELETE /api/cloud/desktop/teams/team-acme/invites/inv-1", "DELETE /api/cloud/desktop/teams/team-acme/members/acct-2"]);
  assert.deepEqual(f.requests[1].body, { emails: ["new@acme.test", "b@acme.test"], role: "member" }, "one request, trimmed, lower case, once each");
  assert.equal(JSON.stringify([got, invited]).includes("omc_"), false, "the token never leaves main");
});

test("main refuses before any request: a team the session does not list, a plain member, a bad id, a bad list, a bad role", async t => {
  const f = await admin(t);
  f.answer = (_method, url) => [200, people(url.split("/")[5])];
  for (const teamId of ["team-other", "team-quiet", "../x", "", 7, null]) assert.deepEqual(await f.team.get(teamId), { outcome: "refused", code: "not_allowed" }, String(teamId));
  assert.equal((await f.team.get("team-old")).outcome, "ok", "a team an older Cloud lists without a role is the Owner's");
  f.requests.length = 0;
  const lots = Array.from({ length: 51 }, (_, index) => `p${index}@acme.test`);
  for (const emails of [lots, [], "a@b.co", ["nope"], ["a@b.co", 7], ["@acme.test"], [`${"a".repeat(250)}@b.co`]]) assert.deepEqual(await f.team.invite("team-acme", emails, "member"), { outcome: "refused", code: "invalid_email" });
  assert.deepEqual(await f.team.invite("team-acme", ["a@b.co"], "owner"), { outcome: "refused", code: "invalid_role" });
  assert.equal((await f.team.revoke("team-acme", "../../x")).outcome, "refused");
  assert.equal((await f.team.remove("team-acme", "a/b")).outcome, "refused");
  assert.deepEqual(f.requests, [], "nothing was sent");
  assert.equal(cleanEmails(Array.from({ length: 50 }, (_, index) => `p${index}@acme.test`)).length, 50);
});

test("the Cloud's refusals come back as codes, a wait with its seconds, and anything else as a plain failure", async t => {
  const f = await admin(t);
  for (const [status, error, code] of [[403, "not_allowed", "not_allowed"], [404, "not_found", "not_found"], [409, "seat_limit", "seat_limit"], [409, "plan_not_running", "plan_not_running"], [409, "cannot_remove_owner", "cannot_remove_owner"]]) {
    f.answer = () => [status, { error }];
    assert.deepEqual(await f.team.remove("team-acme", "acct-2"), { outcome: "refused", code }, error);
  }
  f.answer = () => [429, { error: "rate_limited", interval: 30 }];
  assert.deepEqual(await f.team.invite("team-acme", ["a@b.co"], "admin"), { outcome: "refused", code: "rate_limited", interval: 30 });
  for (const answer of [[500, { error: "boom" }], [502, "<html>bad gateway</html>"], [409, { error: "unknown_code" }], [200, { cloudContractVersion: 2 }], [200, { cloudContractVersion: 1, seats: { included: -1 } }], [200, "not json"]]) {
    f.answer = () => answer;
    assert.deepEqual(await f.team.revoke("team-acme", "inv-1"), { outcome: "failed" }, JSON.stringify(answer));
  }
  f.answer = () => [200, { ...people("team-other") }];
  assert.deepEqual(await f.team.get("team-acme"), { outcome: "failed" }, "an answer for another team is not taken");
});

test("the page's team bridge passes strings only and discards a token, an address or extra arguments", async () => {
  const invoked = [];
  let bridge;
  vm.runInNewContext(readFileSync(new URL("./preload.cjs", import.meta.url), "utf8"), {
    process: { platform: "fixture", argv: ["--seira-local-origin=http://127.0.0.1:48993", "--seira-company-desktop=1"] },
    location: { origin: "http://127.0.0.1:48993" }, TextEncoder, localStorage: { getItem: () => null },
    require: () => ({ webUtils: {}, contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
      ipcRenderer: { on() {}, removeListener() {}, send() {}, invoke: (...args) => { invoked.push(args); return Promise.resolve({ outcome: "failed" }); } } }),
  });
  const team = bridge.cloudAccount.team;
  assert.deepEqual(Object.keys(team).sort(), ["get", "invite", "remove", "revoke"]);
  await team.get("team-acme", { token: omcForged() });
  await team.invite("team-acme", ["a@b.co", { toString: () => "c@d.co" }], "member", { origin: "https://evil.example.test" });
  await team.invite("team-acme", "not a list", "member");
  await team.revoke("team-acme", "inv-1", "x");
  await team.remove("team-acme", "acct-2", "x");
  assert.deepEqual(JSON.parse(JSON.stringify(invoked)), [["cloud-team:get", "team-acme"], ["cloud-team:invite", "team-acme", ["a@b.co", "c@d.co"], "member"], ["cloud-team:invite", "team-acme", [], "member"],
    ["cloud-team:revoke", "team-acme", "inv-1"], ["cloud-team:remove", "team-acme", "acct-2"]]);
});
function omcForged() { return `omc_${"F".repeat(43)}`; }

test("the main process guards every team channel to the exact local main frame", () => {
  const source = readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  for (const channel of ["get", "invite", "revoke", "remove"]) assert.match(source, new RegExp(`ipcMain\\.handle\\("cloud-team:${channel}", localWorkspaceOnly\\("cloud-team:${channel}"`));
});
