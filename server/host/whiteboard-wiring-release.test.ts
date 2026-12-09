import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WhiteboardAuthor } from "../../shared/whiteboard.ts";
import type { VisibleSet } from "../bot-visibility.ts";

vi.mock("../message-db.ts", () => ({ threadsReferencing: () => [], threadCarriesAttachment: () => false }));

const ROOT = mkdtempSync(join(tmpdir(), "wb-release-"));
process.env.SEIRA_DATA_DIR = join(ROOT, "data");
const { ATTACHMENTS_DIR } = await import("../attachments.ts");
const { createWhiteboards } = await import("./whiteboard-wiring.ts");

const PERSON: WhiteboardAuthor = { kind: "person", id: "p_rama" };

describe("a picture release with the real attachment removal", () => {
  let wired: ReturnType<typeof createWhiteboards> | undefined;
  let boardsDir = "";
  const picture = (name: string) => join(ATTACHMENTS_DIR, name);
  const open = () => {
    wired = createWhiteboards({
      dataDir: boardsDir,
      store: { botByThread: () => null, groupByThread: () => undefined, bot: () => null, appendMessage: () => ({}) as never, patchMessage: () => null, messagesFor: () => [] },
      emit: () => {},
      visible: () => ({ thread: () => true, level: () => "chat" }) as unknown as VisibleSet,
      person: () => "p_rama",
      kept: () => new Set(),
    });
    return wired;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    boardsDir = mkdtempSync(join(ROOT, "boards-"));
    mkdirSync(ATTACHMENTS_DIR, { recursive: true });
  });
  afterEach(() => {
    wired?.host.close();
    wired = undefined;
    vi.useRealTimers();
    rmSync(ATTACHMENTS_DIR, { recursive: true, force: true });
  });
  afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

  it("keeps the pending record and the access restriction while the file cannot be removed, then clears both", () => {
    open();
    const id = wired!.host.create({ threadId: "tA", creator: PERSON }).id;
    mkdirSync(picture("busy.png"));
    writeFileSync(join(picture("busy.png"), "inner"), "x");
    const out = wired!.host.write(id, { ops: [{ op: "add", element: { type: "image", x: 0, y: 0, w: 50, h: 50, alt: "", attachment: "busy.png" } }] }, PERSON, { attachmentOk: () => true });
    expect(out.ok).toBe(true);
    wired!.host.dropThread("tA");
    vi.advanceTimersByTime(0);
    expect(existsSync(picture("busy.png"))).toBe(true);
    expect(wired!.host.store.pendingReleases()).toEqual(["busy.png"]);
    expect(wired!.host.threadsUsingAttachment("busy.png")).toEqual(["tA"]);
    vi.advanceTimersByTime(5_000);
    expect(wired!.host.store.pendingReleases()).toEqual(["busy.png"]);
    expect(wired!.host.threadsUsingAttachment("busy.png")).toEqual(["tA"]);
    rmSync(picture("busy.png"), { recursive: true, force: true });
    writeFileSync(picture("busy.png"), "x");
    vi.advanceTimersByTime(5_000);
    expect(existsSync(picture("busy.png"))).toBe(false);
    expect(wired!.host.store.pendingReleases()).toEqual([]);
    expect(wired!.host.threadsUsingAttachment("busy.png")).toEqual([]);
  });
});
