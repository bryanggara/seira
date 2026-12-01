import { useRef, useState, type ReactNode } from "react";
import { Gauge } from "lucide-react";

import { usePopoverDismiss } from "@/hooks/use-popover-dismiss";
import { cn } from "@/lib/cn";
import { CONTEXT_WARNING_PERCENT, roomContextWarnings, threadContextWarning } from "@/lib/context-warning";
import { intlLocale, t } from "@/lib/i18n";
import { formatTokens } from "@/lib/usage";
import { api, useStore, type Bot, type Group, type Message } from "@/state/store";
import { MENU_SHEET } from "./menu-recipe";

const pill = "flex items-center gap-1.5 rounded-full border border-warning/40 bg-warning/10 px-2.5 py-1 text-[13px] text-ink";
const calmPill = "flex items-center gap-1.5 rounded-full border border-hairline/40 bg-raised/50 px-2.5 py-1 text-[13px] text-ink-secondary";
const action = "rounded-full px-1.5 font-medium text-accent hover:underline disabled:cursor-not-allowed disabled:opacity-50 disabled:no-underline";

export function useContextAction() {
  const { dispatch } = useStore();
  const [pending, setPending] = useState(false);
  const run = (path: string, body: unknown) => {
    if (pending) return;
    setPending(true);
    void api(path, { method: "POST", body: JSON.stringify(body) })
      .catch((cause) => dispatch({ type: "error", message: cause instanceof Error ? cause.message : String(cause) }))
      .finally(() => setPending(false));
  };
  return { pending, run };
}

export function ThreadContextWarningView({ name, tokens, window, percent, busy, pending, onCompact, compact = false }: {
  name: string; tokens: number; window?: number; percent?: number; busy: boolean; pending: boolean; onCompact: () => void;
  compact?: boolean;
}) {
  const danger = percent !== undefined && percent >= CONTEXT_WARNING_PERCENT;
  const reading = window !== undefined && percent !== undefined
    ? t("chat.usage.contextOfWindow", { tokens: formatTokens(tokens), percent: String(percent), window: formatTokens(window) })
    : t("chat.usage.context", { tokens: formatTokens(tokens) });
  const hint = percent === undefined ? undefined : t("contextWarning.threadHint", { name, percent });
  const gauge = <Gauge size={13} className={cn("shrink-0", danger ? "text-warning" : "text-ink-tertiary")} aria-hidden="true" />;
  const compactButton = (
    <button type="button" className={action} disabled={busy || pending} onClick={onCompact}
      title={busy ? t("contextWarning.busy") : undefined}>
      {pending ? t("contextWarning.compacting") : t("contextWarning.compactNow")}
    </button>
  );
  if (compact) {
    const short = percent === undefined ? formatTokens(tokens) : shortPercent(percent);
    return <CompactContextWarning reading={reading} short={short} hint={hint} danger={danger} gauge={gauge} compactButton={compactButton} />;
  }
  return (
    <span role="status" data-testid="context-warning" className={danger ? pill : calmPill} title={hint}>
      {gauge}
      <span className="tabular-nums">{reading}</span>
      {compactButton}
    </span>
  );
}

function shortPercent(percent: number): string {
  return new Intl.NumberFormat(intlLocale(), { style: "percent", maximumFractionDigits: 0 }).format(percent / 100);
}

function CompactContextWarning({ reading, short, hint, danger, gauge, compactButton }: {
  reading: string; short: string; hint: string | undefined; danger: boolean; gauge: ReactNode; compactButton: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  usePopoverDismiss(open, root, () => setOpen(false));
  return (
    <span ref={root} role="status" data-testid="context-warning" data-context-warning-compact className="relative flex shrink-0">
      <button type="button" data-context-warning-toggle aria-expanded={open} aria-label={reading} title={reading}
        onClick={() => setOpen(!open)} className={cn(danger ? pill : calmPill, "h-8 px-2")}>
        {gauge}
        <span aria-hidden="true" className="tabular-nums">{short}</span>
      </button>
      {open && (
        <span data-context-warning-details className={cn(MENU_SHEET, "absolute right-0 top-full z-40 mt-1 w-72 max-w-[calc(100vw-2rem)] gap-2 p-3 text-[13px]")}>
          <span className="tabular-nums text-ink">{reading}</span>
          {hint && <span className="text-[12px] leading-4 text-ink-secondary">{hint}</span>}
          <span className="flex justify-end">{compactButton}</span>
        </span>
      )}
    </span>
  );
}

export function ThreadContextWarning({ bot, messages, compact = false }: { bot: Bot; messages: readonly Message[]; compact?: boolean }) {
  const usage = bot.tasks?.find((task) => task.threadId === bot.threadId)?.usage;
  const reading = threadContextWarning(usage, messages);
  const { pending, run } = useContextAction();
  if (!reading) return null;
  return (
    <ThreadContextWarningView name={bot.name} tokens={reading.tokens} window={reading.window} percent={reading.percent}
      busy={Boolean(bot.busy)} pending={pending} compact={compact}
      onCompact={() => run(`/api/bots/${bot.id}/compact`, { threadId: bot.threadId })} />
  );
}

export function RoomContextBadge({ tokens }: { tokens: string }) {
  return (
    <span className="absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full border border-app bg-warning"
      role="img" aria-label={t("contextWarning.short", { tokens })} />
  );
}

export function RoomContextWarningsView({ warnings, pendingBotId, onCompact }: {
  warnings: ReturnType<typeof roomContextWarnings>;
  pendingBotId: string | null;
  onCompact: (botId: string) => void;
}) {
  if (!warnings.length) return null;
  return (
    <div className="flex flex-col gap-1" data-testid="room-context-warnings">
      {warnings.map(({ bot, tokens, requested }) => (
        <p key={bot.id} role="status" className={cn(pill, "w-fit")}>
          <Gauge size={13} className="shrink-0 text-warning" aria-hidden="true" />
          <span>{t("contextWarning.room", { name: bot.name, tokens: formatTokens(tokens) })}</span>
          {requested
            ? <span className="text-ink-secondary">{t("contextWarning.roomRequested")}</span>
            : <button type="button" className={action} disabled={pendingBotId === bot.id} onClick={() => onCompact(bot.id)}
              title={t("contextWarning.roomHint")}>
              {pendingBotId === bot.id ? t("contextWarning.compacting") : t("contextWarning.compactNow")}
            </button>}
        </p>
      ))}
    </div>
  );
}

export function RoomContextWarnings({ group, members }: { group: Group; members: readonly Bot[] }) {
  const warnings = roomContextWarnings(group, members);
  const { pending, run } = useContextAction();
  const [target, setTarget] = useState<string | null>(null);
  if (!warnings.length) return null;
  return (
    <div className="w-full px-5 pb-1">
      <RoomContextWarningsView warnings={warnings} pendingBotId={pending ? target : null} onCompact={(botId) => {
        setTarget(botId);
        run(`/api/groups/${group.id}/members/${botId}/compact`, {});
      }} />
    </div>
  );
}
