import { prepared } from "./message-db.ts";
import { PublicError } from "./public-error.ts";
import type { RequestThread } from "./runtime/types.ts";
import type { Message } from "./store.ts";

const THREAD_KINDS = new Set<Message["kind"]>(["text", "widget", "app"]);

const speakerThreads = new WeakMap<object, string>();
/** Keeps the thread a room turn answers in on the turn's speaker object, so the lines the bot says join that thread. */
export function rememberSpeakerThread(speaker: object, rootId: string | undefined): void {
  if (rootId) speakerThreads.set(speaker, rootId);
}
/** The thread a bot line joins: only the kinds a person can reply to, and only for a speaker that answers in a thread. */
export function speakerThreadFor(speaker: object | undefined, kind: Message["kind"]): { threadRootId?: string } {
  const threadRootId = speaker && THREAD_KINDS.has(kind) ? speakerThreads.get(speaker) : undefined;
  return threadRootId ? { threadRootId } : {};
}

export function requestThreadOf(line: Pick<Message, "id" | "threadRootId"> | undefined, rootId: string | undefined): RequestThread | undefined {
  return line && rootId && line.threadRootId === rootId ? { rootId, messageId: line.id } : undefined;
}

export function continuedThread(messages: readonly Message[], thread: RequestThread | undefined): string | undefined {
  if (!thread) return undefined;
  const line = messages.find((message) => message.id === thread.messageId);
  return line?.role === "user" && line.threadRootId === thread.rootId ? thread.rootId : undefined;
}

/** The root a new room line joins, or undefined for a line outside any thread. A line may name any message of a
 * thread: it joins that thread's root, so a reply to a reply stays one level. With no name, a reply to a line that is
 * in a thread joins that thread. */
export function threadRootFor(messages: readonly Message[], value: unknown, replyTo?: Message): string | undefined {
  if (value === undefined || value === null || value === "") return replyTo?.threadRootId;
  if (typeof value !== "string") throw new PublicError("threadRootId must be a message id", 400);
  const target = messages.find((message) => message.id === value);
  if (!target || !THREAD_KINDS.has(target.kind) || !target.text?.trim()) {
    throw new PublicError("the message that starts the thread is no longer available", 404);
  }
  return target.threadRootId ?? target.id;
}

/** Lines per thread root in one conversation, counted over the whole log (a page may hold only some of a thread). */
export function threadReplyCounts(threadId: string, rootIds: readonly string[]): Map<string, number> {
  if (rootIds.length === 0) return new Map();
  const rows = prepared("SELECT json_extract(json, '$.threadRootId') AS root, count(*) AS n FROM messages WHERE thread_id = ?1 AND json_extract(json, '$.threadRootId') IS NOT NULL AND json_extract(json, '$.threadRootId') IN (SELECT value FROM json_each(?2)) GROUP BY root")
    .all(threadId, JSON.stringify(rootIds)) as Array<{ root: string; n: number }>;
  return new Map(rows.map((row) => [row.root, row.n]));
}

/** The page's messages with `replyCount` on each thread root that has replies. The count covers the whole log, not the page. */
export function withReplyCounts<T extends Message | Record<string, unknown>>(
  threadId: string,
  messages: readonly T[],
  count: typeof threadReplyCounts = threadReplyCounts,
): T[] {
  const counts = count(threadId, messages.map((message) => (message as Message).id));
  if (counts.size === 0) return messages as T[];
  return messages.map((message) => {
    const replies = counts.get((message as Message).id);
    return replies ? { ...message, replyCount: replies } : message;
  });
}
