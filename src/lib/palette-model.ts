import { paletteThreads, recentThreads, type PaletteThread } from "@/components/palette-threads";
import type { PaletteActionItem } from "@/lib/palette-actions";
import type { GoToItem } from "@/lib/palette-places";
import { rankPalette, type PaletteCandidate } from "@/lib/palette-rank";
import type { SearchHit } from "@/lib/search-hit";
import type { LocaleKey } from "@/locales";
import type { Bot, Group } from "@/state/store";
import type { WhiteboardSummary } from "../../shared/whiteboard";

export type PaletteSectionId = "chat" | "suggested" | "actions" | "goto" | "people" | "threads" | "messages" | "recent" | "bots" | "rooms" | "whiteboards";

interface RowBase {
  /** Stable across keystrokes and sessions: the key of the row and of the recent picks. */
  id: string;
  /** The tier the row matched on; 0 for a row of the empty palette. */
  tier: number;
}

export type PaletteRow =
  | (RowBase & { kind: "action"; item: PaletteActionItem })
  | (RowBase & { kind: "place"; item: GoToItem })
  | (RowBase & { kind: "setting"; item: GoToItem })
  | (RowBase & { kind: "bot"; bot: Bot })
  | (RowBase & { kind: "room"; group: Group })
  | (RowBase & { kind: "thread"; thread: PaletteThread })
  | (RowBase & { kind: "message"; hit: SearchHit })
  | (RowBase & { kind: "board"; board: WhiteboardSummary });

export interface PaletteSection {
  id: PaletteSectionId;
  titleKey: LocaleKey;
  titleParams?: Record<string, string>;
  rows: PaletteRow[];
}

export interface PaletteInput {
  query: string;
  /** The bots the palette lists: the hidden ones are left out by the caller. */
  bots: readonly Bot[];
  groups: readonly Group[];
  actions: readonly PaletteActionItem[];
  /** The actions of the open bot and thread, and the bot's name for the section title. */
  chatActions?: readonly PaletteActionItem[];
  chatName?: string;
  goTo: readonly GoToItem[];
  messageHits: readonly SearchHit[];
  /** The whiteboards of the chat on screen. */
  boards: readonly WhiteboardSummary[];
  /** The words of the "open whiteboard" label: a query that matches them lists every board. */
  boardWords: readonly string[];
  /** Ids of the rows picked lately, newest first. */
  recent: readonly string[];
  onScreenThread: string | null;
}

export const SECTION_CAPS = { chat: 3, chatEmpty: 4, actions: 5, goto: 5, people: 4, threads: 5, recent: 4, whiteboards: 5 } as const;

const TIE_ORDER: readonly PaletteSectionId[] = ["chat", "actions", "whiteboards", "goto", "people", "threads"];

/** The rows of the empty palette's Suggested section, in order; one that is not offered is left out. */
const SUGGESTED = ["action:new-thread", "action:new-todo", "place:sidebar.inbox", "place:sidebar.board", "action:switch-theme"] as const;

const sameText = (text: string) => text.toLocaleLowerCase().replace(/\s+/g, " ").trim();

const withoutActionTwins = (goTo: readonly GoToItem[], actions: readonly PaletteActionItem[], chatActions: readonly PaletteActionItem[]) => {
  const labels = new Set(actions.map((action) => sameText(action.label)));
  const replaced = new Set(chatActions.flatMap((item) => item.action.twins ?? []));
  return goTo.filter((item) => !labels.has(sameText(item.path ?? item.name)) && !replaced.has(item.id));
};

const actionRow = ({ item, tier }: { item: PaletteActionItem; tier: number }): PaletteRow => ({ kind: "action", id: item.id, tier, item });
const placeRow = (item: GoToItem, tier = 0): PaletteRow => (item.target.type === "setting" ? { kind: "setting", id: item.id, tier, item } : { kind: "place", id: item.id, tier, item });

function suggestedRows(actions: readonly PaletteActionItem[], goTo: readonly GoToItem[]): PaletteRow[] {
  return SUGGESTED.flatMap((id): PaletteRow[] => {
    const action = actions.find((one) => one.id === id);
    if (action) return [actionRow({ item: action, tier: 0 })];
    const place = goTo.find((one) => one.id === id);
    return place ? [placeRow(place)] : [];
  });
}

const rowsOf = <T extends PaletteCandidate>(items: readonly T[], query: string, recent: readonly string[], cap: number) =>
  rankPalette(items, query, recent).slice(0, cap);

/** The sections of the palette, top to bottom. Typing sorts the local sections by their best match (a tie keeps the order
 * This chat, Actions, Whiteboards, Go to, Bots, Threads) and puts the messages of the server last. With nothing typed it lists
 * This chat, the whiteboards of the chat on screen, Suggested and recent threads; bots and group chats show once there is a query. */
export function buildPaletteSections(input: PaletteInput): PaletteSection[] {
  const { query, bots, groups, actions, chatActions = [], chatName = "", goTo, messageHits, boards, boardWords, recent, onScreenThread } = input;
  const allThreads = paletteThreads(bots, groups);
  const chatTitle = { titleKey: "palette.chat.title", titleParams: { name: chatName } } as const;
  if (!query.trim()) {
    const empty: PaletteSection[] = [
      { id: "chat", ...chatTitle, rows: chatActions.slice(0, SECTION_CAPS.chatEmpty).map((item) => actionRow({ item, tier: 0 })) },
      { id: "whiteboards", titleKey: "palette.whiteboards", rows: boards.slice(0, SECTION_CAPS.whiteboards).map((board): PaletteRow => ({ kind: "board", id: `board:${board.id}`, tier: 0, board })) },
      { id: "suggested", titleKey: "palette.suggested", rows: suggestedRows(actions, goTo) },
      { id: "recent", titleKey: "palette.recentThreads", rows: recentThreads(allThreads, onScreenThread).slice(0, SECTION_CAPS.recent).map((thread): PaletteRow => ({ kind: "thread", id: `thread:${thread.threadId}`, tier: 0, thread })) },
    ];
    return empty.filter((section) => section.rows.length > 0);
  }
  const local: PaletteSection[] = [
    { id: "chat", ...chatTitle, rows: rowsOf(chatActions, query, recent, SECTION_CAPS.chat).map(({ item, tier }) => actionRow({ item, tier })) },
    {
      id: "actions", titleKey: "palette.actions",
      rows: rowsOf(actions, query, recent, SECTION_CAPS.actions).map(({ item, tier }) => actionRow({ item, tier })),
    },
    {
      id: "whiteboards", titleKey: "palette.whiteboards",
      rows: rowsOf(boards.map((board) => ({ id: `board:${board.id}`, name: board.title, words: boardWords, board })), query, recent, SECTION_CAPS.whiteboards).map(({ item, tier }): PaletteRow => ({ kind: "board", id: item.id, tier, board: item.board })),
    },
    {
      id: "goto", titleKey: "palette.goTo",
      rows: rowsOf(withoutActionTwins(goTo, actions, chatActions), query, recent, SECTION_CAPS.goto).map(({ item, tier }) => placeRow(item, tier)),
    },
    {
      id: "people", titleKey: "palette.people",
      rows: rowsOf(bots.map((bot) => ({ id: `bot:${bot.id}`, name: bot.name, bot })), query, recent, SECTION_CAPS.people).map(({ item, tier }): PaletteRow => ({ kind: "bot", id: item.id, tier, bot: item.bot })),
    },
    {
      id: "threads", titleKey: "palette.threadsAndGroups",
      rows: rowsOf([
        ...groups.map((group) => ({ id: `room:${group.id}`, name: group.name, group })),
        ...allThreads.map((thread) => ({ id: `thread:${thread.threadId}`, name: thread.title, thread })),
      ], query, recent, SECTION_CAPS.threads).map(({ item, tier }): PaletteRow => "group" in item ? { kind: "room", id: item.id, tier, group: item.group } : { kind: "thread", id: item.id, tier, thread: item.thread }),
    },
  ];
  const sections = local
    .filter((section) => section.rows.length > 0)
    .sort((a, b) => a.rows[0]!.tier - b.rows[0]!.tier || TIE_ORDER.indexOf(a.id) - TIE_ORDER.indexOf(b.id));
  if (messageHits.length > 0) {
    sections.push({ id: "messages", titleKey: "palette.messages", rows: messageHits.map((hit): PaletteRow => ({ kind: "message", id: `message:${hit.threadId}:${hit.messageId}`, tier: 0, hit })) });
  }
  return sections;
}
