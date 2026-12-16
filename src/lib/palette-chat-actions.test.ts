import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fullFacts, makeBot } from "@/testing/palette-fixtures";
import { callStartMode, onCallStartRequest } from "./call-start-request";
import { clearToast, getPowerToast, showToast } from "./power";
import { actionState, runPaletteAction, labelOf, UNDO_TTL_MS, type ActionState, type ChatFacts } from "./palette-actions";
import { CHAT_ACTIONS, chatActionItems, chatFacts, roomChatFacts } from "./palette-chat-actions";
import { threadRefUrl } from "./thread-refs";
import type { Group } from "@/state/store";

const pending = vi.hoisted(() => ({ defer: vi.fn(), cancel: vi.fn(() => true), has: vi.fn(() => false), sent: vi.fn() }));
vi.mock("./pending-fresh", () => ({ deferStartFresh: pending.defer, cancelPendingFresh: pending.cancel, hasPendingFresh: pending.has, whenFreshSent: pending.sent }));
const copied = vi.hoisted(() => vi.fn(async (_text: string) => "copied" as const));
vi.mock("./copy-text", () => ({ copyText: copied }));

const bot = { id: "meti", name: "Meti", threadId: "t1", yourAccess: "edit" as const };
const chat = (over: Partial<ChatFacts> = {}): ChatFacts => ({
  label: "Quarterly plan", modelLabel: "Claude Sonnet", remoteClient: false, canStartFresh: true,
  thread: { id: "t1", title: "Quarterly plan", pinned: false, archivedAt: null }, callMode: "live", canWrite: true, ...over,
});
const stateOf = (over: Partial<ActionState> = {}): ActionState => ({
  ...actionState({ facts: fullFacts(), advanced: true, view: "chat", bot, group: null, inviteUrl: null, mcpAllowed: true, sidebarToggles: true, chat: chat() }),
  mac: false, dark: false, ...over,
});
const ids = (state: ActionState) => chatActionItems(state).map((item) => item.action.id);
const action = (id: string) => CHAT_ACTIONS.find((one) => one.id === id)!;

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  clearToast();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("who sees which This chat row", () => {
  it("shows every row for a bot with a saved thread that can be written to", () => {
    expect(ids(stateOf())).toEqual(CHAT_ACTIONS.map((one) => one.id));
  });

  it("shows none without a bot", () => {
    expect(ids(stateOf({ bot: null, chat: null }))).toEqual([]);
  });

  it("shows no thread row for a bot without a titled thread", () => {
    const shown = ids(stateOf({ chat: chat({ thread: null }) }));
    for (const id of ["chat-rename", "chat-pin", "chat-archive", "chat-link"]) expect(shown, id).not.toContain(id);
    expect(shown).toEqual(expect.arrayContaining(["chat-model", "chat-fresh", "chat-screen", "chat-settings", "chat-memory", "chat-call"]));
  });

  it("hides every row that changes a view-only bot, and keeps screen, memory and Copy link", () => {
    expect(ids(stateOf({ bot: { ...bot, yourAccess: "view" } }))).toEqual(["chat-screen", "chat-memory", "chat-link"]);
  });

  it("hides every row that changes a thread the chat controls cannot write to", () => {
    expect(ids(stateOf({ chat: chat({ canWrite: false }) }))).toEqual(["chat-screen", "chat-memory", "chat-link"]);
  });

  it("hides Change model on a remote client and Start fresh when the chat menu would disable it", () => {
    expect(ids(stateOf({ chat: chat({ remoteClient: true }) }))).not.toContain("chat-model");
    expect(ids(stateOf({ chat: chat({ canStartFresh: false }) }))).not.toContain("chat-fresh");
  });

  it("shows the call row only when a call can start", () => {
    expect(ids(stateOf({ chat: chat({ callMode: null }) }))).not.toContain("chat-call");
  });

  it("names the call row after the mode it starts, and asks for that mode", () => {
    const live = stateOf({ chat: chat({ callMode: "live" }) });
    const turns = stateOf({ chat: chat({ callMode: "turns" }) });
    expect(labelOf(action("chat-call"), live)).toBe("Live call with Meti");
    expect(labelOf(action("chat-call"), turns)).toBe("Call Meti");
    const heard = vi.fn();
    const stop = onCallStartRequest("meti", heard);
    action("chat-call").run(vi.fn(), live);
    action("chat-call").run(vi.fn(), turns);
    stop();
    expect(heard.mock.calls).toEqual([["live"], ["turns"]]);
  });

  it("reads the mode from the call button", () => {
    const stop = onCallStartRequest("meti", () => {}, () => "turns");
    expect(callStartMode("meti")).toBe("turns");
    stop();
    expect(callStartMode("meti")).toBeNull();
  });

  it("hides Archive thread for a thread that is archived already", () => {
    expect(ids(stateOf({ chat: chat({ thread: { id: "t1", title: "Quarterly plan", pinned: false, archivedAt: 5 } }) }))).not.toContain("chat-archive");
  });
});

describe("the labels", () => {
  it("name the bot, show the model, and follow the pin state", () => {
    expect(labelOf(action("chat-screen"), stateOf())).toBe("Open Meti's screen");
    expect(labelOf(action("chat-memory"), stateOf())).toBe("What Meti remembers");
    expect(chatActionItems(stateOf()).find((item) => item.action.id === "chat-model")!.value).toBe("Claude Sonnet");
    expect(labelOf(action("chat-pin"), stateOf())).toBe("Pin");
    expect(labelOf(action("chat-pin"), stateOf({ chat: chat({ thread: { id: "t1", title: "Quarterly plan", pinned: true, archivedAt: null } }) }))).toBe("Unpin");
  });
});

describe("running a This chat row", () => {
  it("pins and unpins the thread", () => {
    const dispatch = vi.fn();
    action("chat-pin").run(dispatch, stateOf());
    expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", botId: "meti", threadId: "t1", patch: { pinned: true } });
    action("chat-pin").run(dispatch, stateOf({ chat: chat({ thread: { id: "t1", title: "Quarterly plan", pinned: true, archivedAt: null } }) }));
    expect(dispatch).toHaveBeenLastCalledWith({ type: "updateTask", botId: "meti", threadId: "t1", patch: { pinned: false } });
  });

  it("opens the bot screen", () => {
    const dispatch = vi.fn();
    action("chat-screen").run(dispatch, stateOf());
    expect(dispatch).toHaveBeenCalledWith({ type: "toggleComputer" });
  });

  it("archives the thread, shows Archived with Undo for 8 seconds, and Undo restores the earlier value", () => {
    vi.setSystemTime(1000);
    const dispatch = vi.fn();
    runPaletteAction(action("chat-archive"), dispatch, stateOf());
    expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", botId: "meti", threadId: "t1", patch: { archivedAt: 1000 } });
    const toast = getPowerToast()!;
    expect(toast.text).toBe("Archived “Quarterly plan”");
    expect(toast.actions.map((one) => one.label)).toEqual(["Undo"]);
    vi.advanceTimersByTime(UNDO_TTL_MS - 1);
    expect(getPowerToast()).not.toBeNull();
    toast.actions[0]!.run();
    expect(dispatch).toHaveBeenLastCalledWith({ type: "updateTask", botId: "meti", threadId: "t1", patch: { archivedAt: null } });
  });

  it("defers Start fresh for the length of the Undo toast, and Undo cancels it", () => {
    const dispatch = vi.fn();
    runPaletteAction(action("chat-fresh"), dispatch, stateOf());
    expect(pending.defer).toHaveBeenCalledWith(expect.objectContaining({ botId: "meti", threadId: "t1", delayMs: UNDO_TTL_MS }));
    expect(dispatch).not.toHaveBeenCalled();
    const toast = getPowerToast()!;
    expect(toast.text).toBe("Starting fresh in “Quarterly plan”");
    toast.actions[0]!.run();
    expect(pending.cancel).toHaveBeenCalledWith("meti", "t1");
    expect(getPowerToast()).toBeNull();
  });

  it("takes the Undo toast away once the held reset is sent, and leaves a later toast in place", () => {
    runPaletteAction(action("chat-fresh"), vi.fn(), stateOf());
    expect(pending.sent).toHaveBeenCalledWith("meti", "t1", expect.any(Function));
    const sent = pending.sent.mock.calls[0]![2] as () => void;
    sent();
    expect(getPowerToast()).toBeNull();
    runPaletteAction(action("chat-fresh"), vi.fn(), stateOf());
    showToast("Saved");
    (pending.sent.mock.calls[1]![2] as () => void)();
    expect(getPowerToast()!.text).toBe("Saved");
  });

  it("says it is too late when Undo finds no held reset", () => {
    pending.cancel.mockReturnValueOnce(false);
    runPaletteAction(action("chat-fresh"), vi.fn(), stateOf());
    getPowerToast()!.actions[0]!.run();
    expect(getPowerToast()!.text).toBe("It's too late to undo that.");
    expect(getPowerToast()!.actions).toEqual([]);
  });

  it("asks for the new title of the open thread, and renames only that thread", () => {
    const dispatch = vi.fn();
    const step = runPaletteAction(action("chat-rename"), dispatch, stateOf());
    expect(step).toMatchObject({ labelKey: "task.renameAria", value: "Quarterly plan" });
    expect(dispatch).not.toHaveBeenCalled();
    step!.commit("  Quarterly plan  ");
    step!.commit("   ");
    expect(dispatch).not.toHaveBeenCalled();
    step!.commit(" Palette plan ");
    expect(dispatch.mock.calls).toEqual([[{ type: "renameTask", botId: "meti", threadId: "t1", title: "Palette plan" }]]);
  });

  it("shows an error of the held request", () => {
    const dispatch = vi.fn();
    action("chat-fresh").run(dispatch, stateOf());
    pending.defer.mock.calls[0]![0].onError("no");
    expect(dispatch).toHaveBeenCalledWith({ type: "error", message: "no" });
  });
});

describe("what the open chat allows", () => {
  const instances = [{ instanceId: "claude", models: { options: [{ id: "fake", label: "Claude Fake" }] } }];
  const base = () => ({ bot: makeBot("meti", "Meti", [{ threadId: "meti-main", title: "Quarterly plan" }]), instances, remoteClient: false, canWrite: true as boolean | null });

  it("reads the model, the title and the thread of the open bot", () => {
    const facts = chatFacts(base());
    expect(facts.modelLabel).toBe("Claude Fake");
    expect(facts.label).toBe("Quarterly plan");
    expect(facts.thread).toEqual({ id: "meti-main", title: "Quarterly plan", pinned: false, archivedAt: null });
    expect(facts.canStartFresh).toBe(false);
  });

  it("has no thread, and names the bot, when the thread has no saved title", () => {
    const profile = makeBot("meti", "Meti");
    const facts = chatFacts({ ...base(), bot: profile });
    expect(facts.thread).toBeNull();
    expect(facts.label).toBe("Meti");
  });

  it("writes only when the chat controls know they may", () => {
    expect(chatFacts(base()).canWrite).toBe(true);
    expect(chatFacts({ ...base(), canWrite: false }).canWrite).toBe(false);
    expect(chatFacts({ ...base(), canWrite: null }).canWrite).toBe(false);
  });

  it("allows Start fresh once the bot has a message and is idle", () => {
    const profile = base().bot;
    profile.messages = [{ id: "m1", role: "user", text: "hi" } as never];
    expect(chatFacts({ ...base(), bot: profile }).canStartFresh).toBe(true);
    profile.busy = true;
    expect(chatFacts({ ...base(), bot: profile }).canStartFresh).toBe(false);
  });
});

describe("This chat in a room", () => {
  const room = { id: "launch", threadId: "r1", name: "Launch", canWrite: true };
  const roomState = (over: Partial<ChatFacts> = {}, canWrite = true) => stateOf({
    bot: null, group: { ...room, canWrite },
    chat: chat({ label: "Launch plan", thread: { id: "r1", title: "Launch plan", pinned: false, archivedAt: null }, canWrite, ...over }),
  });

  it("shows rename, pin, archive and Copy link for a room thread, and no row of a bot", () => {
    expect(ids(roomState())).toEqual(["chat-rename", "chat-pin", "chat-archive", "chat-link"]);
  });

  it("keeps only Copy link in a room this person cannot write in", () => {
    expect(ids(roomState({}, false))).toEqual(["chat-link"]);
  });

  it("shows no thread row for a room thread without a title", () => {
    expect(ids(roomState({ thread: null }))).toEqual([]);
  });

  it("renames, pins with the saved title, and archives the room thread with the room's own actions, and Undo restores it", () => {
    vi.setSystemTime(2000);
    const dispatch = vi.fn();
    runPaletteAction(action("chat-rename"), dispatch, roomState())!.commit(" Launch day ");
    action("chat-pin").run(dispatch, roomState());
    action("chat-pin").run(dispatch, roomState({ thread: { id: "r1", title: "Neuer Thread", pinned: true, archivedAt: null, savedTitle: "New thread" } }));
    runPaletteAction(action("chat-archive"), dispatch, roomState());
    expect(getPowerToast()!.text).toBe("Archived “Launch plan”");
    getPowerToast()!.actions[0]!.run();
    expect(dispatch.mock.calls).toEqual([
      [{ type: "renameGroupTask", groupId: "launch", threadId: "r1", title: "Launch day" }],
      [{ type: "pinGroupTask", groupId: "launch", threadId: "r1", pinned: true, title: "Launch plan" }],
      [{ type: "pinGroupTask", groupId: "launch", threadId: "r1", pinned: false, title: "New thread" }],
      [{ type: "archiveGroupTask", groupId: "launch", threadId: "r1", archivedAt: 2000 }],
      [{ type: "archiveGroupTask", groupId: "launch", threadId: "r1", archivedAt: null }],
    ]);
  });

  it("copies the link of the room thread", async () => {
    action("chat-link").run(vi.fn(), roomState());
    await vi.waitFor(() => expect(getPowerToast()?.text).toBe("Copied"));
    expect(copied).toHaveBeenCalledWith(threadRefUrl({ botId: "launch", threadId: "r1" }));
  });

  it("reads the title, pin, archive and working state of the open room thread", () => {
    const group = { id: "launch", name: "Launch", memberIds: [], threadId: "r1", tasks: [{ threadId: "r1", title: "Launch plan", createdAt: 1, pinned: true, archivedAt: 5 }] } as unknown as Group;
    expect(roomChatFacts({ group, remoteClient: false, canWrite: true })).toEqual({
      label: "Launch plan", modelLabel: null, remoteClient: false, canStartFresh: false,
      thread: { id: "r1", title: "Launch plan", pinned: true, archivedAt: 5, savedTitle: "Launch plan", working: false }, callMode: null, canWrite: true,
    });
    const answering = { ...group, tasks: [{ threadId: "r1", title: "Launch plan", createdAt: 1, working: true, busyBotId: "pepper" }] } as unknown as Group;
    expect(roomChatFacts({ group: answering, remoteClient: false, canWrite: true }).thread?.working).toBe(true);
    const untitled = roomChatFacts({ group: { ...group, tasks: [] }, remoteClient: false, canWrite: false });
    expect(untitled.thread).toBeNull();
    expect(untitled.label).toBe("Launch");
  });
});
