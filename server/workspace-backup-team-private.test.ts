import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";

import { CLOUD_OUTSIDE_KEY } from "./cloud-sharing.ts";
import { openRuntimeStore } from "./runtime/store.ts";
import type { Workflow, WorkflowRun } from "../shared/workflows.ts";
import { openWorkflowStore } from "./workflows/store.ts";
import { createWhiteboardHost } from "./host/whiteboard-host.ts";
import type { Assignment } from "./runtime/types.ts";
import { createWorkspaceBackupSnapshot, stagedWorkspaceData, stageWorkspaceBackup } from "./workspace-backup.ts";
import { ensureMemoryIndex } from "./message-db-memory-index.ts";
import { omittedAsTeamPrivate, routinesWithoutTeamPrivate, stripTeamPrivate, TEAM_PRIVATE_NOTE, teamPrivateAttachments, teamPrivateThreads, withoutTeamPrivate } from "./workspace-backup-team-private.ts";

const BOB = "p_bobbobbobbobbobbobbob1";
const PASSWORD = "correct horse battery staple";
const scratch: string[] = [];
const envBefore = process.env.SEIRA_CLOUD_ROLE;
afterEach(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true });
  if (envBefore === undefined) delete process.env.SEIRA_CLOUD_ROLE; else process.env.SEIRA_CLOUD_ROLE = envBefore;
});
const directory = () => { const path = mkdtempSync(join(tmpdir(), "seira-team-export-")); scratch.push(path); return path; };
const json = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value));
const file = (path: string, text = "x") => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, text); };

const assignment = (id: string, threadId: string): Assignment => ({
  id, rootId: id, depth: 0, origin: { kind: "person", source: "chat", quote: "Ship it" }, requester: { kind: "person", threadId },
  assignee: { botId: "bot", destination: { kind: "standing_thread", threadId: `${threadId}-work` } }, mode: "work", reply: "resume", brief: "Ship it",
  status: "completed", outcome: "done", level: "ask", levelSource: "own", executions: 1, restarts: 0, createdAt: 1_000, lastActivityAt: 2_000, finishedAt: 2_000, result: "Built", rework: false, version: 1,
});

/** A Team Cloud's data folder: Bob's private chat with the bot, the bot's main chat, a room, and what each leaves behind. */
function teamData(root: string): void {
  json(join(root, "thread-starters.json"), { "bob-chat": BOB, "room-thread": BOB, "outside-thread": CLOUD_OUTSIDE_KEY });
  json(join(root, "groups.json"), [{ id: "room", threadId: "room-thread", memberIds: ["bot"], tasks: [{ threadId: "room-thread" }] }]);
  json(join(root, "bots.json"), [{ id: "bot", name: "Scout", threadId: "main", avatarUrl: "/api/attachments/avatar.png", tasks: [{ threadId: "main", title: "Scout" }, { threadId: "bob-chat", title: "Bob's" }, { threadId: "outside-thread", title: "Webhook" }] },
    { id: "bobs-own", name: "Seira", threadId: "bobs-own-main", defaultBot: { person: "bob@acme.test" }, tasks: [{ threadId: "bobs-own-main", title: "Seira" }, { threadId: "bobs-inbox", title: "Inbox" }] }]);
  json(join(root, "person-inbox.json"), { items: [{ text: "Bob's inbox line" }] });
  file(join(root, "workspaces", "bobs-own", "MEMORY.md"), "Bob's own bot's notes");
  json(join(root, "config.json"), { language: "en" });
  for (const name of ["bobs.png", "both.png", "unsent.png", "avatar.png", "bobboard.png", "teamboard.png"]) file(join(root, "attachments", name));
  file(join(root, "people", BOB, "uploads.json"), JSON.stringify(["unsent.png", "avatar.png"]));
  file(join(root, "workspaces", "bot", "MEMORY.md"), "team notes");
  file(join(root, "workspaces", `bot--member-${BOB}`, "MEMORY.md"), "Bob's notes");
  file(join(root, "workspaces", "bot--room-room", "MEMORY.md"), "room notes");
  file(join(root, "task-workspaces", "bot", "main", "plan.md"), "shared plan");
  file(join(root, "task-workspaces", "bot", "bob-chat", "draft.md"), "Bob's draft");
  file(join(root, "people", BOB, "about.json"), "{\"aboutMe\":\"interviewing elsewhere\"}");
  const db = new DatabaseSync(join(root, "messages.db"));
  db.exec("CREATE TABLE messages(thread_id TEXT, id TEXT, at INTEGER, role TEXT, kind TEXT, text TEXT, json TEXT, PRIMARY KEY(thread_id,id)); CREATE TABLE thread_state(thread_id TEXT PRIMARY KEY, active_leaf_id TEXT);"
    + " CREATE TABLE chat_followups(id TEXT PRIMARY KEY, kind TEXT, owner_id TEXT, thread_id TEXT, send_id TEXT, status TEXT, payload TEXT);"
    + " CREATE TABLE notification_log(id TEXT PRIMARY KEY, at INTEGER, kind TEXT, bot_id TEXT, bot_name TEXT, thread_id TEXT, group_id TEXT, title TEXT, body TEXT, avatar_url TEXT, for_person TEXT, read INTEGER);");
  ensureMemoryIndex(db);
  db.exec("CREATE TABLE command_receipts(kind TEXT, key TEXT, at INTEGER, result TEXT, PRIMARY KEY (kind, key))");
  db.prepare("INSERT INTO command_receipts VALUES ('memory', 'k', 1, ?)").run("Bob's receipted secret");
  for (const [bot, text] of [["bot", "team notes"], [`bot--member-${BOB}`, "Bob's noted secret"], ["bobs-own", "Bob's own noted secret"]]) {
    db.prepare("INSERT INTO memory_files(bot_id, path, text, mtime_ms, bytes) VALUES (?, 'MEMORY.md', ?, 1, 1)").run(bot!, text!);
  }
  for (const [thread, text] of [["main", "team question"], ["bob-chat", "Bob's secret"], ["bobs-inbox", "Bob's inbox secret"], ["room-thread", "room talk"], ["outside-thread", "webhook event"]]) {
    const attached = thread === "bob-chat" ? ["attachments/bobs.png", "attachments/both.png"] : thread === "main" ? ["attachments/both.png"] : [];
    db.prepare("INSERT INTO messages VALUES (?, ?, 1, 'user', 'text', ?, ?)").run(thread!, `${thread}-m1`, text!, JSON.stringify({ id: `${thread}-m1`, text, attachments: attached.map((path) => ({ path })) }));
    db.prepare("INSERT INTO thread_state VALUES (?, ?)").run(thread, `${thread}-m1`);
    db.prepare("INSERT INTO chat_followups VALUES (?, 'bot', 'bot', ?, 's', 'pending', ?)").run(`${thread}-f`, thread, JSON.stringify({ text }));
    db.prepare("INSERT INTO notification_log VALUES (?, 1, 'mention', 'bot', 'Scout', ?, NULL, ?, ?, NULL, ?, 0)").run(`${thread}-n`, thread, text, text, BOB);
  }
  db.close();
  const runtime = openRuntimeStore(join(root, "runtime.db"));
  try {
    runtime.insert(assignment("as-team", "main"), { kind: "enqueued", at: 1_000 });
    runtime.insert(assignment("as-bob", "bob-chat"), { kind: "enqueued", at: 1_000 });
  } finally { runtime.close(); }
  const flow = (id: string, botId: string): Workflow => ({ id, name: `Flow ${id}`, createdAt: 1, updatedAt: 1, steps: [{ id: "a", kind: "bot", botId, instruction: "Collect", position: { x: 0, y: 0 } }], connections: [] });
  const flowRun = (runId: string, botId: string, threadId: string): WorkflowRun => ({ runId, workflowId: `wf-${botId}`, routineId: "r", workflowName: "Flow", status: "completed", graph: flow(`wf-${botId}`, botId), botIds: [botId], startStepId: "a", threads: { [botId]: threadId }, createdAt: 1, updatedAt: 1, stepRuns: [{ stepId: "a", status: "done", output: botId === "bot" ? "team output" : "Bob's workflow secret", botId }] });
  const workflows = openWorkflowStore(root);
  try {
    for (const [botId, threadId] of [["bot", "main"], ["bobs-own", "bobs-own-main"]] as const) {
      workflows.putWorkflow(flow(`wf-${botId}`, botId));
      workflows.putRun(flowRun(`run-${botId}`, botId, threadId));
    }
    workflows.putWorkflow({ ...flow("wf-mixed", "bot"), updatedAt: 2 });
    workflows.putRun({ ...flowRun("run-mixed", "bot", "bob-chat"), workflowId: "wf-mixed" });
  } finally { workflows.close(); }
  const boards = createWhiteboardHost({ dataDir: root, emit: () => undefined });
  try {
    for (const [threadId, text, picture] of [["main", "team board", "teamboard.png"], ["bob-chat", "Bob board secret", "bobboard.png"]] as const) {
      const board = boards.create({ threadId, creator: { kind: "person", id: "p" } });
      const image = { id: "i1", type: "image", x: 200, y: 0, w: 80, h: 80, alt: "pic", attachment: picture };
      boards.write(board.id, { ops: [{ op: "add", element: { id: "n1", type: "sticky", x: 0, y: 0, w: 100, h: 80, text, color: "yellow" } }, { op: "add", element: image }] }, { kind: "person", id: "p" }, { attachmentOk: () => true });
    }
  } finally { boards.close(); }
}

const table = (path: string, sql: string) => { const db = new DatabaseSync(path, { readOnly: true }); try { return db.prepare(sql).all(); } finally { db.close(); } };
const textOf = (path: string) => readFileSync(path, "utf8");

async function exported(root: string): Promise<{ data: string; warnings: string[] }> {
  const made = await createWorkspaceBackupSnapshot(root, { password: PASSWORD, appVersion: "test" });
  const destination = directory();
  const staged = await stageWorkspaceBackup(destination, made.path, { password: PASSWORD, currentAppVersion: "test" });
  return { data: stagedWorkspaceData(destination, staged.id).data, warnings: made.summary.warnings };
}

describe("what a Team Cloud's export leaves out (the private sentence: not the Owner, not an admin)", () => {
  it("knows the private conversations from who opened them: a member's own chats, never the team's, a room's or an outside marker's", () => {
    const root = directory();
    teamData(root);
    const files = { starters: join(root, "thread-starters.json"), groups: join(root, "groups.json"), bots: join(root, "bots.json") };
    expect(teamPrivateThreads(files, { SEIRA_CLOUD_ROLE: "home" })).toBeNull();
    const privacy = teamPrivateThreads(files, { SEIRA_CLOUD_ROLE: "team" })!;
    expect([...privacy.threads].sort()).toEqual(["bob-chat", "bobs-inbox", "bobs-own-main"]);
    expect([...privacy.bots]).toEqual(["bobs-own"]);
    expect(omittedAsTeamPrivate("workspaces/bobs-own/MEMORY.md", privacy)).toBe(true);
    expect(omittedAsTeamPrivate("person-inbox.json", privacy)).toBe(true);
    const attachments = teamPrivateAttachments(root, join(root, "messages.db"), privacy);
    expect([...attachments].sort()).toEqual(["bobs.png", "unsent.png"]);
    const withBoards = teamPrivateAttachments(root, join(root, "messages.db"), privacy, join(root, "whiteboards.db"));
    expect([...withBoards].sort()).toEqual(["bobboard.png", "bobs.png", "unsent.png"]);
    expect(omittedAsTeamPrivate("attachments/bobboard.png", { ...privacy, attachments: withBoards })).toBe(true);
    expect(omittedAsTeamPrivate("attachments/teamboard.png", { ...privacy, attachments: withBoards })).toBe(false);
    expect(omittedAsTeamPrivate("attachments/bobs.png", { ...privacy, attachments })).toBe(true);
    expect(omittedAsTeamPrivate("attachments/both.png", { ...privacy, attachments })).toBe(false);
    expect(omittedAsTeamPrivate(`workspaces/bot--member-${BOB}/MEMORY.md`, privacy)).toBe(true);
    expect(omittedAsTeamPrivate("workspaces/bot--room-room/MEMORY.md", privacy)).toBe(false);
    expect(omittedAsTeamPrivate("workspaces/bot/MEMORY.md", privacy)).toBe(false);
    expect(omittedAsTeamPrivate("task-workspaces/bot/bob-chat/draft.md", privacy)).toBe(true);
    expect(omittedAsTeamPrivate("task-workspaces/bot/main/plan.md", privacy)).toBe(false);
    expect(omittedAsTeamPrivate(`people/${BOB}/about.json`, privacy)).toBe(true);
    expect(omittedAsTeamPrivate("peoplesoft/x", privacy)).toBe(false);
    for (const kept of ["events/bob-chat.ndjson", "native/bob-chat.ndjson", `memory-journal/bot--member-${BOB}.ndjson`]) expect(omittedAsTeamPrivate(kept, privacy), kept).toBe(true);
    for (const shared of ["events/main.ndjson", "native/main.ndjson", "memory-journal/bot.ndjson", "memory-journal/bot--room-room.ndjson"]) expect(omittedAsTeamPrivate(shared, privacy), shared).toBe(false);
    expect(withoutTeamPrivate([{ id: "bot", tasks: [{ threadId: "main" }, { threadId: "bob-chat" }] }, { id: "bobs-own", tasks: [] }], privacy)).toEqual([{ id: "bot", tasks: [{ threadId: "main" }] }]);
  });

  it("leaves out the routines that live in a member's private chat and every run that names one", () => {
    const privacy = { threads: new Set(["bob-chat", "bob-results", "bob-run"]), bots: new Set(["bobs-own"]), attachments: new Set<string>() };
    const bots = [{ id: "bot", tasks: [{ threadId: "main", title: "Scout" }, { threadId: "bob-chat", title: "Bob's" }, { threadId: "bob-results", title: "Standup · Results" }] }];
    const routines = { routines: [
      { id: "made-there", botId: "bot", name: "Kumquat", sourceThreadId: "bob-chat" },
      { id: "reports-there", botId: "bot", name: "Quince", resultsThreadId: "bob-chat" },
      { id: "standup", botId: "bot", name: "Standup", resultsThreadId: "bob-results" },
      { id: "own-bot", botId: "bobs-own", name: "Mine" },
    ], runs: [
      { id: "r1", routineId: "made-there", threadId: "other" },
      { id: "r2", routineId: "standup", threadId: "bob-run" },
      { id: "r3", routineId: "standup", threadId: "team-run" },
    ], ownerNotices: [] };
    expect(routinesWithoutTeamPrivate(routines, bots, privacy)).toEqual({ routines: [routines.routines[2]], runs: [routines.runs[2]], ownerNotices: [] });
  });

  describe("a workflow routine in a team export", () => {
    const privacy = { threads: new Set<string>(), bots: new Set(["bobs-own"]), attachments: new Set<string>() };
    const bots = [{ id: "bot", tasks: [] }];
    const routines = { routines: [
      { id: "plain", botId: "bot" },
      { id: "mixed", botId: "bot", workflowId: "wf", workflowBotIds: ["bot", "bobs-own"], prompt: "1. Bob: private step" },
      { id: "flow", botId: "bot", workflowId: "wf2", workflowBotIds: ["bot"] },
    ], runs: [
      { id: "run-plain", routineId: "plain" },
      { id: "run-mixed", routineId: "mixed" },
      { id: "run-flow-gone", routineId: "flow" },
      { id: "run-flow-kept", routineId: "flow" },
    ] };
    const out = (removed: string[] = []) => routinesWithoutTeamPrivate(routines, bots, privacy, new Set(removed)) as typeof routines;

    it("is dropped when it lists a member's own bot", () => {
      expect(out().routines.map((routine) => routine.id)).toEqual(["plain", "flow"]);
    });

    it("loses the runs of a dropped routine", () => {
      expect(out().runs.map((run) => run.id)).not.toContain("run-mixed");
    });

    it("loses the routine runs of workflow runs that were removed", () => {
      expect(out(["run-flow-gone"]).runs.map((run) => run.id)).toEqual(["run-plain", "run-flow-kept"]);
    });
  });

  it("strips the private conversations' rows from the snapshot databases and rebuilds them, so no freed page keeps their words", () => {
    const root = directory();
    teamData(root);
    const messages = join(root, "messages.db"), runtime = join(root, "runtime.db");
    stripTeamPrivate({ messages, runtime }, { threads: new Set(["bob-chat", "bobs-inbox"]), bots: new Set(["bobs-own"]), attachments: new Set() });
    for (const sql of ["SELECT thread_id AS id FROM messages", "SELECT thread_id AS id FROM thread_state", "SELECT thread_id AS id FROM chat_followups", "SELECT thread_id AS id FROM notification_log"]) {
      expect(table(messages, sql).map((row) => row.id).sort()).toEqual(["main", "outside-thread", "room-thread"]);
    }
    expect(table(runtime, "SELECT id FROM assignments").map((row) => row.id)).toEqual(["as-team"]);
    expect(table(runtime, "SELECT assignment_id AS id FROM assignment_events").map((row) => row.id)).toEqual(["as-team"]);
    expect(table(messages, "SELECT bot_id AS id FROM memory_files").map((row) => row.id)).toEqual(["bot"]);
    expect(textOf(messages).toLowerCase()).not.toContain("secret");
    expect(textOf(messages)).toContain("team question");
  });

  it("strips the workflows and runs of a member's own bot and private chats from the workflow snapshot", () => {
    const root = directory();
    teamData(root);
    const workflows = join(root, "workflows.db");
    const removed = stripTeamPrivate({ messages: join(root, "messages.db"), runtime: join(root, "runtime.db"), workflows }, { threads: new Set(["bob-chat", "bobs-inbox"]), bots: new Set(["bobs-own"]), attachments: new Set() });
    expect(table(workflows, "SELECT id FROM workflows").map((row) => row.id).sort()).toEqual(["wf-bot", "wf-mixed"]);
    expect([...removed].sort()).toEqual(["run-bobs-own", "run-mixed"]);
    expect(table(workflows, "SELECT run_id AS id FROM workflow_runs").map((row) => row.id)).toEqual(["run-bot"]);
    expect(table(workflows, "SELECT run_id AS id FROM workflow_step_runs").map((row) => row.id)).toEqual(["run-bot"]);
    expect(textOf(workflows).toLowerCase()).not.toContain("secret");
    expect(textOf(workflows)).toContain("team output");
  });

  it("strips the whiteboards of private chats from the whiteboard snapshot", () => {
    const root = directory();
    teamData(root);
    const whiteboards = join(root, "whiteboards.db");
    stripTeamPrivate({ messages: join(root, "messages.db"), runtime: join(root, "runtime.db"), whiteboards }, { threads: new Set(["bob-chat"]), bots: new Set(), attachments: new Set() });
    expect(table(whiteboards, "SELECT thread_id AS id FROM boards").map((row) => row.id)).toEqual(["main"]);
    expect(table(whiteboards, "SELECT board_id FROM elements")).toHaveLength(2);
    expect(table(whiteboards, "SELECT board_id FROM writes")).toHaveLength(1);
    expect(textOf(whiteboards).toLowerCase()).not.toContain("secret");
  });

  it("on a Team Cloud the export carries the team's things and nothing of Bob's alone; off a team everything stays", async () => {
    process.env.SEIRA_CLOUD_ROLE = "team";
    const root = directory();
    teamData(root);
    const team = await exported(root);
    expect(team.warnings).toContain(TEAM_PRIVATE_NOTE);
    expect(existsSync(join(team.data, "workspaces", "bot", "MEMORY.md"))).toBe(true);
    expect(existsSync(join(team.data, "workspaces", "bot--room-room", "MEMORY.md"))).toBe(true);
    expect(existsSync(join(team.data, "task-workspaces", "bot", "main", "plan.md"))).toBe(true);
    expect(existsSync(join(team.data, "workspaces", `bot--member-${BOB}`))).toBe(false);
    expect(existsSync(join(team.data, "task-workspaces", "bot", "bob-chat"))).toBe(false);
    expect(existsSync(join(team.data, "people"))).toBe(false);
    const bots = JSON.parse(textOf(join(team.data, "bots.json"))) as Array<{ tasks: Array<{ threadId: string }> }>;
    expect(bots).toHaveLength(1);
    expect(bots[0]!.tasks.map((task) => task.threadId)).toEqual(["main", "outside-thread"]);
    expect(existsSync(join(team.data, "person-inbox.json"))).toBe(false);
    expect(existsSync(join(team.data, "attachments", "bobs.png"))).toBe(false);
    expect(existsSync(join(team.data, "attachments", "unsent.png"))).toBe(false);
    expect(existsSync(join(team.data, "attachments", "both.png"))).toBe(true);
    expect(existsSync(join(team.data, "attachments", "bobboard.png"))).toBe(false);
    expect(existsSync(join(team.data, "attachments", "teamboard.png"))).toBe(true);
    expect(existsSync(join(team.data, "attachments", "avatar.png"))).toBe(true);
    expect(existsSync(join(team.data, "workspaces", "bobs-own"))).toBe(false);
    expect(table(join(team.data, "messages.db"), "SELECT thread_id AS id FROM messages").map((row) => row.id).sort()).toEqual(["main", "outside-thread", "room-thread"]);
    expect(table(join(team.data, "runtime.db"), "SELECT id FROM assignments").map((row) => row.id)).toEqual(["as-team"]);
    expect(textOf(join(team.data, "messages.db")).toLowerCase()).not.toContain("secret");
    expect(table(join(team.data, "workflows.db"), "SELECT run_id AS id FROM workflow_runs").map((row) => row.id)).toEqual(["run-bot"]);
    expect(existsSync(join(team.data, "workflows.db-wal"))).toBe(false);
    expect(table(join(team.data, "whiteboards.db"), "SELECT thread_id AS id FROM boards").map((row) => row.id)).toEqual(["main"]);
    expect(existsSync(join(team.data, "whiteboards.db-wal"))).toBe(false);
    expect(textOf(join(team.data, "whiteboards.db")).toLowerCase()).not.toContain("secret");
    expect(textOf(join(team.data, "workflows.db")).toLowerCase()).not.toContain("secret");

    process.env.SEIRA_CLOUD_ROLE = "home";
    const own = directory();
    teamData(own);
    const home = await exported(own);
    expect(home.warnings).not.toContain(TEAM_PRIVATE_NOTE);
    expect(existsSync(join(home.data, "workspaces", `bot--member-${BOB}`, "MEMORY.md"))).toBe(true);
    expect(table(join(home.data, "messages.db"), "SELECT thread_id AS id FROM messages").map((row) => row.id).sort()).toEqual(["bob-chat", "bobs-inbox", "main", "outside-thread", "room-thread"]);
    expect(table(join(home.data, "workflows.db"), "SELECT run_id AS id FROM workflow_runs").map((row) => row.id).sort()).toEqual(["run-bobs-own", "run-bot", "run-mixed"]);
    expect(table(join(home.data, "whiteboards.db"), "SELECT thread_id AS id FROM boards").map((row) => row.id).sort()).toEqual(["bob-chat", "main"]);
    expect(table(join(home.data, "whiteboards.db"), "SELECT json FROM elements").map((row) => String(row.json)).join(" ")).toContain("Bob board secret");
  }, 60_000);
});
