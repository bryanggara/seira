import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, ExternalLink, Loader2, X } from "lucide-react";
import { api, useStore } from "@/state/store";
import { t } from "@/lib/i18n";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { useCopyFeedback } from "@/lib/copy-text";
import { planPrice } from "@/lib/cloud-plan";
import { inviteAddsToBot } from "@/lib/invite-access";
import { pageIsThisComputer } from "@/lib/companion-bridge";
import { inviteChips, splitAddresses, type InviteChip } from "@/lib/invite-emails";
import { seatView } from "@/lib/invite-seats";
import { inviteEntries, loadDepartmentChoices, openFolderDepartments, saveDepartmentAccess, type DepartmentChoices } from "@/lib/department-access";
import type { PeoplePlanStatus } from "../../shared/people-plan";
import { GRANT_LEVELS, type AccessGrant, type GrantLevel } from "../../shared/department-access";
import { Segmented } from "./bot-panel/rows";
import { EmailChips } from "./EmailChips";
import { inviteLink } from "./InviteLink";
import { KeyField, planDate } from "./PeoplePlan";
import { Select } from "./Select";
import { SettingsLook } from "./SettingsPrimitives";
import type { SignInLists } from "./SignInAccessCard";

type Kind = "whole" | "departments" | "bots";
type Levels = Record<string, GrantLevel>;

export interface InviteDialogProps {
  open: boolean;
  onClose: () => void;
  onDone?: () => void;
  preset?: { departments?: string[]; bots?: string[] };
  edit?: { entry: string; grant: AccessGrant | null };
}

const BOTS_FILTER_FROM = 9;
const TEXT_BUTTON = "inline-flex min-h-8 items-center text-[12px] font-medium text-accent hover:underline";
const CARD = "flex min-w-0 flex-col gap-0.5 rounded-lg border p-3 text-[13px]";

interface Sent { entry: string; link: string }

function sendLabel(count: number): string {
  if (count === 0) return t("invite.send");
  return count === 1 ? t("invite.sendOne") : t("invite.sendMany", { count });
}

function SentRow({ sent }: { sent: Sent }) {
  const { state, copy } = useCopyFeedback(sent.link);
  return (
    <li data-invite-sent={sent.entry} className="rounded-lg border border-hairline/40 bg-inset p-3 text-[13px]">
      <div dir="auto" className="truncate font-medium text-ink">{sent.entry}</div>
      <div className="mt-1 flex items-center gap-2">
        <code className="min-w-0 flex-1 select-all break-all text-[12px] text-ink-secondary">{sent.link}</code>
        <button type="button" onClick={copy} className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[12px] text-ink-secondary hover:bg-control hover:text-ink">
          {state === "copied" ? <Check size={13} className="text-success" /> : state === "failed" ? <X size={13} className="text-danger" /> : <Copy size={13} />}
          {t(state === "copied" ? "people.copied" : state === "failed" ? "common.copyFailed" : "people.copy")}
        </button>
      </div>
    </li>
  );
}

function CopyAll({ sent }: { sent: Sent[] }) {
  const { state, copy } = useCopyFeedback(sent.map((item) => `${item.entry} — ${item.link}`).join("\n"));
  return (
    <button type="button" onClick={copy} className="ui-button me-auto">
      {state === "copied" ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
      {t(state === "copied" ? "people.copied" : "invite.copyAll")}
    </button>
  );
}

const levelsOf = <T,>(items: readonly T[], key: (item: T) => string, level: (item: T) => GrantLevel): Levels =>
  Object.fromEntries(items.map((item) => [key(item), level(item)]));

function startingKind(props: Pick<InviteDialogProps, "preset" | "edit">): Kind {
  const grant = props.edit?.grant;
  if (grant) return grant.departments.length ? "departments" : grant.bots.length ? "bots" : "whole";
  if (props.preset?.departments?.length) return "departments";
  if (props.preset?.bots?.length) return "bots";
  return "whole";
}

const listOf = (names: string[]): string => {
  try {
    return new Intl.ListFormat(undefined, { style: "long", type: "conjunction" }).format(names);
  } catch {
    return names.join(", ");
  }
};

function PickRow({ checked, onToggle, label, sub, level, onLevel, levelLabel, itemKey }: {
  checked: boolean;
  onToggle: () => void;
  label: string;
  sub?: string;
  level: GrantLevel;
  onLevel: (level: GrantLevel) => void;
  levelLabel: string;
  itemKey: string;
}) {
  return (
    <li data-invite-item={itemKey} className="flex min-h-9 items-center justify-between gap-2 py-1">
      <label className="flex min-w-0 flex-1 items-center gap-2 text-[13px] text-ink">
        <input type="checkbox" checked={checked} onChange={onToggle} className="shrink-0" />
        <span className="min-w-0">
          <span dir="auto" className="block truncate">{label}</span>
          {sub && <span dir="auto" className="block truncate text-[12px] text-ink-secondary">{sub}</span>}
        </span>
      </label>
      {checked && (
        <Select size="sm" value={level} aria-label={levelLabel} onChange={(event) => onLevel(event.target.value as GrantLevel)}>
          {GRANT_LEVELS.map((value) => <option key={value} value={value}>{t(value === "chat" ? "invite.level.chat" : "invite.level.view")}</option>)}
        </Select>
      )}
    </li>
  );
}

function Shell({ title, subtitle, titleId, dialogRef, children }: { title: string; subtitle?: string; titleId: string; dialogRef: RefObject<HTMLDivElement | null>; children: ReactNode }) {
  return (
    <div className="ui-scrim fixed inset-0 z-[60] flex items-center justify-center p-4">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} data-invite-dialog
        className="ui-modal flex max-h-full w-full max-w-[480px] flex-col text-ink shadow-2xl outline-none animate-pop-in motion-reduce:animate-none">
        <header className="px-5 pb-2 pt-4">
          <h2 id={titleId} className="min-w-0 truncate text-[17px] font-semibold">{title}</h2>
          {subtitle && <p dir="auto" className="mt-0.5 truncate text-[13px] text-ink-secondary">{subtitle}</p>}
        </header>
        {children}
      </div>
    </div>
  );
}

function InviteBody({ onClose, onDone, preset, edit }: Omit<InviteDialogProps, "open">) {
  const { state } = useStore();
  const titleId = useId();
  const groupId = useId();
  const emailsId = useId();
  const emailsHintId = useId();
  const seatGroupId = useId();
  const seatNoteId = useId();
  const freeLineId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const planChanged = useRef(false);
  const editing = edit !== undefined;
  const [lists, setLists] = useState<SignInLists | null>(null);
  const [plan, setPlan] = useState<PeoplePlanStatus | null>(null);
  const [base, setBase] = useState(typeof window !== "undefined" ? window.location.origin : "");
  const [choices, setChoices] = useState<DepartmentChoices | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [raw, setRaw] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [role, setRole] = useState<"member" | "admin">("member");
  const [accessOpen, setAccessOpen] = useState(Boolean(preset?.departments?.length || preset?.bots?.length));
  const [seatPick, setSeatPick] = useState<"free" | "premium" | null>(null);
  const [kind, setKind] = useState<Kind>(() => startingKind({ preset, edit }));
  const kindPicked = useRef(Boolean(preset?.departments?.length || preset?.bots?.length));
  const [departmentLevels, setDepartmentLevels] = useState<Levels>(() => edit?.grant?.departments.length
    ? levelsOf(edit.grant.departments, (item) => item.name, (item) => item.level)
    : Object.fromEntries((preset?.departments ?? []).map((name) => [name, "chat" as const])));
  const [botLevels, setBotLevels] = useState<Levels>(() => !edit?.grant?.departments.length && edit?.grant?.bots.length
    ? levelsOf(edit.grant.bots, (item) => item.id, (item) => item.level)
    : Object.fromEntries((preset?.bots ?? []).map((id) => [id, "chat" as const])));
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<Sent[] | null>(null);

  const close = () => {
    if (sent || planChanged.current) onDone?.();
    onClose();
  };
  useModalDialog(dialogRef, close);

  useEffect(() => {
    let live = true;
    void Promise.all([
      editing ? null : api("/api/config"),
      editing ? null : api("/api/settings/custom-domain").catch(() => null),
      editing ? null : api("/api/people/plan").catch(() => null),
      loadDepartmentChoices(),
      editing || !pageIsThisComputer() ? null : api("/api/share-computer").catch(() => null),
    ]).then(([config, domain, found, access, share]) => {
      if (!live) return;
      // Security invariant: on a shared computer an invite never gives every bot unless the person picks it.
      if (share?.enabled === true && !kindPicked.current) {
        setKind("bots");
        setAccessOpen(true);
      }
      if (config) setLists({ admins: Array.isArray(config.signIn?.admins) ? config.signIn.admins : [], members: Array.isArray(config.signIn?.members) ? config.signIn.members : [] });
      if (typeof domain?.publicUrl === "string" && domain.publicUrl) setBase(domain.publicUrl);
      if (typeof found?.applies === "boolean") setPlan(found as PeoplePlanStatus);
      setChoices(access);
      setLoaded(true);
    }).catch((cause: unknown) => {
      if (!live) return;
      setError(cause instanceof Error ? cause.message : String(cause));
      setLoaded(true);
    });
    return () => { live = false; };
  }, [editing]);

  const departments = useMemo(() => ["", ...(choices?.departments ?? [])], [choices]);
  const bots = useMemo(() => {
    const rank = (section: string | undefined) => {
      const at = departments.indexOf(section ?? "");
      return at < 0 ? departments.length : at;
    };
    return state.bots.filter((bot) => !bot.hidden && !bot.defaultBot?.person).sort((a, b) => rank(a.section) - rank(b.section));
  }, [state.bots, departments]);
  const general = t("settings.section.general");
  const departmentName = (name: string) => name || general;
  const admin = role === "admin";
  const effective: Kind = admin ? "whole" : kind;
  const mixed = Boolean(edit?.grant?.departments.length && edit.grant.bots.length);
  const chosenDepartments = departments.filter((name) => name in departmentLevels);
  const chosenBots = bots.filter((bot) => bot.id in botLevels);
  const chosenKindDepartments = effective === "departments" ? chosenDepartments : departments.filter((name) => chosenBots.some((bot) => (bot.section ?? "") === name));
  const openFolders = choices && effective !== "whole" ? openFolderDepartments(chosenKindDepartments, choices.limited) : [];
  const botsIn = (name: string) => bots.filter((bot) => (bot.section ?? "") === name).map((bot) => bot.name).join(", ");
  const shownBots = filter.trim() ? bots.filter((bot) => bot.name.toLowerCase().includes(filter.trim().toLowerCase())) : bots;

  const listed = useMemo(() => [...(lists?.admins ?? []), ...(lists?.members ?? []), ...(plan?.joined ?? []).map((person) => person.email)], [lists, plan]);
  const chips = useMemo(() => inviteChips(raw, { listed }), [raw, listed]);
  const liveChips = useMemo(() => inviteChips([...raw, ...splitAddresses(draft)], { listed }), [raw, draft, listed]);
  const newEntries = (list: InviteChip[]) => list.filter((chip) => chip.state === "new").map((chip) => chip.value);
  const entries = edit ? [edit.entry] : newEntries(liveChips);
  const addressCount = entries.filter((entry) => !entry.startsWith("@")).length;
  const seat = seatView(plan, addressCount);
  const seatChoice: "free" | "premium" = seat.kind !== "choose" ? "free"
    : seatPick === "premium" || (seatPick === "free" && seat.freeFits) ? seatPick
    : seat.freeFits && seat.freeLeft > 0 ? "free" : "premium";

  const grant = (): AccessGrant => effective === "departments"
    ? { departments: chosenDepartments.map((name) => ({ name, level: departmentLevels[name]! })), bots: [] }
    : { departments: [], bots: chosenBots.map((bot) => ({ id: bot.id, level: botLevels[bot.id]! })) };

  const summary = (() => {
    if (admin) return t("people.access.adminReason");
    if (effective === "whole") return t("invite.summary.whole");
    const items = effective === "departments"
      ? chosenDepartments.map((name) => ({ name: departmentName(name), level: departmentLevels[name]! }))
      : chosenBots.map((bot) => ({ name: bot.name, level: botLevels[bot.id]! }));
    if (!items.length) return t(effective === "departments" ? "invite.pickDepartments" : "invite.pickBots");
    const chat = items.filter((item) => item.level === "chat").map((item) => item.name);
    const view = items.filter((item) => item.level === "view").map((item) => item.name);
    const inDepartments = effective === "departments";
    return [
      chat.length ? t(inDepartments ? "invite.summary.chatDepartments" : "invite.summary.chat", { names: listOf(chat) }) : "",
      view.length ? t(inDepartments ? "invite.summary.viewDepartments" : "invite.summary.view", { names: listOf(view) }) : "",
    ].filter(Boolean).join(" ");
  })();
  const sharedWith = (entry: string) => effective === "bots" ? chosenBots.filter((bot) => inviteAddsToBot(bot, entry)).map((bot) => bot.name) : [];
  const domainShared = [...new Set(entries.filter((entry) => entry.startsWith("@")).flatMap(sharedWith))];
  const entryShared = [...new Set(entries.filter((entry) => !entry.startsWith("@")).flatMap(sharedWith))];

  const toggle = (setter: typeof setDepartmentLevels, key: string) => setter((current) => {
    const next = { ...current };
    if (key in next) delete next[key]; else next[key] = "chat";
    return next;
  });

  const reasonFor = (committed: InviteChip[], all: InviteChip[]): string | null => {
    const invalid = committed.filter((chip) => chip.state === "invalid").length;
    if (invalid) return invalid === 1 ? t("invite.emails.fixInvalidOne") : t("invite.emails.fixInvalidMany", { count: invalid });
    if (!newEntries(all).length) return t(all.length > 0 && all.every((chip) => chip.state === "listed") ? "invite.emails.allListed" : "invite.emails.needOne");
    if (seat.kind === "choose" && seatChoice === "premium") return t("invite.seat.needKey");
    if (seat.kind === "choose" && !seat.freeFits) return t("invite.seat.freeShort", { left: seat.freeLeft, extra: seat.extra });
    return null;
  };
  const reason = edit ? null : reasonFor(chips, liveChips);

  const submitEdit = async () => {
    const entry = edit!.entry;
    const wanted = effective !== "whole" ? grant() : null;
    if (wanted && wanted.departments.length + wanted.bots.length === 0) {
      setError(t(effective === "departments" ? "invite.pickDepartments" : "invite.pickBots"));
      return;
    }
    const shared = sharedWith(entry);
    if (wanted && shared.length > 0 && entry.startsWith("@")) {
      setError(t("invite.domainBot", { bots: listOf(shared) }));
      return;
    }
    setBusy(true);
    try {
      if (wanted) await saveDepartmentAccess(entry, wanted, shared.length > 0);
      else if (edit!.grant) await saveDepartmentAccess(entry, null);
      onDone?.();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : t("people.access.failed"));
    } finally {
      setBusy(false);
    }
  };

  const submitInvites = async () => {
    const all = inviteChips([...raw, ...splitAddresses(draft)], { listed });
    setRaw(all.map((chip) => chip.value));
    setDraft("");
    if (reasonFor(all, all)) return;
    const fresh = newEntries(all);
    const wanted = effective !== "whole" ? grant() : null;
    if (wanted && wanted.departments.length + wanted.bots.length === 0) {
      setError(t(effective === "departments" ? "invite.pickDepartments" : "invite.pickBots"));
      return;
    }
    const domainBots = [...new Set(fresh.filter((entry) => entry.startsWith("@")).flatMap(sharedWith))];
    if (wanted && domainBots.length > 0) {
      setError(t("invite.domainBot", { bots: listOf(domainBots) }));
      return;
    }
    setBusy(true);
    try {
      await inviteEntries(fresh, role, wanted, fresh.some((entry) => sharedWith(entry).length > 0));
      setSent(fresh.map((entry) => ({ entry, link: inviteLink(base, entry) })));
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : t("people.access.failed"));
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (busy || !loaded) return;
    setError(null);
    await (edit ? submitEdit() : submitInvites());
  };

  const presetDepartments = preset?.departments ?? [];
  const presetBots = preset?.bots ?? [];
  const presetName = presetDepartments.length === 1 && !presetBots.length
    ? departmentName(presetDepartments[0]!)
    : presetBots.length === 1 && !presetDepartments.length
      ? state.bots.find((bot) => bot.id === presetBots[0])?.name
      : undefined;
  const title = sent ? (sent.length === 1 ? t("invite.readyOne") : t("invite.readyMany", { count: sent.length })) : edit ? t("people.access.change") : presetName ? t("invite.titleManyTo", { name: presetName }) : t("invite.titleMany");
  const subtitle = edit && !sent ? (edit.entry.startsWith("@") ? t("people.everyoneAt", { domain: edit.entry.slice(1) }) : edit.entry) : undefined;
  const optionsOff = !loaded || choices === null;

  const radio = (value: Kind, label: string, hint?: string) => (
    <label key={value} className="flex min-h-9 items-center gap-2 py-1 text-[13px] text-ink">
      <input type="radio" name={groupId} value={value} checked={effective === value} disabled={admin || (value !== "whole" && optionsOff)} onChange={() => { kindPicked.current = true; setKind(value); }} className="shrink-0" />
      <span className="min-w-0">
        <span data-invite-kind className="block">{label}</span>
        {hint && <span className="block text-[12px] text-ink-secondary">{hint}</span>}
      </span>
    </label>
  );

  const scrolled = useRef(false);
  useEffect(() => {
    if (!loaded || scrolled.current || !(presetDepartments.length || presetBots.length)) return;
    scrolled.current = true;
    const row = [...(dialogRef.current?.querySelectorAll<HTMLElement>("[data-invite-item]") ?? [])].find((node) => node.querySelector<HTMLInputElement>("input")?.checked);
    if (typeof row?.scrollIntoView === "function") row.scrollIntoView({ block: "nearest" });
  }, [loaded, presetDepartments.length, presetBots.length]);

  const seatCard = (value: "free" | "premium", checked: boolean, disabled: boolean, lines: ReactNode, describedBy?: string) => (
    <label className={`${CARD} ${checked ? "border-accent-border bg-accent/5" : "border-hairline/40 bg-inset"} ${disabled ? "opacity-60" : "cursor-pointer"}`}>
      <span className="flex items-center gap-2 font-medium text-ink">
        <input type="radio" name={seatGroupId} value={value} checked={checked} disabled={disabled} aria-describedby={describedBy} onChange={() => setSeatPick(value)} className="shrink-0" />
        {t(value === "free" ? "invite.seat.free" : "invite.seat.premium")}
      </span>
      {lines}
    </label>
  );

  const freeLines = (left: number, limit: number) => (
    <>
      <span className="text-ink-secondary">{planPrice({ amount: 0, currency: "IDR" })}</span>
      <span id={freeLineId} className="text-ink-secondary">{t(left > 0 ? "invite.seat.freeLeft" : "invite.seat.freeNone", { left, limit })}</span>
    </>
  );

  const seatSection = seat.kind === "none" ? null : (
    <fieldset className="flex min-w-0 flex-col gap-2" disabled={busy}>
      <legend className="mb-1 text-[13px] font-medium text-ink">{t("invite.seat.legend")}</legend>
      {seat.kind === "included" ? (
        <div data-invite-seat="included" className={`${CARD} border-hairline/40 bg-inset`}>
          <span className="font-medium text-ink">{t(seat.plan === "premium" ? "people.plan.premium" : "people.plan.unlimited")}</span>
          {seat.endsOn && <span className="text-ink-secondary">{t("people.plan.ends", { date: planDate(seat.endsOn) })}</span>}
        </div>
      ) : (
        <>
          <div data-invite-seat="choose" className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2">
            {seatCard("free", seatChoice === "free", !seat.freeFits, freeLines(seat.freeLeft, seat.limit), !seat.freeFits ? `${freeLineId}${seat.freeLeft > 0 ? ` ${seatNoteId}` : ""}` : undefined)}
            {seatCard("premium", seatChoice === "premium", false, (
              <>
                {plan?.premiumPrice && <span className="text-ink-secondary">{t("invite.seat.perMonth", { price: planPrice(plan.premiumPrice) })}</span>}
                <span className="text-ink-secondary">{t("invite.seat.unlimited")}</span>
              </>
            ))}
          </div>
          {!seat.freeFits && seat.freeLeft > 0 && <p id={seatNoteId} className="text-[12px] leading-relaxed text-ink-secondary">{t("invite.seat.freeShort", { left: seat.freeLeft, extra: seat.extra })}</p>}
          {seatChoice === "premium" && plan && (
            <ol data-invite-premium className="flex list-decimal flex-col gap-2 ps-5 text-[13px] text-ink">
              <li>
                <a href={plan.upgradeUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-8 items-center gap-1 font-medium text-accent hover:underline">
                  {t("invite.seat.step1")} <ExternalLink size={12} aria-hidden="true" />
                  <span className="sr-only">{t("people.plan.newTab")}</span>
                </a>
              </li>
              <li>
                <div className="flex flex-col gap-1.5">
                  {t("invite.seat.step2")}
                  <KeyField id="invite-plan-key" onSaved={(next) => { planChanged.current = true; setPlan(next); }} />
                </div>
              </li>
            </ol>
          )}
        </>
      )}
    </fieldset>
  );

  const frame = (children: ReactNode) => edit
    ? <form className="flex min-h-0 flex-1 flex-col" onSubmit={(event) => { event.preventDefault(); void submit(); }}>{children}</form>
    : <div className="flex min-h-0 flex-1 flex-col">{children}</div>;

  return createPortal(
    <SettingsLook.Provider value={false}>
      <Shell title={title} subtitle={subtitle} titleId={titleId} dialogRef={dialogRef}>
        {sent ? (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">
              <p className="mb-3 text-[12px] leading-relaxed text-ink-secondary">{t(sent.length > 1 ? "invite.sendHintMany" : "invite.sendHint")}</p>
              <ul className="flex flex-col gap-2">{sent.map((item) => <SentRow key={item.entry} sent={item} />)}</ul>
              <p role="status" data-invite-summary className="mt-3 text-[13px] leading-relaxed text-ink-secondary">{summary}</p>
            </div>
            <footer className="flex flex-wrap items-center justify-end gap-2 px-5 pb-4">
              {sent.length > 1 && <CopyAll sent={sent} />}
              <button type="button" className="ui-button ui-button-primary" onClick={close}>{t("common.done")}</button>
            </footer>
          </>
        ) : frame(
          <>
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-4">
              {!edit && (
                <>
                  <p dir="auto" className="text-[13px] leading-relaxed text-ink-secondary">{t("invite.lede")}</p>
                  <div className="flex flex-col gap-1">
                    <span id={emailsId} className="text-[13px] text-ink">{t("invite.emails.label")}</span>
                    <EmailChips chips={chips} draft={draft} onDraft={setDraft} onChange={setRaw} disabled={busy} labelId={emailsId} describedBy={emailsHintId} />
                    <p id={emailsHintId} className="text-[12px] leading-relaxed text-ink-secondary">{t("invite.emails.hint")}</p>
                  </div>
                  <div className="flex flex-col gap-1">
                    <Segmented
                      attr="data-invite-role"
                      label={t("people.colRole")}
                      value={role}
                      onChange={setRole}
                      options={[{ value: "member", label: t("people.roleMember") }, { value: "admin", label: t("people.roleAdmin") }]}
                    />
                    <p className="text-[12px] leading-relaxed text-ink-secondary">{t("people.inviteHint")}</p>
                  </div>
                  {!accessOpen && (
                    <div className="flex flex-col gap-0.5">
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[13px] font-medium text-ink">{t("invite.access.legend")}</span>
                        {!admin && <button type="button" aria-expanded={false} onClick={() => setAccessOpen(true)} className={TEXT_BUTTON}>{t("invite.access.change")}</button>}
                      </div>
                      <p data-invite-access-line className="text-[13px] text-ink-secondary">{admin ? t("people.access.adminReason") : t("people.access.whole")}</p>
                    </div>
                  )}
                </>
              )}
              {(edit || accessOpen) && (
                <fieldset disabled={admin || busy} className="flex min-w-0 flex-col gap-1">
                  <legend className="mb-1 text-[13px] font-medium text-ink">{t("invite.access.legend")}</legend>
                  {radio("whole", t("people.access.whole"))}
                  {radio("departments", t("people.access.chosen"), t("invite.access.departmentsHint"))}
                  {effective === "departments" && (
                    <ul className="ms-6 flex flex-col">
                      {departments.map((name) => (
                        <PickRow key={name || "general"} itemKey={name || "general"} checked={name in departmentLevels} label={departmentName(name)} sub={botsIn(name) || undefined}
                          onToggle={() => toggle(setDepartmentLevels, name)} level={departmentLevels[name] ?? "chat"}
                          onLevel={(level) => setDepartmentLevels((current) => ({ ...current, [name]: level }))}
                          levelLabel={t("invite.level.label", { name: departmentName(name) })} />
                      ))}
                    </ul>
                  )}
                  {radio("bots", t("invite.access.bots"), t("invite.access.botsHint"))}
                  {effective === "bots" && (
                    <div className="ms-6 flex flex-col gap-1">
                      {bots.length >= BOTS_FILTER_FROM && (
                        <input dir="auto" value={filter} onChange={(event) => setFilter(event.target.value)} aria-label={t("invite.findBot")} placeholder={t("invite.findBot")}
                          className="w-full rounded-lg border border-hairline/40 bg-inset px-3 py-1.5 text-[13px] text-ink placeholder:text-ink-secondary focus:outline-none" />
                      )}
                      <ul className="flex flex-col">
                        {shownBots.map((bot) => (
                          <PickRow key={bot.id} itemKey={bot.id} checked={bot.id in botLevels} label={bot.name} sub={departmentName(bot.section ?? "")}
                            onToggle={() => toggle(setBotLevels, bot.id)} level={botLevels[bot.id] ?? "chat"}
                            onLevel={(level) => setBotLevels((current) => ({ ...current, [bot.id]: level }))}
                            levelLabel={t("invite.level.label", { name: bot.name })} />
                        ))}
                      </ul>
                    </div>
                  )}
                </fieldset>
              )}
              {(edit || accessOpen) && (
                <>
                  {loaded && choices === null && !admin && <p className="text-[12px] text-ink-secondary">{t("invite.access.unavailable")}</p>}
                  {effective === "departments" && chosenDepartments.includes("") && <p role="note" className="text-[12px] leading-relaxed text-warning">{t("people.access.generalWarning")}</p>}
                  {openFolders.length > 0 && <p role="note" className="text-[12px] leading-relaxed text-warning">{t("invite.folderWarning", { departments: listOf(openFolders.map(departmentName)) })}</p>}
                  {(domainShared.length > 0 || entryShared.length > 0) && <p role="note" className="text-[12px] leading-relaxed text-ink-secondary">{t(domainShared.length > 0 ? "invite.domainBot" : "invite.botNote", { bots: listOf(domainShared.length > 0 ? domainShared : entryShared) })}</p>}
                  {mixed && <p role="note" className="text-[12px] leading-relaxed text-ink-secondary">{t("invite.mixed")}</p>}
                  {choices?.access.unreadable && <p role="alert" className="text-[12px] text-danger">{t("people.access.unreadable")}</p>}
                  <p role="status" data-invite-summary className="text-[13px] leading-relaxed text-ink-secondary">{summary}</p>
                </>
              )}
              {!edit && seatSection}
              {error && <p role="alert" dir="auto" className="text-[12px] text-danger">{error}</p>}
            </div>
            <footer className="flex flex-wrap items-center justify-end gap-2 px-5 pb-4">
              {reason && <p role="status" data-invite-reason dir="auto" className="me-auto min-w-0 flex-1 basis-48 text-[12px] leading-relaxed text-ink-secondary">{reason}</p>}
              <button type="button" className="ui-button" onClick={close}>{t("common.cancel")}</button>
              <button type={edit ? "submit" : "button"} onClick={edit ? undefined : () => void submit()} disabled={busy || !loaded || reason !== null} className="ui-button ui-button-primary">
                {busy && <Loader2 size={13} aria-hidden="true" className="animate-spin motion-reduce:animate-none" />}{edit ? t("common.save") : sendLabel(entries.length)}
              </button>
            </footer>
          </>,
        )}
      </Shell>
    </SettingsLook.Provider>,
    document.body,
  );
}

/** Invite a person, or change a person's access: the whole team, chosen departments or chosen bots, each with a level. */
export function InviteDialog({ open, ...rest }: InviteDialogProps) {
  return open ? <InviteBody {...rest} /> : null;
}
