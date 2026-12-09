import { useEffect, useRef, useSyncExternalStore } from "react";

export type PageRequestKind = "new-group" | "new-todo" | "new-automation" | "new-workflow" | "add-mcp" | "toggle-sidebar";

export const PENDING_REQUEST_MS = 5000;

const listeners = new Map<PageRequestKind, Set<() => void>>();
const pending = new Map<PageRequestKind, number>();
const watchers = new Set<() => void>();

const notify = () => { for (const watcher of Array.from(watchers)) watcher(); };
const subscribe = (watcher: () => void) => {
  watchers.add(watcher);
  return () => { watchers.delete(watcher); };
};
const hasReceiver = (kind: PageRequestKind) => (listeners.get(kind)?.size ?? 0) > 0;

export function requestPage(kind: PageRequestKind, now: number = Date.now()): void {
  const live = listeners.get(kind);
  if (live?.size) {
    for (const listener of Array.from(live)) listener();
    return;
  }
  pending.set(kind, now);
}

export function usePageRequest(kind: PageRequestKind, handler: () => void, active: boolean = true): void {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (!active) return;
    const listener = () => latest.current();
    let set = listeners.get(kind);
    if (!set) listeners.set(kind, (set = new Set()));
    set.add(listener);
    notify();
    const at = pending.get(kind);
    pending.delete(kind);
    if (at !== undefined && Date.now() - at <= PENDING_REQUEST_MS) listener();
    return () => {
      set.delete(listener);
      notify();
    };
  }, [kind, active]);
}

export function usePageReceiver(kind: PageRequestKind): boolean {
  return useSyncExternalStore(subscribe, () => hasReceiver(kind), () => false);
}

export function clearPageRequests(): void {
  pending.clear();
}
