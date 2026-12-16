import { Settings, SquareKanban } from "lucide-react";
import { describe, expect, it } from "vitest";
import { fullContext } from "@/components/settings/settings-index";
import { fullFacts, makeBot, makeRoom } from "@/testing/palette-fixtures";
import type { SearchHit } from "@/lib/search-hit";
import { buildPaletteSections, SECTION_CAPS, splitPalettePrefix } from "./palette-model";
import { PALETTE_ACTIONS, type PaletteActionItem } from "./palette-actions";
import { CHAT_ACTIONS } from "./palette-chat-actions";
import { goToItems } from "./palette-places";
import type { WhiteboardSummary } from "../../shared/whiteboard";

const meti = makeBot("meti", "Meti", [{ threadId: "meti-t1", title: "Quarterly plan", updatedAt: 50 }]);
const atlas = makeBot("atlas", "Atlas", [{ threadId: "atlas-t1", title: "Export notes", updatedAt: 40 }, { threadId: "atlas-t2", title: "Old notes", updatedAt: 10 }]);
const shelby = makeBot("shelby", "Shelby", [{ threadId: "shelby-t1", title: "Board review", updatedAt: 30 }]);
const launch = makeRoom("launch", "Launch");
const bots = [meti, atlas, shelby];
const groups = [launch];
const items = goToItems(fullFacts());

const item = (id: string): PaletteActionItem => {
  const action = PALETTE_ACTIONS.find((one) => one.id === id)!;
  return { id: `action:${id}`, name: id, label: id, keysShown: null, action, icon: Settings };
};
const CHAT_IDS = CHAT_ACTIONS.map((action) => action.id);
const chatItem = (id: string): PaletteActionItem => {
  const action = CHAT_ACTIONS.find((one) => one.id === id)!;
  const label = { "chat-model": "Change model", "chat-fresh": "Start fresh", "chat-screen": "Open Meti's screen", "chat-settings": "Bot settings", "chat-memory": "What Meti remembers", "chat-call": "Live call with Meti", "chat-rename": "Rename thread", "chat-pin": "Pin", "chat-archive": "Archive thread", "chat-link": "Copy link" }[id]!;
  return { id: `action:${id}`, name: label, label, words: action.words, keysShown: null, action, icon: Settings };
};

const hit = (messageId: string): SearchHit => ({ name: "Atlas", threadId: "atlas-t1", messageId, role: "user", kind: "text", at: 1, snippet: "a board here", matchStart: 2, matchLength: 5, onActivePath: false });

const sections = (query: string, over: Partial<Parameters<typeof buildPaletteSections>[0]> = {}) =>
  buildPaletteSections({ query, bots, groups, actions: [], boards: [], boardWords: [], goTo: items, messageHits: [], recent: [], onScreenThread: null, ...over });
const first = (query: string) => sections(query)[0]?.rows[0]?.id;

const EXPECTED: Array<[string, string]> = [
  ["bord", "place:sidebar.board"],
  ["mti", "bot:meti"],
  ["setings", "place:sidebar.settings"],
  ["kanban", "place:sidebar.board"],
  ["inbox", "place:sidebar.inbox"],
  ["automations", "place:sidebar.automations"],
  ["files", "place:sidebar.files"],
  ["apps", "place:sidebar.apps"],
  ["published", "place:sidebar.published-apps"],
  ["team map", "place:page.team-map"],
  ["pair phone", "setting:pair"],
  ["dark mode", "setting:light-dark"],
  ["theme", "setting:theme"],
  ["language", "setting:language"],
  ["updates", "setting:updates"],
  ["shortcuts", "setting:shortcuts"],
  ["vault", "setting:vault"],
  ["ollama", "setting:providers"],
  ["text size", "setting:text-size"],
  ["start fresh", "place:chat.start-fresh"],
  ["atl", "bot:atlas"],
  ["quarter", "thread:meti-t1"],
  ["launch", "room:launch"],
];

describe("the sections of the palette", () => {
  it.each(EXPECTED)("%s puts %s first", (query, id) => {
    expect(first(query)).toBe(id);
  });

  it("covers twenty queries", () => {
    expect(EXPECTED.length).toBeGreaterThanOrEqual(20);
  });

  it("with nothing typed lists Suggested and recent threads, and no bots or group chats", () => {
    const empty = sections("", { actions: [item("new-thread"), item("new-todo"), item("switch-theme")] });
    expect(empty.map((section) => section.id)).toEqual(["suggested", "recent"]);
    expect(empty[0]!.rows.map((row) => row.id)).toEqual(["action:new-thread", "action:new-todo", "place:sidebar.inbox", "place:sidebar.board", "action:switch-theme"]);
    expect(empty[1]!.rows.map((row) => row.id)).toEqual(["thread:meti-t1", "thread:atlas-t1", "thread:shelby-t1", "thread:atlas-t2"]);
  });

  it("leaves a suggestion out when it is not offered, and shows at most four recent threads", () => {
    const many = Array.from({ length: 7 }, (_, i) => makeBot(`b${i}`, `Bot ${i}`, [{ threadId: `bt${i}`, title: `Thread ${i}`, updatedAt: i }]));
    const empty = sections("", { bots: many, actions: [item("new-todo")] });
    expect(empty[0]!.rows.map((row) => row.id)).toEqual(["action:new-todo", "place:sidebar.inbox", "place:sidebar.board"]);
    expect(empty[1]!.rows).toHaveLength(SECTION_CAPS.recent);
  });

  it("puts This chat first in the empty palette, four rows at most, with the bot in the title", () => {
    const chat = CHAT_IDS.map((id) => chatItem(id));
    const empty = sections("", { chatActions: chat, chatName: "Meti" });
    expect(empty.map((section) => section.id)).toEqual(["chat", "suggested", "recent"]);
    expect(empty[0]!.titleParams).toEqual({ name: "Meti" });
    expect(empty[0]!.rows.map((row) => row.id)).toEqual(chat.slice(0, 4).map((one) => one.id));
  });

  it("caps This chat at three rows while typing", () => {
    const chat = CHAT_IDS.map((id) => chatItem(id));
    const found = sections("e", { chatActions: chat });
    expect(found.find((section) => section.id === "chat")!.rows).toHaveLength(SECTION_CAPS.chat);
  });

  it("ranks This chat before Actions when both match equally well", () => {
    const twin: PaletteActionItem = { ...item("new-thread"), name: "Archive all", label: "Archive all" };
    const found = sections("archive", { chatActions: [chatItem("chat-archive")], actions: [twin], goTo: [], bots: [], groups: [] });
    expect(found.map((section) => section.id)).toEqual(["chat", "actions"]);
  });

  it("ranks This chat below a page whose name matches better", () => {
    const chat = [{ ...chatItem("chat-link"), name: "Dashboard link", label: "Dashboard link" }];
    expect(sections("board", { chatActions: chat }).map((section) => section.id)).toEqual(["goto", "threads", "chat"]);
  });

  it("drops the Go to rows that a This chat row replaces", () => {
    const fresh = chatItem("chat-fresh");
    const ids = (chatActions: PaletteActionItem[]) => sections("start fresh", { chatActions }).flatMap((section) => section.rows.map((row) => row.id));
    expect(ids([])).toContain("place:chat.start-fresh");
    expect(ids([fresh])).not.toContain("place:chat.start-fresh");
    expect(ids([fresh])).toContain("action:chat-fresh");
  });

  it("orders the sections by their best match and keeps Go to, bots, threads on a tie", () => {
    expect(sections("board").map((section) => section.id)).toEqual(["goto", "threads"]);
    expect(sections("atlas")[0]!.id).toBe("people");
    const tie = buildPaletteSections({
      query: "zed", bots: [makeBot("b", "Zed", [{ threadId: "t", title: "Zed notes" }])], groups: [makeRoom("r", "Zed room")],
      actions: [], boards: [], boardWords: [], goTo: [{ id: "place:zed", name: "Zed", icon: SquareKanban, target: { type: "page", id: "sidebar.board" } }], messageHits: [], recent: [], onScreenThread: null,
    });
    expect(tie.map((section) => section.id)).toEqual(["goto", "people", "threads"]);
  });

  it("shows a place inside a page with the page name and keeps the page row first", () => {
    const rows = sections("automations")[0]!.rows.map((row) => row.id);
    expect(rows[0]).toBe("place:sidebar.automations");
    const path = (id: string) => items.find((item) => item.id === id)?.path;
    expect(path("place:automations.list")).toBe("Automations → List");
    expect(path("place:automations.new")).toBe("Automations → New");
    expect(path("place:sidebar.automations")).toBeUndefined();
    expect(path("place:sidebar.settings")).toBeUndefined();
  });

  it("puts a bot above a page that only contains its name", () => {
    expect(first("meti")).toBe("bot:meti");
  });

  it("puts the messages of the server last", () => {
    const all = sections("board", { messageHits: [hit("m1"), hit("m2")] });
    expect(all.at(-1)!.id).toBe("messages");
    expect(all.at(-1)!.rows.map((row) => row.id)).toEqual(["message:atlas-t1:m1", "message:atlas-t1:m2"]);
  });

  it("drops a Go to row whose label is the label of an action, so the list shows it once", () => {
    const twin = items.find((item) => (item.path ?? item.name) === "New group chat");
    expect(twin).toBeDefined();
    const action = PALETTE_ACTIONS.find((one) => one.id === "new-group")!;
    const newGroup: PaletteActionItem = { id: "action:new-group", name: "New group chat", label: "New group chat", keysShown: null, action, icon: Settings };
    const found = sections("new group", { actions: [newGroup] });
    const ids = found.flatMap((section) => section.rows.map((row) => row.id));
    expect(ids).toContain("action:new-group");
    expect(ids).not.toContain(twin!.id);
    expect(sections("new group").flatMap((section) => section.rows.map((row) => row.id))).toContain(twin!.id);
  });

  it("caps each section", () => {
    const many = Array.from({ length: 12 }, (_, i) => makeBot(`n${i}`, `Note ${i}`, [{ threadId: `nt${i}`, title: `Note thread ${i}` }]));
    const found = buildPaletteSections({ query: "note", bots: many, groups: [], actions: [], boards: [], boardWords: [], goTo: items, messageHits: [], recent: [], onScreenThread: null });
    expect(found.find((section) => section.id === "people")!.rows).toHaveLength(SECTION_CAPS.people);
    expect(found.find((section) => section.id === "threads")!.rows).toHaveLength(SECTION_CAPS.threads);
    expect(found.find((section) => section.id === "goto")!.rows.length).toBeLessThanOrEqual(SECTION_CAPS.goto);
  });

  it("puts rows picked lately first inside a tier", () => {
    const names = makeBot("x", "Note a");
    const others = makeBot("y", "Note b");
    const base = { query: "note", bots: [names, others], groups: [], actions: [], boards: [], boardWords: [], goTo: [], messageHits: [], onScreenThread: null };
    expect(buildPaletteSections({ ...base, recent: [] })[0]!.rows.map((row) => row.id)).toEqual(["bot:x", "bot:y"]);
    expect(buildPaletteSections({ ...base, recent: ["bot:y"] })[0]!.rows.map((row) => row.id)).toEqual(["bot:y", "bot:x"]);
  });

  it("dims nothing itself: an archived thread stays in the list with its flag", () => {
    const old = makeBot("o", "Orbit", [{ threadId: "ot", title: "Orbit plan", updatedAt: 5 }]);
    old.tasks![0]!.archivedAt = 9;
    const found = buildPaletteSections({ query: "orbit plan", bots: [old], groups: [], actions: [], boards: [], boardWords: [], goTo: [], messageHits: [], recent: [], onScreenThread: null });
    const row = found.find((section) => section.id === "threads")!.rows[0]!;
    expect(row.kind === "thread" && row.thread.archived).toBe(true);
  });

  it("shows no Go to row for a Settings page this client cannot open", () => {
    const client = goToItems(fullFacts({ settings: fullContext({ client: true }) }));
    expect(buildPaletteSections({ query: "pair a phone", bots: [], groups: [], actions: [], boards: [], boardWords: [], goTo: client, messageHits: [], recent: [], onScreenThread: null })
      .flatMap((section) => section.rows.map((row) => row.id))).not.toContain("setting:pair");
  });
});

describe("whiteboards in the palette", () => {
  const board = { id: "wb1", title: "Roadmap sketch" } as unknown as WhiteboardSummary;
  const boardWords = ["open", "whiteboard"];

  it("lists the boards first when nothing is typed", () => {
    const result = sections("", { boards: [board], boardWords });
    expect(result[0]?.id).toBe("whiteboards");
    expect(result[0]?.rows.map((row) => row.id)).toEqual(["board:wb1"]);
  });

  it("finds a board by its title", () => {
    const rows = sections("roadmap", { boards: [board], boardWords }).find((section) => section.id === "whiteboards")?.rows ?? [];
    expect(rows.map((row) => row.kind)).toEqual(["board"]);
  });

  it("lists the boards for a query that matches the open whiteboard words", () => {
    const rows = sections("whiteboard", { boards: [board], boardWords }).find((section) => section.id === "whiteboards")?.rows ?? [];
    expect(rows.map((row) => row.id)).toEqual(["board:wb1"]);
  });

  it("has no whiteboards section without boards", () => {
    expect(sections("", {}).some((section) => section.id === "whiteboards")).toBe(false);
    expect(sections("whiteboard", {}).some((section) => section.id === "whiteboards")).toBe(false);
  });
});

describe("speed", () => {
  it("builds the sections for a one-word query in under 50 ms with 500 threads and 100 bots", () => {
    const many = Array.from({ length: 100 }, (_, i) => makeBot(`bot${i}`, `Helper ${i}`, Array.from({ length: 5 }, (_, j) => ({ threadId: `t${i}-${j}`, title: `Thread number ${i} part ${j} about planning`, updatedAt: i * 10 + j }))));
    const run = () => buildPaletteSections({ query: "plan", bots: many, groups: [], actions: [], boards: [], boardWords: [], goTo: items, messageHits: [], recent: ["place:sidebar.board"], onScreenThread: null });
    run();
    const times = Array.from({ length: 9 }, () => {
      const start = performance.now();
      run();
      return performance.now() - start;
    }).sort((a, b) => a - b);
    expect(times[4]).toBeLessThan(50);
  });
});

describe("prefixes", () => {
  const ids = (query: string, over: Partial<Parameters<typeof buildPaletteSections>[0]> = {}) => sections(query, over).map((section) => section.id);
  const all = { actions: [item("new-bot"), item("switch-theme")], chatActions: [chatItem("chat-model")], messageHits: [hit("m1")] };

  it("reads the prefix and the text after it", () => {
    expect(splitPalettePrefix("  ?phone ")).toEqual({ prefix: "?", text: "phone" });
    expect(splitPalettePrefix("@")).toEqual({ prefix: "@", text: "" });
    expect(splitPalettePrefix("board")).toEqual({ prefix: null, text: "board" });
  });

  it("keeps only the sections of the prefix, and never the messages", () => {
    expect(ids(">", all)).toEqual(["chat", "actions"]);
    expect(ids("@", all)).toEqual(["people"]);
    expect(ids("#", all)).toEqual(["threads"]);
    expect(ids("?", all)).toEqual(["goto"]);
    expect(ids("/", all)).toEqual([]);
    expect(ids("@board", all)).toEqual([]);
  });

  it("lists bots with @, and group chats and threads with #, before anything else is typed", () => {
    expect(sections("@")[0]!.rows.map((row) => row.id)).toEqual(["bot:meti", "bot:atlas", "bot:shelby"]);
    expect(sections("#")[0]!.rows.map((row) => row.id)).toContain("room:launch");
    expect(sections("#quarter")[0]!.rows[0]!.id).toBe("thread:meti-t1");
  });

  it("puts Pair a phone first for ?phone", () => {
    expect(sections("?phone")[0]!.rows[0]!.id).toBe("setting:pair");
  });

  it("lists the open bot's enabled skills with /, as the message box does", () => {
    const skills = [{ name: "weekly-report", description: "Write the weekly report" }, { name: "goal", description: "built-in name" }, { name: "deploy-check", description: "Check a deploy" }];
    expect(sections("/", { skills })[0]!.rows.map((row) => row.id)).toEqual(["skill:deploy-check", "skill:weekly-report"]);
    expect(sections("/week", { skills })[0]!.rows.map((row) => row.id)).toEqual(["skill:weekly-report"]);
    expect(sections("week", { skills }).some((section) => section.id === "skills")).toBe(false);
  });
});
