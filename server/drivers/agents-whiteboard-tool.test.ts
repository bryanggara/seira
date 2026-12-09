import { afterEach, describe, expect, it } from "vitest";

import { WHITEBOARD_LIMITS } from "../../shared/whiteboard.ts";
import { whiteboardAgentFixture } from "../testing/whiteboard-agent-fixture.ts";
import { callTool } from "./agents-call.ts";
import { availableTools, catalogProfileFromEnv } from "./agents-catalog.ts";
import { TOOL_GROUP_MEMBERS } from "./agents-tool-groups.ts";
import { WHITEBOARD_DESCRIPTION_LIMIT, WHITEBOARD_TOOL_DEFINITION } from "./agents-whiteboard-tool.ts";

let fixture: ReturnType<typeof whiteboardAgentFixture>;
afterEach(async () => { await fixture?.close(); fixture = undefined as never; });
const open = () => (fixture = whiteboardAgentFixture({ threads: { t1: ["scout"] } }));
const sticky = (id: string, x: number, y: number) => ({ op: "add", element: { id, type: "sticky", x, y, w: 100, h: 80, text: id, color: "yellow" } });

describe("the whiteboard tool definition", () => {
  it("offers list, create, claim, read and write, in at most 2,500 characters of description and schema (AC-16)", () => {
    expect(WHITEBOARD_TOOL_DEFINITION.inputSchema.properties.action.enum).toEqual(["list", "create", "claim", "read", "write"]);
    const size = WHITEBOARD_TOOL_DEFINITION.description.length + JSON.stringify(WHITEBOARD_TOOL_DEFINITION.inputSchema).length;
    expect(size).toBeLessThanOrEqual(WHITEBOARD_DESCRIPTION_LIMIT);
    expect(WHITEBOARD_DESCRIPTION_LIMIT).toBe(2_500);
  });

  it("tells the bot to batch, to use near or layout, to put questions as hints, and to read first", () => {
    const text = WHITEBOARD_TOOL_DEFINITION.description;
    expect(text).toContain(`ONE write, up to ${WHITEBOARD_LIMITS.opsPerWrite} ops`);
    expect(text).toMatch(/near:\{id,side,gap\} or layout/);
    expect(text).toContain("empty text with a hint");
    expect(text).toContain("Read first before you change a board that a person changed");
  });

  it("is in the catalog and in the pages group", () => {
    const names = availableTools(catalogProfileFromEnv({ SEIRA_BOT_ID: "bot-whiteboard" })).map((tool) => tool.name);
    expect(names).toContain("whiteboard");
    expect(TOOL_GROUP_MEMBERS.pages.tools.has("whiteboard")).toBe(true);
  });
});

describe("the whiteboard tool call", () => {
  it("creates, lists and writes through the route and answers in short lines", async () => {
    open();
    const created = await callTool("whiteboard", { action: "create", title: "Plan" }, fixture.context);
    expect(created.isError).toBeUndefined();
    const boardId = fixture.host.list("t1")[0]!.id;
    expect(created.text).toContain(`Created the whiteboard ${boardId}`);
    expect((await callTool("whiteboard", { action: "list" }, fixture.context)).text).toContain(`${boardId} "Plan" change 0, 0 elements`);
    const claim = await callTool("whiteboard", { action: "claim", board_id: boardId, area: { x: 0, y: 0, w: 300, h: 200 } }, fixture.context);
    expect(claim.text).toContain("Claimed on page p1.");
    const written = await callTool("whiteboard", { action: "write", board_id: boardId, ops: [sticky("a", 0, 0)] }, fixture.context);
    expect(written.text).toContain("Wrote to the board (added 1, changed 0, removed 0); it is now at change 1.");
    expect(written.text).toContain('Revs: {"a":1}');
  });

  it("reads an outline of at most 300 lines with a cursor, and its frames first on a long page (AC-17, AC-18)", async () => {
    open();
    await callTool("whiteboard", { action: "create" }, fixture.context);
    const boardId = fixture.host.list("t1")[0]!.id;
    const at = (i: number) => sticky(`e${String(i).padStart(3, "0")}`, (i % 20) * 120, Math.floor(i / 20) * 100);
    await callTool("whiteboard", { action: "write", board_id: boardId, ops: [{ op: "add", element: { id: "f1", type: "frame", x: -20, y: -20, w: 1200, h: 300, title: "Top" } }, ...Array.from({ length: 150 }, (_, i) => at(i))] }, fixture.context);
    await callTool("whiteboard", { action: "write", board_id: boardId, ops: Array.from({ length: 160 }, (_, i) => at(i + 150)) }, fixture.context);
    const out = await callTool("whiteboard", { action: "read", board_id: boardId }, fixture.context);
    const lines = out.text.split("\n");
    expect(lines[0]).toMatch(/^Board .* 311 elements/);
    expect(lines[1]).toMatch(/^frame f1 "Top"/);
    expect(lines.length).toBeLessThanOrEqual(WHITEBOARD_LIMITS.readLines + 2);
    expect(out.text).toMatch(/More: call read again with cursor=\d+\./);
  });

  it("lists at most 5 layout problems, worst first, and counts the rest (AC-23)", async () => {
    open();
    await callTool("whiteboard", { action: "create" }, fixture.context);
    const boardId = fixture.host.list("t1")[0]!.id;
    const out = await callTool("whiteboard", { action: "write", board_id: boardId, ops: Array.from({ length: 12 }, (_, i) => sticky(`s${i}`, i * 10, 0)) }, fixture.context);
    expect(out.text).toContain("Layout problems, worst first:");
    expect(out.text.split("\n").filter((line) => line.startsWith("- overlap")).length).toBeLessThanOrEqual(5);
    expect(out.text).toMatch(/- and \d+ more/);
  });

  it("returns a refusal in words, says nothing changed and names the code", async () => {
    open();
    await callTool("whiteboard", { action: "create" }, fixture.context);
    const boardId = fixture.host.list("t1")[0]!.id;
    fixture.host.write(boardId, { ops: [{ op: "add", element: { id: "lock", type: "sticky", x: 0, y: 0, w: 100, h: 80, text: "", color: "yellow", locked: true } }] }, { kind: "person", id: "p" });
    const out = await callTool("whiteboard", { action: "write", board_id: boardId, ops: [{ op: "update", id: "lock", set: { text: "x" } }] }, fixture.context);
    expect(out.isError).toBe(true);
    expect(out.text).toContain("[whiteboard_locked]");
    expect(out.text).toContain("Leave that element alone");
    expect(out.text).toContain("op 0 (lock)");
  });

  it("refuses an action that is not one of the five", async () => {
    open();
    expect((await callTool("whiteboard", { action: "erase" }, fixture.context)).isError).toBe(true);
  });
});
