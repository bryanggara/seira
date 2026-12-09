import { api } from "@/state/api";

/** A start-fresh request of one thread: held for Undo, on its way, or refused by the server. */
type Entry = Held | Sending | { kind: "failed"; message: string };

interface Held {
  kind: "held";
  timer: ReturnType<typeof setTimeout>;
  onError: (message: string) => void;
  onSend: Array<() => void>;
}

interface Sending {
  kind: "sending";
  done: Promise<void>;
  waiters: number;
}

/** The thread did not start fresh, so what waited on it must not go out in the old context. */
export class StartFreshFailed extends Error {}

const entries = new Map<string, Entry>();
const keyOf = (botId: string, threadId: string) => `${botId}\u0000${threadId}`;
let hooked = false;

function hookPageHide(): void {
  if (hooked || typeof window === "undefined") return;
  hooked = true;
  window.addEventListener("pagehide", () => { void flushAllPendingFresh(); });
}

function send(botId: string, threadId: string, onError: (message: string) => void): Sending {
  const key = keyOf(botId, threadId);
  const sending: Sending = { kind: "sending", waiters: 0, done: Promise.resolve() };
  sending.done = api(`/api/bots/${botId}/start-fresh`, { method: "POST", body: JSON.stringify({ threadId }), keepalive: true }).then(
    () => {
      if (entries.get(key) === sending) entries.delete(key);
    },
    (cause: unknown) => {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (entries.get(key) === sending) {
        if (sending.waiters > 0) entries.delete(key);
        else {
          entries.set(key, { kind: "failed", message });
          onError(message);
        }
      }
      throw new StartFreshFailed(message);
    },
  );
  entries.set(key, sending);
  return sending;
}

function sendHeld(botId: string, threadId: string, held: Held): Sending {
  clearTimeout(held.timer);
  const sending = send(botId, threadId, held.onError);
  for (const listener of held.onSend) listener();
  return sending;
}

const sendQuietly = (botId: string, threadId: string, held: Held) => sendHeld(botId, threadId, held).done.catch(() => {});

/** Holds a start-fresh request for `delayMs`: nothing is sent while the person can still cancel it. */
export function deferStartFresh({ botId, threadId, delayMs, onError }: { botId: string; threadId: string; delayMs: number; onError: (message: string) => void }): void {
  const key = keyOf(botId, threadId);
  const entry = entries.get(key);
  if (entry && entry.kind !== "failed") return;
  hookPageHide();
  const held: Held = { kind: "held", timer: setTimeout(() => { void sendQuietly(botId, threadId, held); }, delayMs), onError, onSend: [] };
  entries.set(key, held);
}

/** Calls `then` when the held request goes out, or at once when none is held: from then on it cannot be cancelled. */
export function whenFreshSent(botId: string, threadId: string, then: () => void): void {
  const entry = entries.get(keyOf(botId, threadId));
  if (entry?.kind === "held") entry.onSend.push(then);
  else then();
}

/** True while a request is held or on its way, so the thread is not offered a second one. */
export function hasPendingFresh(botId: string, threadId: string): boolean {
  const kind = entries.get(keyOf(botId, threadId))?.kind;
  return kind === "held" || kind === "sending";
}

/** Drops the held request. True when there was one, so nothing reaches the server. */
export function cancelPendingFresh(botId: string, threadId: string): boolean {
  const key = keyOf(botId, threadId);
  const entry = entries.get(key);
  if (entry?.kind !== "held") return false;
  clearTimeout(entry.timer);
  entries.delete(key);
  return true;
}

/**
 * Settles once the server has started the thread fresh, so a message or answer that waits on it goes into the new context.
 * Rejects with `StartFreshFailed` when the server refused it: the caller keeps what it meant to send, and the next call
 * goes ahead in the old context, because the person has then chosen to send again.
 */
export async function flushPendingFresh(botId: string, threadId: string | undefined): Promise<void> {
  if (threadId === undefined) return;
  const key = keyOf(botId, threadId);
  const entry = entries.get(key);
  if (!entry) return;
  if (entry.kind === "failed") {
    entries.delete(key);
    throw new StartFreshFailed(entry.message);
  }
  const sending = entry.kind === "held" ? sendHeld(botId, threadId, entry) : entry;
  sending.waiters += 1;
  await sending.done;
}

export async function flushAllPendingFresh(): Promise<void> {
  const sends: Promise<void>[] = [];
  for (const [key, entry] of entries) {
    if (entry.kind === "held") {
      const [botId, threadId] = key.split("\u0000");
      sends.push(sendQuietly(botId, threadId, entry));
    } else if (entry.kind === "sending") sends.push(entry.done.catch(() => {}));
  }
  await Promise.all(sends);
}
