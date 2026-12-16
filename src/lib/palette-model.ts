import { paletteThreads, recentThreads, type PaletteThread } from "@/components/palette-threads";
import type { PaletteActionItem } from "@/lib/palette-actions";
import type { GoToItem } from "@/lib/palette-places";
import { skillSlashCommands, type ComposerSlashCommand, type SlashSkill } from "@/lib/composer-commands";
import { rankPalette, type PaletteCandidate } from "@/lib/palette-rank";
import type { SearchHit } from "@/lib/search-hit";
import type { LocaleKey } from "@/locales";
import type { Bot, Group } from "@/state/store";
import type { WhiteboardSummary } from "../../shared/whiteboard";

export type PaletteSectionId = "chat" | "suggested" | "actions" | "goto" | "people" | "threads" | "messages" | "recent" | "bots" | "rooms" | "whiteboards" | "skills";

/** `>` actions, `@` bots and people, `#` group chats and threads, `/` the open bot's skills, `?` pages and Settings places. */
export const PALETTE_PREFIXES = [">", "@", "#", "/", "?"] as const;
export type PalettePrefix = (typeof PALETTE_PREFIXES)[number];

/** The prefix that narrows the list, and the text that follows it. */
export function splitPalettePrefix(query: string): { prefix: PalettePrefix | null; text: string } {
  const typed = query.trimStart();
  const first = typed.charAt(0);
  const prefix = PALETTE_PREFIXES.find((one) => one === first) ?? null;
  return { prefix, text: (prefix ? typed.slice(1) : typed).trim() };
}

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
  | (RowBase & { kind: "board"; board: WhiteboardSummary })
  | (RowBase & { kind: "skill"; command: Extract<ComposerSlashCommand, { kind: "skill" }> });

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
  /** The enabled skills of the open bot, for the `/` prefix. */
  skills?: readonly SlashSkill[];
}

export const SECTION_CAPS = { chat: 3, chatEmpty: 4, actions: 5, goto: 5, people: 4, threads: 5, recent: 4, whiteboards: 5, prefixed: 8 } as const;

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

const whereIsFirst = <T extends { item: PaletteCandidate }>(matches: readonly T[], query: string): T[] => {
  const asked = sameText(query);
  const isFor = (match: T) => (match.item.top ?? []).some((word) => sameText(word) === asked);
  return [...matches.filter(isFor), ...matches.filter((match) => !isFor(match))];
};

/** A prefix with nothing after it lists its rows in their own order. */
const rowsOrAll = <T extends PaletteCandidate>(items: readonly T[], query: string, recent: readonly string[], cap: number) =>
  query ? rowsOf(items, query, recent, cap) : items.slice(0, cap).map((item) => ({ item, tier: 0 }));

/** The sections of the palette, top to bottom. Typing sorts the local sections by their best match (a tie keeps the order
 * This chat, Actions, Whiteboards, Go to, Bots, Threads) and puts the messages of the server last. With nothing typed it lists
 * This chat, the whiteboards of the chat on screen, Suggested and recent threads; bots and group chats show once there is a query.
 * A prefix keeps only its own sections and leaves the messages out. */
export function buildPaletteSections(input: PaletteInput): PaletteSection[] {
  const { bots, groups, actions, chatActions = [], chatName = "", goTo, messageHits, boards, boardWords, recent, onScreenThread, skills = [] } = input;
  const { prefix, text: query } = splitPalettePrefix(input.query);
  const allThreads = paletteThreads(bots, groups);
  const chatTitle = { titleKey: "palette.chat.title", titleParams: { name: chatName } } as const;
  if (!prefix && !query) {
    const empty: PaletteSection[] = [
      { id: "chat", ...chatTitle, rows: chatActions.slice(0, SECTION_CAPS.chatEmpty).map((item) => actionRow({ item, tier: 0 })) },
      { id: "whiteboards", titleKey: "palette.whiteboards", rows: boards.slice(0, SECTION_CAPS.whiteboards).map((board): PaletteRow => ({ kind: "board", id: `board:${board.id}`, tier: 0, board })) },
      { id: "suggested", titleKey: "palette.suggested", rows: suggestedRows(actions, goTo) },
      { id: "recent", titleKey: "palette.recentThreads", rows: recentThreads(allThreads, onScreenThread).slice(0, SECTION_CAPS.recent).map((thread): PaletteRow => ({ kind: "thread", id: `thread:${thread.threadId}`, tier: 0, thread })) },
    ];
    return empty.filter((section) => section.rows.length > 0);
  }
  const cap = (own: number) => (prefix ? Math.max(own, SECTION_CAPS.prefixed) : own);
  const rank = prefix ? rowsOrAll : rowsOf;
  const chat = (): PaletteSection => ({ id: "chat", ...chatTitle, rows: rank(chatActions, query, recent, prefix ? SECTION_CAPS.chatEmpty : SECTION_CAPS.chat).map(({ item, tier }) => actionRow({ item, tier })) });
  const actionSection = (): PaletteSection => ({
    id: "actions", titleKey: "palette.actions",
    rows: rank(actions, query, recent, cap(SECTION_CAPS.actions)).map(({ item, tier }) => actionRow({ item, tier })),
  });
  const goToSection = (): PaletteSection => {
    const places = withoutActionTwins(goTo, actions, chatActions);
    // "Where is…" answers with the place a word is for ("?phone" → Pair a phone) before the places that only share the word.
    const ranked = prefix === "?" && query
      ? whereIsFirst(rankPalette(places, query, recent), query).slice(0, cap(SECTION_CAPS.goto))
      : rank(places, query, recent, cap(SECTION_CAPS.goto));
    return { id: "goto", titleKey: "palette.goTo", rows: ranked.map(({ item, tier }) => placeRow(item, tier)) };
  };
  const people = (): PaletteSection => ({
    id: "people", titleKey: "palette.people",
    rows: rank(bots.map((bot) => ({ id: `bot:${bot.id}`, name: bot.name, bot })), query, recent, cap(SECTION_CAPS.people)).map(({ item, tier }): PaletteRow => ({ kind: "bot", id: item.id, tier, bot: item.bot })),
  });
  const threads = (): PaletteSection => ({
    id: "threads", titleKey: "palette.threadsAndGroups",
    rows: rank([
      ...groups.map((group) => ({ id: `room:${group.id}`, name: group.name, group })),
      ...allThreads.map((thread) => ({ id: `thread:${thread.threadId}`, name: thread.title, thread })),
    ], query, recent, cap(SECTION_CAPS.threads)).map(({ item, tier }): PaletteRow => "group" in item ? { kind: "room", id: item.id, tier, group: item.group } : { kind: "thread", id: item.id, tier, thread: item.thread }),
  });
  const skillSection = (): PaletteSection => ({
    id: "skills", titleKey: "palette.skills", titleParams: { name: chatName },
    rows: rowsOrAll(skillSlashCommands(skills).flatMap((command) => command.kind === "skill" ? [{ id: `skill:${command.id}`, name: command.id, words: [command.description], command }] : []), query, recent, SECTION_CAPS.prefixed)
      .map(({ item, tier }): PaletteRow => ({ kind: "skill", id: item.id, tier, command: item.command })),
  });
  const narrowed: Record<PalettePrefix, () => PaletteSection[]> = {
    ">": () => [chat(), actionSection()],
    "@": () => [people()],
    "#": () => [threads()],
    "/": () => [skillSection()],
    "?": () => [goToSection()],
  };
  if (prefix) return narrowed[prefix]().filter((section) => section.rows.length > 0);
  const local: PaletteSection[] = [
    chat(),
    actionSection(),
    {
      id: "whiteboards", titleKey: "palette.whiteboards",
      rows: rowsOf(boards.map((board) => ({ id: `board:${board.id}`, name: board.title, words: boardWords, board })), query, recent, SECTION_CAPS.whiteboards).map(({ item, tier }): PaletteRow => ({ kind: "board", id: item.id, tier, board: item.board })),
    },
    goToSection(),
    people(),
    threads(),
  ];
  const sections = local
    .filter((section) => section.rows.length > 0)
    .sort((a, b) => a.rows[0]!.tier - b.rows[0]!.tier || TIE_ORDER.indexOf(a.id) - TIE_ORDER.indexOf(b.id));
  if (messageHits.length > 0) {
    sections.push({ id: "messages", titleKey: "palette.messages", rows: messageHits.map((hit): PaletteRow => ({ kind: "message", id: `message:${hit.threadId}:${hit.messageId}`, tier: 0, hit })) });
  }
  return sections;
}
