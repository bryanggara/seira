import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { WhiteboardAuthor } from "../../shared/whiteboard.ts";
import type { RequestAuth } from "../request-auth.ts";
import { personKey } from "../person-key.ts";
import { memberAudiences } from "../shared-desktop.ts";
import type { BotRecord } from "../store.ts";
import { createVisibilityHost } from "./visibility-host.ts";
import { createWhiteboardHost, type WhiteboardHost } from "./whiteboard-host.ts";

const PERSON: WhiteboardAuthor = { kind: "person", id: "p_ada" };
const bots = [
  { id: "open", threadId: "t-open", section: "Ops", tasks: [{ threadId: "t-open" }, { threadId: "t-mine" }, { threadId: "t-other" }] },
  { id: "hr", threadId: "t-hr", section: "People", visibility: { people: ["ada@example.test"] }, tasks: [{ threadId: "t-hr" }] },
] as unknown as BotRecord[];
const owners: Record<string, BotRecord> = { "t-open": bots[0]!, "t-mine": bots[0]!, "t-other": bots[0]!, "t-hr": bots[1]! };
const session = (email: string) => ({ kind: "session", scopes: ["client"], session: { email } }) as unknown as RequestAuth;
const ADA = session("ada@example.test");
const BOB = session("bob@example.test");

describe("a whiteboard picture follows the access of its conversation", () => {
  let boards: WhiteboardHost;
  let referenced: Record<string, string[]>;
  let shared: boolean;
  afterEach(() => boards.close());

  const open = () => {
    boards = createWhiteboardHost({ dataDir: ":memory:", emit: () => {} });
    return hostOver();
  };
  const hostOver = () => {
    referenced = {};
    shared = false;
    const bob = personKey({ id: "", email: "bob@example.test" });
    return createVisibilityHost({
      store: () => ({
        bots, groups: [], bot: (id: string) => bots.find((one) => one.id === id), group: () => undefined,
        botByThread: (threadId: string) => owners[threadId], groupByThread: () => undefined, patchGroup: () => undefined,
      }) as never,
      routines: () => null,
      team: false,
      audiencesFor: (viewer) => (shared && viewer.kind === "member" ? memberAudiences(viewer.email, (threadId) => (threadId === "t-mine" ? bob : "someone-else")) : undefined),
      variant: () => (shared ? "shared" : ""),
      threadsReferencing: (name) => referenced[name] ?? [],
      boardThreads: (name) => boards.threadsUsingAttachment(name),
    });
  };
  const place = (threadId: string, name: string, deleted = false) => {
    const id = boards.create({ threadId, creator: PERSON }).id;
    boards.store.allowAttachment(id, name);
    if (deleted) boards.remove(id);
    return id;
  };
  const served = (host: ReturnType<typeof open>, auth: RequestAuth, name: string) => host.subjectVisible({ kind: "attachment", name }, host.visibleTo(host.viewerFor(auth)));

  it("refuses a picture that only a board of a hidden conversation holds", () => {
    const host = open();
    place("t-hr", "secret.png");
    expect(served(host, BOB, "secret.png")).toBe(false);
    expect(served(host, ADA, "secret.png")).toBe(true);
    expect(served(host, BOB, "unknown.png")).toBe(true);
  });

  it("refuses the picture of a deleted board that can still come back", () => {
    const host = open();
    place("t-hr", "kept.png", true);
    expect(served(host, BOB, "kept.png")).toBe(false);
  });

  it("refuses a picture at once when it is placed on a board of a private conversation", () => {
    const host = open();
    expect(served(host, BOB, "late.png")).toBe(true);
    place("t-hr", "late.png");
    expect(served(host, BOB, "late.png")).toBe(false);
  });

  it("keeps refusing the picture of a purged board while its release is pending, also after the store reopens", () => {
    const dir = mkdtempSync(join(tmpdir(), "wb-pending-"));
    try {
      boards = createWhiteboardHost({ dataDir: dir, emit: () => {} });
      const host = hostOver();
      place("t-hr", "gone.png");
      boards.dropThread("t-hr");
      expect(boards.store.pendingReleases()).toEqual(["gone.png"]);
      expect(served(host, BOB, "gone.png")).toBe(false);
      expect(served(host, ADA, "gone.png")).toBe(true);
      boards.close();
      boards = createWhiteboardHost({ dataDir: dir, emit: () => {} });
      const reopened = hostOver();
      expect(served(reopened, BOB, "gone.png")).toBe(false);
      boards.store.releaseDone("gone.png");
      expect(served(reopened, BOB, "gone.png")).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("serves a picture that a board of a visible conversation holds", () => {
    const host = open();
    place("t-open", "shown.png");
    expect(served(host, BOB, "shown.png")).toBe(true);
  });

  it("serves a picture to a viewer who sees one of the conversations that use it", () => {
    const host = open();
    place("t-hr", "both.png");
    referenced["both.png"] = ["t-open"];
    expect(served(host, BOB, "both.png")).toBe(true);
  });

  it("refuses a member limited to own chats a picture of a board in another person's chat, also when their own message names it", () => {
    const host = open();
    shared = true;
    place("t-other", "theirs.png");
    expect(served(host, BOB, "theirs.png")).toBe(false);
    referenced["theirs.png"] = ["t-mine"];
    expect(served(host, BOB, "theirs.png")).toBe(false);
  });

  it("serves a member limited to own chats a picture of a board in their own chat", () => {
    const host = open();
    shared = true;
    place("t-mine", "own.png");
    expect(served(host, BOB, "own.png")).toBe(true);
  });
});
