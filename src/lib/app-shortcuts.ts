import { openBot } from "@/state/thread-navigation";
import type { Action, AppState } from "@/state/store";
import { botCycleStep, shortcutDigit, shortcutLetter } from "./keyboard-shortcuts";
import { canWriteRoomThreads } from "./room-threads";
import { nextShortcutBot, shortcutBots, shownBotIds } from "./sidebar-shortcut-order";

export type AppShortcut<B> =
  | { kind: "newBot" }
  | { kind: "newTask"; botId: string }
  | { kind: "newGroupTask"; groupId: string }
  | { kind: "openBot"; bot: B }
  | { kind: "swallow" };

type AppShortcutEvent = {
  metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; repeat: boolean;
  key: string; code?: string; getModifierState?(key: string): boolean;
};

export type AppShortcutState<B extends { id: string }> = {
  bots: readonly B[];
  selectedId: string | null | undefined;
  selected: (B & { yourAccess?: string }) | undefined;
  room?: { id: string; canWrite: boolean };
};

/** What a window-level Ctrl/⌘ key does: null leaves the event alone, so a key that types text is never taken. */
export function appShortcut<B extends { id: string }>(event: AppShortcutEvent, state: AppShortcutState<B>): AppShortcut<B> | null {
  if (!(event.metaKey || event.ctrlKey)) return null;
  const step = event.shiftKey ? botCycleStep(event) : null;
  if (shortcutLetter(event) === "n" && !event.altKey) {
    if (!event.shiftKey) return { kind: "newBot" };
    const { selected, room } = state;
    if (event.repeat) return { kind: "swallow" };
    if (selected) return selected.yourAccess !== "view" ? { kind: "newTask", botId: selected.id } : { kind: "swallow" };
    return room?.canWrite ? { kind: "newGroupTask", groupId: room.id } : { kind: "swallow" };
  }
  const digit = shortcutDigit(event);
  if (digit !== null) {
    const bot = state.bots[digit - 1];
    return bot ? { kind: "openBot", bot } : null;
  }
  if (step !== null) {
    const bot = nextShortcutBot(state.bots, state.selectedId, step);
    return bot ? { kind: "openBot", bot } : null;
  }
  return null;
}

export interface AppShortcutEnv {
  state: Pick<AppState, "bots" | "groups" | "selectedId" | "activeView">;
  dispatch: (action: Action) => void;
  showThreads: boolean;
  sidebar: ParentNode | null;
}

export function handleAppShortcut(event: KeyboardEvent, env: AppShortcutEnv): boolean {
  if (!(event.metaKey || event.ctrlKey)) return false;
  const { state, dispatch, showThreads } = env;
  const bots = shortcutBots(state.bots.filter((bot) => !bot.hidden), shownBotIds(env.sidebar));
  const selected = state.bots.find((bot) => bot.id === state.selectedId && !bot.hidden);
  const group = selected || state.activeView !== "chat" ? undefined : state.groups.find((one) => one.id === state.selectedId);
  const room = group && { id: group.id, canWrite: canWriteRoomThreads(group, state.bots) };
  const action = appShortcut(event, { bots, selectedId: state.selectedId, selected, room });
  if (!action) return false;
  if (action.kind === "newBot") dispatch({ type: "newBot" });
  else if (action.kind === "newTask") dispatch({ type: "newTask", botId: action.botId });
  else if (action.kind === "newGroupTask") dispatch({ type: "newGroupTask", groupId: action.groupId });
  else if (action.kind === "openBot") openBot(dispatch, action.bot, showThreads);
  return true;
}
