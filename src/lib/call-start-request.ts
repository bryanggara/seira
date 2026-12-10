import type { CallMode } from "./call-mode";

// The Simple composer picks a call mode from its + menu, away from the call button that owns the start logic
// (voice set-up, Live key and Pro prompts, the unavailable help). The button listens here and starts the call
// exactly as its own call-mode menu would.
interface Receiver {
  start: (mode: CallMode) => void;
  /** The mode a start would use now, or null when the call button would not start one. */
  modeNow: () => CallMode | null;
}
const listeners = new Map<string, Set<Receiver>>();

export function requestCallStart(targetId: string, mode: CallMode): void {
  for (const receiver of Array.from(listeners.get(targetId) ?? [])) receiver.start(mode);
}

export function onCallStartRequest(targetId: string, listener: (mode: CallMode) => void, modeNow: () => CallMode | null = () => null): () => void {
  const receiver: Receiver = { start: listener, modeNow };
  const set = listeners.get(targetId) ?? new Set();
  set.add(receiver);
  listeners.set(targetId, set);
  return () => {
    set.delete(receiver);
    if (set.size === 0 && listeners.get(targetId) === set) listeners.delete(targetId);
  };
}

export function callStartMode(targetId: string): CallMode | null {
  const first = listeners.get(targetId)?.values().next().value;
  return first ? first.modeNow() : null;
}
