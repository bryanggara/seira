import { afterEach, describe, expect, it } from "vitest";

import { WHITEBOARD_LIMITS, type WhiteboardFrame } from "../../shared/whiteboard.ts";
import { member, whiteboardAgentFixture } from "../testing/whiteboard-agent-fixture.ts";

const sticky = (id: string, x: number, y: number, extra: Record<string, unknown> = {}) => ({ op: "add", element: { id, type: "sticky", x, y, w: 100, h: 80, text: id, color: "yellow", ...extra } });

let fixture: ReturnType<typeof whiteboardAgentFixture>;
const start = (options?: Parameters<typeof whiteboardAgentFixture>[0]) => (fixture = whiteboardAgentFixture({ threads: { t1: ["scout", "chief"], t2: ["other"] }, ...options }));
afterEach(() => fixture?.close());

async function board(title?: string) {
  const made = await fixture.call({ action: "create", ...(title ? { title } : {}) });
  expect(made.status).toBe(201);
  return made.body.whiteboard.id as string;
}

describe("the whiteboard bot route", () => {
  it("creates a board in the turn's conversation and lists it", async () => {
    start();
    const boardId = await board("Plan");
    const listed = await fixture.call({ action: "list" });
    expect(listed.body.whiteboards).toEqual([{ id: boardId, title: "Plan", seq: 0, elements: 0, pages: [{ id: "p1", name: "Page 1" }] }]);
    expect(fixture.host.summary(boardId)).toMatchObject({ threadId: "t1", createdBy: { kind: "bot", id: "scout" } });
  });

  it("claims at once: the claim frame goes out when the bot claims", async () => {
    start();
    const boardId = await board();
    fixture.frames.length = 0;
    const claimed = await fixture.call({ action: "claim", boardId, area: { x: 0, y: 0, w: 400, h: 300 } });
    expect(claimed.status).toBe(200);
    const frame = fixture.frames.find((one): one is Extract<WhiteboardFrame, { kind: "whiteboard.claim" }> => one.kind === "whiteboard.claim");
    expect(frame).toMatchObject({ boardId, botId: "scout", claim: { page: "p1", area: { x: 0, y: 0, w: 400, h: 300 } } });
  });

  it("claims the written area on the first write of a turn that has no claim, and ends the claim with the turn", async () => {
    start();
    const boardId = await board();
    fixture.frames.length = 0;
    const out = await fixture.call({ action: "write", boardId, ops: [sticky("a", 10, 20), sticky("b", 300, 20)] });
    expect(out.status).toBe(200);
    expect(fixture.frames[0]).toMatchObject({ kind: "whiteboard.claim", botId: "scout", claim: { area: { x: 10, y: 20, w: 390, h: 80 } } });
    expect(fixture.host.claims(boardId)).toHaveLength(1);
    fixture.frames.length = 0;
    fixture.turns.end("scout", "t1");
    expect(fixture.host.claims(boardId)).toEqual([]);
    expect(fixture.frames).toEqual([expect.objectContaining({ kind: "whiteboard.claim", botId: "scout", claim: null })]);
  });

  it("returns the revs, at most 5 issues worst first with the count of the rest, and one short line, and posts one card", async () => {
    start();
    const boardId = await board("Plan");
    const ops = Array.from({ length: 12 }, (_, i) => sticky(`s${i}`, i * 10, 0));
    const out = await fixture.call({ action: "write", boardId, ops });
    expect(out.status).toBe(200);
    expect(Object.keys(out.body.revs)).toHaveLength(12);
    expect(out.body.issues.length).toBeLessThanOrEqual(5);
    expect(out.body.issues.length + out.body.moreIssues).toBeGreaterThan(5);
    const severities = out.body.issues.map((one: { severity: number }) => one.severity);
    expect(severities).toEqual([...severities].sort((a, b) => b - a));
    expect(out.body.text).toMatch(/^Wrote to the board \(added 12, changed 0, removed 0\)/);
    expect(fixture.cards).toHaveLength(1);
    expect(fixture.cards[0]).toMatchObject({
      threadId: "t1", from: "scout", text: "Whiteboard updated: 12 added.",
      card: { boardId, title: "Plan", page: "p1", seq: 1, added: 12, changed: 0, removed: 0 },
    });
    expect(fixture.cards[0]!.card.writeId).toMatch(/\S/);
  });

  it("posts no card for a write that was refused", async () => {
    start();
    const boardId = await board();
    const out = await fixture.call({ action: "write", boardId, ops: [{ op: "update", id: "missing", set: { text: "x" } }] });
    expect(out.status).toBe(409);
    expect(fixture.cards).toEqual([]);
  });

  it("refuses a board of another conversation unless the bot manages a bot there (whiteboard_not_yours)", async () => {
    const chief = member("chief", { chiefOfStaff: true, managedSections: ["B"], section: "A" });
    start({ bots: [member("other", { section: "B" }), chief] });
    const made = fixture.host.create({ threadId: "t2", creator: { kind: "person", id: "p" } });
    const refused = await fixture.call({ action: "write", boardId: made.id, ops: [sticky("a", 0, 0)] });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe("whiteboard_not_yours");
    expect((await fixture.call({ action: "read", boardId: made.id })).status).toBe(403);
    const allowed = await fixture.call({ action: "write", boardId: made.id, ops: [sticky("a", 0, 0)] }, { from: chief });
    expect(allowed.status).toBe(200);
    expect(fixture.host.board(made.id)?.elements).toHaveLength(1);
  });

  it("needs authority over every bot of a room, and refuses a conversation with no bots", async () => {
    const chief = member("chief", { chiefOfStaff: true, managedSections: ["B"], section: "A" });
    start({ threads: { t1: ["scout", "chief"], room: ["one", "two"], empty: [] }, bots: [member("one", { section: "B" }), member("two", { section: "C" }), chief] });
    const room = fixture.host.create({ threadId: "room", creator: { kind: "person", id: "p" } });
    const empty = fixture.host.create({ threadId: "empty", creator: { kind: "person", id: "p" } });
    for (const id of [room.id, empty.id]) {
      const out = await fixture.call({ action: "write", boardId: id, ops: [sticky("a", 0, 0)] }, { from: chief });
      expect(out.status).toBe(403);
      expect(out.body.code).toBe("whiteboard_not_yours");
      expect(fixture.host.board(id)?.elements).toEqual([]);
    }
  });

  it("refuses a write to another conversation whose turns a guest drives", async () => {
    const chief = member("chief", { chiefOfStaff: true, managedSections: ["B"], section: "A" });
    start({ bots: [member("other", { section: "B" }), chief], guestThreads: ["t2"] });
    const made = fixture.host.create({ threadId: "t2", creator: { kind: "person", id: "p" } });
    expect((await fixture.call({ action: "write", boardId: made.id, ops: [sticky("a", 0, 0)] }, { from: chief })).status).toBe(403);
    expect((await fixture.call({ action: "claim", boardId: made.id }, { from: chief })).status).toBe(403);
    expect(fixture.host.board(made.id)?.elements).toEqual([]);
  });

  it("refuses create, claim and write on a turn that ended, and changes nothing", async () => {
    start();
    const boardId = await board();
    const ended = { canCommit: () => false };
    expect((await fixture.call({ action: "create" }, ended)).status).toBe(401);
    expect((await fixture.call({ action: "claim", boardId }, ended)).status).toBe(401);
    expect((await fixture.call({ action: "write", boardId, ops: [sticky("a", 0, 0)] }, ended)).status).toBe(401);
    expect(fixture.host.list("t1")).toHaveLength(1);
    expect(fixture.host.claims(boardId)).toEqual([]);
    expect(fixture.host.board(boardId)?.elements).toEqual([]);
    expect(fixture.cards).toEqual([]);
    expect((await fixture.call({ action: "read", boardId }, ended)).status).toBe(200);
  });

  it("refuses a turn a guest drives, and a turn that ended", async () => {
    start();
    const boardId = await board();
    const guest = await fixture.call({ action: "write", boardId, ops: [sticky("a", 0, 0)] }, { guestDriven: true });
    expect(guest.status).toBe(403);
    expect(fixture.host.board(boardId)?.elements).toEqual([]);
    const ended = await fixture.call({ action: "write", boardId, ops: [sticky("a", 0, 0)] }, { guestDriven: false, canCommit: () => false });
    expect(ended.status).toBe(401);
  });

  it("passes a locked or busy element through as whiteboard_locked or whiteboard_busy and changes nothing", async () => {
    start();
    const boardId = await board();
    const person = { kind: "person", id: "p" } as const;
    expect(fixture.host.write(boardId, { ops: [sticky("lock", 0, 0, { locked: true }), sticky("busy", 200, 0)] }, person).ok).toBe(true);
    const locked = await fixture.call({ action: "write", boardId, ops: [sticky("fresh", 0, 300), { op: "update", id: "lock", set: { text: "bot" } }] });
    expect(locked.status).toBe(409);
    expect(locked.body.code).toBe("whiteboard_locked");
    expect(fixture.host.board(boardId)?.elements.map((el) => el.id).sort()).toEqual(["busy", "lock"]);
    fixture.host.typing(boardId, "busy");
    const busy = await fixture.call({ action: "write", boardId, ops: [{ op: "update", id: "busy", set: { text: "bot" } }] });
    expect(busy.status).toBe(409);
    expect(busy.body.code).toBe("whiteboard_busy");
  });

  it("reads an outline with one line per element, text cut at 80 characters, at most 300 lines and a cursor (AC-17)", async () => {
    start();
    const boardId = await board();
    const long = "word ".repeat(40);
    const ops = Array.from({ length: 350 }, (_, i) => sticky(`e${String(i).padStart(3, "0")}`, (i % 20) * 120, Math.floor(i / 20) * 100, i === 0 ? { text: long } : {}));
    expect((await fixture.call({ action: "write", boardId, ops: ops.slice(0, 200) })).status).toBe(200);
    expect((await fixture.call({ action: "write", boardId, ops: ops.slice(200) })).status).toBe(200);
    const first = await fixture.call({ action: "read", boardId });
    expect(first.status).toBe(200);
    const lines = (first.body.text as string).split("\n");
    expect(lines.length).toBeLessThanOrEqual(WHITEBOARD_LIMITS.readLines);
    expect(Buffer.byteLength(first.body.text)).toBeLessThanOrEqual(WHITEBOARD_LIMITS.readBytes);
    expect(lines[0]).toMatch(/^Board "Whiteboard" \| page "Page 1" \| seq 2 \| 350 elements/);
    expect(lines[1]).toMatch(/^e000 sticky @0,0 100x80 yellow "word word/);
    expect(lines[1]!.match(/"([^"]*)"$/)![1]!.length).toBeLessThanOrEqual(80);
    expect(typeof first.body.cursor).toBe("string");
    const second = await fixture.call({ action: "read", boardId, cursor: first.body.cursor });
    expect(second.body.text).not.toContain("e000 ");
  });

  it("starts a page of more than 300 elements with its frames (AC-18)", async () => {
    start();
    const boardId = await board();
    const frame = { op: "add", element: { id: "f1", type: "frame", x: -50, y: -50, w: 1000, h: 2000, title: "Intro" } };
    expect((await fixture.call({ action: "write", boardId, ops: [frame, ...Array.from({ length: 150 }, (_, i) => sticky(`a${i}`, (i % 8) * 110, Math.floor(i / 8) * 90))] })).status).toBe(200);
    expect((await fixture.call({ action: "write", boardId, ops: Array.from({ length: 160 }, (_, i) => sticky(`b${i}`, 5000 + (i % 8) * 110, Math.floor(i / 8) * 90)) })).status).toBe(200);
    const out = await fixture.call({ action: "read", boardId });
    const lines = (out.body.text as string).split("\n");
    expect(lines[1]).toMatch(/^frame f1 "Intro" 150 elements @-50,-50 1000x2000/);
    const inside = await fixture.call({ action: "read", boardId, frame: "f1" });
    expect(inside.body.text).toContain("a0 sticky");
    expect(inside.body.text).not.toContain("b0 sticky");
  });

  it("returns full elements for the ids asked, at most 50", async () => {
    start();
    const boardId = await board();
    await fixture.call({ action: "write", boardId, ops: [sticky("a", 0, 0), sticky("b", 200, 0)] });
    const out = await fixture.call({ action: "read", boardId, ids: ["b"] });
    expect(out.body.elements).toEqual([expect.objectContaining({ id: "b", type: "sticky", rev: 1 })]);
    expect((await fixture.call({ action: "read", boardId, ids: Array.from({ length: 51 }, (_, i) => `i${i}`) })).status).toBe(400);
  });

  it("fills the page of adds that name none", async () => {
    start();
    const boardId = await board();
    expect(fixture.host.setPages(boardId, [{ id: "p1", name: "One" }, { name: "Two" }])).toMatchObject({ pages: [{ id: "p1" }, { id: "p2" }] });
    const out = await fixture.call({ action: "write", boardId, page: "p2", ops: [sticky("a", 0, 0)] });
    expect(out.status).toBe(200);
    expect(fixture.host.board(boardId, "p2")?.elements).toHaveLength(1);
    expect(fixture.cards[0]!.card.page).toBe("p2");
  });

  it("accepts a picture that a message of the board's conversation carries, and refuses every other name with whiteboard_shape", async () => {
    start({ carried: { t1: ["shown.png"], t2: ["elsewhere.png"] } });
    const boardId = await board();
    const image = (attachment: string) => ({ op: "add", element: { type: "image", x: 0, y: 0, w: 80, h: 80, alt: "pic", attachment } });
    expect((await fixture.call({ action: "write", boardId, ops: [image("shown.png")] })).status).toBe(200);
    for (const name of ["elsewhere.png", "avatar-1.png", "../x.png", "../x"]) {
      const refused = await fixture.call({ action: "write", boardId, ops: [image(name)] });
      expect(refused.status, name).toBe(409);
      expect(refused.body.code, name).toBe("whiteboard_shape");
    }
    expect(fixture.host.board(boardId)?.elements).toHaveLength(1);
  });

  it("refuses a body that is not an action", async () => {
    start();
    expect((await fixture.call({ action: "erase" })).status).toBe(400);
    expect((await fixture.call({ action: "write" })).status).toBe(400);
    const boardId = await board();
    expect((await fixture.call({ action: "write", boardId })).status).toBe(400);
    expect((await fixture.call({ action: "read", boardId: "nope" })).status).toBe(404);
  });
});
