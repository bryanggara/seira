#!/usr/bin/env node
// Lets an AI agent pick an issue that no person holds, and mark it as taken.
//
//   node scripts/agent-pick.mjs list [--agent NAME] [--label NAME]... [--json]
//   node scripts/agent-pick.mjs check <number> [--agent NAME]
//   node scripts/agent-pick.mjs claim <number> --agent NAME
//   node scripts/agent-pick.mjs release <number> --agent NAME
//   node scripts/agent-pick.mjs sweep
//
// Every command takes --repo OWNER/NAME (default: GITHUB_REPOSITORY, else seira-bot/seira).
// Exit codes: 0 done, 1 not allowed, 2 usage or GitHub failure, 3 lost a claim race.
// The script reaches GitHub through `gh`, so the login of the caller applies.
// Names that end in .agent belong to /take agent comments: claim and release refuse them.
// AGENT_PICK_AGENT_LOGINS holds extra accounts, comma-separated, whose pull requests count as agent pull requests.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const HOUR = 3_600_000;
const WINDOW_HOURS = 24;
const CLAIM_HOURS = 24;
const AGENT_LIMIT = 3;
const QUEUE_LIMIT = 10;
const AREA_LIMIT = 5;
const BLOCKED = "blocked";
const DEFAULT_REPOSITORY = "seira-bot/seira";
const PRIORITIES = ["P0", "P1", "P2", "P3"];
const SIZES = ["size: XS", "size: S", "size: M", "size: L", "size: XL"];
const RESTRICTED = new Set(["size: L", "size: XL", "needs-split", "needs-security-review", "area: ci"]);
const HUMAN_WINDOW = "human-window";
const AGENT_READY = "agent-ready";
const CLAIMED_HUMAN = "claimed: human";
const CLAIMED_AGENT = "claimed: agent";
const AGENT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,44}(\[bot\])?$/;
const MARKER = /^<!-- agent-pick:(claim|release) agent=([A-Za-z0-9][A-Za-z0-9._-]{0,44}(?:\[bot\])?) -->$/;
export const WORKFLOW_LOGIN = "github-actions[bot]";
const DELEGATED = /\.agent$/i;
const WRITER_ROLES = new Set(["admin", "maintain", "write", "triage"]);
const MAINTAINER_ROLES = new Set(["admin", "maintain"]);

class UsageError extends Error {}

export const isAgentName = (name) => AGENT_NAME.test(String(name ?? ""));

export const isDelegatedName = (name) => DELEGATED.test(String(name ?? ""));

export const marker = (kind, agent) => `<!-- agent-pick:${kind} agent=${agent} -->`;

export const claimText = (agent) =>
  `${marker("claim", agent)}\nAn AI agent (${agent}) works on this issue now. The agent releases it if it stops without a pull request.`;

export const releaseText = (agent) =>
  `${marker("release", agent)}\nThe AI agent (${agent}) stopped without a pull request. The issue is free again.`;

export const expiredText = (agent) =>
  `${marker("release", agent)}\nThe claim of the AI agent (${agent}) expired because no pull request came in. The issue is free again.`;

export function normalizeLogin(login) {
  return String(login ?? "")
    .toLowerCase()
    .replace(/^app\//, "")
    .replace(/\[bot\]$/, "");
}

const sameAgent = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

export function isAgentPr(pr, agentLogins = new Set()) {
  const author = pr.author;
  if (!author) return false;
  return author.__typename === "Bot" || agentLogins.has(normalizeLogin(author.login));
}

export function parseMarker(body) {
  const first = String(body ?? "").split(/\r?\n/, 1)[0];
  const match = MARKER.exec(first);
  return match ? { kind: match[1], agent: match[2] } : null;
}

// Anyone can comment on a public issue. Only bots and accounts with a link to the repository can ask for a claim.
const OUTSIDE = new Set(["NONE", "FIRST_TIMER", "FIRST_TIME_CONTRIBUTOR", "MANNEQUIN"]);

export const trustedComment = (comment) =>
  comment.user?.type === "Bot" || !OUTSIDE.has(comment.author_association ?? "NONE");

const authorOf = (comment) => String(comment.user?.login ?? "").toLowerCase();
const isBot = (comment) => comment.user?.type === "Bot";

// Security invariant: a claim or release record counts only from a bot (an app that an owner installed on the
// repository) or from an account that can change issue labels. The role comes from the repository permission, not
// the comment association: GitHub shows a private organization member as CONTRIBUTOR to most readers. GitHub answers
// the permission only to a caller with push access. For other callers the role is unknown: a claim from that account
// holds the issue, and its release of a claim of another account does not count. Any other failure of the role lookup
// stops the run before a write, so a fault cannot make a record count. Only the claims workflow can claim
// a name that ends in .agent. A release counts only from the account that posted the claim,
// from a maintainer, or from the claims workflow once the claim is 24 hours old. The claims workflow posts that expiry
// only when no open pull request closes the issue. A claim of another agent also ends a claim that was 24 hours old
// when the new claim came in, so a stale claim never holds the issue against a new claim. An edit keeps the old comment
// time, so an edited comment never counts.
const edited = (comment) =>
  comment.updated_at !== undefined && new Date(comment.updated_at).getTime() > new Date(comment.created_at).getTime();

const UNKNOWN_ROLE = "unknown";

const countsAsRecord = (comment, roles) => {
  if (isBot(comment)) return true;
  const role = roles.get(authorOf(comment));
  return WRITER_ROLES.has(role) || role === UNKNOWN_ROLE;
};

const mayRelease = (claim, comment, roles) =>
  authorOf(comment) === claim.by ||
  MAINTAINER_ROLES.has(roles.get(authorOf(comment))) ||
  (authorOf(comment) === WORKFLOW_LOGIN && isStale(claim.at, new Date(comment.created_at)));

export function activeClaims(comments, roles = new Map()) {
  const ordered = [...comments].sort((a, b) => new Date(a.created_at) - new Date(b.created_at) || a.id - b.id);
  let active = [];
  for (const comment of ordered) {
    if (!countsAsRecord(comment, roles) || edited(comment)) continue;
    const parsed = parseMarker(comment.body);
    if (!parsed) continue;
    const index = active.findIndex((claim) => sameAgent(claim.agent, parsed.agent));
    if (parsed.kind === "claim") {
      if (index !== -1 || (isDelegatedName(parsed.agent) && authorOf(comment) !== WORKFLOW_LOGIN)) continue;
      const at = new Date(comment.created_at);
      active = active.filter((claim) => !isStale(claim.at, at));
      active.push({ agent: parsed.agent, at, commentId: comment.id, by: authorOf(comment) });
    } else if (index !== -1 && mayRelease(active[index], comment, roles)) {
      active.splice(index, 1);
    }
  }
  return active;
}

export const priorityOf = (labels) => PRIORITIES.find((priority) => labels.includes(priority)) ?? null;
export const sizeOf = (labels) => SIZES.find((size) => labels.includes(size)) ?? null;
const isRestricted = (labels) => labels.some((name) => RESTRICTED.has(name));
const areasOf = (labels) => labels.filter((name) => name.startsWith("area: "));

const pad = (value) => String(value).padStart(2, "0");

export function formatUtc(date) {
  const day = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  return `${day} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
}

const isStale = (time, now) => time !== null && now.getTime() - time.getTime() >= CLAIM_HOURS * HOUR;

function windowCanApply(issue) {
  const priority = priorityOf(issue.labels);
  return (
    (priority === "P2" || priority === "P3") && !issue.labels.includes(AGENT_READY) && !isRestricted(issue.labels)
  );
}

function holdReason(issue, linkedOpenPrs) {
  if (issue.labels.includes(HUMAN_WINDOW)) return "human window: open to people only";
  if (issue.labels.includes(CLAIMED_HUMAN) || issue.assignees.length > 0) return "held by a person";
  if (issue.labels.includes(BLOCKED)) return "blocked: the issue waits for something else";
  if (issue.subIssues > 0) return "has sub-issues: take one of its sub-issues instead";
  if (priorityOf(issue.labels) === null) return "not triaged";
  if (linkedOpenPrs.length > 0) return `open pull request #${linkedOpenPrs[0]}`;
  return null;
}

export function needsDetail(issue, { usesWindow = false, linkedOpenPrs = [] } = {}) {
  const claimed = issue.labels.includes(CLAIMED_AGENT);
  const windowPossible = usesWindow && holdReason(issue, linkedOpenPrs) === null && windowCanApply(issue);
  return { comments: claimed, events: claimed || windowPossible };
}

function windowReason(issue, { usesWindow, windowStart, now }) {
  if (!usesWindow || !windowCanApply(issue)) return null;
  const start = windowStart ?? new Date(issue.created_at);
  const end = new Date(start.getTime() + WINDOW_HOURS * HOUR);
  return now.getTime() < end.getTime() ? `human window: open to people until ${formatUtc(end)}` : null;
}

export function evaluate(issue, ctx) {
  const held = holdReason(issue, ctx.linkedOpenPrs ?? []);
  if (held) return { free: false, reason: held };
  const claimed = issue.labels.includes(CLAIMED_AGENT);
  if (claimed) {
    const owner = ctx.claims?.[0] ?? null;
    if (owner && ctx.agent && sameAgent(owner.agent, ctx.agent)) return { free: true, reason: "yours" };
    if (!isStale(owner?.at ?? ctx.claimLabeledAt ?? null, ctx.now)) {
      return { free: false, reason: `held by another agent (${owner?.agent ?? "unknown"})` };
    }
  }
  const window = windowReason(issue, ctx);
  if (window) return { free: false, reason: window };
  return claimed ? { free: true, reason: "stale agent claim" } : { free: true };
}

export function rank(a, b) {
  const ready = Number(b.labels.includes(AGENT_READY)) - Number(a.labels.includes(AGENT_READY));
  if (ready !== 0) return ready;
  const slot = (labels, list) => {
    const index = list.findIndex((name) => labels.includes(name));
    return index === -1 ? list.length : index;
  };
  return (
    slot(a.labels, PRIORITIES) - slot(b.labels, PRIORITIES) ||
    slot(a.labels, SIZES) - slot(b.labels, SIZES) ||
    a.number - b.number
  );
}

// A pull request from alice that closes an issue of alice.agent is the work of that agent. Each claimed issue counts
// one such pull request, so one person cannot fill the queue or an area with many pull requests.
function delegatedPrs(prs, claimsByIssue, agentLogins) {
  const counted = new Set();
  const result = [];
  for (const pr of [...prs].sort((a, b) => Number(a.isDraft) - Number(b.isDraft))) {
    if (isAgentPr(pr, agentLogins) || !pr.author?.login) continue;
    const name = `${normalizeLogin(pr.author.login)}.agent`;
    const closes = pr.closes.filter(
      (number) => !counted.has(number) && sameAgent(claimsByIssue.get(number)?.claims?.[0]?.agent ?? "", name),
    );
    if (closes.length === 0) continue;
    for (const number of closes) counted.add(number);
    result.push({ ...pr, closes });
  }
  return result;
}

export function wipBlock({ issue, agent, by = null, issues, prs, claimsByIssue, agentLogins = new Set(), now }) {
  if (priorityOf(issue.labels) === "P0") return null;
  const agentPrs = [...prs.filter((pr) => isAgentPr(pr, agentLogins)), ...delegatedPrs(prs, claimsByIssue, agentLogins)];

  if (agent) {
    const mine = new Set();
    for (const [number, entry] of claimsByIssue) {
      const owner = entry.claims?.[0];
      if (owner && sameAgent(owner.agent, agent) && (by === null || owner.by === by)) mine.add(number);
    }
    let count = mine.size;
    for (const pr of agentPrs) {
      if (normalizeLogin(pr.author.login) !== normalizeLogin(agent)) continue;
      if (!pr.closes.some((number) => mine.has(number))) count += 1;
    }
    if (count >= AGENT_LIMIT) return `agent limit: ${agent} already has ${count} open items`;
  }

  const waiting = agentPrs.filter((pr) => !pr.isDraft).length;
  if (waiting >= QUEUE_LIMIT) return `queue limit: ${waiting} agent pull requests wait for merge`;

  const inProgress = (other) => {
    if (agentPrs.some((pr) => pr.closes.includes(other.number))) return true;
    if (!other.labels.includes(CLAIMED_AGENT)) return false;
    const entry = claimsByIssue.get(other.number);
    const time = entry?.claims?.[0]?.at ?? entry?.claimLabeledAt ?? null;
    return !isStale(time, now);
  };
  if (priorityOf(issue.labels) === "P1") return null;
  for (const area of areasOf(issue.labels)) {
    const count = issues.filter((other) => other.number !== issue.number && other.labels.includes(area) && inProgress(other)).length;
    if (count >= AREA_LIMIT) return `area limit: ${count} issues in ${area} are in progress`;
  }
  return null;
}

export function createGhApi({ repository, run }) {
  const exec =
    run ??
    ((args, input) =>
      execFileSync("gh", args, { input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"] }));

  function call(method, path, args, input) {
    let stdout;
    try {
      stdout = exec(args, input);
    } catch (cause) {
      const http = /HTTP (\d{3})/.exec(String(cause?.stderr ?? ""));
      const error = new Error(`GitHub call failed: ${method} ${path} (exit ${cause?.status ?? "unknown"})`);
      if (http) error.status = Number(http[1]);
      error.detail = String(cause?.stderr ?? "");
      throw error;
    }
    const text = String(stdout ?? "").trim();
    return text === "" ? null : JSON.parse(text);
  }

  return {
    repository,
    rest(method, path, body) {
      const args = ["api", "-X", method, path, "-H", "Accept: application/vnd.github+json"];
      if (body !== undefined) args.push("--input", "-");
      return call(method, path, args, body === undefined ? undefined : JSON.stringify(body));
    },
    graphql(query, variables) {
      const answer = call("POST", "graphql", ["api", "graphql", "--input", "-"], JSON.stringify({ query, variables }));
      if (answer?.errors?.length) throw new Error("GitHub call failed: POST graphql (GraphQL error)");
      return answer?.data ?? null;
    },
  };
}

async function listAll(api, path) {
  const separator = path.includes("?") ? "&" : "?";
  const all = [];
  for (let page = 1; ; page += 1) {
    const items = await api.rest("GET", `${path}${separator}per_page=100&page=${page}`);
    all.push(...items);
    if (items.length < 100) return all;
  }
}

export function normalizeIssue(raw) {
  return {
    number: raw.number,
    title: raw.title,
    labels: (raw.labels ?? []).map((label) => (typeof label === "string" ? label : label.name)),
    assignees: (raw.assignees ?? []).map((assignee) => assignee.login),
    created_at: raw.created_at,
    subIssues: raw.sub_issues_summary?.total ?? 0,
  };
}

const PRS_QUERY = `query($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 100, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes { number isDraft author { login __typename } labels(first: 20) { nodes { name } } closingIssuesReferences(first: 25) { nodes { number } } }
    }
  }
}`;

async function loadPrs(api) {
  const [owner, name] = api.repository.split("/");
  const prs = [];
  let cursor = null;
  for (;;) {
    const data = await api.graphql(PRS_QUERY, { owner, name, cursor });
    const page = data.repository.pullRequests;
    for (const node of page.nodes) {
      prs.push({
        number: node.number,
        isDraft: node.isDraft,
        author: node.author,
        stalled: (node.labels?.nodes ?? []).some((label) => label.name === "stalled"),
        closes: (node.closingIssuesReferences?.nodes ?? []).map((issue) => issue.number),
      });
    }
    if (!page.pageInfo.hasNextPage) return prs;
    cursor = page.pageInfo.endCursor;
  }
}

async function usesHumanWindow(api) {
  try {
    await api.rest("GET", `/repos/${api.repository}/labels/${HUMAN_WINDOW}`);
    return true;
  } catch (error) {
    if (error.status === 404) return false;
    throw error;
  }
}

const eventTime = (event) => new Date(event.created_at);

const roleCache = new WeakMap();

async function roleOf(api, login) {
  try {
    const answer = await api.rest("GET", `/repos/${api.repository}/collaborators/${encodeURIComponent(login)}/permission`);
    return answer?.role_name ?? "none";
  } catch (error) {
    if (error.status === 404) return "none";
    if (error.status === 403 && /must have push access/i.test(error.detail ?? "")) return UNKNOWN_ROLE;
    throw error;
  }
}

async function rolesFor(api, comments) {
  const roles = roleCache.get(api) ?? new Map();
  roleCache.set(api, roles);
  for (const comment of comments) {
    const login = authorOf(comment);
    if (login === "" || isBot(comment) || roles.has(login) || !parseMarker(comment.body)) continue;
    roles.set(login, await roleOf(api, login));
  }
  return roles;
}

const claimsFrom = async (api, comments) => activeClaims(comments, await rolesFor(api, comments));

async function loadDetail(api, issue, need) {
  const base = `/repos/${api.repository}/issues/${issue.number}`;
  const detail = { claims: null, windowStart: null, claimLabeledAt: null };
  if (need.comments) detail.claims = await claimsFrom(api, await listAll(api, `${base}/comments`));
  if (need.events) {
    const labeled = (await listAll(api, `${base}/events`)).filter((event) => event.event === "labeled" && event.label);
    const starts = labeled.filter((event) => event.label.name === "P2" || event.label.name === "P3").map(eventTime);
    if (starts.length > 0) detail.windowStart = new Date(Math.min(...starts));
    const claimed = labeled.filter((event) => event.label.name === CLAIMED_AGENT).map(eventTime);
    if (claimed.length > 0) detail.claimLabeledAt = new Date(Math.max(...claimed));
  }
  return detail;
}

const openIssues = async (api) =>
  (await listAll(api, `/repos/${api.repository}/issues?state=open`)).filter((raw) => !raw.pull_request).map(normalizeIssue);

async function loadData(api) {
  const issues = await openIssues(api);
  const prs = await loadPrs(api);
  const usesWindow = await usesHumanWindow(api);
  const details = new Map();
  for (const issue of issues) {
    const linkedOpenPrs = linkedPrs(prs, issue.number);
    const need = needsDetail(issue, { usesWindow, linkedOpenPrs });
    if (need.comments || need.events) details.set(issue.number, await loadDetail(api, issue, need));
  }
  return { issues, prs, usesWindow, details };
}

const linkedPrs = (prs, number) => prs.filter((pr) => !pr.stalled && pr.closes.includes(number)).map((pr) => pr.number);

function claimsByIssueOf(data) {
  const map = new Map();
  for (const issue of data.issues) {
    if (!issue.labels.includes(CLAIMED_AGENT)) continue;
    const detail = data.details.get(issue.number);
    map.set(issue.number, { claims: detail?.claims ?? [], claimLabeledAt: detail?.claimLabeledAt ?? null });
  }
  return map;
}

function judge(issue, data, { agent, now, agentLogins, account = null }) {
  const detail = data.details.get(issue.number);
  const ctx = {
    now,
    agent,
    usesWindow: data.usesWindow,
    windowStart: detail?.windowStart ?? null,
    linkedOpenPrs: linkedPrs(data.prs, issue.number),
    claims: detail?.claims ?? null,
    claimLabeledAt: detail?.claimLabeledAt ?? null,
  };
  const verdict = evaluate(issue, ctx);
  if (!verdict.free || verdict.reason === "yours") return { ...verdict, ctx };
  const blocked = wipBlock({
    issue,
    agent,
    by: account,
    issues: data.issues,
    prs: data.prs,
    claimsByIssue: claimsByIssueOf(data),
    agentLogins,
    now,
  });
  return blocked ? { free: false, reason: blocked, ctx } : { ...verdict, ctx };
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = { command, positional: [], labels: [], json: false, agent: null, repo: null };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--json") options.json = true;
    else if (arg === "--agent" || arg === "--repo" || arg === "--label") {
      const value = rest[i + 1];
      if (value === undefined || value.startsWith("--")) throw new UsageError(`${arg} needs a value.`);
      i += 1;
      if (arg === "--label") options.labels.push(value);
      else options[arg.slice(2)] = value;
    } else if (arg.startsWith("--")) throw new UsageError(`Unknown option ${arg}.`);
    else options.positional.push(arg);
  }
  if (options.agent !== null && !AGENT_NAME.test(options.agent)) throw new UsageError("Invalid --agent name.");
  return options;
}

function issueNumber(options) {
  const [value] = options.positional;
  if (options.positional.length !== 1 || !/^[1-9]\d{0,9}$/.test(value)) throw new UsageError("Give one issue number.");
  return Number(value);
}

function requireAgent(options) {
  if (!options.agent) throw new UsageError("This command needs --agent NAME.");
  if (isDelegatedName(options.agent)) {
    throw new UsageError("A name that ends in .agent changes only through a /take agent or /untake agent comment on the issue.");
  }
  return options.agent;
}

const issuePath = (api, number) => `/repos/${api.repository}/issues/${number}`;
const postComment = (api, number, body) => api.rest("POST", `${issuePath(api, number)}/comments`, { body });
const claimsOn = async (api, number) => claimsFrom(api, await listAll(api, `${issuePath(api, number)}/comments`));
const deleteComment = (api, comment) => api.rest("DELETE", `/repos/${api.repository}/issues/comments/${comment.id}`);

// GET /user answers 403 to a GitHub App installation token. The GraphQL viewer works for apps and people.
const viewerLogin = (api) =>
  Promise.resolve()
    .then(() => api.graphql("query { viewer { login } }", {}))
    .then((data) => data?.viewer?.login ?? null, () => null);

// A claim belongs to the account that posted it. The claims workflow posts every claim of alice.agent, and the name
// binds it to alice. Without a known caller, nothing confirms the claim.
function claimAccount(caller, agent) {
  if (caller === null) return null;
  const login = caller.toLowerCase();
  return isDelegatedName(agent) && sameAgent(agent, `${login}.agent`) ? WORKFLOW_LOGIN : login;
}

const UNCONFIRMED = "the account could not be confirmed, so try again later";

const callerOf = (api, caller) => (caller === undefined ? viewerLogin(api) : Promise.resolve(caller));

function ownerConflict(verdict, account) {
  if (account === null) return UNCONFIRMED;
  return verdict.ctx.claims?.[0]?.by === account ? null : "held by another account";
}

const verdictReason = (verdict, account) =>
  verdict.reason === "yours" ? ownerConflict(verdict, account) : verdict.free ? null : verdict.reason;

// A claim can land while the label goes. Read the claims after each step, and put the label back for a new claim.
async function dropClaimLabel(api, number) {
  if ((await claimsOn(api, number)).length > 0) return;
  await removeClaimLabel(api, number);
  if ((await claimsOn(api, number)).length > 0) await api.rest("POST", `${issuePath(api, number)}/labels`, { labels: [CLAIMED_AGENT] });
}

async function removeClaimLabel(api, number) {
  try {
    await api.rest("DELETE", `${issuePath(api, number)}/labels/${encodeURIComponent(CLAIMED_AGENT)}`);
  } catch (error) {
    if (error.status !== 404) throw error;
  }
}

async function runList(api, options, run) {
  const data = await loadData(api);
  const account = run.agent ? claimAccount(await viewerLogin(api), run.agent) : null;
  const pool = data.issues.filter((issue) => options.labels.every((label) => issue.labels.includes(label)));
  const free = [];
  const skipped = [];
  for (const issue of pool) {
    const reason = verdictReason(judge(issue, data, { ...run, account }), account);
    if (reason === null) free.push(issue);
    else skipped.push({ number: issue.number, reason });
  }
  free.sort(rank);
  const wip = wipBlock({
    issue: { number: 0, labels: [] },
    agent: run.agent,
    by: account,
    issues: data.issues,
    prs: data.prs,
    claimsByIssue: claimsByIssueOf(data),
    agentLogins: run.agentLogins,
    now: run.now,
  });
  const view = (issue) => ({
    number: issue.number,
    title: issue.title,
    priority: priorityOf(issue.labels),
    size: sizeOf(issue.labels)?.slice("size: ".length) ?? null,
    agentReady: issue.labels.includes(AGENT_READY),
  });
  if (options.json) {
    run.log(JSON.stringify({ free: free.map(view), skipped, wip }));
    return 0;
  }
  for (const issue of free) {
    const item = view(issue);
    run.log(`#${item.number} ${item.priority} ${item.size ?? "-"} ${item.title}`);
  }
  if (wip) run.log(`limit: ${wip}`);
  const groups = new Map();
  for (const item of skipped) groups.set(item.reason, [...(groups.get(item.reason) ?? []), item.number]);
  for (const [reason, numbers] of groups) run.log(`skipped: ${reason}: ${numbers.map((n) => `#${n}`).join(", ")}`);
  return 0;
}

async function runCheck(api, options, run) {
  const number = issueNumber(options);
  const data = await loadData(api);
  const issue = data.issues.find((each) => each.number === number);
  if (!issue) {
    run.log(`skip: #${number}: not an open issue`);
    return 1;
  }
  const account = run.agent ? claimAccount(await viewerLogin(api), run.agent) : null;
  const reason = run.agent && account === null ? UNCONFIRMED : verdictReason(judge(issue, data, { ...run, account }), account);
  if (reason === null) {
    run.log(`free: #${number}`);
    return 0;
  }
  run.log(`skip: #${number}: ${reason}`);
  return 1;
}

export async function claim(api, { number, agent, now, agentLogins = new Set(), eligible = () => null, caller }) {
  const account = claimAccount(await callerOf(api, caller), agent);
  if (account === null) return { status: "skip", reason: UNCONFIRMED };
  const data = await loadData(api);
  const issue = data.issues.find((each) => each.number === number);
  if (!issue) return { status: "skip", reason: "not an open issue" };
  const refused = eligible(issue.labels);
  if (refused !== null) return { status: "skip", reason: refused };
  const verdict = judge(issue, data, { agent, now, agentLogins, account });
  if (!verdict.free) return { status: "skip", reason: verdict.reason };
  if (verdict.reason === "yours") {
    const conflict = ownerConflict(verdict, account);
    return conflict === null ? { status: "yours" } : { status: "skip", reason: conflict };
  }
  const stale = verdict.reason === "stale agent claim" ? verdict.ctx.claims?.[0] : undefined;
  if (stale) {
    const waiting = { status: "skip", reason: `held by another agent (${stale.agent}) until the hourly sweep ends the old claim` };
    if (account !== WORKFLOW_LOGIN) return waiting;
    const expiry = await postComment(api, number, expiredText(stale.agent));
    if ((await claimsOn(api, number)).some((each) => each.commentId === stale.commentId)) {
      await deleteComment(api, expiry);
      return waiting;
    }
  }
  await api.rest("POST", `${issuePath(api, number)}/labels`, { labels: [CLAIMED_AGENT] });
  const posted = await postComment(api, number, claimText(agent));
  const reason = await claimConflict(api, { number, posted, agent, account, now, agentLogins, eligible }).catch(
    () => "the check did not finish, so try again later",
  );
  if (reason === null) return { status: "claimed" };
  await deleteComment(api, posted);
  await dropClaimLabel(api, number);
  return { status: "lost", reason };
}

// Every rule of the first check runs again after the write, on fresh data.
async function claimConflict(api, { number, posted, agent, account, now, agentLogins, eligible }) {
  const raw = await api.rest("GET", issuePath(api, number));
  if (raw?.state !== "open") return "not an open issue";
  const current = normalizeIssue(raw);
  const refused = eligible(current.labels);
  if (refused !== null) return refused;
  const prs = await loadPrs(api);
  const held = holdReason(current, linkedPrs(prs, number));
  if (held) return held;
  const window = await windowAtClaim(api, current, now);
  if (window) return window;
  const owner = (await claimsOn(api, number))[0] ?? null;
  if (!owner) return "held by another agent (unknown)";
  if (!sameAgent(owner.agent, agent)) return `held by another agent (${owner.agent})`;
  if (owner.commentId !== posted?.id || owner.by !== account) return "held by another account";
  const blocked = await limitAtClaim(api, { issue: current, claimed: owner, agent, now, agentLogins, prs });
  if (blocked === null && !current.labels.includes(CLAIMED_AGENT)) {
    await api.rest("POST", `${issuePath(api, number)}/labels`, { labels: [CLAIMED_AGENT] });
  }
  return blocked;
}

async function windowAtClaim(api, issue, now) {
  const usesWindow = await usesHumanWindow(api);
  if (!usesWindow || !windowCanApply(issue)) return null;
  const { windowStart } = await loadDetail(api, issue, { comments: false, events: true });
  return windowReason(issue, { usesWindow, windowStart, now });
}

// Concurrent claims each pass the limits before they write. Each claim counts only the claims that came before it
// (comment time, then comment id), so the later one rolls back.
async function limitAtClaim(api, { issue, claimed, agent, now, agentLogins, prs }) {
  if (priorityOf(issue.labels) === "P0") return null;
  const before = (each) =>
    each.at.getTime() < claimed.at.getTime() || (each.at.getTime() === claimed.at.getTime() && each.commentId < claimed.commentId);
  const issues = await openIssues(api);
  const view = [];
  const claimsByIssue = new Map();
  for (const other of issues) {
    if (other.number === issue.number || !other.labels.includes(CLAIMED_AGENT)) {
      view.push(other);
      continue;
    }
    const claims = await claimsOn(api, other.number);
    let labeledAt = null;
    if (claims.length === 0) {
      labeledAt = (await loadDetail(api, other, { comments: false, events: true })).claimLabeledAt;
      if (labeledAt !== null && labeledAt.getTime() >= claimed.at.getTime()) labeledAt = null;
    }
    const earlier = claims.filter(before);
    if (earlier.length === 0 && labeledAt === null) {
      view.push({ ...other, labels: other.labels.filter((name) => name !== CLAIMED_AGENT) });
      continue;
    }
    view.push(other);
    claimsByIssue.set(other.number, { claims: earlier, claimLabeledAt: labeledAt });
  }
  return wipBlock({ issue, agent, by: claimed.by, issues: view, prs, claimsByIssue, agentLogins, now });
}

async function mayReleaseAs(api, claim, account) {
  if (claim.by === account) return true;
  return !account.endsWith("[bot]") && MAINTAINER_ROLES.has(await roleOf(api, account));
}

export async function release(api, { number, agent, onlyMine = false, caller }) {
  const account = claimAccount(await callerOf(api, caller), agent);
  if (account === null) return { status: "skip", reason: UNCONFIRMED };
  const issue = normalizeIssue(await api.rest("GET", issuePath(api, number)));
  const claims = await claimsOn(api, number);
  const owner = claims[0] ?? null;
  if (owner && !sameAgent(owner.agent, agent)) return { status: "skip", reason: `held by another agent (${owner.agent})` };
  const held = claims.find((each) => sameAgent(each.agent, agent));
  if (held && !(await mayReleaseAs(api, held, account))) return { status: "skip", reason: "another account holds this claim" };
  if (held) {
    const posted = await postComment(api, number, releaseText(agent));
    if ((await claimsOn(api, number)).some((each) => sameAgent(each.agent, agent))) {
      await deleteComment(api, posted);
      return { status: "skip", reason: "another account holds this claim" };
    }
    await dropClaimLabel(api, number);
  } else if (!onlyMine && claims.length === 0 && issue.labels.includes(CLAIMED_AGENT)) {
    await dropClaimLabel(api, number);
  } else {
    return { status: "none" };
  }
  return { status: "released" };
}

async function runClaim(api, options, run) {
  const number = issueNumber(options);
  const agent = requireAgent(options);
  const caller = await viewerLogin(api);
  const result = await claim(api, { number, agent, now: run.now, agentLogins: run.agentLogins, caller });
  if (result.status === "skip") {
    run.log(`skip: #${number}: ${result.reason}`);
    return 1;
  }
  if (result.status === "yours") {
    run.log(`already yours: #${number}`);
    return 0;
  }
  if (result.status === "lost") {
    run.log(`lost: #${number}: ${result.reason}`);
    return 3;
  }
  run.log(`claimed: #${number}`);
  return 0;
}

async function runRelease(api, options, run) {
  const number = issueNumber(options);
  const agent = requireAgent(options);
  const result = await release(api, { number, agent });
  if (result.status === "skip") {
    run.log(`skip: #${number}: ${result.reason}`);
    return 1;
  }
  if (result.status === "none") {
    run.log(`nothing to release: #${number}`);
    return 0;
  }
  run.log(`released: #${number}`);
  return 0;
}

export async function expireAgentClaims(api, issue, { now }) {
  const claims = (await loadDetail(api, issue, { comments: true, events: false })).claims;
  const expired = claims.filter((claim) => isStale(claim.at, now));
  if (claims.length === 0) {
    const { claimLabeledAt } = await loadDetail(api, issue, { comments: false, events: true });
    if (!isStale(claimLabeledAt, now)) return null;
  } else if (expired.length === 0) return null;
  const posted = [];
  for (const claim of expired) posted.push({ claim, comment: await postComment(api, issue.number, expiredText(claim.agent)) });
  const left = posted.length > 0 ? await claimsOn(api, issue.number) : [];
  const ended = [];
  for (const { claim, comment } of posted) {
    if (left.some((each) => each.commentId === claim.commentId)) await deleteComment(api, comment);
    else ended.push(claim.agent);
  }
  if (posted.length > 0 && ended.length === 0) return null;
  await dropClaimLabel(api, issue.number);
  return ended;
}

async function runSweep(api, run) {
  const issues = (await openIssues(api)).filter((issue) => issue.labels.includes(CLAIMED_AGENT));
  const prs = await loadPrs(api);
  let failures = 0;
  for (const issue of issues) {
    if (linkedPrs(prs, issue.number).length > 0) continue;
    try {
      const agents = await expireAgentClaims(api, issue, run);
      if (agents) run.log(`released: #${issue.number} (${agents.join(", ") || "unknown"})`);
    } catch (error) {
      failures += 1;
      run.error(`failed: #${issue.number}: ${error.message}`);
    }
  }
  return failures > 0 ? 2 : 0;
}

export async function main(argv, deps = {}) {
  const env = deps.env ?? process.env;
  const run = {
    now: (deps.now ?? (() => new Date()))(),
    log: deps.log ?? ((line) => console.log(line)),
    error: deps.error ?? ((line) => console.error(line)),
    agent: null,
    agentLogins: new Set(
      String(env.AGENT_PICK_AGENT_LOGINS ?? "")
        .split(",")
        .map(normalizeLogin)
        .filter(Boolean),
    ),
  };
  try {
    const options = parseArgs(argv);
    const commands = { list: runList, check: runCheck, claim: runClaim, release: runRelease, sweep: runSweep };
    if (!Object.hasOwn(commands, options.command ?? "")) throw new UsageError("Commands: list, check, claim, release, sweep.");
    const repository = options.repo ?? env.GITHUB_REPOSITORY ?? DEFAULT_REPOSITORY;
    if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new UsageError("Invalid --repo.");
    run.agent = options.agent;
    const api = deps.api ?? createGhApi({ repository });
    if (options.command === "sweep") return await runSweep(api, run);
    return await commands[options.command](api, options, run);
  } catch (error) {
    run.error(error instanceof UsageError ? `usage: ${error.message}` : `error: ${error.message}`);
    if (error?.status === 403) {
      run.error("hint: an account that cannot change issue labels claims through a comment: /take agent or /untake agent (see CONTRIBUTING.md).");
    }
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
