import type { WhiteboardViewRef } from "../../shared/whiteboard";

// The page the person has open in the chat's page pane. It travels with what they type, so the bot knows which page
// "this" means while the page sits beside the conversation.
export type OpenPage =
  | { appId: string; rev: number; whiteboard?: undefined }
  | { appId?: undefined; whiteboard: WhiteboardViewRef };

/** What names an open page: the message id of an app page, or the id of a whiteboard. */
export const openPageKey = (page: OpenPage): string => page.appId ?? page.whiteboard.boardId;

const open = new Map<string, OpenPage>();
const listeners = new Set<() => void>();

/** One page at a time per chat: opening another tells the first to close. */
export function openPage(threadId: string, page: OpenPage): void {
  open.set(threadId, page);
  for (const listener of listeners) listener();
}

export function onPageOpened(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Only the page that opened clears itself, so closing an old pane never drops a newer one. `key` is the message id
 * of an app page or the id of a whiteboard. */
export function closePage(threadId: string, key: string): void {
  const page = open.get(threadId);
  if (page && openPageKey(page) === key) open.delete(threadId);
}

export function openPageFor(threadId: string): OpenPage | undefined {
  return open.get(threadId);
}
