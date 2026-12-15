import {
  Bot as BotIcon, Keyboard, ListTodo, Palette, PanelLeft, Puzzle, Search, Server, Settings, SlidersHorizontal, Smartphone, SquarePen, UserPlus, Users, Workflow, Zap,
  type LucideIcon,
} from "lucide-react";
import { pageById, SETTINGS_INDEX } from "@/components/settings/settings-index";
import type { CallMode } from "@/lib/call-mode";
import { requestChatFind } from "@/lib/chat-find";
import { t } from "@/lib/i18n";
import { readInterfaceMode, setInterfaceMode, type InterfaceMode } from "@/lib/interface-mode-core";
import { setAdvancedMode } from "@/lib/interface-mode";
import { requestPage } from "@/lib/page-requests";
import { isMacPlatform, SHORTCUT_GROUPS, shortcutKeysForPlatform, type ShortcutItem } from "@/lib/keyboard-shortcuts";
import { activateGoTo, type GoToItem, type PaletteFacts } from "@/lib/palette-places";
import type { PaletteCandidate } from "@/lib/palette-rank";
import { clearToast, dismissToast, showToast } from "@/lib/power";
import { SIMPLE_ONLY } from "@/lib/simple-only";
import { applySkinChoice, readSkinChoice, resolveSkin, SKIN_MODE, THEME_SKINS } from "@/lib/skins";
import type { LocaleKey } from "@/locales";
import type { Action, Bot, Group } from "@/state/store";

export type ActionScope = "global" | "chat" | "thread";

export const UNDO_TTL_MS = 8000;

export interface ChatFacts {
  /** The thread title, or the bot name when the open thread has no saved title. */
  label: string;
  modelLabel: string | null;
  remoteClient: boolean;
  canStartFresh: boolean;
  /** savedTitle: a room thread's stored title. The room server takes any other title sent with a pin as a rename. */
  thread: { id: string; title: string; pinned: boolean; archivedAt: number | null; savedTitle?: string; working?: boolean } | null;
  callMode: CallMode | null;
  /** The chat controls' own answer for this thread: false for a view-only bot, a guest's unopened thread, and while unknown. */
  canWrite: boolean;
}

export interface ActionState {
  facts: PaletteFacts;
  advanced: boolean;
  previousMode?: InterfaceMode;
  view: "chat" | "team-map" | "routines" | "files" | "web-panel" | "published-apps" | "team-files" | "announcements" | "board";
  desktopApp: boolean;
  mac: boolean;
  dark: boolean;
  bot: Pick<Bot, "id" | "name" | "threadId" | "yourAccess"> | null;
  group: (Pick<Group, "id" | "threadId" | "name"> & { canWrite: boolean }) | null;
  inviteUrl: string | null;
  mcpAllowed: boolean;
  sidebarToggles: boolean;
  chat: ChatFacts | null;
}

export interface PaletteAction {
  id: string;
  labelKey: LocaleKey | ((state: ActionState) => LocaleKey);
  labelParams?: (state: ActionState) => Record<string, string>;
  icon: LucideIcon | ((state: ActionState) => LucideIcon);
  keys: ShortcutItem | null;
  desktopOnlyKeys: boolean;
  keysOnView?: ActionState["view"];
  scope: ActionScope;
  words: readonly string[];
  lead?: readonly string[];
  alias?: (state: ActionState) => LocaleKey | null;
  /** Secondary text on the row, such as the model a row changes. */
  value?: (state: ActionState) => string | null;
  /** Ids of the Go to rows that open the same place: the row replaces them. */
  twins?: readonly string[];
  undo?: {
    textKey: (state: ActionState) => LocaleKey;
    textParams?: (state: ActionState) => Record<string, string>;
    /** False when the change can no longer be undone. */
    run: (state: ActionState, dispatch: (action: Action) => void) => boolean | void;
    /** Calls `end` once the change can no longer be undone, which takes the Undo toast away. */
    expires?: (state: ActionState, end: () => void) => void;
  };
  visible: (state: ActionState) => boolean;
  /** Returns a text step when the row needs text before it acts: the palette asks for it in its own box. */
  run: (dispatch: (action: Action) => void, state: ActionState) => PaletteEdit | void;
}

/** Text the palette asks for in its own box, such as a new title; Enter commits it. */
export interface PaletteEdit {
  labelKey: LocaleKey;
  value: string;
  commit: (value: string) => void;
}

const shortcutById = (id: string): ShortcutItem | null => SHORTCUT_GROUPS.flatMap((group) => group.items).find((item) => item.id === id) ?? null;

function goToSetting(id: string, dispatch: (action: Action) => void, state: ActionState): void {
  const entry = SETTINGS_INDEX.find((one) => one.id === id)!;
  const item: GoToItem = {
    id: `setting:${id}`, name: id, icon: Settings,
    target: { type: "setting", id, page: entry.page, anchor: entry.anchor, jump: entry.jump, advanced: false },
  };
  activateGoTo(item, { dispatch, advanced: state.advanced, settings: state.facts.settings, setAdvanced: setAdvancedMode });
}

function settingShown(id: string, state: ActionState): boolean {
  const entry = SETTINGS_INDEX.find((one) => one.id === id);
  const every = { ...state.facts.settings, advanced: true };
  return Boolean(entry && pageById(entry.page).when(every) && (entry.when?.(every) ?? true));
}

const canWriteToBot = (state: ActionState) => state.bot !== null && state.bot.yourAccess !== "view";
const canWriteToRoom = (state: ActionState) => state.bot === null && state.group?.canWrite === true;

export const PALETTE_ACTIONS: readonly PaletteAction[] = [
  {
    id: "new-bot", labelKey: "shortcuts.new-bot", icon: BotIcon, keys: shortcutById("new-bot"), desktopOnlyKeys: true, scope: "global",
    words: ["new bot", "create bot", "add bot", "agent"],
    visible: (state) => state.facts.canAddBots,
    run: (dispatch) => dispatch({ type: "newBot" }),
  },
  {
    id: "new-thread", labelKey: (state) => (state.bot ? "palette.action.newThread" : "task.newIn"),
    labelParams: (state) => ({ name: (state.bot ?? state.group)?.name ?? "" }), icon: SquarePen,
    keys: shortcutById("new-thread"), desktopOnlyKeys: true, scope: "chat",
    words: ["new thread", "new conversation", "new chat", "start chat"],
    alias: (state) => (state.bot ? null : "task.newShort"),
    visible: (state) => canWriteToBot(state) || canWriteToRoom(state),
    run: (dispatch, state) => dispatch(state.bot ? { type: "newTask", botId: state.bot.id } : { type: "newGroupTask", groupId: state.group!.id }),
  },
  {
    id: "new-group", labelKey: "sidebar.newChannel.title", icon: Users, keys: null, desktopOnlyKeys: false, scope: "global",
    words: ["room", "channel", "group", "team chat"],
    visible: () => true,
    run: () => requestPage("new-group"),
  },
  {
    id: "new-todo", labelKey: "board.newTodo", icon: ListTodo, keys: shortcutById("board-new-todo"), desktopOnlyKeys: false, keysOnView: "board", scope: "global",
    words: ["add todo", "create todo", "task", "card"],
    visible: () => true,
    run: (dispatch) => { dispatch({ type: "showBoard" }); requestPage("new-todo"); },
  },
  {
    id: "new-automation", labelKey: "palette.action.newAutomation", icon: Zap, keys: null, desktopOnlyKeys: false, scope: "global",
    words: ["create automation", "add routine", "new routine", "schedule", "trigger"],
    visible: () => true,
    run: (dispatch) => { dispatch({ type: "showRoutines", view: "list" }); requestPage("new-automation"); },
  },
  {
    id: "new-workflow", labelKey: "workflow.new", icon: Workflow, keys: null, desktopOnlyKeys: false, scope: "global",
    words: ["create workflow", "add workflow", "draw workflow", "canvas", "steps"],
    visible: (state) => state.facts.workflows,
    run: (dispatch) => { dispatch({ type: "showRoutines", view: "workflows" }); requestPage("new-workflow"); },
  },
  {
    id: "invite", labelKey: "sidebar.people.invite", icon: UserPlus, keys: null, desktopOnlyKeys: false, scope: "global",
    words: ["invite", "add person", "add member", "teammate"],
    visible: (state) => state.facts.teamInvite && state.inviteUrl !== null,
    run: (_dispatch, state) => { window.open(state.inviteUrl!, "_blank", "noreferrer"); },
  },
  {
    id: "connect-app", labelKey: "palette.action.connectApp", icon: Puzzle, keys: null, desktopOnlyKeys: false, scope: "global",
    words: ["connect", "connected apps", "integrations", "gmail", "plugins", "marketplace"],
    visible: () => true,
    run: (dispatch) => dispatch({ type: "togglePlugins", open: true }),
  },
  {
    id: "add-mcp", labelKey: "apps.mcp.add", icon: Server, keys: null, desktopOnlyKeys: false, scope: "global",
    words: ["mcp", "new mcp", "connect mcp", "custom server", "tools", "model context protocol"],
    visible: (state) => state.mcpAllowed,
    run: (dispatch) => { dispatch({ type: "togglePlugins", open: true, surface: "mcp" }); requestPage("add-mcp"); },
  },
  {
    id: "pair-phone", labelKey: "phone.pair.button", icon: Smartphone, keys: null, desktopOnlyKeys: false, scope: "global",
    words: ["phone", "pair", "pairing", "qr", "iphone", "android", "mobile", "companion", "connect your phone"],
    lead: ["pair phone", "pairing"],
    visible: (state) => settingShown("pair", state),
    run: (dispatch, state) => goToSetting("pair", dispatch, state),
  },
  {
    id: "find", labelKey: "shortcuts.find-conversation", icon: Search, keys: shortcutById("find-conversation"), desktopOnlyKeys: false, scope: "chat",
    words: ["search chat", "search conversation", "find in chat"],
    visible: (state) => state.view === "chat" && (state.bot !== null || state.group !== null),
    run: (_dispatch, state) => requestChatFind((state.bot ?? state.group)!.threadId),
  },
  {
    id: "shortcuts", labelKey: "shortcuts.shortcuts-cheat-sheet", icon: Keyboard, keys: shortcutById("shortcuts-cheat-sheet"), desktopOnlyKeys: false, scope: "global",
    words: ["keyboard", "keys", "hotkeys", "cheat sheet", "help"],
    visible: () => true,
    run: (dispatch) => dispatch({ type: "toggleShortcuts", open: true }),
  },
  {
    id: "open-settings", labelKey: "palette.action.openSettings", icon: Settings, keys: shortcutById("open-settings"), desktopOnlyKeys: true, scope: "global",
    words: ["settings", "preferences", "options"],
    visible: () => true,
    run: (dispatch) => dispatch({ type: "toggleAppSettings", open: true }),
  },
  {
    id: "switch-theme", labelKey: "palette.action.switchTheme", icon: Palette, keys: null, desktopOnlyKeys: false, scope: "global",
    words: ["dark", "light", "dark mode", "light mode", "night mode", "appearance", "skin", "looks"],
    lead: ["dark", "light", "dark mode", "light mode", "night mode"],
    visible: () => true,
    run: (_dispatch, state) => applySkinChoice(state.dark ? THEME_SKINS.light : THEME_SKINS.dark),
  },
  {
    id: "switch-mode", labelKey: (state) => (state.advanced ? "palette.action.switchToSimple" : "palette.action.switchToAdvanced"), icon: SlidersHorizontal,
    keys: null, desktopOnlyKeys: false, scope: "global",
    words: ["simple", "advanced", "mode", "easy", "expert"],
    lead: ["simple", "advanced", "simple mode", "advanced mode"],
    undo: { textKey: (state) => (state.advanced ? "palette.action.nowSimple" : "palette.action.nowAdvanced"), run: (state) => setInterfaceMode(state.previousMode ?? (state.advanced ? "advanced" : "simple")) },
    visible: () => !SIMPLE_ONLY,
    run: (_dispatch, state) => setAdvancedMode(!state.advanced),
  },
  {
    id: "toggle-sidebar", labelKey: "shortcuts.toggle-sidebar", icon: PanelLeft, keys: shortcutById("toggle-sidebar"), desktopOnlyKeys: false, scope: "global",
    words: ["sidebar", "collapse", "expand", "hide sidebar", "show sidebar", "icons"],
    visible: (state) => state.sidebarToggles,
    run: () => requestPage("toggle-sidebar"),
  },
];

export const labelOf = (action: PaletteAction, state: ActionState): string =>
  t(typeof action.labelKey === "function" ? action.labelKey(state) : action.labelKey, action.labelParams?.(state));

export function actionKeys(action: PaletteAction, state: ActionState): string[] | null {
  if (!action.keys) return null;
  if (state.facts.phone && !state.desktopApp) return null;
  if (action.keysOnView && state.view !== action.keysOnView) return null;
  if (action.desktopOnlyKeys && !state.desktopApp) return null;
  return shortcutKeysForPlatform(action.keys, state.mac);
}

export interface PaletteActionItem extends PaletteCandidate {
  action: PaletteAction;
  icon: LucideIcon;
  label: string;
  keysShown: string[] | null;
  value?: string | null;
}

export function actionItemsOf(actions: readonly PaletteAction[], state: ActionState): PaletteActionItem[] {
  return actions.filter((action) => action.visible(state)).map((action) => {
    const label = labelOf(action, state);
    const alias = action.alias?.(state);
    return { id: `action:${action.id}`, name: label, words: action.words, lead: action.lead, alias: alias ? [t(alias)] : undefined, action, icon: typeof action.icon === "function" ? (action.icon as (state: ActionState) => LucideIcon)(state) : action.icon, label, keysShown: actionKeys(action, state), value: action.value?.(state) ?? null };
  });
}

export const paletteActionItems = (state: ActionState): PaletteActionItem[] => actionItemsOf(PALETTE_ACTIONS, state);

export function runPaletteAction(action: PaletteAction, dispatch: (action: Action) => void, state: ActionState): PaletteEdit | void {
  const edit = action.run(dispatch, state);
  const { undo } = action;
  if (undo) {
    const undoLater = () => {
      clearToast();
      if (undo.run(state, dispatch) === false) showToast(t("palette.undoTooLate"));
    };
    const shown = showToast(t(undo.textKey(state), undo.textParams?.(state)), { ttl: UNDO_TTL_MS, actions: [{ label: t("common.undo"), quiet: true, run: undoLater }] });
    undo.expires?.(state, () => dismissToast(shown));
  }
  return edit;
}

export function actionState(input: {
  facts: PaletteFacts;
  advanced: boolean;
  view: ActionState["view"];
  bot: ActionState["bot"];
  group: ActionState["group"];
  inviteUrl: string | null;
  mcpAllowed: boolean;
  sidebarToggles: boolean;
  chat?: ChatFacts | null;
}): ActionState {
  return {
    ...input,
    previousMode: readInterfaceMode(),
    chat: input.chat ?? null,
    desktopApp: input.facts.settings.desktop,
    mac: isMacPlatform(),
    dark: SKIN_MODE[resolveSkin(readSkinChoice())] === "dark",
  };
}
