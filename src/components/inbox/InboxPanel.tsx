import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { CheckCheck, Inbox, ListChecks, Maximize2, Minimize2, Search, X } from "lucide-react";
import type { InboxRow } from "../../../shared/inbox";
import { cn } from "@/lib/cn";
import { useAdvancedMode } from "@/lib/interface-mode";
import { t } from "@/lib/i18n";
import { PHONE_LAYOUT, useMediaQuery } from "@/lib/use-media-query";
import { closeInbox, doneAllInboxNews, markAllInboxRead, readInboxLine, readInboxRow, useInboxMarkingAll, useInboxPanel, useInboxSummarizing, useInboxView, widenInbox } from "@/state/inbox";
import { InboxActive } from "./InboxActive";
import { InboxGroup } from "./InboxGroup";
import { InboxMenu } from "./InboxMenu";
import { InboxSummaryCard } from "./InboxSummaryCard";
import { InboxReading } from "./InboxReading";
import { InboxRowItem } from "./InboxRow";
import { matchesSearch, nextAfter } from "./inbox-answer";
import { inboxItems, isDecision, isNews, listedRows, waitingCount } from "./inbox-view";
import { useInboxActions } from "./use-inbox-actions";
import { roundButtonCls } from "../bot-panel/rows";
import { SeiraCharacter } from "../seira-character";


export function InboxPanel() {
  const view = useInboxView();
  const panel = useInboxPanel();
  const markingAll = useInboxMarkingAll();
  const summarizing = useInboxSummarizing();
  const phone = useMediaQuery(PHONE_LAYOUT);
  const simple = !useAdvancedMode();
  const { run } = useInboxActions(view);
  const [now, setNow] = useState(() => Date.now());
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    if (panel.reading) readInboxLine(null);
    else closeInbox();
  };
  const reading = panel.reading ? view?.rows.find((row) => row.id === panel.reading) : undefined;
  const open = (row: InboxRow) => { readInboxRow(row); readInboxLine(row.id); };
  const rows = listedRows(view).filter((row) => matchesSearch(row, query));
  const items = inboxItems(rows);
  const ordered = items.flatMap((item) => (item.kind === "row" ? [item.row] : item.rows));
  const ids = ordered.map((row) => row.id);
  const sections = rows.some(isDecision) && rows.some((row) => !isDecision(row));
  const at = reading ? ids.indexOf(reading.id) : -1;

  const order = useRef<string[]>([]);
  if (at >= 0) order.current = ids;
  const waited = useRef<string | null>(null);
  useEffect(() => {
    if (!reading) { waited.current = null; return; }
    if (reading.tab !== "done") { waited.current = reading.id; return; }
    if (waited.current !== reading.id) return;
    waited.current = null;
    const next = nextAfter(order.current.filter((id) => id === reading.id || ids.includes(id)), reading.id);
    const row = next ? view?.rows.find((one) => one.id === next) : undefined;
    if (row) readInboxRow(row);
    readInboxLine(row ? row.id : null);
  }, [reading, ids, view]);

  const step = (by: -1 | 1) => {
    const row = ordered[at + by];
    if (row) open(row);
  };
  const count = waitingCount(view);
  const body = (
    <>
      <div className="flex h-[52px] shrink-0 items-center gap-1.5 px-3">
        <div data-inbox-tab-chip className="flex h-[34px] min-w-0 flex-1 items-center gap-2 overflow-hidden ps-1 text-[14px]">
          <Inbox size={16} aria-hidden="true" className="shrink-0 text-ink-secondary" />
          <span className="min-w-0 truncate font-medium text-ink">{t("inbox.panel.title")}</span>
          {count > 0 && <span data-inbox-tab-count className="shrink-0 tabular-nums text-ink-tertiary">{count}</span>}
        </div>
        {view?.rows.some((row) => row.unread) && (
          <button type="button" data-inbox-mark-all onClick={markAllInboxRead} disabled={markingAll}
            aria-label={t("inbox.markAllRead")} title={t("inbox.markAllRead")} className={cn(roundButtonCls, "disabled:opacity-50")}>
            <CheckCheck size={16} aria-hidden="true" />
          </button>
        )}
        {listedRows(view).some(isNews) && (
          <button type="button" data-inbox-done-all onClick={doneAllInboxNews}
            aria-label={t("inbox.doneAllNews")} title={t("inbox.doneAllNews")} className={roundButtonCls}>
            <ListChecks size={16} aria-hidden="true" />
          </button>
        )}
        {view && <InboxMenu view={view} />}
        {!phone && (
          <button type="button" onClick={() => widenInbox(!panel.wide)} aria-pressed={Boolean(panel.wide)} aria-label={t(panel.wide ? "inbox.action.narrow" : "inbox.action.widen")}
            title={t(panel.wide ? "inbox.action.narrow" : "inbox.action.widen")} className={roundButtonCls}>
            {panel.wide ? <Minimize2 size={15} aria-hidden="true" /> : <Maximize2 size={15} aria-hidden="true" />}
          </button>
        )}
        <button type="button" onClick={closeInbox} aria-label={t("inbox.action.closePanel")} title={t("inbox.action.closePanel")} className={roundButtonCls}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {reading && view ? (
          <InboxReading view={view} row={reading} now={now} position={at >= 0 ? { index: at, count: ordered.length } : null} onStep={step} />
        ) : (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {listedRows(view).length > 0 && <label className="mx-[13px] my-2.5 flex h-8 items-center gap-2 rounded-lg bg-ink/[0.045] px-2.5 ring-[0.5px] ring-ink/[0.12] focus-within:ring-ink/30">
                <Search size={14} aria-hidden="true" className="shrink-0 text-ink-tertiary" />
                <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("inbox.search")} aria-label={t("inbox.search")}
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-tertiary [&::-webkit-search-cancel-button]:hidden" />
              </label>}
              {!query.trim() && view?.summary && <InboxSummaryCard view={view} onOpen={open} />}
              {!query.trim() && !view?.summary && summarizing && <p data-inbox-summary-working role="status" className="px-4 pb-2 text-[12px] text-ink-tertiary">{t("inbox.summary.working")}</p>}
              <div role="list" data-inbox-list aria-label={t("inbox.panel.title")} className="space-y-2 px-3 pb-2">
                {rows.length === 0
                  ? query.trim() && listedRows(view).length
                    ? <div className="flex flex-col items-center px-4 py-8 text-center text-[13px] text-ink-secondary">
                      <SeiraCharacter state="idle" size={64} />
                      <p className="mt-2">{t("inbox.noMatch")}</p>
                    </div>
                    : (
                      <div data-inbox-empty className="mx-auto flex max-w-[16rem] flex-col items-center px-4 py-10 text-center">
                        <SeiraCharacter state="sleep" size={96} />
                        <p className="mt-3 text-[14px] font-medium text-ink">{t("inbox.empty")}</p>
                        <p className="mt-1 text-[13px] leading-[18px] text-ink-tertiary">{t("inbox.emptyHint")}</p>
                      </div>
                    )
                  : items.map((item, index) => {
                    const first = item.kind === "row" ? item.row : item.rows[0]!;
                    const previous = index > 0 ? items[index - 1]! : null;
                    const lastOf = previous && (previous.kind === "row" ? previous.row : previous.rows[0]!);
                    const label = sections && (!lastOf || isDecision(lastOf) !== isDecision(first))
                      ? <p data-inbox-section={isDecision(first) ? "decisions" : "news"} className="px-1 pt-1 text-[11px] font-medium uppercase tracking-wide text-ink-tertiary">{t(isDecision(first) ? "inbox.section.decisions" : "inbox.section.news")}</p>
                      : null;
                    return (
                      <div key={item.kind === "row" ? item.row.id : item.key} className="space-y-2">
                        {label}
                        {item.kind === "row"
                          ? <InboxRowItem row={item.row} now={now} onOpen={open} onAction={run} />
                          : <InboxGroup rows={item.rows} now={now} onOpen={open} onAction={run} />}
                      </div>
                    );
                  })}
              </div>
              {!query.trim() && <InboxActive view={view} />}
            </div>
          </>
        )}
      </div>
    </>
  );
  if (phone) {
    return createPortal(
      <div className="fixed inset-0 z-50 flex flex-col justify-end bg-black/40" onMouseDown={(event) => { if (event.target === event.currentTarget) closeInbox(); }}>
        <section role="dialog" aria-modal="true" aria-label={t("inbox.panel.title")} data-inbox-panel="sheet" onKeyDown={onKeyDown}
          className="animate-pop-in motion-reduce:animate-none flex max-h-[85dvh] min-h-[50dvh] flex-col overflow-hidden rounded-t-2xl border-t border-hairline/50 bg-panel pb-[env(safe-area-inset-bottom)]">
          {body}
        </section>
      </div>,
      document.body,
    );
  }
  return (
    <aside aria-label={t("inbox.panel.title")} data-inbox-panel="side" data-look="inbox" data-wide={panel.wide ? "" : undefined} onKeyDown={onKeyDown}
      className={cn("animate-panel-in motion-reduce:animate-none flex h-full max-w-full shrink-0 flex-col max-md:absolute max-md:inset-y-0 max-md:right-0 max-md:z-30",
        simple ? "border-l-[0.5px] border-ink/[0.06] bg-app" : "border-l border-hairline/40 bg-panel",
        panel.wide ? "w-[min(640px,60vw)]" : simple ? "w-[320px]" : "w-[380px]")}>
      {body}
    </aside>
  );
}
