import { useSyncExternalStore } from "react";

export interface WhiteboardPaneRef {
  boardId: string;
  page?: string;
}

const open = new Map<string, WhiteboardPaneRef>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** Shows a whiteboard in the page pane beside the chat. One page at a time per chat: it replaces what was open. */
export function openWhiteboard(threadId: string, ref: WhiteboardPaneRef): void {
  const known = open.get(threadId);
  if (known?.boardId === ref.boardId && known.page === ref.page) return;
  open.set(threadId, { boardId: ref.boardId, ...(ref.page === undefined ? {} : { page: ref.page }) });
  notify();
}

/** Only the whiteboard that is open clears itself. Without `boardId` it closes whatever is open. */
export function closeWhiteboard(threadId: string, boardId?: string): void {
  const known = open.get(threadId);
  if (!known || (boardId !== undefined && known.boardId !== boardId)) return;
  open.delete(threadId);
  notify();
}

export function openWhiteboardFor(threadId: string): WhiteboardPaneRef | undefined {
  return open.get(threadId);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useOpenWhiteboard(threadId: string | undefined): WhiteboardPaneRef | undefined {
  return useSyncExternalStore(subscribe, () => (threadId === undefined ? undefined : open.get(threadId)), () => undefined);
}
