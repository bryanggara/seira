import { activeLocale, t } from "@/lib/i18n";
import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { MessageSquare, MessagesSquare, Pencil, Presentation, Search, Sparkles, Users } from "lucide-react";
import { BotAvatar } from "./Avatar";
import { api, openBot, openBotThread, openRoomThread, useStore, visibleNotificationThread } from "@/state/store";
import { useShowThreads } from "@/lib/thread-preferences";
import { useAdvancedMode, setAdvancedMode } from "@/lib/interface-mode";
import { cn } from "@/lib/cn";
import type { SearchHit } from "@/lib/search-hit";
import { landOnSearchHit } from "@/lib/focus-message";
import { imeComposing } from "@/lib/send-key";
import { buildPaletteSections, splitPalettePrefix, type PalettePrefix, type PaletteRow } from "@/lib/palette-model";
import { PalettePrefixChips, PalettePrefixHints } from "./PalettePrefixHints";
import { useSlashSkills } from "@/lib/use-slash-skills";
import { restoreComposerDraft } from "@/lib/drafts";
import { usePaletteFacts } from "@/lib/palette-facts";
import { actionState, paletteActionItems, runPaletteAction, type PaletteEdit } from "@/lib/palette-actions";
import { chatActionItems, chatFacts, roomChatFacts } from "@/lib/palette-chat-actions";
import { canWriteRoomThreads } from "@/lib/room-threads";
import { usePageReceiver } from "@/lib/page-requests";
import { useCanWriteIn } from "@/lib/cloud-guest";
import { teamPeoplePage } from "@/lib/app-links";
import { activateGoTo, goToItems, type PlaceSteps } from "@/lib/palette-places";
import { readRecentPicks, recordPalettePick } from "@/lib/palette-recent";
import { formatUpdatedAt, threadUpdatedLabel } from "./SidebarThreadRow";
import { sharedTitles, type PaletteThread } from "./palette-threads";
import { shortcutLetter } from "@/lib/keyboard-shortcuts";
import { paletteOptionId, paletteRowLabel } from "@/lib/palette-a11y";
import { openWhiteboard } from "@/lib/whiteboard-open";
import { useThreadWhiteboards } from "@/state/whiteboard-boards";

const OPEN_EVENT = "seira:open-command-palette";

export function openCommandPalette() {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

export function CommandPalette({ onOpenChange }: { onOpenChange?: (open: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const opener = useRef<Element | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && shortcutLetter(e) === "k" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        opener.current ??= document.activeElement;
        setOpen((o) => !o);
      }
    };
    const onOpen = () => {
      opener.current ??= document.activeElement;
      setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_EVENT, onOpen);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    return () => {
      const back = opener.current;
      opener.current = null;
      if (back instanceof HTMLElement && back.isConnected) back.focus();
    };
  }, [open]);

  useEffect(() => {
    onOpenChange?.(open);
  }, [onOpenChange, open]);

  return open ? <PaletteDialog close={() => setOpen(false)} /> : null;
}

function PaletteDialog({ close }: { close: () => void }) {
  const { state, dispatch } = useStore();
  const showThreads = useShowThreads();
  const advanced = useAdvancedMode();
  const facts = usePaletteFacts();
  const [query, setQuery] = useState("");
  const [steps, setSteps] = useState<PlaceSteps | null>(null);
  const [edit, setEdit] = useState<{ step: PaletteEdit; draft: string } | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useModalDialog(dialogRef, () => (edit ? cancelEdit() : steps ? setSteps(null) : close()));
  const [messageHits, setMessageHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [cursor, setCursor] = useState(0);
  const selectedRef = useRef<HTMLButtonElement>(null);
  const listId = useId();

  const q = query.trim().toLowerCase();
  const prefix = splitPalettePrefix(q).prefix;
  const searchText = prefix ? "" : q;

  useEffect(() => {
    if (!searchText) {
      setMessageHits([]);
      setSearching(false);
      return;
    }
    setMessageHits([]);
    setSearching(true);
    let alive = true;
    const settle = (hits: SearchHit[]) => {
      if (!alive) return;
      setMessageHits(hits);
      setSearching(false);
    };
    const timer = setTimeout(() => {
      api(`/api/search?q=${encodeURIComponent(searchText)}&limit=12`)
        .then((result: { hits?: SearchHit[] }) => settle(result.hits ?? []))
        .catch(() => settle([]));
    }, 150);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [searchText]);

  useEffect(() => setCursor(0), [q]);

  const editStep = edit?.step;
  useEffect(() => {
    if (!editStep) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editStep]);

  const saveEdit = () => {
    if (!edit) return;
    edit.step.commit(edit.draft);
    close();
  };
  const cancelEdit = () => {
    setEdit(null);
    inputRef.current?.focus();
  };

  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: "nearest" });
  }, [cursor, messageHits]);

  const locale = activeLocale();
  const recent = useMemo(() => readRecentPicks(), []);
  const goTo = useMemo(() => goToItems(facts).filter(({ target }) => {
    if (!state.config?.macAppStore) return true;
    const id = target.type === "place" ? target.place.id : target.id;
    return !id.startsWith("apps.") && !["sidebar.apps", "chat.screen", "panel.tab-computer", "apps", "backup-model", "routing", "images"].includes(id);
  }), [facts, locale, state.config?.macAppStore]);
  const onChat = state.activeView === "chat";
  const chatBot = onChat ? state.bots.find((candidate) => candidate.id === state.selectedId) : undefined;
  const chatGroup = onChat && !chatBot ? state.groups.find((candidate) => candidate.id === state.selectedId) : undefined;
  const policy = state.config?.managedPolicy;
  const sidebarToggles = usePageReceiver("toggle-sidebar");
  const chatWrite = useCanWriteIn(chatBot?.threadId ?? "", chatBot?.yourAccess);
  const roomWrite = chatGroup ? canWriteRoomThreads(chatGroup, state.bots) : false;
  const actions = useMemo(() => {
    const current = actionState({
      facts, advanced, view: state.activeView,
      bot: chatBot ?? null, group: chatGroup ? { id: chatGroup.id, threadId: chatGroup.threadId, name: chatGroup.name, canWrite: roomWrite } : null,
      inviteUrl: facts.teamInvite ? teamPeoplePage(state.config?.team) : null,
      mcpAllowed: !state.config?.macAppStore && !(policy && !policy.mcp.allowCustom && !policy.mcp.allowlist.length),
      sidebarToggles,
      chat: chatBot ? chatFacts({ bot: chatBot, instances: state.instances, remoteClient: facts.remoteClient, canWrite: chatWrite })
        : chatGroup && !chatGroup.dm ? roomChatFacts({ group: chatGroup, remoteClient: facts.remoteClient, canWrite: roomWrite }) : null,
    });
    const items = paletteActionItems(current).filter(item => !state.config?.macAppStore || item.action.id !== "connect-app");
    return { current, items, chatItems: chatActionItems(current) };
  }, [facts, advanced, state.activeView, chatBot, chatGroup, state.config?.team, state.config?.macAppStore, state.instances, policy, locale, sidebarToggles, chatWrite, roomWrite]);
  const chatOwner = chatBot ?? chatGroup;
  const scope = chatOwner && actions.current.chat?.thread ? `${chatOwner.name} · ${actions.current.chat.label}` : chatOwner?.name;

  const onScreen = visibleNotificationThread(state);
  const boards = useThreadWhiteboards(onScreen ?? undefined, true);
  const offersSkills = Boolean(chatBot && chatWrite && chatBot.yourAccess !== "view");
  const skills = useSlashSkills(chatBot?.id, chatBot?.threadId ?? "", prefix === "/" && offersSkills);
  const pickPrefix = (next: PalettePrefix) => {
    const rest = splitPalettePrefix(query).text;
    setQuery(prefix === next ? rest : `${next}${rest}`);
    setSteps(null);
    inputRef.current?.focus();
  };
  const boardWords = useMemo(() => t("palette.openWhiteboard").toLowerCase().split(/\s+/).filter(Boolean), [locale]);

  const sections = buildPaletteSections({
    query: q,
    bots: state.bots.filter((b) => !b.hidden),
    groups: state.groups,
    actions: actions.items,
    chatActions: actions.chatItems,
    chatName: chatOwner?.name,
    goTo,
    messageHits: searchText ? messageHits : [],
    boards,
    boardWords,
    recent,
    onScreenThread: onScreen,
    skills,
  });
  const rows = sections.flatMap((section) => section.rows);
  const selected = rows.length ? Math.min(cursor, rows.length - 1) : 0;
  const datedTitles = sharedTitles(rows.flatMap((row) => (row.kind === "thread" ? [row.thread] : [])));
  const now = Date.now();

  const activate = async (entry: PaletteRow) => {
    if (entry.kind !== "message") recordPalettePick(entry.id);
    if (entry.kind === "action") {
      const step = runPaletteAction(entry.item.action, dispatch, actions.current);
      if (step) {
        setEdit({ step, draft: step.value });
        return;
      }
    } else if (entry.kind === "place" || entry.kind === "setting") {
      const shown = activateGoTo(entry.item, { dispatch, advanced, settings: facts.settings, setAdvanced: setAdvancedMode });
      if (shown) {
        setSteps(shown);
        inputRef.current?.focus();
        return;
      }
    } else if (entry.kind === "message") {
      const hit = entry.hit;
      try {
        await landOnSearchHit(hit, state, dispatch, showThreads);
      } catch (error) {
        dispatch({ type: "error", message: error instanceof Error ? error.message : String(error) });
      }
    } else if (entry.kind === "skill") {
      if (chatBot) {
        const botId = chatBot.id;
        const draft = `${entry.command.label} `;
        dispatch({ type: "newTask", botId, onCreated: (threadId) => {
          if (threadId) restoreComposerDraft(`bot:${botId}:${threadId}`, { text: draft, attachments: [], channelMode: "chat" });
        } });
      }
    } else if (entry.kind === "board") {
      if (onScreen) openWhiteboard(onScreen, { boardId: entry.board.id });
    } else if (entry.kind === "bot") {
      openBot(dispatch, entry.bot, showThreads);
    } else if (entry.kind === "thread") {
      const { owner, threadId } = entry.thread;
      if (owner.kind === "bot") openBotThread(dispatch, owner.bot, threadId, showThreads);
      else openRoomThread(dispatch, { groupId: owner.group.id, threadId }, state.groups);
    } else {
      dispatch({ type: "select", id: entry.group.id });
    }
    close();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (imeComposing(e.nativeEvent)) { e.stopPropagation(); return; }
    if (edit) {
      if (e.key !== "Enter" || e.target !== inputRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      saveEdit();
      return;
    }
    if (steps) {
      if (e.key === "Enter") setSteps(null);
      if (e.key === "Enter" || e.key === "ArrowDown" || e.key === "ArrowUp") e.preventDefault();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setCursor(rows.length ? (selected + 1) % rows.length : 0);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCursor(rows.length ? (selected - 1 + rows.length) % rows.length : 0);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const entry = rows[selected];
      if (entry) void activate(entry);
    }
  };

  const threadDate = (thread: PaletteThread) => (datedTitles.has(thread.title) ? formatUpdatedAt(thread.at) : threadUpdatedLabel(thread.at, now));

  const rowText = (entry: PaletteRow): string => {
    if (entry.kind === "action") return entry.item.label;
    if (entry.kind === "place" || entry.kind === "setting") {
      const { item } = entry;
      const gated = item.target.type === "setting" && item.target.advanced && !advanced;
      return [item.path ?? item.name, gated ? t("settings.simple.advanced") : ""].filter(Boolean).join(", ");
    }
    if (entry.kind === "bot") return [entry.bot.name, entry.bot.title].filter(Boolean).join(", ");
    if (entry.kind === "room") return entry.group.name;
    if (entry.kind === "board") return `${t("palette.openWhiteboard")}, ${entry.board.title}`;
    if (entry.kind === "skill") return [entry.command.label, entry.command.description].filter(Boolean).join(", ");
    if (entry.kind === "thread") {
      const { thread } = entry;
      return [
        thread.title,
        thread.ownerName,
        threadDate(thread),
        thread.archived ? t("task.archived") : "",
        thread.waiting ? t("task.waiting") : "",
        thread.unread ? t("task.unread") : "",
      ].filter(Boolean).join(", ");
    }
    const { hit } = entry;
    return `${hit.name}${hit.task ? ` · ${hit.task}` : ""}: ${hit.snippet}`;
  };

  const row = (entry: PaletteRow, index: number, section: string, children: React.ReactNode, twoLine = false) => (
    <button
      key={entry.id}
      id={paletteOptionId(entry.id)}
      type="button"
      role="option"
      aria-selected={index === selected}
      aria-label={paletteRowLabel({ label: rowText(entry), section, keys: entry.kind === "action" ? entry.item.keysShown ?? undefined : undefined })}
      tabIndex={-1}
      ref={index === selected ? selectedRef : undefined}
      data-palette-row={entry.id}
      onClick={() => void activate(entry)}
      // mousemove, not mouseenter: rows shifting under a resting pointer must not steal the keyboard selection.
      onMouseMove={() => setCursor(index)}
      onMouseDown={(e) => e.preventDefault()}
      className={cn(
        "flex min-h-10 w-full items-center gap-3 rounded-lg px-2.5 py-1.5 text-start",
        twoLine && "flex-col items-stretch gap-0.5",
        index === selected ? "bg-ink/[0.06]" : "hover:bg-ink/[0.04]",
      )}
    >
      {children}
    </button>
  );

  const sectionHead = (id: string, label: string) => (
    <div data-palette-section={id} aria-hidden="true" className="px-3 pb-1 pt-2 text-[12px] font-medium text-ink-tertiary first:pt-1.5">{label}</div>
  );

  const content = (entry: PaletteRow): React.ReactNode => {
    if (entry.kind === "action") {
      const { label, keysShown, value } = entry.item;
      const Icon = entry.item.icon;
      return (
        <>
          <Icon size={16} strokeWidth={1.75} className="mx-1 shrink-0 text-ink-secondary" />
          <span dir="auto" className="min-w-0 truncate text-[14px] text-ink">{label}</span>
          {value && <span dir="auto" data-palette-value="" className="ms-auto min-w-0 shrink truncate text-[13px] text-ink-secondary">{value}</span>}
          {keysShown && (
            <span data-palette-keys="" className="ms-auto flex shrink-0 items-center gap-1">
              {keysShown.map((key, at) => (
                <kbd key={at} className="inline-grid h-5 min-w-5 place-items-center rounded-[5px] px-1 font-sans text-[11px] text-ink-secondary shadow-[inset_0_0_0_1px_var(--color-hairline)]">{key}</kbd>
              ))}
            </span>
          )}
        </>
      );
    }
    if (entry.kind === "place" || entry.kind === "setting") {
      const { item } = entry;
      const Icon = item.icon;
      return (
        <>
          <Icon size={16} strokeWidth={1.75} className="mx-1 shrink-0 text-ink-secondary" />
          <span dir="auto" className="min-w-0 truncate text-[14px] text-ink">{item.path ?? item.name}</span>
          {item.target.type === "setting" && item.target.advanced && !advanced && (
            <span className="ms-auto shrink-0 text-[12px] text-ink-tertiary">{t("settings.simple.advanced")}</span>
          )}
        </>
      );
    }
    if (entry.kind === "board") {
      return (
        <>
          <Presentation size={16} strokeWidth={1.75} className="mx-1 shrink-0 text-ink-secondary" />
          <span className="shrink-0 text-[14px] text-ink">{t("palette.openWhiteboard")}</span>
          <span dir="auto" className="min-w-0 truncate text-[13px] text-ink-secondary">{entry.board.title}</span>
        </>
      );
    }
    if (entry.kind === "skill") {
      return (
        <>
          <Sparkles size={16} strokeWidth={1.75} className="mx-1 shrink-0 text-ink-secondary" />
          <span className="shrink-0 font-mono text-[13px] text-ink">{entry.command.label}</span>
          {entry.command.description && <span dir="auto" className="min-w-0 truncate text-[13px] text-ink-secondary">{entry.command.description}</span>}
        </>
      );
    }
    if (entry.kind === "bot") {
      return (
        <>
          <BotAvatar bot={entry.bot} state="happy" size={24} animated={false} />
          <span className="truncate text-[14px] text-ink">{entry.bot.name}</span>
          {entry.bot.title && <span className="min-w-0 truncate text-[13px] text-ink-secondary">{entry.bot.title}</span>}
        </>
      );
    }
    if (entry.kind === "room") {
      return (
        <>
          <Users size={16} strokeWidth={1.75} className="mx-1 shrink-0 text-ink-secondary" />
          <span className="truncate text-[14px] text-ink">{entry.group.name}</span>
        </>
      );
    }
    if (entry.kind === "thread") {
      const { thread } = entry;
      return (
        <>
          <MessagesSquare size={16} strokeWidth={1.75} className="mx-1 shrink-0 text-ink-secondary" />
          <span dir="auto" className={cn("min-w-0 truncate text-[14px]", thread.archived ? "text-ink-tertiary" : "text-ink", thread.unread && "font-semibold")}>{thread.title}</span>
          <span className="min-w-0 shrink truncate text-[13px] text-ink-secondary">
            {thread.ownerName} · {threadDate(thread)}
          </span>
          <span className="ms-auto flex shrink-0 items-center gap-2">
            {thread.archived && <span className="text-[12px] text-ink-tertiary">{t("task.archived")}</span>}
            {thread.waiting && <span className="text-[12px] font-medium text-warning">{t("task.waiting")}</span>}
            {thread.unread && <span className="size-1.5 rounded-full bg-accent" role="img" aria-label={t("task.unread")} />}
          </span>
        </>
      );
    }
    const hit: SearchHit = entry.hit;
    const before = hit.snippet.slice(0, hit.matchStart);
    const match = hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength);
    const after = hit.snippet.slice(hit.matchStart + hit.matchLength);
    return (
      <>
        <span className="flex items-center gap-2 truncate text-[13px] font-medium text-ink">
          <MessageSquare size={13} className="shrink-0 text-ink-secondary" />
          {hit.name}
          {hit.task ? <span className="font-normal text-ink-secondary"> · {hit.task}</span> : null}
        </span>
        <span className="line-clamp-2 text-[13px] text-ink-secondary">
          {before}<mark className="rounded-sm bg-accent/25 px-0.5 text-ink">{match}</mark>{after}
        </span>
      </>
    );
  };

  let index = 0;
  const list = sections.map((section) => {
    const title = t(section.titleKey, section.titleParams);
    return (
      <Fragment key={section.id}>
        {sectionHead(section.id, title)}
        {section.rows.map((entry) => row(entry, index++, title, content(entry), entry.kind === "message"))}
      </Fragment>
    );
  });
  const expanded = !edit && !steps && rows.length > 0;
  const noMatch = rows.length === 0 && !searching && Boolean(q);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-6 pt-[14vh] [:root[data-skin=daylight]_&]:bg-black/[0.18]"
      onMouseDown={(e) => e.target === e.currentTarget && close()}
      onKeyDown={onKeyDown}
    >
      <div
        ref={dialogRef}
        role="dialog" data-look="dialog"
        aria-modal="true"
        aria-label={t("palette.label")}
        className="popover-surface flex max-h-[min(520px,70vh)] w-full max-w-[560px] flex-col overflow-hidden ui-modal shadow-2xl shadow-black/60 motion-safe:animate-pop-in"
      >
        <div className="flex h-[52px] shrink-0 items-center gap-3 border-b border-hairline/40 px-4">
          {edit ? <Pencil size={18} strokeWidth={1.75} className="shrink-0 text-ink-tertiary" /> : <Search size={18} strokeWidth={1.75} className="shrink-0 text-ink-tertiary" />}
          <input
            ref={inputRef}
            autoFocus
            dir="auto"
            data-palette-edit={edit ? "" : undefined}
            value={edit ? edit.draft : query}
            onChange={(e) => {
              const value = e.target.value;
              if (edit) setEdit({ ...edit, draft: value });
              else { setQuery(value); setSteps(null); }
            }}
            role={edit ? undefined : "combobox"}
            aria-expanded={edit ? undefined : expanded}
            aria-controls={expanded ? listId : undefined}
            aria-autocomplete={edit ? undefined : "list"}
            aria-activedescendant={expanded ? paletteOptionId(rows[selected]!.id) : undefined}
            aria-label={edit ? t(edit.step.labelKey) : t("palette.search.label")}
            placeholder={edit ? t(edit.step.labelKey) : t("palette.search.placeholder")}
            className="h-full w-full bg-transparent text-[14px] text-ink placeholder:text-ink-tertiary focus:outline-none"
          />
          {scope && <span dir="auto" data-palette-scope="" className="max-w-[45%] shrink-0 truncate rounded-md bg-ink/[0.06] px-2 py-0.5 text-[12px] text-ink-secondary">{scope}</span>}
        </div>
        {edit ? (
          <div data-palette-edit-actions="" className="flex shrink-0 justify-end gap-2 p-2">
            <button type="button" className="ui-button ui-button-md rounded-full touch:min-h-11" onClick={cancelEdit}>{t("palette.edit.back")}</button>
            <button type="button" className="ui-button ui-button-md ui-button-primary rounded-full touch:min-h-11" onClick={saveEdit}>{t("common.save")}</button>
          </div>
        ) : <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {steps ? (
            <div data-palette-steps="" role="status" className="px-3 py-2.5">
              <p dir="auto" className="text-[14px] font-medium text-ink">{steps.name}</p>
              <p dir="auto" className="mt-0.5 text-[13px] text-ink-secondary">{t("chat.placeCard.advancedOnly")}</p>
              <ol className="mt-2 list-decimal pl-5 text-[13px] text-ink">{steps.steps.map((step) => <li key={step} dir="auto">{step}</li>)}</ol>
            </div>
          ) : (
            <>
              {rows.length === 0 && !searching && !q && (
                <div className="px-3 py-6 text-center text-[13px] text-ink-secondary">{t("palette.empty")}</div>
              )}
              {expanded && <div id={listId} role="listbox" aria-label={t("palette.list.label")}>{list}</div>}
            </>
          )}
          <div role="status" className={cn(!edit && !steps && searching && "px-3 py-2 text-[13px] text-ink-secondary", !edit && !steps && noMatch && "px-3 py-6 text-center text-[13px] text-ink-secondary")}>
            {edit || steps ? null : searching ? t("palette.searchingMessages") : noMatch ? t("sidebar.noMatch", { query }) : null}
          </div>
        </div>}
        {!edit && !steps && <PalettePrefixChips skills={offersSkills} active={prefix} onPick={pickPrefix} />}
        <div data-palette-foot="" className="flex shrink-0 flex-wrap gap-x-4 gap-y-1.5 border-t border-hairline/40 px-4 py-2.5 text-[12px] text-ink-tertiary max-md:hidden">
          {(edit ? [["↵", "palette.hint.save"], ["esc", "palette.hint.back"]] as const : [["↑↓", "palette.hint.move"], ["↵", "palette.hint.open"], ["esc", steps ? "palette.hint.back" : "palette.hint.close"]] as const).map(([key, label]) => (
            <span key={key} className="flex items-center gap-1.5">
              <kbd className="inline-grid h-5 min-w-5 place-items-center rounded-[5px] px-1 font-sans text-[11px] shadow-[inset_0_0_0_1px_var(--color-hairline)]">{key}</kbd>
              {t(label)}
            </span>
          ))}
          {!edit && !steps && <PalettePrefixHints skills={offersSkills} />}
        </div>
      </div>
    </div>
  );
}
