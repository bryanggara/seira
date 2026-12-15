import { Archive, AudioLines, Brain, Cpu, Link2, Monitor, Pencil, Phone, Pin, PinOff, RotateCcw, Settings } from "lucide-react";
import { openBotSettings } from "@/components/bot-panel/panel-link";
import { callStartMode, requestCallStart } from "@/lib/call-start-request";
import { copyText } from "@/lib/copy-text";
import { t } from "@/lib/i18n";
import { setAdvancedMode } from "@/lib/interface-mode";
import { hasPendingFresh, cancelPendingFresh, deferStartFresh, whenFreshSent } from "@/lib/pending-fresh";
import { actionItemsOf, UNDO_TTL_MS, type ActionState, type ChatFacts, type PaletteAction, type PaletteActionItem } from "@/lib/palette-actions";
import { PALETTE_PLACE_ICONS } from "@/lib/palette-place-icons";
import { activateGoTo } from "@/lib/palette-places";
import { showToast } from "@/lib/power";
import { nextRename } from "@/lib/rename";
import { roomThreadWorking } from "@/lib/room-threads";
import { localizedTaskTitle } from "@/lib/task-title";
import { threadRefUrl } from "@/lib/thread-refs";
import { uiPlaceById } from "@/lib/ui-place-open";
import { currentTaskBot, visibleMessages, type Action, type Bot, type Group } from "@/state/store";

const botName = (state: ActionState) => ({ name: state.bot?.name ?? "" });
const onBot = (state: ActionState) => state.bot !== null && state.chat !== null;
const canWrite = (state: ActionState) => state.bot !== null && state.chat?.canWrite === true && state.bot.yourAccess !== "view";
const roomOf = (state: ActionState) => (state.bot ? null : state.group);
const canWriteRoom = (state: ActionState) => roomOf(state)?.canWrite === true && state.chat?.canWrite === true;
const withThread = (state: ActionState) => (canWrite(state) || canWriteRoom(state) ? state.chat!.thread : null);

function archiveThread(state: ActionState, archivedAt: number | null): Action {
  const threadId = state.chat!.thread!.id, room = roomOf(state);
  return room ? { type: "archiveGroupTask", groupId: room.id, threadId, archivedAt } : { type: "updateTask", botId: state.bot!.id, threadId, patch: { archivedAt } };
}

function openPlace(placeId: string, dispatch: (action: Action) => void, state: ActionState): void {
  const place = uiPlaceById(placeId)!;
  activateGoTo({ id: `place:${placeId}`, name: place.label, icon: PALETTE_PLACE_ICONS[placeId as keyof typeof PALETTE_PLACE_ICONS], target: { type: "place", place } }, { dispatch, advanced: state.advanced, settings: state.facts.settings, setAdvanced: setAdvancedMode });
}

/** The actions of the open bot and of its open thread, in the order of the "This chat" section. */
export const CHAT_ACTIONS: readonly PaletteAction[] = [
  {
    id: "chat-model", labelKey: "palette.chat.changeModel", icon: Cpu, keys: null, desktopOnlyKeys: false, scope: "chat",
    words: ["model", "switch model", "engine", "brain"],
    twins: ["place:chat.model"],
    value: (state) => state.chat?.modelLabel ?? null,
    visible: (state) => canWrite(state) && !state.chat!.remoteClient,
    run: (dispatch) => openBotSettings(dispatch, "model"),
  },
  {
    id: "chat-fresh", labelKey: "chat.startFresh", icon: RotateCcw, keys: null, desktopOnlyKeys: false, scope: "chat",
    words: ["clear context", "reset", "compact", "new context"],
    twins: ["place:chat.start-fresh"],
    undo: {
      textKey: () => "palette.chat.startingFresh",
      textParams: (state) => ({ title: state.chat!.label }),
      run: (state) => cancelPendingFresh(state.bot!.id, state.bot!.threadId),
      expires: (state, end) => whenFreshSent(state.bot!.id, state.bot!.threadId, end),
    },
    visible: (state) => canWrite(state) && state.chat!.canStartFresh,
    run: (dispatch, state) => deferStartFresh({
      botId: state.bot!.id, threadId: state.bot!.threadId, delayMs: UNDO_TTL_MS,
      onError: (message) => dispatch({ type: "error", message }),
    }),
  },
  {
    id: "chat-screen", labelKey: "palette.chat.openScreen", labelParams: botName, icon: Monitor, keys: null, desktopOnlyKeys: false, scope: "chat",
    words: ["computer", "desktop", "browser", "watch", "screen", "live view"],
    twins: ["place:chat.screen"],
    visible: onBot,
    run: (dispatch) => dispatch({ type: "toggleComputer" }),
  },
  {
    id: "chat-settings", labelKey: "botPanel.page.settings", icon: Settings, keys: null, desktopOnlyKeys: false, scope: "chat",
    words: ["rename", "avatar", "instructions", "approvals", "voice", "profile"],
    twins: ["place:panel.settings"],
    visible: canWrite,
    run: (dispatch, state) => openPlace("panel.settings", dispatch, state),
  },
  {
    id: "chat-memory", labelKey: "palette.chat.remembers", labelParams: botName, icon: Brain, keys: null, desktopOnlyKeys: false, scope: "chat",
    words: ["memory", "notes", "forget", "remember"],
    twins: ["place:panel.memory"],
    visible: onBot,
    run: (dispatch, state) => openPlace("panel.memory", dispatch, state),
  },
  {
    id: "chat-call", labelKey: (state) => (state.chat?.callMode === "turns" ? "call.turns.callName" : "call.live.callWith"), labelParams: (state) => ({ name: state.bot?.name ?? "" }), icon: (state: ActionState) => (state.chat?.callMode === "turns" ? AudioLines : Phone), keys: null, desktopOnlyKeys: false, scope: "chat",
    words: ["call", "phone", "voice", "talk", "speak", "live"],
    visible: (state) => canWrite(state) && state.chat!.callMode !== null,
    run: (_dispatch, state) => requestCallStart(state.bot!.id, state.chat!.callMode!),
  },
  {
    id: "chat-rename", labelKey: "task.renameAria", icon: Pencil, keys: null, desktopOnlyKeys: false, scope: "thread",
    words: ["rename", "title", "name"],
    visible: (state) => withThread(state) !== null,
    run: (dispatch, state) => {
      const thread = state.chat!.thread!, room = roomOf(state), botId = state.bot?.id;
      return {
        labelKey: "task.renameAria", value: thread.title,
        commit: (value) => {
          const title = nextRename(thread.title, value);
          if (!title) return;
          dispatch(room ? { type: "renameGroupTask", groupId: room.id, threadId: thread.id, title } : { type: "renameTask", botId: botId!, threadId: thread.id, title });
        },
      };
    },
  },
  {
    id: "chat-pin", labelKey: (state) => (state.chat?.thread?.pinned ? "sidebar.bot.unpin" : "sidebar.bot.pin"), icon: (state: ActionState) => (state.chat?.thread?.pinned ? PinOff : Pin), keys: null, desktopOnlyKeys: false, scope: "thread",
    words: ["pin", "unpin", "favorite", "keep on top"],
    visible: (state) => withThread(state) !== null,
    run: (dispatch, state) => {
      const thread = state.chat!.thread!, room = roomOf(state), pinned = !thread.pinned;
      dispatch(room
        ? { type: "pinGroupTask", groupId: room.id, threadId: thread.id, pinned, title: thread.savedTitle ?? thread.title }
        : { type: "updateTask", botId: state.bot!.id, threadId: thread.id, patch: { pinned } });
    },
  },
  {
    id: "chat-archive", labelKey: "palette.chat.archiveThread", icon: Archive, keys: null, desktopOnlyKeys: false, scope: "thread",
    words: ["archive", "hide", "close thread", "done"],
    undo: {
      textKey: () => "palette.chat.archived",
      textParams: (state) => ({ title: state.chat!.thread!.title }),
      run: (state, dispatch) => dispatch(archiveThread(state, state.chat!.thread!.archivedAt)),
    },
    visible: (state) => withThread(state) !== null && state.chat!.thread!.archivedAt === null && state.chat!.thread!.working !== true,
    run: (dispatch, state) => dispatch(archiveThread(state, Date.now())),
  },
  {
    id: "chat-link", labelKey: "task.copyLink", icon: Link2, keys: null, desktopOnlyKeys: false, scope: "thread",
    words: ["link", "url", "share", "copy link"],
    visible: (state) => Boolean(state.chat?.thread),
    run: (_dispatch, state) => {
      void copyText(threadRefUrl({ botId: (state.bot ?? state.group)!.id, threadId: state.chat!.thread!.id })).then((result) => {
        showToast(t(result === "copied" ? "chat.export.copied" : "common.copyFailed"), { ok: result === "copied" });
      });
    },
  },
];

export const chatActionItems = (state: ActionState): PaletteActionItem[] => (state.chat ? actionItemsOf(CHAT_ACTIONS, state) : []);

export interface ChatFactsInput {
  bot: Bot;
  instances: ReadonlyArray<{ instanceId: string; models: { options: ReadonlyArray<{ id: string; label: string }> } }>;
  remoteClient: boolean;
  canWrite: boolean | null;
}

/** What the open bot and thread allow, read once when the palette opens. */
export function chatFacts({ bot: profile, instances, remoteClient, canWrite }: ChatFactsInput): ChatFacts {
  const bot = currentTaskBot(profile);
  const messages = visibleMessages(bot);
  const task = profile.tasks?.find((candidate) => candidate.threadId === profile.threadId);
  const selection = bot.modelSelection;
  const modelLabel = selection
    ? instances.find((candidate) => candidate.instanceId === selection.instanceId)?.models.options.find((option) => option.id === selection.model)?.label ?? selection.model
    : null;
  const title = task?.title ? localizedTaskTitle(task.title) : null;
  return {
    label: title ?? profile.name,
    modelLabel,
    remoteClient,
    canStartFresh: !bot.busy && messages.length > 0 && messages.at(-1)?.compaction?.fresh !== true && !hasPendingFresh(profile.id, profile.threadId),
    thread: task && title ? { id: task.threadId, title, pinned: task.pinned === true, archivedAt: task.archivedAt ?? null } : null,
    callMode: callStartMode(profile.id),
    canWrite: canWrite === true,
  };
}

export interface RoomChatFactsInput {
  group: Group;
  remoteClient: boolean;
  canWrite: boolean;
}

export function roomChatFacts({ group, remoteClient, canWrite }: RoomChatFactsInput): ChatFacts {
  const task = group.tasks?.find((candidate) => candidate.threadId === group.threadId);
  const title = task?.title ? localizedTaskTitle(task.title) : null;
  return {
    label: title ?? group.name,
    modelLabel: null,
    remoteClient,
    canStartFresh: false,
    thread: task && title ? {
      id: task.threadId, title, pinned: task.pinned === true, archivedAt: task.archivedAt ?? null, savedTitle: task.title, working: roomThreadWorking(group, task.threadId),
    } : null,
    callMode: null,
    canWrite,
  };
}
