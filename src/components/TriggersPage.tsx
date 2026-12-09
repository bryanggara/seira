import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePageRequest } from "@/lib/page-requests";
import { Plus } from "lucide-react";

import { AUTOMATION_VIEWS } from "../../shared/automation-views";
import { automationsFrom, automationSentence, automationStatus, orderAutomations, runLine, statusLine, type Automation } from "@/lib/automations";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { ui } from "@/lib/ui-anchor";
import { isRoutineProblemRun, type RoutineSchedule } from "@/lib/routines";
import { routineWakeLine } from "@/lib/routine-wake-line";
import { saveWebhookCredential, webhookCredentialStore } from "@/lib/webhook-credentials";
import { botInDepartment, filterableDepartments, GENERAL_DEPARTMENT } from "@/lib/department-filter";
import { useStore } from "@/state/store";
import { useAppTriggers } from "@/lib/app-triggers";
import { calendarAutomations } from "@/lib/automation-calendar-source";
import { useAdvancedMode } from "@/lib/interface-mode";
import { newAutomationsEnabled } from "@/lib/feature-flags";
import { useEngineLimits } from "@/lib/limit-resets";
import { botIdsOf, startSteps } from "@/lib/workflow-graph";
import { useWorkflows } from "@/state/workflows";
import { AppEventEditor } from "./automations/AppEventEditor";
import { useAllAutomationActions } from "./automations/app-actions";
import { AutomationPanel } from "./automations/AutomationPanel";
import { AutomationsCalendar } from "./automations/AutomationsCalendar";
import { CalendarView } from "./automations-calendar/CalendarView";
import { useCalendarActions } from "./automations-calendar/useCalendarActions";
import { LimitWarnings } from "./automations/LimitWarnings";
import { NewAutomation, type SetUpKind } from "./automations/NewAutomation";
import { FixButton, StatusMark } from "./automations/parts";
import { RoutineEditor } from "./RoutineCalendarPage";
import { Select } from "./Select";
import { SeiraCharacter } from "./seira-character";
import { Switch } from "./SettingsPrimitives";
import { TOOL_PAGE_TITLE, ToolPage, ToolPageActions, ToolPageHeader } from "./ToolPageShell";
import { WebhookEditor } from "./WebhookTrigger";
import { useCreateWorkflow } from "./workflow/useCreateWorkflow";
import { WorkflowsView } from "./workflow/WorkflowsView";
import { schedulableBots, useTeamPeople } from "@/state/team-people";

/** The bot filter earns its place only on a long list shared by several bots. */
const FILTER_FROM = 9;
const AUTOMATION_VIEW_UI = {
  list: ui("automations.list"),
  calendar: ui("automations.calendar"),
  workflows: ui("automations.workflows"),
} as const satisfies Record<(typeof AUTOMATION_VIEWS)[number], string>;

/** Automations: every schedule and every "when another app sends something", each as one plain sentence. */
export function TriggersPage({ onBack, onOpenRoom }: { onBack: () => void; onOpenRoom: (id: string) => void }) {
  const { state, dispatch } = useStore();
  const actions = useAllAutomationActions();
  const appTriggers = useAppTriggers();
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const focus = state.routinesFocus;
  const workflows = useWorkflows();
  const view = focus?.view === "calendar" ? "calendar" : focus?.view === "workflows" && !workflows.unavailable ? "workflows" : "list";
  const [openId, setOpenId] = useState<string | null>(focus?.section !== "logs" ? focus?.routineId ?? null : null);
  const [botFilter, setBotFilter] = useState(focus?.botId ?? "all");
  const [department, setDepartment] = useState("all");
  const [newText, setNewText] = useState<string | null>(null);
  const [newSlot, setNewSlot] = useState<number | undefined>(undefined);
  const [occurrence, setOccurrence] = useState<{ id: string; at: number; runId?: string } | null>(null);
  const showAutomation = useCallback((id: string | null) => { setOccurrence(null); setOpenId(id); }, []);
  const { create: createWorkflow, failed: workflowFailed } = useCreateWorkflow(useCallback((created) => dispatch({ type: "showRoutines", view: "workflows", workflowId: created.id }), [dispatch]));
  const [editing, setEditing] = useState<{ kind: SetUpKind; id?: string; botId?: string; workflowId?: string; schedule?: RoutineSchedule } | null>(null);
  const routinesOnly = window.ogb?.remoteClient?.active === true;
  const visibleBots = state.bots.filter((bot) => !bot.hidden);
  const team = useTeamPeople();
  const botName = (botId: string) => state.bots.find((bot) => bot.id === botId)?.name ?? t("routines.unavailableBot");

  useEffect(() => {
    setBotFilter(focus?.botId ?? "all");
    // "Open" from a chat card or a notice names the automation: open its panel.
    if (focus?.routineId && focus.section !== "logs") showAutomation(focus.routineId);
  }, [focus, showAutomation]);
  useEffect(() => { backButtonRef.current?.focus({ preventScroll: true }); }, []);

  const all = useMemo(() => automationsFrom({ routines: state.routines, webhooks: routinesOnly ? [] : state.webhooks, appTriggers: appTriggers.triggers, runs: state.routineRuns, bots: state.bots }),
    [state.routines, state.webhooks, appTriggers.triggers, state.routineRuns, state.bots, routinesOnly]);
  const departments = filterableDepartments(state.bots, [...new Set([...(state.sections ?? []), ...state.bots.flatMap((bot) => bot.section ? [bot.section] : [])])]);
  const showDepartments = departments.names.length + (departments.hasGeneral ? 1 : 0) > 1;
  const activeDepartment = department === "all" || (department === GENERAL_DEPARTMENT ? departments.hasGeneral : departments.names.includes(department)) ? department : "all";
  useEffect(() => {
    if (activeDepartment === department) return;
    setDepartment("all");
    setBotFilter("all");
  }, [activeDepartment, department]);
  const inDepartment = (botId: string) => botInDepartment(state.bots.find((bot) => bot.id === botId), activeDepartment);
  const departmentBots = visibleBots.filter((bot) => botInDepartment(bot, activeDepartment));
  const showFilter = all.length >= FILTER_FROM && new Set(all.map((automation) => automation.botId)).size > 1;
  const listed = orderAutomations(all.filter((automation) => inDepartment(automation.botId) && (!showFilter || botFilter === "all" || automation.botId === botFilter)));
  const open = all.find((automation) => automation.id === openId) ?? null;
  const newCalendar = newAutomationsEnabled(state.config);
  const advanced = useAdvancedMode();
  const engines = useEngineLimits();
  const calendar = useCalendarActions(all);
  const calendarAll = useMemo(() => newCalendar && view === "calendar"
    ? calendarAutomations({ routines: state.routines, webhooks: routinesOnly ? [] : state.webhooks, appTriggers: appTriggers.triggers, runs: state.routineRuns, bots: state.bots, workflows: workflows.workflows })
    : [], [newCalendar, view, state.routines, state.webhooks, appTriggers.triggers, state.routineRuns, state.bots, workflows.workflows, routinesOnly]);
  const listedIds = new Set(listed.map((automation) => automation.id));
  const calendarListed = calendarAll.filter((automation) => automation.draft
    ? (activeDepartment === "all" && botFilter === "all") || (automation.stepBotIds.some(inDepartment) && (!showFilter || botFilter === "all" || automation.stepBotIds.includes(botFilter)))
    : automation.starts.some((start) => listedIds.has(start.id)));
  const calendarSelected = open ? calendarAll.find((automation) => automation.id === open.id || automation.starts.some((start) => start.id === open.id))?.id ?? null : null;
  const openFromCalendar = (automationId: string, startId: string, picked?: { at: number; runId?: string }) => {
    if (all.some((automation) => automation.id === startId)) { setOpenId(startId); setOccurrence(picked ? { id: startId, ...picked } : null); return; }
    dispatch({ type: "showRoutines", view: "workflows", workflowId: calendarAll.find((automation) => automation.id === automationId)?.workflowId });
  };
  usePageRequest("new-automation", () => setNewText(""));
  usePageRequest("new-workflow", () => { if (!workflows.unavailable) void createWorkflow(); });
  const closeNew = () => { setNewText(null); setNewSlot(undefined); };
  const sentenceOf = (automation: Automation) => {
    const workflow = automation.workflowId ? workflows.workflows.find((candidate) => candidate.id === automation.workflowId) : undefined;
    return automationSentence(automation, botName(automation.botId), workflow && { name: workflow.name, bots: botIdsOf(workflow).flatMap((id) => state.bots.find((bot) => bot.id === id)?.name ?? []) });
  };

  const editRoutine = editing?.kind === "schedule" ? state.routines.find((routine) => routine.id === editing.id) : undefined;
  const editWebhook = editing?.kind === "webhook" ? state.webhooks.find((webhook) => webhook.id === editing.id) : undefined;
  const editApp = editing?.kind === "app" ? appTriggers.triggers.find((trigger) => trigger.id === editing.id) : undefined;

  return (
    <ToolPage>
      <ToolPageHeader backLabel={t("automations.back")} onBack={onBack} backRef={backButtonRef} besideSidebar={view === "list"}>
          <h1 data-tour="automations-page" className={TOOL_PAGE_TITLE}>{t("automations.title")}</h1>
          <ToolPageActions>
            {showDepartments && view !== "workflows" && (
              <Select size="sm" aria-label={t("automations.allDepartments")} value={activeDepartment} onChange={(event) => { setDepartment(event.target.value); setBotFilter("all"); }} className="max-w-[180px]">
                <option value="all">{t("automations.allDepartments")}</option>
                {departments.names.map((name) => <option key={name} value={name}>{name}</option>)}
                {departments.hasGeneral && <option value={GENERAL_DEPARTMENT}>{t("automations.generalDepartment")}</option>}
              </Select>
            )}
            {showFilter && (view === "list" || (newCalendar && view === "calendar")) && (
              <Select size="sm" aria-label={t("automations.allBots")} value={botFilter} onChange={(event) => setBotFilter(event.target.value)} className="max-w-[180px]">
                <option value="all">{t("automations.allBots")}</option>
                {departmentBots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
              </Select>
            )}
            <div role="group" aria-label={t("automations.view")} className="flex items-center rounded-lg border border-hairline/50 bg-panel p-0.5">
              {AUTOMATION_VIEWS.filter((option) => option !== "workflows" || !workflows.unavailable).map((option) => (
                <button key={option} type="button" data-ui={AUTOMATION_VIEW_UI[option]} aria-pressed={view === option} onClick={() => dispatch({ type: "showRoutines", view: option, botId: botFilter === "all" ? undefined : botFilter })}
                  className={cn("rounded-md px-3 py-1 text-[13px] font-medium", view === option ? "bg-raised text-ink shadow-sm" : "text-ink-secondary hover:text-ink")}>
                  {option === "list" ? t("automations.list") : option === "calendar" ? t("automations.calendar") : t("workflow.view")}
                </button>
              ))}
            </div>
            <button type="button" data-ui={ui("automations.new")} onClick={view === "workflows" ? () => void createWorkflow() : () => setNewText("")} className="flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-[13px] font-semibold text-accent-ink hover:brightness-110"><Plus size={15} aria-hidden="true" />{view === "workflows" ? t("workflow.new") : t("automations.new")}</button>
          </ToolPageActions>
      </ToolPageHeader>

      {calendar.error && newCalendar && view === "calendar" && <p role="alert" className="shrink-0 px-4 pt-3 text-[13px] text-danger">{calendar.error}</p>}
      {workflowFailed && view === "workflows" && <p role="alert" className="shrink-0 px-4 pt-3 text-[13px] text-danger">{t("workflow.save.failed")}</p>}
      <div className="relative flex min-h-0 flex-1">
        {view === "calendar" && newCalendar ? <CalendarView automations={calendarListed} bots={visibleBots} engines={engines} advanced={advanced} selectedId={calendarSelected} busyId={calendar.busyId}
          onOpen={openFromCalendar} onNew={(slotAt) => { setNewSlot(slotAt); setNewText(""); }} onToggle={(automation) => void calendar.toggle(automation)} saveSchedule={calendar.saveSchedule} />
          : view === "calendar" ? <AutomationsCalendar botFilter={botFilter} department={activeDepartment} selectedAutomationId={openId} onOpenAutomation={showAutomation} onOpenRoom={onOpenRoom} /> : view === "workflows" ? <WorkflowsView workflowId={focus?.workflowId} workflowRunId={focus?.workflowRunId}
          onUseInRoutine={(workflow) => { const start = startSteps(workflow)[0]; setEditing({ kind: "schedule", botId: start?.kind === "bot" ? start.botId : undefined, workflowId: workflow.id }); }} /> : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto w-full max-w-3xl p-4 sm:p-6">
              <LimitWarnings botFilter={showFilter ? botFilter : "all"} />
              {state.config?.routinesUnreadable && <div role="alert" className="mb-4 rounded-lg bg-danger/10 p-3 text-[12px] leading-relaxed text-danger" data-routines-unreadable="">{t("routines.unreadable")}</div>}
              {all.length === 0 && !state.config?.routinesUnreadable && state.routinesLoadState !== "loading" && state.hydrated ? (
                <section aria-label={t("automations.empty.title")} className="px-6 py-16 text-center">
                  <SeiraCharacter state="sleep" size={96} className="mx-auto mb-2" />
                  <h2 className="text-[17px] font-semibold text-ink">{t("automations.empty.title")}</h2>
                  <button type="button" onClick={() => setNewText(t("automations.empty.example"))} className="mt-3 text-[14px] text-accent-text underline-offset-2 hover:underline">{t("automations.empty.try")}</button>
                  <div><button type="button" onClick={() => setNewText("")} className="mt-6 inline-flex items-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-[13px] font-medium text-accent-ink hover:brightness-110"><Plus size={15} />{t("automations.new")}</button></div>
                </section>
              ) : (
                <ul aria-label={t("automations.title")} className="divide-y divide-hairline/30 overflow-hidden rounded-2xl border border-hairline/40 bg-card">
                  {listed.map((automation) => {
                    const status = automationStatus(automation);
                    const name = automation.name.trim();
                    const unseenProblem = automation.runs.find((run) => isRoutineProblemRun(run) && !run.seenAt);
                    const problemLine = unseenProblem && runLine(unseenProblem);
                    return (
                      <li key={automation.id} data-automation={automation.id} data-automation-status={status.state} className={cn("relative flex items-start gap-3 px-4 py-3.5", openId === automation.id && "bg-raised/60")}>
                        <StatusMark status={status} className="mt-[5px]" />
                        <div className="min-w-0 flex-1">
                          <button type="button" onClick={() => showAutomation(automation.id)} className="block text-left text-[15px] font-medium leading-snug text-ink after:absolute after:inset-0 hover:text-accent-text">{name || sentenceOf(automation)}</button>
                          {name && <div className="mt-0.5 text-[13px] text-ink">{sentenceOf(automation)}</div>}
                          {status.state === "needs-you"
                            ? <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[13px] text-warning">{t("automations.needsYou", { reason: status.reason ?? "" })}<FixButton automation={automation} status={status} actions={actions} onEdit={() => setEditing({ kind: automation.kind, id: automation.id })} className="relative z-10" /></div>
                            : <div className="mt-0.5 text-[13px] text-ink-secondary">{statusLine(automation)}</div>}
                          {problemLine && <button type="button" onClick={() => showAutomation(automation.id)} className="mt-1 flex items-baseline gap-2 text-left text-[13px] text-danger">
                            <span aria-hidden="true" className="size-2 shrink-0 self-center rounded-full bg-danger" />
                            <span>{problemLine.when} {problemLine.mark} {problemLine.text}</span>
                          </button>}
                          {!!automation.noStartStreak && <div className="mt-1 text-[13px] text-warning" data-automation-no-start="">{t("routines.noStartStreak", { count: automation.noStartStreak })}</div>}
                          {actions.error && actions.errorFor?.endsWith(`:${automation.id}`) && <p role="alert" className="mt-1 text-[12px] text-danger">{actions.error}</p>}
                        </div>
                        {status.state !== "done" && <Switch checked={automation.enabled} disabled={actions.busy === `toggle:${automation.id}`} aria-label={t("automations.toggle", { name: automation.name })} onClick={() => void actions.toggle(automation)} className="relative z-10 mt-0.5 shrink-0" />}
                      </li>
                    );
                  })}
                </ul>
              )}
              {actions.error && !listed.some((automation) => actions.errorFor?.endsWith(`:${automation.id}`)) && <p role="alert" className="mt-3 text-[12px] text-danger">{actions.error}</p>}
              <RoutineWakeBar automations={all} />
            </div>
          </div>
        )}
        {open && view !== "workflows" && (
          <div className="absolute inset-y-0 right-0 z-30 flex shadow-2xl lg:static lg:shadow-none">
            <AutomationPanel key={open.id} automation={open} sentence={sentenceOf(open)} occurrence={occurrence?.id === open.id ? occurrence : undefined} onClose={() => showAutomation(null)} onDeleted={() => showAutomation(null)} onEdit={() => setEditing({ kind: open.kind, id: open.id })} />
          </div>
        )}
      </div>

      {newText !== null && (
        <NewAutomation initialText={newText} slotAt={newSlot} onClose={closeNew} onSetUpYourself={(kind, botId, schedule) => { closeNew(); setEditing({ kind, botId, schedule }); }} onDrawWorkflow={workflows.unavailable ? undefined : () => void createWorkflow()} />
      )}
      {editing?.kind === "schedule" && (editRoutine || !editing.id) && <RoutineEditor routine={editRoutine} bots={schedulableBots(visibleBots, team, editRoutine?.botId)} initialBotId={editing.botId} initialWorkflowId={editing.workflowId} initialSchedule={editing.schedule} plain onClose={() => setEditing(null)} />}
      {editing?.kind === "webhook" && (editWebhook || !editing.id) && (
        <WebhookEditor webhook={editWebhook} bots={visibleBots} initialBotId={editing.botId} onClose={() => setEditing(null)} onCredential={(credential, id) => { saveWebhookCredential(webhookCredentialStore(), id, credential); showAutomation(id); }} />
      )}
      {editing?.kind === "app" && (editApp || !editing.id) && <AppEventEditor trigger={editApp} bots={visibleBots} initialBotId={editing.botId} onClose={() => setEditing(null)} onSaved={(trigger) => showAutomation(trigger.id)} />}
    </ToolPage>
  );
}

/** While a Mac sleeps no schedule runs: the shell can hold it awake the hour before one is due, plugged in only. */
function RoutineWakeBar({ automations }: { automations: readonly { id: string; name: string }[] }) {
  const bridge = typeof window !== "undefined" ? window.ogb?.routines : undefined;
  const [state, setState] = useState<DesktopRoutineWake | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!bridge) return;
    let cancelled = false;
    const load = () => bridge.wakeState().then((next) => { if (!cancelled) setState(next); }).catch(() => {});
    void load();
    const timer = window.setInterval(load, 30_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [bridge]);
  if (!bridge || !state) return null;
  const holdLine = routineWakeLine(state, automations);
  return (
    <div className="mt-6 flex items-center justify-between gap-4 px-1 text-[12px] text-ink-secondary">
      <span>{t("automations.wake")}{state.keepAwake && state.onBattery ? ` ${t("automations.wakeBattery")}` : ""}{holdLine && <span className="mt-0.5 block">{holdLine}</span>}</span>
      <Switch
        checked={state.keepAwake}
        disabled={busy}
        aria-label={t("automations.wake")}
        onClick={() => {
          setBusy(true);
          bridge.keepAwake(!state.keepAwake).then(setState).catch(() => {}).finally(() => setBusy(false));
        }}
        className="shrink-0 disabled:cursor-wait disabled:opacity-50"
      />
    </div>
  );
}
