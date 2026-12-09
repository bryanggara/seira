import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { intlLocale, t } from "@/lib/i18n";
import {
  briefValue, dayLabel, heatLevel, hoursValue, learningLine, stripCells, stripHasUse, stripShare, timeOfDayValue, weekdayNames, whyDays, whyTimeOfDay, type StripKind,
} from "@/lib/rhythm-view";
import { api, ApiError } from "@/state/store";
import type { RhythmView } from "../../../shared/briefing";
import { UNDO_WINDOW_MS } from "../briefing/briefing-deck";
import { SettingRow, SettingsGroup, SettingsRows, Switch } from "../SettingsPrimitives";

const HEAT_CLASS = ["bg-ink/[0.06]", "bg-ink/20", "bg-ink/40", "bg-ink/60", "bg-ink/80"] as const;
const STRIP_CLASS: Record<StripKind, string> = { none: "bg-ink/[0.06]", active: "bg-ink/70", typing: "bg-accent", meeting: "bg-ink-tertiary" };
const AXIS_HOURS = [0, 6, 12, 18] as const;
const WHY_BUTTON = "cursor-pointer rounded text-[12px] leading-4 text-accent-text hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

type Load = { status: "loading" } | { status: "hidden" } | { status: "error" } | { status: "ready"; view: RhythmView };

/** What Seira learned of when the person is around. It shows nothing where the feature is off for the place. */
export function YourRhythmSection() {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [forgotten, setForgotten] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [failed, setFailed] = useState(false);
  const [undoFailed, setUndoFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [switchFailed, setSwitchFailed] = useState(false);
  const timer = useRef<number>(undefined);
  const mounted = useRef(true);

  useEffect(() => {
    let live = true;
    api<RhythmView>("/api/rhythm").then(
      (view) => live && setLoad({ status: "ready", view }),
      (error: unknown) => {
        if (!live) return;
        const status = error instanceof ApiError ? error.status : 0;
        setLoad({ status: status === 403 || status === 404 ? "hidden" : "error" });
      },
    );
    return () => { live = false; };
  }, [attempt]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.clearTimeout(timer.current);
    };
  }, []);

  const forget = async () => {
    setFailed(false);
    setUndoFailed(false);
    let reply: { undo?: boolean } | undefined;
    try {
      reply = await api<{ undo?: boolean }>("/api/rhythm", { method: "DELETE" });
    } catch {
      if (mounted.current) setFailed(true);
      return;
    }
    if (!mounted.current) return;
    setCanUndo(reply?.undo === true);
    setForgotten(true);
    setAttempt((count) => count + 1);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => mounted.current && setForgotten(false), UNDO_WINDOW_MS);
  };
  const setLearning = async (on: boolean) => {
    setSwitchFailed(false);
    setSaving(true);
    try {
      await api("/api/rhythm", { method: "PUT", body: JSON.stringify({ learning: on }) });
    } catch {
      if (mounted.current) setSwitchFailed(true);
    }
    if (!mounted.current) return;
    setSaving(false);
    setAttempt((count) => count + 1);
  };
  const undo = async () => {
    window.clearTimeout(timer.current);
    setForgotten(false);
    setUndoFailed(false);
    const restored = await api("/api/rhythm/restore", { method: "POST" }).then(() => true, () => false);
    if (!mounted.current) return;
    setUndoFailed(!restored);
    setAttempt((count) => count + 1);
  };

  if (load.status === "loading" || load.status === "hidden") return null;
  if (load.status === "error") {
    return (
      <SettingsGroup label={t("rhythm.page.title")} block="your-rhythm">
        <SettingsRows>
          <div role="alert" className="flex min-h-11 items-center gap-3 px-4 py-3 text-[13px] leading-[18px] text-ink-secondary">
            <span className="min-w-0 flex-1">{t("rhythm.page.loadFailed")}</span>
            <button type="button" onClick={() => { setLoad({ status: "loading" }); setAttempt((count) => count + 1); }} className="ui-button ui-button-md ui-button-pill">{t("common.tryAgain")}</button>
          </div>
        </SettingsRows>
      </SettingsGroup>
    );
  }

  const { view } = load;
  const locale = intlLocale();
  const paused = view.paused === true;
  const unsaved = paused && view.pausedUnsaved === true;
  const learning = !paused && view.daysLeft > 0;
  const brief = paused ? null : briefValue(view, locale);
  const rows = learning || paused ? [] : [
    { id: "first", title: t("rhythm.page.firstActive"), value: timeOfDayValue(view.firstActive, locale), why: whyTimeOfDay(view.firstActive, view) },
    { id: "last", title: t("rhythm.page.lastActive"), value: timeOfDayValue(view.lastActive, locale), why: whyTimeOfDay(view.lastActive, view) },
    { id: "quick", title: t("rhythm.page.quick"), value: hoursValue(view.quickHours, locale), why: whyDays(view) },
    { id: "busy", title: t("rhythm.page.busy"), value: hoursValue(view.busyHours, locale), why: whyDays(view) },
    { id: "meetings", title: t("rhythm.page.meetings"), value: hoursValue(view.meetingHours, locale), why: whyDays(view) },
  ].filter((row): row is { id: string; title: string; value: string; why: string } => row.value !== null);
  const showWeek = !paused && view.daysCounted > 0 && (view.heatmap ?? []).some((row) => row.some((share) => share > 0));
  const showToday = !paused && stripHasUse(view.today);
  return (
    <SettingsGroup label={t("rhythm.page.title")} block="your-rhythm" footnote={<>{t("rhythm.page.privacy")}<span data-rhythm-privacy-model="" className="mt-1 block">{t("rhythm.page.privacyModel")} {t("rhythm.page.forgetScope")}</span></>}>
      <div className="flex flex-col gap-2">
        <SettingsRows>
          <SettingRow title={t("rhythm.page.learn")} message={switchFailed && !unsaved ? <span role="alert">{t("rhythm.page.learnFailed")}</span> : undefined}>
            <Switch checked={!paused} disabled={saving} aria-label={t("rhythm.page.learn")} data-rhythm-learn-switch="" onClick={() => void setLearning(paused)} />
          </SettingRow>
          {paused && !unsaved && <div data-rhythm-paused="" className="flex min-h-11 items-center px-4 py-3 text-[13px] leading-[18px] text-ink-secondary">{t("rhythm.page.paused")}</div>}
          {unsaved && (
            <div data-rhythm-paused-unsaved="" className="flex min-h-11 items-center gap-3 px-4 py-3 text-[13px] leading-[18px] text-ink-secondary">
              <span className="min-w-0 flex-1">{t("rhythm.page.pausedUnsaved")}</span>
              <button type="button" data-rhythm-pause-retry="" disabled={saving} onClick={() => void setLearning(false)} className="ui-button ui-button-md ui-button-pill">{t("common.tryAgain")}</button>
            </div>
          )}
          {learning && <div data-rhythm-learning="" className="flex min-h-11 items-center px-4 py-3 text-[13px] leading-[18px] text-ink-secondary">{learningLine(view.daysLeft)}</div>}
          {rows.map((row) => <ValueRow key={row.id} {...row} />)}
          {brief && <ValueRow id="brief" title={t("rhythm.page.brief")} value={brief} why={learning ? learningLine(view.daysLeft) : whyDays(view)} />}
        </SettingsRows>
        {(showWeek || showToday) && (
          <SettingsRows>
            <div className="flex flex-col gap-4 px-4 py-4">
              {showWeek && <Heatmap view={view} locale={locale} />}
              {showToday && <TodayStrip today={view.today} />}
            </div>
          </SettingsRows>
        )}
        <SettingsRows>
          <div data-rhythm-forget="" className="flex min-h-11 items-center gap-3 px-4 py-3">
            <span role="status" aria-live="polite" className="min-w-0 flex-1 text-[13px] leading-[18px] text-ink-secondary">
              {forgotten ? t("rhythm.page.forgetting") : failed ? t("rhythm.page.forgetFailed") : undoFailed ? t("rhythm.page.undoFailed") : ""}
            </span>
            {forgotten && canUndo
              ? <button type="button" data-rhythm-undo="" onClick={() => void undo()} className="ui-button ui-button-md ui-button-pill">{t("briefing.undo")}</button>
              : <button type="button" data-rhythm-forget-button="" onClick={() => void forget()} className="ui-button ui-button-md ui-button-pill">{t("rhythm.page.forget")}</button>}
          </div>
        </SettingsRows>
      </div>
    </SettingsGroup>
  );
}

function ValueRow({ id, title, value, why }: { id: string; title: string; value: string; why: string }) {
  const [open, setOpen] = useState(false);
  const whyId = useId();
  return (
    <div data-rhythm-row={id} className="contents">
      <SettingRow title={title} subtitle={open ? <span id={whyId} data-rhythm-why="">{why}</span> : undefined}>
        <span dir="auto" className="min-w-0 text-end text-[13px] leading-[18px] text-ink-secondary">{value}</span>
        <button type="button" aria-expanded={open} aria-controls={open ? whyId : undefined} onClick={() => setOpen((shown) => !shown)} className={WHY_BUTTON}>{t("rhythm.page.why")}</button>
      </SettingRow>
    </div>
  );
}

function Heatmap({ view, locale }: { view: RhythmView; locale: string }) {
  const names = weekdayNames(locale);
  return (
    <div data-rhythm-heatmap="" className="flex flex-col gap-1.5">
      <div className="text-[12px] font-medium leading-4 text-ink-tertiary">{t("rhythm.page.week")}</div>
      <div className="flex flex-col gap-0.5">
        {names.map((name, day) => (
          <div key={day} role="img" aria-label={dayLabel(name, view.heatmap?.[day], locale)} className="flex items-center gap-2">
            <span aria-hidden="true" className="w-8 shrink-0 text-[11px] leading-4 text-ink-tertiary">{name}</span>
            <div aria-hidden="true" className="grid h-3 flex-1 gap-0.5" style={{ gridTemplateColumns: "repeat(24, minmax(0, 1fr))" }}>
              {Array.from({ length: 24 }, (_, hour) => <span key={hour} data-heat={heatLevel(view.heatmap?.[day]?.[hour] ?? 0)} className={cn("rounded-sm", HEAT_CLASS[heatLevel(view.heatmap?.[day]?.[hour] ?? 0)])} />)}
            </div>
          </div>
        ))}
      </div>
      <Axis spaced />
    </div>
  );
}

function Axis({ spaced = false }: { spaced?: boolean }) {
  return (
    <div aria-hidden="true" className="flex items-center gap-2">
      {spaced && <span className="w-8 shrink-0" />}
      <div className="relative h-4 flex-1">
        {AXIS_HOURS.map((hour) => (
          <span key={hour} className="absolute text-[11px] leading-4 text-ink-tertiary" style={{ insetInlineStart: `${(spaced ? hour / 24 : stripShare(hour)) * 100}%` }}>{hour}</span>
        ))}
      </div>
    </div>
  );
}

function TodayStrip({ today }: { today: string }) {
  const legend: Array<[StripKind, string]> = [["active", t("rhythm.page.legendActive")], ["typing", t("rhythm.page.legendTyping")], ["meeting", t("rhythm.page.legendMeeting")]];
  return (
    <div data-rhythm-today="" className="flex flex-col gap-1.5">
      <div className="text-[12px] font-medium leading-4 text-ink-tertiary">{t("rhythm.page.today")}</div>
      <div role="img" aria-label={t("rhythm.page.todaySummary", { minutes: [...today].filter((mark) => mark === "a" || mark === "t").length * 15 })} className="grid h-4 overflow-hidden rounded-md" style={{ gridTemplateColumns: "repeat(96, minmax(0, 1fr))" }}>
        {stripCells(today).map((kind, slot) => <span key={slot} data-slot={kind} className={STRIP_CLASS[kind]} />)}
      </div>
      <Axis />
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] leading-4 text-ink-secondary">
        {legend.map(([kind, label]) => (
          <li key={kind} className="flex items-center gap-1.5"><span aria-hidden="true" className={cn("size-2 rounded-full", STRIP_CLASS[kind])} />{label}</li>
        ))}
      </ul>
    </div>
  );
}
