import { describe, expect, it, vi } from "vitest";

import {
  activeClaims,
  claim,
  claimText,
  createGhApi,
  evaluate,
  expireAgentClaims,
  expiredText,
  isAgentName,
  main,
  needsDetail,
  normalizeLogin,
  parseMarker,
  rank,
  release,
  releaseText,
  wipBlock,
} from "./agent-pick.mjs";

const NOW = new Date("2026-11-30T10:00:00Z");
const ago = (hours) => new Date(NOW.getTime() - hours * 3_600_000);
const REPO = "example/repo";

const issue = (number, labels = ["P1"], extra = {}) => ({
  number,
  title: `Issue ${number}`,
  labels,
  assignees: [],
  created_at: "2026-11-01T00:00:00Z",
  ...extra,
});

const baseCtx = (extra = {}) => ({
  now: NOW,
  agent: "seira-lagus",
  usesWindow: true,
  windowStart: null,
  linkedOpenPrs: [],
  claims: null,
  claimLabeledAt: null,
  ...extra,
});

const claimComment = (id, agent, at, kind = "claim", extra = {}) => ({
  id,
  created_at: at.toISOString(),
  body: kind === "claim" ? claimText(agent) : releaseText(agent),
  user: { login: "github-actions[bot]", type: "Bot" },
  author_association: "NONE",
  ...extra,
});

const by = (login, association = "CONTRIBUTOR") => ({ user: { login, type: "User" }, author_association: association });

const ROLES = new Map([
  ["rama", "write"],
  ["mallory", "triage"],
  ["carol", "admin"],
  ["boss", "admin"],
  ["reader", "read"],
]);

const pr = (number, login, closes = [], extra = {}) => ({
  number,
  isDraft: false,
  author: { login, __typename: "Bot" },
  closes,
  ...extra,
});

function makeWorld({ issues = [], prs = [], windowLabel = true, events = {}, comments = {}, failComments = [] } = {}) {
  const world = {
    issues: issues.map((each) => ({ ...each, labels: [...each.labels], assignees: [...each.assignees] })),
    prs,
    events,
    comments: Object.fromEntries(Object.entries(comments).map(([key, value]) => [key, [...value]])),
    nextId: 1000,
    tick: 0,
    afterComment: null,
    login: "github-actions[bot]",
    poster: { type: "Bot", association: "NONE" },
    viewerFails: false,
    permissionDenied: false,
    roles: { reader: "read" },
  };
  const raw = (each) => ({
    number: each.number,
    state: each.state ?? "open",
    title: each.title,
    created_at: each.created_at,
    labels: each.labels.map((name) => ({ name })),
    assignees: each.assignees.map((login) => ({ login })),
    sub_issues_summary: { total: each.subIssues ?? 0 },
  });
  const page = (items, query) => {
    const number = Number(/(?:^|&)page=(\d+)/.exec(query)?.[1] ?? 1);
    return items.slice((number - 1) * 100, number * 100);
  };
  const notFound = () => Object.assign(new Error("not found"), { status: 404 });

  const rest = vi.fn(async (method, fullPath, body) => {
    const [path, query = ""] = fullPath.split("?");
    const base = `/repos/${REPO}`;
    let m;
    if (method === "GET" && path === `${base}/issues`) return page(world.issues.map(raw), query);
    if (method === "GET" && path === `${base}/labels/human-window`) {
      if (!windowLabel) throw notFound();
      return { name: "human-window" };
    }
    if ((m = /^\/repos\/example\/repo\/issues\/(\d+)$/.exec(path)) && method === "GET") {
      return raw(world.issues.find((each) => each.number === Number(m[1])));
    }
    if ((m = /^\/repos\/example\/repo\/issues\/(\d+)\/events$/.exec(path))) return page(world.events[m[1]] ?? [], query);
    if ((m = /^\/repos\/example\/repo\/collaborators\/([^/]+)\/permission$/.exec(path)) && method === "GET") {
      if (world.permissionDenied) {
        throw Object.assign(new Error("GitHub call failed"), {
          status: 403,
          detail: "gh: Must have push access to view collaborator permission (HTTP 403)",
        });
      }
      const role = world.roles[decodeURIComponent(m[1])] ?? "write";
      if (role === "none") throw notFound();
      return { role_name: role };
    }
    if ((m = /^\/repos\/example\/repo\/issues\/(\d+)\/comments$/.exec(path))) {
      if (method === "GET") {
        if (failComments.includes(Number(m[1]))) throw new Error("GitHub call failed: GET (exit 1)");
        return page(world.comments[m[1]] ?? [], query);
      }
      const created = {
        id: world.nextId++,
        created_at: new Date(NOW.getTime() + ++world.tick).toISOString(),
        body: body.body,
        user: { login: world.login, type: world.poster.type },
        author_association: world.poster.association,
      };
      (world.comments[m[1]] ??= []).push(created);
      world.afterComment?.(Number(m[1]), world);
      return { id: created.id };
    }
    if ((m = /^\/repos\/example\/repo\/issues\/(\d+)\/labels$/.exec(path)) && method === "POST") {
      const target = world.issues.find((each) => each.number === Number(m[1]));
      for (const name of body.labels) if (!target.labels.includes(name)) target.labels.push(name);
      return [];
    }
    if ((m = /^\/repos\/example\/repo\/issues\/(\d+)\/labels\/(.+)$/.exec(path)) && method === "DELETE") {
      const target = world.issues.find((each) => each.number === Number(m[1]));
      const name = decodeURIComponent(m[2]);
      if (!target.labels.includes(name)) throw notFound();
      target.labels = target.labels.filter((each) => each !== name);
      return null;
    }
    if ((m = /^\/repos\/example\/repo\/issues\/comments\/(\d+)$/.exec(path)) && method === "DELETE") {
      for (const list of Object.values(world.comments)) {
        const index = list.findIndex((each) => each.id === Number(m[1]));
        if (index !== -1) list.splice(index, 1);
      }
      return null;
    }
    throw new Error(`unexpected ${method} ${fullPath}`);
  });

  const graphql = vi.fn(async (query) => {
    if (query.includes("viewer")) {
      if (world.viewerFails) throw new Error("GitHub call failed: POST graphql (exit 1)");
      return { viewer: { login: world.login } };
    }
    return prData();
  });
  const prData = () => ({
    repository: {
      pullRequests: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: world.prs.map((each) => ({
          number: each.number,
          isDraft: each.isDraft,
          author: each.author,
          labels: { nodes: each.stalled ? [{ name: "stalled" }] : [] },
          closingIssuesReferences: { nodes: each.closes.map((number) => ({ number })) },
        })),
      },
    },
  });

  world.api = { repository: REPO, rest, graphql };
  world.writes = () => rest.mock.calls.filter((call) => call[0] !== "GET");
  world.issue = (number) => world.issues.find((each) => each.number === number);
  return world;
}

async function run(argv, world, env = {}) {
  const out = [];
  const err = [];
  const code = await main([...argv, "--repo", REPO], {
    api: world.api,
    now: () => NOW,
    env,
    log: (line) => out.push(line),
    error: (line) => err.push(line),
  });
  return { code, out, err };
}

describe("evaluate", () => {
  it("AC-01 skips an issue in the human window", () => {
    expect(evaluate(issue(1, ["P1", "human-window"]), baseCtx())).toEqual({
      free: false,
      reason: "human window: open to people only",
    });
  });

  it("AC-02 skips a claimed: human label on its own", () => {
    expect(evaluate(issue(1, ["P1", "claimed: human"]), baseCtx())).toEqual({ free: false, reason: "held by a person" });
  });

  it("AC-02 skips an assignee on its own", () => {
    expect(evaluate(issue(1, ["P1"], { assignees: ["alice"] }), baseCtx())).toEqual({ free: false, reason: "held by a person" });
  });

  it("skips an issue with the label blocked", () => {
    expect(evaluate(issue(1, ["P1", "blocked"]), baseCtx())).toEqual({
      free: false,
      reason: "blocked: the issue waits for something else",
    });
  });

  it("skips an issue that has sub-issues", () => {
    expect(evaluate(issue(1, ["P1"], { subIssues: 2 }), baseCtx())).toEqual({
      free: false,
      reason: "has sub-issues: take one of its sub-issues instead",
    });
    expect(evaluate(issue(1, ["P1"], { subIssues: 0 }), baseCtx()).free).toBe(true);
  });

  it("AC-05 skips an issue without a priority", () => {
    expect(evaluate(issue(1, ["bug"]), baseCtx())).toEqual({ free: false, reason: "not triaged" });
  });

  it("AC-03 skips P2 inside the 24 hour window and names the end in UTC", () => {
    const verdict = evaluate(issue(1, ["P2"]), baseCtx({ windowStart: ago(2) }));
    expect(verdict).toEqual({ free: false, reason: "human window: open to people until 2026-12-01 08:00 UTC" });
  });

  it("AC-03 frees P2 after 24 hours", () => {
    expect(evaluate(issue(1, ["P2"]), baseCtx({ windowStart: ago(25) })).free).toBe(true);
  });

  it("AC-03 uses the creation time when no label event is known", () => {
    const fresh = issue(1, ["P3"], { created_at: ago(1).toISOString() });
    expect(evaluate(fresh, baseCtx()).free).toBe(false);
  });

  it("AC-03 frees P2 with agent-ready inside the window", () => {
    expect(evaluate(issue(1, ["P2", "agent-ready"]), baseCtx({ windowStart: ago(2) })).free).toBe(true);
  });

  it("AC-03 frees P2 with a restricted label inside the window", () => {
    expect(evaluate(issue(1, ["P2", "area: ci"]), baseCtx({ windowStart: ago(2) })).free).toBe(true);
  });

  it("AC-03 turns the window rule off when the repository has no human-window label", () => {
    expect(evaluate(issue(1, ["P2"]), baseCtx({ usesWindow: false, windowStart: ago(2) })).free).toBe(true);
  });

  it("AC-03 never applies the window to P0 and P1", () => {
    expect(evaluate(issue(1, ["P1"]), baseCtx({ windowStart: ago(1) })).free).toBe(true);
  });

  it("AC-04 skips an issue that an open pull request closes", () => {
    expect(evaluate(issue(1, ["P1"]), baseCtx({ linkedOpenPrs: [42] }))).toEqual({
      free: false,
      reason: "open pull request #42",
    });
  });

  it("AC-12 stalled: a stalled pull request that closes an issue does not hold it", async () => {
    const w = makeWorld({
      issues: [issue(1, ["P1"]), issue(2, ["P1"])],
      prs: [pr(50, "alice", [1], { stalled: true }), pr(51, "alice", [2])],
    });
    const { out } = await run(["list", "--json", "--agent", "seira-lagus"], w);
    const result = JSON.parse(out[0]);
    expect(result.free.map((each) => each.number)).toEqual([1]);
  });

  it("AC-04 skips an issue that another agent holds", () => {
    const claims = activeClaims([claimComment(1, "seira-urokai", ago(2))]);
    expect(evaluate(issue(1, ["P1", "claimed: agent"]), baseCtx({ claims }))).toEqual({
      free: false,
      reason: "held by another agent (seira-urokai)",
    });
  });

  it("AC-04 skips a claimed: agent label that has no claim comment and no age", () => {
    expect(evaluate(issue(1, ["P1", "claimed: agent"]), baseCtx({ claims: [] })).reason).toBe(
      "held by another agent (unknown)",
    );
  });

  it("AC-04 frees an agent claim of 24 hours or more", () => {
    const claims = activeClaims([claimComment(1, "seira-urokai", ago(24))]);
    expect(evaluate(issue(1, ["P1", "claimed: agent"]), baseCtx({ claims }))).toEqual({
      free: true,
      reason: "stale agent claim",
    });
  });

  it("AC-04 frees an old claimed: agent label that has no claim comment", () => {
    const verdict = evaluate(issue(1, ["P1", "claimed: agent"]), baseCtx({ claims: [], claimLabeledAt: ago(30) }));
    expect(verdict.reason).toBe("stale agent claim");
  });

  it("keeps the human window for a stale claim on a P2 issue", () => {
    const claims = activeClaims([claimComment(1, "seira-urokai", ago(30))]);
    const verdict = evaluate(issue(1, ["P2", "claimed: agent"]), baseCtx({ claims, windowStart: ago(2) }));
    expect(verdict).toEqual({ free: false, reason: "human window: open to people until 2026-12-01 08:00 UTC" });
  });

  it("AC-04 reports an own claim as yours", () => {
    const claims = activeClaims([claimComment(1, "Seira-Lagus", ago(1))]);
    expect(evaluate(issue(1, ["P1", "claimed: agent"]), baseCtx({ claims }))).toEqual({ free: true, reason: "yours" });
  });

  it("AC-01 checks the human window before every other rule", () => {
    const both = issue(1, ["human-window", "claimed: human"]);
    expect(evaluate(both, baseCtx()).reason).toMatch(/^human window/);
  });
});

describe("needsDetail", () => {
  it("AC-03 asks for events only when the window rule can apply", () => {
    expect(needsDetail(issue(1, ["P2"]), { usesWindow: true })).toEqual({ comments: false, events: true });
    expect(needsDetail(issue(1, ["P1"]), { usesWindow: true })).toEqual({ comments: false, events: false });
    expect(needsDetail(issue(1, ["P2"]), { usesWindow: false })).toEqual({ comments: false, events: false });
    expect(needsDetail(issue(1, ["P2", "human-window"]), { usesWindow: true }).events).toBe(false);
  });

  it("AC-04 asks for comments of a claimed issue", () => {
    expect(needsDetail(issue(1, ["P1", "claimed: agent"]), {})).toEqual({ comments: true, events: true });
  });
});

describe("claim comments", () => {
  it("AC-07 reads only a marker on the first line", () => {
    expect(parseMarker(claimText("seira-lagus"))).toEqual({ kind: "claim", agent: "seira-lagus" });
    expect(parseMarker(`hello\n${claimText("seira-lagus")}`)).toBeNull();
    expect(parseMarker("<!-- agent-pick:claim agent=bad name -->")).toBeNull();
    expect(parseMarker(`${claimText("seira-lagus")} extra`.split("\n").join(" "))).toBeNull();
  });

  it("AC-09 drops a claim after its release and keeps the order", () => {
    const claims = activeClaims([
      claimComment(3, "b", ago(1)),
      claimComment(1, "a", ago(3)),
      claimComment(2, "a", ago(2), "release"),
    ]);
    expect(claims.map((claim) => claim.agent)).toEqual(["b"]);
  });

  it("AC-04 counts a marker only from a bot or an account that can change labels", () => {
    const person = (id, agent, login, association) => claimComment(id, agent, ago(3), "claim", by(login, association));
    const claims = activeClaims(
      [
        person(1, "spoof", "reader", "MEMBER"),
        person(2, "spoof2", "stranger", "COLLABORATOR"),
        { ...person(3, "spoof3", "", "MEMBER"), user: { type: "User" } },
        person(4, "rama-session", "rama", "CONTRIBUTOR"),
        person(5, "mallory-session", "mallory", "NONE"),
        claimComment(6, "seira-lagus", ago(1)),
      ],
      ROLES,
    );
    expect(claims.map((claim) => claim.agent)).toEqual(["rama-session", "mallory-session", "seira-lagus"]);
  });

  it("AC-08 puts the earliest claim first", () => {
    const claims = activeClaims([claimComment(5, "b", ago(1)), claimComment(4, "a", ago(2))]);
    expect(claims[0].agent).toBe("a");
  });

  it("AC-09 words the expired release for the issue thread", () => {
    expect(expiredText("a")).toContain("expired because no pull request came in");
  });
});

describe("rank", () => {
  it("AC-06 orders agent-ready, priority, size, then number", () => {
    const list = [
      issue(9, ["P1"]),
      issue(8, ["P0", "size: L"]),
      issue(7, ["P0", "size: S"]),
      issue(6, ["P0"]),
      issue(5, ["P3", "agent-ready"]),
      issue(4, ["P0", "size: S"]),
      issue(3, ["P2", "agent-ready", "size: XS"]),
    ];
    expect([...list].sort(rank).map((each) => each.number)).toEqual([3, 5, 4, 7, 8, 6, 9]);
  });
});

describe("wipBlock", () => {
  const delegatedClaims = (entries) =>
    new Map(entries.map(([number, agent]) => [number, { claims: [{ agent, at: ago(1), by: "github-actions[bot]" }] }]));
  const person = (number, login, closes, extra = {}) => ({ number, isDraft: false, author: { login, __typename: "User" }, closes, ...extra });

  it("counts many pull requests that close one delegated issue as one in the queue", () => {
    const prs = Array.from({ length: 10 }, (_, index) => person(100 + index, "bob", [5]));
    const blocked = wipBlock({
      issue: issue(9, ["P2"]),
      agent: "seira-lagus",
      issues: [issue(5, ["P2", "claimed: agent"]), issue(9, ["P2"])],
      prs,
      claimsByIssue: delegatedClaims([[5, "bob.agent"]]),
      now: NOW,
    });
    expect(blocked).toBeNull();
  });

  it("counts a delegated pull request only for the issues that its agent claims", () => {
    const area = (number, labels = []) => issue(number, ["P2", "area: chat", ...labels]);
    const blocked = wipBlock({
      issue: area(20),
      agent: "seira-lagus",
      issues: [area(5, ["claimed: agent"]), area(8), area(9), area(10), area(20)],
      prs: [person(100, "bob", [5, 8, 9, 10])],
      claimsByIssue: delegatedClaims([[5, "bob.agent"]]),
      now: NOW,
    });
    expect(blocked).toBeNull();
  });

  const owned = (number, agent, hours = 1) => [number, { claims: [{ agent, at: ago(hours), commentId: 1 }], claimLabeledAt: null }];
  const input = (extra = {}) => ({
    issue: issue(50, ["P2"]),
    agent: "seira-lagus",
    issues: [],
    prs: [],
    claimsByIssue: new Map(),
    agentLogins: new Set(),
    now: NOW,
    ...extra,
  });

  it("AC-10 blocks an agent with 3 claims for P2 but not for P0", () => {
    const claimsByIssue = new Map([owned(1, "seira-lagus"), owned(2, "Seira-Lagus"), owned(3, "seira-lagus")]);
    expect(wipBlock(input({ claimsByIssue }))).toBe("agent limit: seira-lagus already has 3 open items");
    expect(wipBlock(input({ claimsByIssue, issue: issue(50, ["P0"]) }))).toBeNull();
  });

  it("AC-10 counts open pull requests of the agent and counts a claim with its pull request once", () => {
    const claimsByIssue = new Map([owned(1, "seira-lagus")]);
    const linked = [pr(10, "seira-lagus[bot]", [1])];
    expect(wipBlock(input({ claimsByIssue, prs: linked }))).toBeNull();
    const extra = [...linked, pr(11, "app/seira-lagus", []), pr(12, "seira-lagus[bot]", [])];
    expect(wipBlock(input({ claimsByIssue, prs: extra }))).toMatch(/^agent limit: seira-lagus already has 3/);
  });

  it("counts a contributor pull request for a .agent claim once, in the agent and queue limits", () => {
    const user = (number, login, closes, extra = {}) => ({ number, isDraft: false, author: { login, __typename: "User" }, closes, ...extra });
    const claimsByIssue = new Map([owned(1, "alice.agent")]);
    const delegated = user(10, "Alice", [1]);
    expect(wipBlock(input({ agent: "alice.agent", claimsByIssue, prs: [delegated] }))).toBeNull();
    const more = new Map([...claimsByIssue, owned(2, "alice.agent"), owned(3, "alice.agent")]);
    expect(wipBlock(input({ agent: "alice.agent", claimsByIssue: more, prs: [delegated] }))).toMatch(/^agent limit: alice.agent already has 3/);
    const bots = Array.from({ length: 9 }, (_, i) => pr(100 + i, `bot-${i}`));
    expect(wipBlock(input({ agent: null, claimsByIssue, prs: [...bots, delegated] }))).toBe("queue limit: 10 agent pull requests wait for merge");
    expect(wipBlock(input({ agent: null, claimsByIssue, prs: [...bots, user(11, "bob", [1])] }))).toBeNull();
    expect(wipBlock(input({ agent: null, claimsByIssue: new Map(), prs: [...bots, user(12, "alice", [3])] }))).toBeNull();
  });

  it("keeps an issue with a contributor pull request in progress for the area limit", () => {
    const area = (number) => issue(number, ["P1", "area: server", "claimed: agent"]);
    const issues = [area(1), area(2), area(3), area(4), area(5)];
    const claimsByIssue = new Map([owned(1, "a"), owned(2, "b"), owned(3, "carol.agent", 30), owned(4, "d"), owned(5, "e")]);
    const target = issue(50, ["P2", "area: server"]);
    expect(wipBlock(input({ issues, claimsByIssue, issue: target, agent: null }))).toBeNull();
    const prs = [{ number: 9, isDraft: true, author: { login: "carol", __typename: "User" }, closes: [3] }];
    expect(wipBlock(input({ issues, claimsByIssue, issue: target, agent: null, prs }))).toBe(
      "area limit: 5 issues in area: server are in progress",
    );
  });

  it("lets a P1 issue skip the area limit but not the agent or queue limit", () => {
    const area = (number) => issue(number, ["P1", "area: server", "claimed: agent"]);
    const issues = [1, 2, 3, 4, 5].map(area);
    const claimsByIssue = new Map([1, 2, 3, 4, 5].map((number) => owned(number, `agent-${number}`)));
    const full = (labels) => wipBlock(input({ issues, claimsByIssue, issue: issue(50, labels), agent: null }));
    expect(full(["P2", "area: server"])).toBe("area limit: 5 issues in area: server are in progress");
    expect(full(["P1", "area: server"])).toBeNull();
    const bots = Array.from({ length: 10 }, (_, i) => pr(100 + i, `bot-${i}`));
    expect(wipBlock(input({ issues, claimsByIssue, issue: issue(50, ["P1", "area: server"]), agent: null, prs: bots }))).toBe(
      "queue limit: 10 agent pull requests wait for merge",
    );
    const mine = new Map([1, 2, 3].map((number) => owned(number, "seira-lagus")));
    expect(wipBlock(input({ issues, claimsByIssue: mine, issue: issue(50, ["P1", "area: server"]) }))).toMatch(/^agent limit: /);
  });

  it("counts only the claims of the same account when the account is known", () => {
    const of = (number, by) => [number, { claims: [{ agent: "seira-lagus", at: ago(1), commentId: number, by }], claimLabeledAt: null }];
    const claimsByIssue = new Map([of(1, "mallory"), of(2, "mallory"), of(3, "mallory")]);
    expect(wipBlock(input({ claimsByIssue, by: "seira-lagus[bot]" }))).toBeNull();
    expect(wipBlock(input({ claimsByIssue, by: "mallory" }))).toMatch(/^agent limit/);
    expect(wipBlock(input({ claimsByIssue }))).toMatch(/^agent limit/);
  });

  it("AC-10 ignores the agent limit when no agent is given", () => {
    const claimsByIssue = new Map([owned(1, "a"), owned(2, "a")]);
    expect(wipBlock(input({ claimsByIssue, agent: null }))).toBeNull();
  });

  it("AC-11 blocks at 10 ready agent pull requests and not at 9", () => {
    const ready = (count) => Array.from({ length: count }, (_, i) => pr(100 + i, `bot-${i}`));
    expect(wipBlock(input({ prs: ready(10) }))).toBe("queue limit: 10 agent pull requests wait for merge");
    expect(wipBlock(input({ prs: ready(9) }))).toBeNull();
    expect(wipBlock(input({ prs: ready(10), issue: issue(50, ["P0"]) }))).toBeNull();
  });

  it("AC-11 does not count drafts", () => {
    const prs = Array.from({ length: 10 }, (_, i) => pr(100 + i, `bot-${i}`, [], { isDraft: i < 2 }));
    expect(wipBlock(input({ prs }))).toBeNull();
  });

  it("AC-11 counts a user pull request only when the login is in the agent list", () => {
    const user = (i) => ({ number: 200 + i, isDraft: false, author: { login: "Alice", __typename: "User" }, closes: [] });
    const prs = Array.from({ length: 10 }, (_, i) => user(i));
    expect(wipBlock(input({ prs }))).toBeNull();
    expect(wipBlock(input({ prs, agentLogins: new Set([normalizeLogin("alice")]) }))).toMatch(/^queue limit: 10/);
  });

  it("AC-12 blocks at 5 issues in progress in the same area", () => {
    const area = (number, extra = []) => issue(number, ["P1", "area: server", ...extra]);
    const issues = [
      area(1, ["claimed: agent"]),
      area(2, ["claimed: agent"]),
      area(3),
      area(4, ["claimed: agent"]),
      issue(5, ["P1", "area: web", "claimed: agent"]),
      area(6, ["claimed: agent"]),
      area(7, ["claimed: agent"]),
    ];
    const claimsByIssue = new Map([owned(1, "a"), owned(2, "b"), owned(4, "stale", 30), owned(5, "c"), owned(6, "d"), owned(7, "e")]);
    const target = issue(50, ["P2", "area: server"]);
    expect(wipBlock(input({ issues, claimsByIssue, issue: target, agent: null, prs: [] }))).toBeNull();
    const withPr = [pr(9, "bot", [3])];
    expect(wipBlock(input({ issues, claimsByIssue, issue: target, agent: null, prs: withPr }))).toBe(
      "area limit: 5 issues in area: server are in progress",
    );
    expect(wipBlock(input({ issues, claimsByIssue, issue: issue(50, ["P0", "area: server"]), prs: withPr }))).toBeNull();
  });
});

describe("list and check", () => {
  const world = () =>
    makeWorld({
      issues: [
        issue(1, ["P1", "verified"]),
        issue(2, ["P1", "human-window"]),
        issue(3, ["P1", "claimed: human"]),
        issue(4, ["P1"], { assignees: ["alice"] }),
        issue(5, ["P0", "size: S", "verified"]),
        issue(6, ["bug"]),
        issue(7, ["P2"], { created_at: "2026-11-30T09:00:00Z" }),
        issue(8, ["P3", "agent-ready", "size: XS"]),
        issue(9, ["P1", "claimed: agent"]),
        issue(10, ["P1"]),
      ],
      prs: [pr(90, "seira-urokai[bot]", [10])],
      comments: { 9: [claimComment(1, "seira-urokai", ago(2))] },
    });

  it("AC-17 lists no issue that a person holds, ranked best first", async () => {
    const { code, out } = await run(["list", "--agent", "seira-lagus"], world());
    expect(code).toBe(0);
    const lines = out.filter((line) => line.startsWith("#"));
    expect(lines).toEqual(["#8 P3 XS Issue 8", "#5 P0 S Issue 5", "#1 P1 - Issue 1"]);
    for (const held of [2, 3, 4]) expect(lines.join("\n")).not.toContain(`#${held} `);
    expect(out).toContain("skipped: human window: open to people only: #2");
    expect(out).toContain("skipped: held by a person: #3, #4");
    expect(out).toContain("skipped: not triaged: #6");
    expect(out).toContain("skipped: open pull request #90: #10");
    expect(out).toContain("skipped: held by another agent (seira-urokai): #9");
  });

  it("skips a blocked issue and an issue with sub-issues in list", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"]), issue(2, ["P1", "blocked"]), issue(3, ["P1"], { subIssues: 2 })] });
    const { out } = await run(["list", "--agent", "seira-lagus"], w);
    expect(out.filter((line) => line.startsWith("#"))).toEqual(["#1 P1 - Issue 1"]);
    expect(out).toContain("skipped: blocked: the issue waits for something else: #2");
    expect(out).toContain("skipped: has sub-issues: take one of its sub-issues instead: #3");
  });

  it("refuses to claim a blocked issue and an issue with sub-issues", async () => {
    const w = makeWorld({ issues: [issue(2, ["P1", "blocked"]), issue(3, ["P1"], { subIssues: 2 })] });
    expect(await claim(w.api, { number: 2, agent: "seira-lagus", now: NOW })).toEqual({
      status: "skip",
      reason: "blocked: the issue waits for something else",
    });
    expect(await claim(w.api, { number: 3, agent: "seira-lagus", now: NOW })).toEqual({
      status: "skip",
      reason: "has sub-issues: take one of its sub-issues instead",
    });
    expect(w.comments[2] ?? []).toEqual([]);
  });

  it("AC-06 filters by every given label", async () => {
    const { out } = await run(["list", "--label", "verified", "--label", "P0"], world());
    expect(out.filter((line) => line.startsWith("#"))).toEqual(["#5 P0 S Issue 5"]);
  });

  it("AC-06 prints the JSON shape", async () => {
    const { out } = await run(["list", "--json", "--agent", "seira-lagus"], world());
    const data = JSON.parse(out[0]);
    expect(data.wip).toBeNull();
    expect(data.free[0]).toEqual({ number: 8, title: "Issue 8", priority: "P3", size: "XS", agentReady: true });
    expect(data.free.map((each) => each.number)).toEqual([8, 5, 1]);
    expect(data.skipped).toContainEqual({ number: 3, reason: "held by a person" });
    expect(data.skipped.find((each) => each.number === 7).reason).toMatch(/^human window: open to people until /);
  });

  it("AC-10 reports the limit in the JSON and skips non-P0 issues", async () => {
    const stuck = makeWorld({
      issues: [issue(1, ["P1"]), issue(2, ["P0"]), ...[3, 4, 5].map((number) => issue(number, ["P1", "claimed: agent"]))],
      comments: {
        3: [claimComment(1, "seira-lagus", ago(1))],
        4: [claimComment(2, "seira-lagus", ago(1))],
        5: [claimComment(3, "seira-lagus", ago(1))],
      },
    });
    const { out } = await run(["list", "--json", "--agent", "seira-lagus"], stuck);
    const data = JSON.parse(out[0]);
    expect(data.wip).toBe("agent limit: seira-lagus already has 3 open items");
    expect(data.free.map((each) => each.number).sort()).toEqual([2, 3, 4, 5]);
  });

  it("AC-04 check exits 1 with the reason and 0 for a free issue", async () => {
    const w = world();
    expect(await run(["check", "9", "--agent", "seira-lagus"], w)).toMatchObject({
      code: 1,
      out: ["skip: #9: held by another agent (seira-urokai)"],
    });
    expect(await run(["check", "1", "--agent", "seira-lagus"], w)).toMatchObject({ code: 0, out: ["free: #1"] });
    expect(await run(["check", "999"], w)).toMatchObject({ code: 1 });
  });

  it("AC-01 check exits 1 with the human window reason", async () => {
    const { code, out } = await run(["check", "2"], world());
    expect(code).toBe(1);
    expect(out[0]).toBe("skip: #2: human window: open to people only");
  });

  it("AC-03 check gives the window end in UTC", async () => {
    const { code, out } = await run(["check", "7"], world());
    expect(code).toBe(1);
    expect(out[0]).toBe("skip: #7: human window: open to people until 2026-12-01 09:00 UTC");
  });

  it("AC-03 reads the first P2 or P3 label event as the window start", async () => {
    const w = world();
    w.events[7] = [
      { event: "labeled", label: { name: "P3" }, created_at: ago(30).toISOString() },
      { event: "labeled", label: { name: "P2" }, created_at: ago(1).toISOString() },
    ];
    expect((await run(["check", "7"], w)).code).toBe(0);
  });

  it("AC-03 skips the events call for an issue outside the window rule", async () => {
    const w = world();
    await run(["check", "1"], w);
    const paths = w.api.rest.mock.calls.map((call) => call[1]);
    expect(paths.some((path) => path.includes("/issues/1/events"))).toBe(false);
    expect(paths.some((path) => path.includes("/issues/7/events"))).toBe(true);
  });

  it("AC-03 turns the window rule off for a repository without the label", async () => {
    const w = makeWorld({ issues: [issue(7, ["P2"], { created_at: "2026-11-30T09:00:00Z" })], windowLabel: false });
    expect((await run(["check", "7"], w)).code).toBe(0);
  });

  it("AC-10 refuses P1 for an agent at its limit while P0 stays free", async () => {
    const w = makeWorld({
      issues: [issue(1, ["P1"]), issue(2, ["P0"])],
      prs: [pr(10, "seira-lagus[bot]", [77]), pr(11, "seira-lagus[bot]", [78]), pr(12, "seira-lagus[bot]", [79])],
    });
    expect((await run(["check", "1", "--agent", "seira-lagus"], w)).out[0]).toMatch(/^skip: #1: agent limit/);
    expect((await run(["check", "2", "--agent", "seira-lagus"], w)).code).toBe(0);
  });

  it("AC-11 counts a user pull request as an agent pull request through the env list", async () => {
    const users = Array.from({ length: 10 }, (_, i) => ({
      number: 300 + i,
      isDraft: false,
      author: { login: "alice", __typename: "User" },
      closes: [],
    }));
    const w = makeWorld({ issues: [issue(1, ["P1"])], prs: users });
    expect((await run(["check", "1"], w)).code).toBe(0);
    const blocked = await run(["check", "1"], w, { AGENT_PICK_AGENT_LOGINS: "Alice, other" });
    expect(blocked.out[0]).toMatch(/^skip: #1: queue limit: 10/);
  });
});

describe("claim", () => {
  it("AC-07 adds the label and one claim comment", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"])] });
    const { code, out } = await run(["claim", "1", "--agent", "seira-lagus"], w);
    expect(code).toBe(0);
    expect(out).toEqual(["claimed: #1"]);
    expect(w.writes()).toEqual([
      ["POST", `/repos/${REPO}/issues/1/labels`, { labels: ["claimed: agent"] }],
      ["POST", `/repos/${REPO}/issues/1/comments`, { body: claimText("seira-lagus") }],
    ]);
    expect(w.issue(1).labels).toContain("claimed: agent");
  });

  it("AC-07 requires an agent name and checks its shape", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"])] });
    expect((await run(["claim", "1"], w)).code).toBe(2);
    expect((await run(["claim", "1", "--agent", "bad name"], w)).code).toBe(2);
    expect(w.writes()).toEqual([]);
  });

  it("AC-01 refuses a claim in the human window without writes", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1", "human-window"])] });
    const { code, out } = await run(["claim", "1", "--agent", "seira-lagus"], w);
    expect(code).toBe(1);
    expect(out[0]).toMatch(/^skip: #1: human window/);
    expect(w.writes()).toEqual([]);
  });

  it("AC-07 does not write again when the claim is already yours", async () => {
    const w = makeWorld({
      issues: [issue(1, ["P1", "claimed: agent"])],
      comments: { 1: [claimComment(1, "seira-lagus", ago(1))] },
    });
    const { code, out } = await run(["claim", "1", "--agent", "seira-lagus"], w);
    expect(code).toBe(0);
    expect(out).toEqual(["already yours: #1"]);
    expect(w.writes()).toEqual([]);
  });

  it("AC-08 removes its own comment and keeps the label when an earlier claim of another agent exists", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"])] });
    w.afterComment = (number) => {
      w.comments[number].unshift(claimComment(900, "seira-urokai", new Date(NOW.getTime() - 5000)));
    };
    const { code, out } = await run(["claim", "1", "--agent", "seira-lagus"], w);
    expect(code).toBe(3);
    expect(out).toEqual(["lost: #1: held by another agent (seira-urokai)"]);
    expect(w.comments[1].map((each) => each.id)).toEqual([900]);
    expect(w.issue(1).labels).toContain("claimed: agent");
    expect(w.writes().some((call) => call[0] === "DELETE" && call[1].includes("/labels/"))).toBe(false);
  });

  it("AC-08 removes its own comment and the label when a person takes the issue", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"])] });
    w.afterComment = () => w.issue(1).labels.push("claimed: human");
    const { code, out } = await run(["claim", "1", "--agent", "seira-lagus"], w);
    expect(code).toBe(3);
    expect(out).toEqual(["lost: #1: held by a person"]);
    expect(w.comments[1]).toEqual([]);
    expect(w.issue(1).labels).toEqual(["P1", "claimed: human"]);
    expect(w.writes()).toContainEqual(["DELETE", `/repos/${REPO}/issues/1/labels/claimed%3A%20agent`]);
  });

  it("AC-08 treats a new assignee as a person hold", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"])] });
    w.afterComment = () => w.issue(1).assignees.push("alice");
    expect((await run(["claim", "1", "--agent", "seira-lagus"], w)).code).toBe(3);
    expect(w.issue(1).labels).toEqual(["P1"]);
  });

  it("AC-08 keeps the label of another agent when a person also took the issue", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"])] });
    w.afterComment = (number) => {
      w.issue(1).labels.push("claimed: human");
      w.comments[number].unshift(claimComment(900, "seira-urokai", new Date(NOW.getTime() - 5000)));
    };
    expect((await run(["claim", "1", "--agent", "seira-lagus"], w)).code).toBe(3);
    expect(w.issue(1).labels).toContain("claimed: agent");
  });

  it("AC-04 posts the expired release first when it takes over a stale claim", async () => {
    const w = makeWorld({
      issues: [issue(1, ["P1", "claimed: agent"])],
      comments: { 1: [claimComment(1, "seira-urokai", ago(30))] },
    });
    const { code, out } = await run(["claim", "1", "--agent", "seira-lagus"], w);
    expect(code).toBe(0);
    expect(out).toEqual(["claimed: #1"]);
    expect(w.writes().map((call) => call[2].body ?? call[2].labels[0])).toEqual([
      expiredText("seira-urokai"),
      "claimed: agent",
      claimText("seira-lagus"),
    ]);
  });

  it("AC-10 refuses a claim over the agent limit", async () => {
    const w = makeWorld({
      issues: [issue(1, ["P1"]), ...[2, 3, 4].map((number) => issue(number, ["P1", "claimed: agent"]))],
      comments: {
        2: [claimComment(1, "seira-lagus", ago(1))],
        3: [claimComment(2, "seira-lagus", ago(1))],
        4: [claimComment(3, "seira-lagus", ago(1))],
      },
    });
    const { code, out } = await run(["claim", "1", "--agent", "seira-lagus"], w);
    expect(code).toBe(1);
    expect(out[0]).toMatch(/^skip: #1: agent limit/);
    expect(w.writes()).toEqual([]);
  });
});

describe("release", () => {
  it("AC-09 writes one release comment and removes the label", async () => {
    const w = makeWorld({
      issues: [issue(1, ["P1", "claimed: agent"])],
      comments: { 1: [claimComment(1, "seira-lagus", ago(1))] },
    });
    const { code, out } = await run(["release", "1", "--agent", "seira-lagus"], w);
    expect(code).toBe(0);
    expect(out).toEqual(["released: #1"]);
    expect(w.writes()).toEqual([
      ["POST", `/repos/${REPO}/issues/1/comments`, { body: releaseText("seira-lagus") }],
      ["DELETE", `/repos/${REPO}/issues/1/labels/claimed%3A%20agent`],
    ]);
  });

  it("AC-09 refuses to touch the claim of another agent", async () => {
    const w = makeWorld({
      issues: [issue(1, ["P1", "claimed: agent"])],
      comments: { 1: [claimComment(1, "seira-urokai", ago(1))] },
    });
    const { code, out } = await run(["release", "1", "--agent", "seira-lagus"], w);
    expect(code).toBe(1);
    expect(out).toEqual(["skip: #1: held by another agent (seira-urokai)"]);
    expect(w.writes()).toEqual([]);
  });

  it("AC-09 keeps the label when another agent still holds a claim after the release", async () => {
    const w = makeWorld({
      issues: [issue(1, ["P1", "claimed: agent"])],
      comments: { 1: [claimComment(1, "seira-lagus", ago(2)), claimComment(2, "seira-urokai", ago(1))] },
    });
    expect((await run(["release", "1", "--agent", "seira-lagus"], w)).code).toBe(0);
    expect(w.issue(1).labels).toContain("claimed: agent");
  });

  it("AC-09 removes a label that has no claim comment", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1", "claimed: agent"])] });
    expect((await run(["release", "1", "--agent", "seira-lagus"], w)).code).toBe(0);
    expect(w.issue(1).labels).toEqual(["P1"]);
  });

  it("AC-09 succeeds when there is nothing to release", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"])] });
    const { code, out } = await run(["release", "1", "--agent", "seira-lagus"], w);
    expect(code).toBe(0);
    expect(out).toEqual(["nothing to release: #1"]);
    expect(w.writes()).toEqual([]);
  });
});

describe("sweep", () => {
  const claimed = (number) => issue(number, ["P1", "claimed: agent"]);

  it("AC-13 releases a 25 hour claim without a pull request and keeps the rest", async () => {
    const w = makeWorld({
      issues: [claimed(1), claimed(2), claimed(3)],
      prs: [pr(50, "seira-lagus[bot]", [3])],
      comments: {
        1: [claimComment(1, "seira-lagus", ago(25))],
        2: [claimComment(2, "seira-urokai", ago(23))],
        3: [claimComment(3, "seira-m21", ago(30))],
      },
    });
    const { code, out } = await run(["sweep"], w);
    expect(code).toBe(0);
    expect(out).toEqual(["released: #1 (seira-lagus)"]);
    expect(w.issue(1).labels).toEqual(["P1"]);
    expect(w.issue(2).labels).toContain("claimed: agent");
    expect(w.issue(3).labels).toContain("claimed: agent");
    expect(w.writes()).toEqual([
      ["POST", `/repos/${REPO}/issues/1/comments`, { body: expiredText("seira-lagus") }],
      ["DELETE", `/repos/${REPO}/issues/1/labels/claimed%3A%20agent`],
    ]);
  });

  it("AC-12 stalled: releases an expired agent claim whose only linked pull request is stalled", async () => {
    const w = makeWorld({
      issues: [claimed(1)],
      prs: [pr(50, "seira-lagus[bot]", [1], { stalled: true })],
      comments: { 1: [claimComment(1, "seira-lagus", ago(30))] },
    });
    const { out } = await run(["sweep"], w);
    expect(out).toEqual(["released: #1 (seira-lagus)"]);
    expect(w.issue(1).labels).toEqual(["P1"]);
  });

  it("AC-13 uses the label event time when no claim comment exists", async () => {
    const w = makeWorld({
      issues: [claimed(1)],
      events: { 1: [{ event: "labeled", label: { name: "claimed: agent" }, created_at: ago(26).toISOString() }] },
    });
    const { out } = await run(["sweep"], w);
    expect(out).toEqual(["released: #1 (unknown)"]);
    expect(w.writes()).toEqual([["DELETE", `/repos/${REPO}/issues/1/labels/claimed%3A%20agent`]]);
  });

  it("removes its expiry and keeps the claim when another account than the claims workflow sweeps", async () => {
    const w = makeWorld({ issues: [claimed(1)], comments: { 1: [claimComment(1, "seira-lagus", ago(30))] } });
    w.login = "seira-yuna[bot]";
    const { code, out } = await run(["sweep"], w);
    expect(code).toBe(0);
    expect(out).toEqual([]);
    expect(w.comments[1].map((each) => each.id)).toEqual([1]);
    expect(w.issue(1).labels).toContain("claimed: agent");
  });

  it("AC-13 keeps going after one failing issue and exits 2", async () => {
    const w = makeWorld({
      issues: [claimed(1), claimed(2)],
      comments: { 1: [claimComment(1, "a", ago(30))], 2: [claimComment(2, "b", ago(30))] },
      failComments: [1],
    });
    const { code, out, err } = await run(["sweep"], w);
    expect(code).toBe(2);
    expect(out).toEqual(["released: #2 (b)"]);
    expect(err).toHaveLength(1);
    expect(err[0]).toMatch(/^failed: #1:/);
  });
});

describe("createGhApi", () => {
  it("AC-14 sends a REST call with the body on stdin", () => {
    const run = vi.fn(() => '{"ok":true}');
    const api = createGhApi({ repository: REPO, run });
    expect(api.rest("POST", "/repos/example/repo/issues/1/labels", { labels: ["x"] })).toEqual({ ok: true });
    expect(run).toHaveBeenCalledWith(
      ["api", "-X", "POST", "/repos/example/repo/issues/1/labels", "-H", "Accept: application/vnd.github+json", "--input", "-"],
      '{"labels":["x"]}',
    );
  });

  it("AC-14 sends a read call without stdin and maps empty output to null", () => {
    const run = vi.fn(() => "");
    const api = createGhApi({ repository: REPO, run });
    expect(api.rest("DELETE", "/repos/example/repo/issues/comments/1")).toBeNull();
    expect(run.mock.calls[0]).toEqual([
      ["api", "-X", "DELETE", "/repos/example/repo/issues/comments/1", "-H", "Accept: application/vnd.github+json"],
      undefined,
    ]);
  });

  it("AC-14 sends GraphQL on stdin and rejects an errors field", () => {
    const run = vi.fn(() => '{"data":{"a":1}}');
    const api = createGhApi({ repository: REPO, run });
    expect(api.graphql("query {}", { x: 1 })).toEqual({ a: 1 });
    expect(run).toHaveBeenCalledWith(["api", "graphql", "--input", "-"], '{"query":"query {}","variables":{"x":1}}');
    const bad = createGhApi({ repository: REPO, run: () => '{"errors":[{"message":"ghs_SECRET"}]}' });
    expect(() => bad.graphql("query {}", {})).toThrow(/GraphQL error/);
    expect(() => bad.graphql("query {}", {})).not.toThrow(/ghs_SECRET/);
  });

  it("AC-14 keeps a token out of the failure message and keeps the HTTP status", () => {
    const failing = () => {
      throw Object.assign(new Error("Command failed: gh api ghs_SECRET"), { status: 1, stderr: "gh: Not Found (HTTP 404) ghs_SECRET" });
    };
    const api = createGhApi({ repository: REPO, run: failing });
    let caught;
    try {
      api.rest("GET", "/repos/example/repo/issues/9");
    } catch (error) {
      caught = error;
    }
    expect(caught.message).toBe("GitHub call failed: GET /repos/example/repo/issues/9 (exit 1)");
    expect(caught.message).not.toContain("ghs_SECRET");
    expect(caught.status).toBe(404);
  });
});

describe("main", () => {
  it("AC-14 returns 2 on an unknown command", async () => {
    const err = [];
    expect(await main(["nope"], { api: {}, error: (line) => err.push(line), log: () => {} })).toBe(2);
    expect(await main([], { api: {}, error: () => {}, log: () => {} })).toBe(2);
    expect(err[0]).toMatch(/^usage:/);
  });

  it("AC-14 returns 2 on a bad agent name, a bad number and an unknown option", async () => {
    const quiet = { api: {}, error: () => {}, log: () => {} };
    expect(await main(["claim", "1", "--agent", "-bad"], quiet)).toBe(2);
    expect(await main(["claim", "1", "--agent", "x".repeat(60)], quiet)).toBe(2);
    expect(await main(["check", "abc"], quiet)).toBe(2);
    expect(await main(["list", "--wat"], quiet)).toBe(2);
    expect(await main(["list", "--repo", "no-slash"], quiet)).toBe(2);
  });

  it("AC-14 accepts an agent name that ends in [bot]", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"])] });
    expect((await run(["check", "1", "--agent", "seira-lagus[bot]"], w)).code).toBe(0);
  });

  it("AC-14 returns 2 with a short message when GitHub fails", async () => {
    const err = [];
    const api = {
      repository: REPO,
      rest: async () => {
        throw new Error("GitHub call failed: GET /repos/example/repo/issues (exit 1)");
      },
      graphql: async () => ({}),
    };
    const code = await main(["list", "--repo", REPO], { api, error: (line) => err.push(line), log: () => {}, now: () => NOW });
    expect(code).toBe(2);
    expect(err).toEqual(["error: GitHub call failed: GET /repos/example/repo/issues (exit 1)"]);
  });
});

describe("agent names up to 45 characters", () => {
  const longName = `${"a".repeat(39)}.agent`;

  it("AC-06 accepts a 39-character login plus .agent and refuses 46 characters", () => {
    expect(longName).toHaveLength(45);
    expect(isAgentName(longName)).toBe(true);
    expect(isAgentName(`${longName}x`)).toBe(false);
    expect(isAgentName("-bad")).toBe(false);
    expect(isAgentName("bad name")).toBe(false);
  });

  it("AC-06 claims and releases with the long name", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"])] });
    expect(await claim(w.api, { number: 1, agent: longName, now: NOW })).toEqual({ status: "claimed" });
    expect(activeClaims(w.comments[1]).map((each) => each.agent)).toEqual([longName]);
    expect(await release(w.api, { number: 1, agent: longName })).toEqual({ status: "released" });
    expect(w.issue(1).labels).not.toContain("claimed: agent");
  });

  it("refuses a name that ends in .agent for claim and release on the command line", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"])] });
    for (const command of ["claim", "release"]) {
      const { code, err } = await run([command, "1", "--agent", "alice.agent"], w);
      expect(code).toBe(2);
      expect(err[0]).toMatch(/^usage: .*\/take agent/);
    }
    expect(w.writes()).toEqual([]);
    expect((await run(["check", "1", "--agent", "alice.agent"], w)).code).toBe(0);
  });
});

describe("claim ownership", () => {
  it("counts a claim for a name that ends in .agent only from the claims workflow", () => {
    const claims = activeClaims([
      claimComment(1, "alice.agent", ago(3), "claim", by("mallory")),
      claimComment(2, "bob.agent", ago(2)),
      claimComment(3, "carol.agent", ago(1), "claim", by("carol", "MEMBER")),
    ], ROLES);
    expect(claims.map((each) => each.agent)).toEqual(["bob.agent"]);
  });

  it("ignores a release from another account inside 24 hours", () => {
    const cases = [
      claimComment(1, "alice.agent", ago(3)),
      claimComment(2, "seira-lagus", ago(3), "claim", by("rama", "MEMBER")),
      claimComment(3, "alice.agent", ago(2), "release", by("mallory")),
      claimComment(4, "seira-lagus", ago(2), "release", by("mallory")),
      claimComment(5, "seira-lagus", ago(1), "release", { user: { login: "other-app[bot]", type: "Bot" } }),
    ];
    expect(activeClaims(cases, ROLES).map((each) => each.agent)).toEqual(["alice.agent", "seira-lagus"]);
  });

  it("counts a release from the same account, from a maintainer, or after 24 hours", () => {
    const owned = claimComment(1, "seira-lagus", ago(30), "claim", by("rama", "COLLABORATOR"));
    const releaseBy = (at, extra) => claimComment(2, "seira-lagus", at, "release", extra);
    expect(activeClaims([owned, releaseBy(ago(29), by("rama", "COLLABORATOR"))], ROLES)).toEqual([]);
    expect(activeClaims([owned, releaseBy(ago(29), by("boss", "CONTRIBUTOR"))], ROLES)).toEqual([]);
    expect(activeClaims([owned, releaseBy(ago(29), by("mallory", "OWNER"))], ROLES)).toHaveLength(1);
    expect(activeClaims([owned, releaseBy(ago(5), { user: { login: "github-actions[bot]", type: "Bot" } })], ROLES)).toEqual([]);
  });

  it("counts an expiry from another account only when the claims workflow posts it", () => {
    const owned = claimComment(1, "seira-lagus", ago(30), "claim", by("rama", "COLLABORATOR"));
    const expiry = (extra) => ({ ...claimComment(2, "seira-lagus", ago(5), "release", extra), body: expiredText("seira-lagus") });
    expect(activeClaims([owned, expiry(by("mallory", "COLLABORATOR"))], ROLES)).toHaveLength(1);
    expect(activeClaims([owned, expiry(by("reader", "MEMBER"))], ROLES)).toHaveLength(1);
    expect(activeClaims([owned, expiry({ user: { login: "seira-yuna[bot]", type: "Bot" } })], ROLES)).toHaveLength(1);
    expect(activeClaims([owned, expiry({ user: { login: "github-actions[bot]", type: "Bot" } })], ROLES)).toEqual([]);
  });

  it("takes over a stale claim only when its expiry counts, and removes an expiry that does not", async () => {
    const w = makeWorld({
      issues: [issue(1, ["P1", "claimed: agent"])],
      comments: { 1: [claimComment(1, "seira-urokai", ago(30))] },
    });
    w.login = "mallory";
    w.poster = { type: "User", association: "COLLABORATOR" };
    const { code, out } = await run(["claim", "1", "--agent", "seira-lagus"], w);
    expect(code).toBe(1);
    expect(out).toEqual(["skip: #1: held by another agent (seira-urokai) until the hourly sweep ends the old claim"]);
    expect(w.comments[1].map((each) => each.id)).toEqual([1]);
    expect(w.issue(1).labels).toEqual(["P1", "claimed: agent"]);
  });

  it("removes its own release and answers skip when another account holds the claim", async () => {
    const w = makeWorld({
      issues: [issue(1, ["P1", "claimed: agent"])],
      comments: { 1: [claimComment(1, "seira-lagus", ago(1), "claim", by("rama", "COLLABORATOR"))] },
    });
    w.login = "mallory[bot]";
    const { code, out } = await run(["release", "1", "--agent", "seira-lagus"], w);
    expect(code).toBe(1);
    expect(out).toEqual(["skip: #1: another account holds this claim"]);
    expect(w.writes()).toEqual([]);
    expect(w.issue(1).labels).toContain("claimed: agent");
  });

  it("releases the claim of another account only for a maintainer, and writes nothing otherwise", async () => {
    const world = () =>
      makeWorld({
        issues: [issue(1, ["P1", "claimed: agent"])],
        comments: { 1: [claimComment(1, "seira-lagus", ago(1), "claim", { user: { login: "seira-lagus[bot]", type: "Bot" } })] },
      });
    const triage = world();
    triage.login = "mallory";
    triage.poster = { type: "User", association: "MEMBER" };
    triage.roles = { mallory: "triage" };
    expect(await run(["release", "1", "--agent", "seira-lagus"], triage)).toMatchObject({ code: 1, out: ["skip: #1: another account holds this claim"] });
    expect(triage.writes()).toEqual([]);
    const maintainer = world();
    maintainer.login = "boss";
    maintainer.poster = { type: "User", association: "CONTRIBUTOR" };
    maintainer.roles = { boss: "maintain" };
    expect(await run(["release", "1", "--agent", "seira-lagus"], maintainer)).toMatchObject({ code: 0, out: ["released: #1"] });
    expect(maintainer.issue(1).labels).toEqual(["P1"]);
  });

  it("writes nothing for a new claim or a release when the caller account is unknown", async () => {
    const w = makeWorld({
      issues: [issue(1, ["P1"]), issue(2, ["P1", "claimed: agent"])],
      comments: { 2: [claimComment(1, "seira-lagus", ago(1))] },
    });
    w.viewerFails = true;
    const reason = "the account could not be confirmed, so try again later";
    expect(await run(["claim", "1", "--agent", "seira-lagus"], w)).toMatchObject({ code: 1, out: [`skip: #1: ${reason}`] });
    expect(await run(["check", "1", "--agent", "seira-lagus"], w)).toMatchObject({ code: 1, out: [`skip: #1: ${reason}`] });
    expect(await run(["release", "2", "--agent", "seira-lagus"], w)).toMatchObject({ code: 1, out: [`skip: #2: ${reason}`] });
    expect(await claim(w.api, { number: 1, agent: "seira-lagus", now: NOW })).toEqual({ status: "skip", reason });
    expect(await release(w.api, { number: 2, agent: "seira-lagus" })).toEqual({ status: "skip", reason });
    expect(await claim(w.api, { number: 1, agent: "seira-lagus", now: NOW, caller: null })).toEqual({ status: "skip", reason });
    expect(w.writes()).toEqual([]);
  });

  it("rolls back a new claim when GitHub records another account than the confirmed one", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"])] });
    w.login = "bob";
    expect(await claim(w.api, { number: 1, agent: "seira-lagus", now: NOW, caller: "alice" })).toEqual({
      status: "lost",
      reason: "held by another account",
    });
    expect(w.comments[1]).toEqual([]);
    expect(w.issue(1).labels).toEqual(["P1"]);
  });

  it("leaves a stale claim to the hourly sweep when another account than the claims workflow claims", async () => {
    const w = makeWorld({
      issues: [issue(1, ["P1", "claimed: agent"])],
      comments: { 1: [claimComment(1, "seira-urokai", ago(30))] },
    });
    w.login = "seira-lagus[bot]";
    expect(await run(["claim", "1", "--agent", "seira-lagus"], w)).toMatchObject({
      code: 1,
      out: ["skip: #1: held by another agent (seira-urokai) until the hourly sweep ends the old claim"],
    });
    expect(w.writes()).toEqual([]);
  });

  const botClaim = (id, agent, at, kind = "claim", login = `${agent}[bot]`) =>
    claimComment(id, agent, at, kind, { user: { login, type: "Bot" } });
  const roctisExpiry = (id, agent, at) => ({ ...botClaim(id, agent, at, "release", "seira-roctis[bot]"), body: expiredText(agent) });

  it("ends a claim of another agent that was 24 hours old when a new claim came in", () => {
    const stale = botClaim(1, "seira-m21", ago(30));
    expect(activeClaims([stale, roctisExpiry(2, "seira-m21", ago(8)), botClaim(3, "cadis", ago(1))], ROLES)).toEqual([
      expect.objectContaining({ agent: "cadis", commentId: 3 }),
    ]);
    expect(activeClaims([stale, botClaim(3, "cadis", ago(6))], ROLES).map((each) => each.agent)).toEqual(["cadis"]);
    expect(activeClaims([botClaim(1, "seira-m21", ago(23)), botClaim(3, "cadis", ago(0))], ROLES).map((each) => each.agent)).toEqual([
      "seira-m21",
      "cadis",
    ]);
  });

  it("keeps a stale claim when the later claim does not count", () => {
    const stale = botClaim(1, "seira-m21", ago(30));
    const keep = (later) => expect(activeClaims([stale, later], ROLES).map((each) => each.agent)).toEqual(["seira-m21"]);
    keep(claimComment(2, "spoof", ago(1), "claim", by("reader", "MEMBER")));
    keep(claimComment(2, "mallory.agent", ago(1), "claim", by("mallory")));
    keep(claimComment(2, "rama-session", ago(2), "claim", { ...by("rama"), updated_at: ago(1).toISOString() }));
    keep(botClaim(2, "seira-m21", ago(1)));
  });

  it("lets a new claim win over a stale claim whose release did not count (#368)", async () => {
    const w = makeWorld({
      issues: [issue(1, ["P1"])],
      comments: { 1: [botClaim(1, "seira-m21", ago(32)), roctisExpiry(2, "seira-m21", ago(8))] },
    });
    w.login = "seira-cadis[bot]";
    expect(await run(["claim", "1", "--agent", "cadis"], w)).toMatchObject({ code: 0, out: ["claimed: #1"] });
    expect(w.issue(1).labels).toContain("claimed: agent");
    expect(activeClaims(w.comments[1]).map((each) => each.agent)).toEqual(["cadis"]);
    expect(await run(["check", "1", "--agent", "seira-lagus"], w)).toMatchObject({
      code: 1,
      out: ["skip: #1: held by another agent (cadis)"],
    });
    expect(await run(["release", "1", "--agent", "cadis"], w)).toMatchObject({ code: 0, out: ["released: #1"] });
    expect(w.issue(1).labels).toEqual(["P1"]);
  });

  it("still loses a claim against a fresh claim of another agent", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"])], comments: { 1: [botClaim(1, "seira-m21", ago(23))] } });
    w.login = "seira-cadis[bot]";
    expect(await run(["claim", "1", "--agent", "cadis"], w)).toMatchObject({
      code: 3,
      out: ["lost: #1: held by another agent (seira-m21)"],
    });
    expect(w.comments[1].map((each) => each.id)).toEqual([1]);
    expect(w.issue(1).labels).toContain("claimed: agent");
  });

  it("ignores an edited comment as a claim or a release", () => {
    const owned = claimComment(2, "seira-lagus", ago(2), "claim", by("rama", "COLLABORATOR"));
    const forged = (kind, extra = {}) =>
      claimComment(1, "seira-lagus", ago(30), kind, { ...by("mallory", "COLLABORATOR"), updated_at: ago(1).toISOString(), ...extra });
    expect(activeClaims([forged("claim"), owned], ROLES)).toEqual([expect.objectContaining({ agent: "seira-lagus", by: "rama" })]);
    const editedRelease = claimComment(3, "seira-lagus", ago(1.5), "release", { ...by("rama", "COLLABORATOR"), updated_at: ago(1).toISOString() });
    expect(activeClaims([owned, editedRelease], ROLES)).toHaveLength(1);
    expect(activeClaims([owned, { ...editedRelease, updated_at: editedRelease.created_at }], ROLES)).toEqual([]);
    expect(activeClaims([forged("claim", { updated_at: ago(30).toISOString() })], ROLES)).toHaveLength(1);
  });

  it("answers held by another account when another login claims under the same name", async () => {
    const w = makeWorld({
      issues: [issue(1, ["P1", "claimed: agent"])],
      comments: { 1: [claimComment(1, "seira-lagus", ago(1), "claim", by("rama", "COLLABORATOR"))] },
    });
    w.login = "mallory";
    const { code, out } = await run(["claim", "1", "--agent", "seira-lagus"], w);
    expect(code).toBe(1);
    expect(out).toEqual(["skip: #1: held by another account"]);
    expect(w.writes()).toEqual([]);
    w.login = "Rama";
    expect((await run(["claim", "1", "--agent", "seira-lagus"], w)).out).toEqual(["already yours: #1"]);
  });

  it("confirms a claim of a GitHub App through the GraphQL viewer", async () => {
    const w = makeWorld({
      issues: [issue(1, ["P1", "claimed: agent"])],
      comments: { 1: [claimComment(1, "seira-lagus", ago(1), "claim", { user: { login: "seira-lagus[bot]", type: "Bot" } })] },
    });
    w.login = "seira-lagus[bot]";
    expect((await run(["claim", "1", "--agent", "seira-lagus"], w)).out).toEqual(["already yours: #1"]);
    expect((await run(["check", "1", "--agent", "seira-lagus"], w)).out).toEqual(["free: #1"]);
    w.login = "seira-yuna[bot]";
    expect((await run(["claim", "1", "--agent", "seira-lagus"], w)).out).toEqual(["skip: #1: held by another account"]);
    expect((await run(["check", "1", "--agent", "seira-lagus"], w)).out).toEqual(["skip: #1: held by another account"]);
    expect(w.writes()).toEqual([]);
  });

  it("does not confirm a claim when the caller account is unknown", async () => {
    const w = makeWorld({
      issues: [issue(1, ["P1", "claimed: agent"])],
      comments: { 1: [claimComment(1, "seira-lagus", ago(1))] },
    });
    w.viewerFails = true;
    const reason = "skip: #1: the account could not be confirmed, so try again later";
    expect(await run(["claim", "1", "--agent", "seira-lagus"], w)).toMatchObject({ code: 1, out: [reason] });
    expect(await run(["check", "1", "--agent", "seira-lagus"], w)).toMatchObject({ code: 1, out: [reason] });
    expect(await claim(w.api, { number: 1, agent: "seira-lagus", now: NOW })).toEqual({
      status: "skip",
      reason: "the account could not be confirmed, so try again later",
    });
    expect(w.writes()).toEqual([]);
  });

  it("keeps the agent limit of one account apart from claims of another account under the same name", async () => {
    const mallory = (id) => claimComment(id, "seira-lagus", ago(1), "claim", by("mallory", "COLLABORATOR"));
    const w = makeWorld({
      issues: [...[1, 2, 3].map((number) => issue(number, ["P1", "claimed: agent"])), issue(4, ["P1"])],
      comments: { 1: [mallory(1)], 2: [mallory(2)], 3: [mallory(3)] },
    });
    w.login = "seira-lagus[bot]";
    expect(await run(["claim", "4", "--agent", "seira-lagus"], w)).toMatchObject({ code: 0, out: ["claimed: #4"] });
    w.login = "mallory";
    expect((await run(["check", "4", "--agent", "seira-lagus"], w)).out).toEqual(["skip: #4: held by another account"]);
  });

  it("does not adopt a claim that another account posted under the same name", async () => {
    const w = makeWorld({
      issues: [issue(1, ["P1"])],
      comments: { 1: [claimComment(1, "seira-lagus", ago(1), "claim", by("mallory"))] },
    });
    expect(await claim(w.api, { number: 1, agent: "seira-lagus", now: NOW })).toEqual({
      status: "lost",
      reason: "held by another account",
    });
    expect(w.comments[1].map((each) => each.id)).toEqual([1]);
  });

  it("reads the role from the repository permission, the same for every reader", async () => {
    const ghost = claimComment(1, "ghost", ago(1), "claim", by("reader", "MEMBER"));
    const w = makeWorld({ issues: [issue(1, ["P1"])], comments: { 1: [ghost] } });
    expect(await claim(w.api, { number: 1, agent: "seira-lagus", now: NOW, caller: "github-actions[bot]" })).toEqual({ status: "claimed" });
    expect(w.issue(1).labels).toContain("claimed: agent");
    const permission = w.api.rest.mock.calls.filter((call) => call[1].endsWith("/permission")).map((call) => call[1]);
    expect(permission).toEqual(["/repos/example/repo/collaborators/reader/permission"]);
  });

  it("fails closed when the permission check fails", async () => {
    const w = makeWorld({
      issues: [issue(1, ["P1", "claimed: agent"])],
      comments: { 1: [claimComment(1, "seira-lagus", ago(1), "claim", by("rama"))] },
    });
    const rest = w.api.rest;
    w.api = {
      ...w.api,
      rest: vi.fn(async (method, path, body) => {
        if (path.endsWith("/permission")) throw Object.assign(new Error("server error"), { status: 502 });
        return rest(method, path, body);
      }),
    };
    await expect(claim(w.api, { number: 1, agent: "seira-urokai", now: NOW, caller: "seira-urokai[bot]" })).rejects.toThrow("server error");
    expect(w.writes()).toEqual([]);
  });

  it("fails closed on a rate limit answer of 403 from the permission check", async () => {
    const w = makeWorld({
      issues: [issue(1, ["P1", "claimed: agent"])],
      comments: { 1: [claimComment(1, "seira-lagus", ago(30), "claim", by("eve", "NONE"))] },
    });
    const rest = w.api.rest;
    w.api = {
      ...w.api,
      rest: vi.fn(async (method, path, body) => {
        if (path.endsWith("/permission")) {
          throw Object.assign(new Error("rate limit"), { status: 403, detail: "gh: API rate limit exceeded (HTTP 403)" });
        }
        return rest(method, path, body);
      }),
    };
    await expect(claim(w.api, { number: 1, agent: "seira-lagus", now: NOW, caller: "github-actions[bot]" })).rejects.toThrow("rate limit");
    expect(w.writes()).toEqual([]);
  });

  it("keeps the text of a failed gh call, so a missing push access is told apart from other 403 answers", () => {
    const api = createGhApi({
      repository: "example/repo",
      run: () => {
        throw Object.assign(new Error("exit 1"), { status: 1, stderr: "gh: Must have push access to view collaborator permission (HTTP 403)\n" });
      },
    });
    let failure;
    try {
      api.rest("GET", "/repos/example/repo/collaborators/eve/permission");
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({ status: 403, detail: expect.stringContaining("Must have push access") });
  });

  it("works for a caller without push access, and a record of an unreadable role holds only its own issue", async () => {
    const outsider = { ...claimComment(2, "x", ago(1)), ...by("eve", "NONE") };
    const w = makeWorld({
      issues: [issue(1, ["P2", "claimed: agent"]), issue(2, ["P1"]), issue(3, ["P2"])],
      comments: { 1: [claimComment(1, "alice.agent", ago(2)), outsider] },
    });
    w.permissionDenied = true;
    w.poster = { type: "User", association: "CONTRIBUTOR" };
    w.login = "bob";
    const list = await run(["list", "--agent", "bob.agent"], w);
    expect(list.code).toBe(0);
    expect(list.out[0]).toMatch(/^#2 P1 /);
    expect(await run(["check", "2", "--agent", "bob.agent"], w)).toMatchObject({ code: 0, out: ["free: #2"] });
    w.login = "tina";
    expect(await run(["claim", "3", "--agent", "tina-bot"], w)).toMatchObject({ code: 0, out: ["claimed: #3"] });
    expect(await run(["release", "3", "--agent", "tina-bot"], w)).toMatchObject({ code: 0 });
    expect(w.issue(3).labels).not.toContain("claimed: agent");
  });

  it("does not count a release by an account whose role cannot be read, unless it posted the claim", async () => {
    const release = { ...claimComment(2, "seira-lagus", ago(1), "release"), ...by("boss") };
    const w = makeWorld({
      issues: [issue(1, ["P1", "claimed: agent"])],
      comments: { 1: [claimComment(1, "seira-lagus", ago(2), "claim", by("rama")), release] },
    });
    w.permissionDenied = true;
    w.login = "seira-urokai[bot]";
    expect((await run(["check", "1", "--agent", "seira-urokai"], w)).out).toEqual(["skip: #1: held by another agent (seira-lagus)"]);
    w.comments[1].push({ ...claimComment(3, "seira-lagus", ago(0.5), "release"), ...by("rama") });
    w.issue(1).labels = ["P1"];
    expect(await run(["check", "1", "--agent", "seira-urokai"], w)).toMatchObject({ code: 0, out: ["free: #1"] });
  });

  it("treats a login without a permission record as no role", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"])], comments: { 1: [claimComment(1, "ghost", ago(1), "claim", by("gone", "MEMBER"))] } });
    w.roles = { gone: "none" };
    expect(await claim(w.api, { number: 1, agent: "seira-lagus", now: NOW, caller: "github-actions[bot]" })).toEqual({ status: "claimed" });
  });

  it("confirms a claim of alice.agent for alice on the command line, and not for another account", async () => {
    const w = makeWorld({
      issues: [issue(1, ["P2", "claimed: agent"])],
      comments: { 1: [claimComment(1, "alice.agent", ago(1))] },
    });
    w.login = "alice";
    expect(await run(["check", "1", "--agent", "alice.agent"], w)).toMatchObject({ code: 0, out: ["free: #1"] });
    expect((await run(["list", "--agent", "alice.agent"], w)).out[0]).toMatch(/^#1 P2 /);
    w.login = "bob";
    expect((await run(["check", "1", "--agent", "alice.agent"], w)).out).toEqual(["skip: #1: held by another account"]);
    expect((await run(["list", "--agent", "alice.agent"], w)).out).toContain("skipped: held by another account: #1");
  });
});

describe("checks after the write", () => {
  it("rolls back when a maintainer restricts the issue during the claim", async () => {
    const w = makeWorld({ issues: [issue(1, ["P2"])] });
    w.afterComment = (number) => w.issue(number).labels.push("needs-security-review");
    const eligible = (labels) => (labels.includes("needs-security-review") ? "only a maintainer can ask for it" : null);
    expect(await claim(w.api, { number: 1, agent: "alice.agent", now: NOW, eligible })).toEqual({
      status: "lost",
      reason: "only a maintainer can ask for it",
    });
    expect(w.issue(1).labels).toEqual(["P2", "needs-security-review"]);
    expect(w.comments[1]).toEqual([]);
  });

  it.each([
    ["the issue closes", (w) => (w.issue(1).state = "closed"), "not an open issue"],
    ["a person adds the human window label", (w) => w.issue(1).labels.push("human-window"), "human window: open to people only"],
    ["a person takes the issue", (w) => w.issue(1).labels.push("claimed: human"), "held by a person"],
    ["someone removes the priority", (w) => w.issue(1).labels.splice(0, 1), "not triaged"],
    ["a pull request comes in", (w) => w.prs.push(pr(77, "seira-urokai[bot]", [1])), "open pull request #77"],
  ])("rolls back when %s during the claim", async (_, change, reason) => {
    const w = makeWorld({ issues: [issue(1, ["P1"])] });
    w.afterComment = (number, world) => change(world);
    expect(await claim(w.api, { number: 1, agent: "seira-lagus", now: NOW })).toEqual({ status: "lost", reason });
    expect(w.comments[1]).toEqual([]);
    expect(w.issue(1).labels).not.toContain("claimed: agent");
  });

  it("rolls back when the human window starts during the claim", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"])] });
    w.afterComment = (number, world) => {
      world.issue(number).labels.splice(0, 1, "P2");
      world.events[number] = [{ event: "labeled", label: { name: "P2" }, created_at: NOW.toISOString() }];
    };
    expect(await claim(w.api, { number: 1, agent: "seira-lagus", now: NOW })).toEqual({
      status: "lost",
      reason: "human window: open to people until 2026-12-01 10:00 UTC",
    });
    expect(w.issue(1).labels).toEqual(["P2"]);
  });

  it("refuses before it writes when the issue is not eligible", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"])] });
    const eligible = () => "only a maintainer can ask for it";
    expect(await claim(w.api, { number: 1, agent: "alice.agent", now: NOW, eligible })).toEqual({
      status: "skip",
      reason: "only a maintainer can ask for it",
    });
    expect(w.writes()).toEqual([]);
  });

  it("rolls back when a read after the write fails", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"])] });
    const rest = w.api.rest;
    const api = {
      ...w.api,
      async rest(method, path, body) {
        if (method === "GET" && path.includes("/issues?state=open") && (w.comments[1] ?? []).length > 0) throw new Error("HTTP 502");
        return rest(method, path, body);
      },
    };
    expect(await claim(api, { number: 1, agent: "seira-lagus", now: NOW })).toEqual({
      status: "lost",
      reason: "the check did not finish, so try again later",
    });
    expect(w.comments[1]).toEqual([]);
    expect(w.issue(1).labels).toEqual(["P1"]);
  });
});

describe("label after a sweep or a rollback", () => {
  const stale = () =>
    makeWorld({ issues: [issue(1, ["P1", "claimed: agent"])], comments: { 1: [claimComment(1, "seira-urokai", ago(30))] } });

  it("keeps the label when a new claim lands before the sweep reads again", async () => {
    const w = stale();
    w.afterComment = (number, world) => {
      if (world.comments[number].length === 2) world.comments[number].push(claimComment(900, "seira-lagus", new Date(NOW.getTime() + 60_000)));
    };
    expect(await expireAgentClaims(w.api, w.issue(1), { now: NOW })).toEqual(["seira-urokai"]);
    expect(w.issue(1).labels).toContain("claimed: agent");
    expect(activeClaims(w.comments[1]).map((each) => each.agent)).toEqual(["seira-lagus"]);
  });

  it("puts the label back when a new claim lands while the label goes", async () => {
    const w = stale();
    const rest = w.api.rest;
    const api = {
      ...w.api,
      async rest(method, path, body) {
        const result = await rest(method, path, body);
        if (method === "DELETE" && path.includes("/labels/")) w.comments[1].push(claimComment(900, "seira-lagus", new Date(NOW.getTime() + 60_000)));
        return result;
      },
    };
    expect(await expireAgentClaims(api, w.issue(1), { now: NOW })).toEqual(["seira-urokai"]);
    expect(w.issue(1).labels).toContain("claimed: agent");
  });

  it("removes the label when no claim is left", async () => {
    const w = stale();
    expect(await expireAgentClaims(w.api, w.issue(1), { now: NOW })).toEqual(["seira-urokai"]);
    expect(w.issue(1).labels).toEqual(["P1"]);
  });

  it("adds the label again when it goes while a claim writes", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"])] });
    w.afterComment = (number, world) => {
      world.issue(number).labels = world.issue(number).labels.filter((each) => each !== "claimed: agent");
    };
    expect(await claim(w.api, { number: 1, agent: "seira-lagus", now: NOW, caller: "github-actions[bot]" })).toEqual({ status: "claimed" });
    expect(w.issue(1).labels).toContain("claimed: agent");
  });

  it("keeps the label of an orphan release when a claim lands while the label goes", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1", "claimed: agent"])] });
    const rest = w.api.rest;
    const api = {
      ...w.api,
      async rest(method, path, body) {
        const result = await rest(method, path, body);
        if (method === "DELETE" && path.includes("/labels/")) (w.comments[1] ??= []).push(claimComment(900, "seira-lagus", NOW));
        return result;
      },
    };
    expect(await release(api, { number: 1, agent: "seira-urokai" })).toMatchObject({ status: "released" });
    expect(w.issue(1).labels).toContain("claimed: agent");
  });
});

describe("concurrent claims", () => {
  const together = (w, runs) => {
    let arrived = 0;
    let open;
    const gate = new Promise((resolve) => {
      open = resolve;
    });
    const rest = w.api.rest;
    const api = {
      ...w.api,
      async rest(method, path, body) {
        if (method === "POST" && path.endsWith("/labels")) {
          arrived += 1;
          if (arrived === runs.length) open();
          await gate;
        }
        return rest(method, path, body);
      },
    };
    return Promise.all(runs.map(([number, agent]) => claim(api, { number, agent, now: NOW })));
  };
  const loserOf = (results, numbers) => numbers[results.findIndex((each) => each.status === "lost")];

  it("keeps the agent limit when one agent claims two issues at once", async () => {
    const w = makeWorld({
      issues: [issue(1, ["P1"]), issue(2, ["P1"]), issue(3, ["P1", "claimed: agent"]), issue(4, ["P1", "claimed: agent"])],
      comments: { 3: [claimComment(1, "seira-lagus", ago(1))], 4: [claimComment(2, "seira-lagus", ago(1))] },
    });
    const results = await together(w, [[1, "seira-lagus"], [2, "seira-lagus"]]);
    expect(results.map((each) => each.status).sort()).toEqual(["claimed", "lost"]);
    expect(results.find((each) => each.status === "lost").reason).toBe("agent limit: seira-lagus already has 3 open items");
    const loser = loserOf(results, [1, 2]);
    expect(w.issue(loser).labels).toEqual(["P1"]);
    expect(activeClaims(w.comments[loser] ?? [])).toEqual([]);
  });

  it("keeps the area limit when two agents claim in one area at once", async () => {
    const area = (number, extra = []) => issue(number, ["P2", "area: server", ...extra]);
    const w = makeWorld({
      issues: [area(1), area(2), ...[3, 4, 5, 6].map((number) => area(number, ["claimed: agent"]))],
      comments: {
        3: [claimComment(1, "seira-urokai", ago(1))],
        4: [claimComment(2, "seira-m21", ago(1))],
        5: [claimComment(3, "seira-tao", ago(1))],
        6: [claimComment(4, "seira-kentas", ago(1))],
      },
    });
    const results = await together(w, [[1, "seira-lagus"], [2, "seira-rai"]]);
    expect(results.map((each) => each.status).sort()).toEqual(["claimed", "lost"]);
    expect(results.find((each) => each.status === "lost").reason).toBe("area limit: 5 issues in area: server are in progress");
    expect(w.issue(loserOf(results, [1, 2])).labels).toEqual(["P2", "area: server"]);
  });

  it("keeps both claims when the limits allow them", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"]), issue(2, ["P1"])] });
    const results = await together(w, [[1, "seira-lagus"], [2, "seira-lagus"]]);
    expect(results).toEqual([{ status: "claimed" }, { status: "claimed" }]);
  });
});

describe("claim and release functions", () => {
  const args = { number: 1, agent: "alice.agent", now: NOW, caller: "github-actions[bot]" };

  it("AC-06 claim answers claimed, yours, skip and not an open issue", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"])] });
    expect(await claim(w.api, args)).toEqual({ status: "claimed" });
    expect(await claim(w.api, args)).toEqual({ status: "yours" });
    expect(await claim(w.api, { ...args, agent: "bob.agent" })).toEqual({
      status: "skip",
      reason: "held by another agent (alice.agent)",
    });
    expect(await claim(w.api, { ...args, number: 99 })).toEqual({ status: "skip", reason: "not an open issue" });
  });

  it("AC-06 claim answers lost and removes its own comment when a person took the issue first", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"])] });
    w.afterComment = (number, world) => {
      world.issue(number).labels.push("claimed: human");
    };
    const result = await claim(w.api, args);
    expect(result).toEqual({ status: "lost", reason: "held by a person" });
    expect(w.comments[1]).toEqual([]);
  });

  it("AC-06 release answers released, none and skip", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1"])] });
    expect(await release(w.api, { number: 1, agent: "alice.agent" })).toEqual({ status: "none" });
    await claim(w.api, args);
    expect(await release(w.api, { number: 1, agent: "bob.agent" })).toEqual({
      status: "skip",
      reason: "held by another agent (alice.agent)",
    });
    expect(await release(w.api, { number: 1, agent: "alice.agent" })).toEqual({ status: "released" });
    expect(w.issue(1).labels).not.toContain("claimed: agent");
  });

  it("release with onlyMine keeps a claim label that no claim backs", async () => {
    const w = makeWorld({ issues: [issue(1, ["P1", "claimed: agent"])] });
    expect(await release(w.api, { number: 1, agent: "alice.agent", onlyMine: true })).toEqual({ status: "none" });
    expect(w.issue(1).labels).toContain("claimed: agent");
    expect(await release(w.api, { number: 1, agent: "alice.agent" })).toEqual({ status: "released" });
    expect(w.issue(1).labels).not.toContain("claimed: agent");
  });
});

describe("hint on HTTP 403", () => {
  const forbidden = () => ({
    repository: REPO,
    rest: async () => {
      throw Object.assign(new Error("GitHub call failed: POST /repos/example/repo/issues/1/labels (exit 1)"), { status: 403 });
    },
    graphql: async () => ({ viewer: { login: "seira-lagus[bot]" } }),
  });

  it("AC-07 prints a hint and keeps exit code 2", async () => {
    for (const command of ["claim", "release"]) {
      const err = [];
      const code = await main([command, "1", "--agent", "seira-lagus", "--repo", REPO], {
        api: forbidden(),
        error: (line) => err.push(line),
        log: () => {},
        now: () => NOW,
      });
      expect(code).toBe(2);
      expect(err).toHaveLength(2);
      expect(err[0]).toMatch(/^error: GitHub call failed/);
      expect(err[1]).toContain("/take agent");
      expect(err[1]).toContain("/untake agent");
    }
  });

  it("AC-07 prints no hint for another status", async () => {
    const err = [];
    const api = {
      repository: REPO,
      rest: async () => {
        throw Object.assign(new Error("GitHub call failed"), { status: 500 });
      },
      graphql: async () => ({ viewer: { login: "seira-lagus[bot]" } }),
    };
    const code = await main(["release", "1", "--agent", "seira-lagus", "--repo", REPO], {
      api,
      error: (line) => err.push(line),
      log: () => {},
      now: () => NOW,
    });
    expect(code).toBe(2);
    expect(err).toEqual(["error: GitHub call failed"]);
  });
});
