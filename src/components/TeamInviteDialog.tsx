import { useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2 } from "lucide-react";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { planPrice } from "@/lib/cloud-plan";
import { activeLocale, t } from "@/lib/i18n";
import { extraSeats, extraSeatsMonthly, failureText, refusedReason, seatsLeft } from "@/lib/cloud-team";
import { inviteChips } from "@/lib/invite-emails";
import type { CloudTeamBridge, CloudTeamInvite, CloudTeamInviteRole, CloudTeamPeople, CloudTeamRefused } from "../../shared/cloud-team";
import { Segmented } from "./bot-panel/rows";
import { EmailChips } from "./EmailChips";
import { SettingsLook } from "./SettingsPrimitives";

interface Result { invited: CloudTeamInvite[]; refused: CloudTeamRefused[] }

const money = (amount: number) => planPrice({ amount, currency: "IDR" });
const day = (value: number) => new Intl.DateTimeFormat(activeLocale(), { dateStyle: "medium" }).format(new Date(value));

/** Invite several people to a Seira Cloud team in one send. */
export function TeamInviteDialog({ team, people, bridge, onClose, onChanged }: {
  team: { id: string; name: string };
  people: CloudTeamPeople;
  bridge: CloudTeamBridge;
  onClose: () => void;
  onChanged: () => void;
}) {
  const titleId = useId(), emailsId = useId(), hintId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [raw, setRaw] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [role, setRole] = useState<CloudTeamInviteRole>("member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const close = () => { if (result) onChanged(); onClose(); };
  useModalDialog(dialogRef, close);

  const members = useMemo(() => new Set(people.members.map((member) => member.email.toLowerCase())), [people.members]);
  const chips = useMemo(() => inviteChips(raw, { listed: [...people.members.map((member) => member.email), ...people.invites.map((invite) => invite.email)] })
    .map((chip) => (chip.value.startsWith("@") ? { ...chip, state: "invalid" as const } : chip)), [raw, people]);
  const fresh = chips.filter((chip) => chip.state === "new").map((chip) => chip.value.toLowerCase());
  const invalid = chips.filter((chip) => chip.state === "invalid").length;
  const left = seatsLeft(people.seats);
  const extra = extraSeats(people.seats, fresh.length);
  const reason = invalid > 0 ? t(invalid === 1 ? "invite.emails.fixInvalidOne" : "invite.emails.fixInvalidMany", { count: invalid })
    : fresh.length === 0 ? t(chips.length ? "cloudTeam.dialog.allListed" : "invite.emails.needOne")
    : fresh.length > left ? t(left === 0 ? "cloudTeam.dialog.fullNone" : left === 1 ? "cloudTeam.dialog.fullOne" : "cloudTeam.dialog.fullMany", { left })
    : null;

  const submit = async () => {
    if (busy || reason) return;
    setBusy(true); setError(null);
    try {
      const answer = await bridge.invite(team.id, fresh, role);
      if (answer.outcome === "ok") setResult({ invited: answer.invites, refused: answer.refused });
      else setError(failureText(answer));
    } catch {
      setError(t("cloudTeam.error.unreachable"));
    } finally {
      setBusy(false);
    }
  };

  const invited = result?.invited.length ?? 0;
  const title = !result ? t("cloudTeam.dialog.title", { team: team.name })
    : invited === 0 ? t("cloudTeam.result.titleNone") : invited === 1 ? t("cloudTeam.result.titleOne") : t("cloudTeam.result.titleMany", { count: invited });
  const sendLabel = fresh.length === 0 ? t("invite.send") : fresh.length === 1 ? t("invite.sendOne") : t("invite.sendMany", { count: fresh.length });
  const monthly = extraSeatsMonthly(people.price, extra);
  const plural = extra > 1 ? "Many" : "One";
  const cost = extra === 0 ? null
    : monthly === null ? t(`cloudTeam.dialog.costUnknown${plural}`, { count: extra })
    : t(`cloudTeam.dialog.cost${plural}`, { count: extra, monthly: money(monthly), date: day(people.nextSeat.periodEnd) });

  return createPortal(
    <SettingsLook.Provider value={false}>
      <div className="ui-scrim fixed inset-0 z-[60] flex items-center justify-center p-4">
        <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} data-team-invite-dialog
          className="ui-modal flex max-h-full w-full max-w-[480px] flex-col text-ink shadow-2xl outline-none animate-pop-in motion-reduce:animate-none">
          <header className="px-5 pb-2 pt-4"><h2 id={titleId} className="min-w-0 truncate text-[17px] font-semibold">{title}</h2></header>
          {result ? (
            <>
              <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">
                {invited > 0 && (
                  <section data-team-invited>
                    <p className="mb-2 text-[12px] leading-relaxed text-ink-secondary">{t("cloudTeam.result.hint", { team: team.name })}</p>
                    <ul className="flex flex-col gap-1">{result.invited.map((invite) => <li key={invite.id} dir="auto" className="truncate text-[13px]">{invite.email}</li>)}</ul>
                  </section>
                )}
                {result.refused.length > 0 && (
                  <section data-team-refused className="mt-3">
                    <h3 className="mb-1 text-[13px] font-medium text-ink">{t(result.refused.length === 1 ? "cloudTeam.result.refusedOne" : "cloudTeam.result.refusedMany", { count: result.refused.length })}</h3>
                    <ul className="flex flex-col gap-1.5">
                      {result.refused.map((item) => (
                        <li key={item.email} data-team-refused-email={item.email} className="flex flex-col text-[13px]">
                          <span dir="auto" className="truncate">{item.email}</span>
                          <span className="text-[12px] text-ink-secondary">{refusedReason(item.error)}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>
              <footer className="flex justify-end px-5 pb-4"><button type="button" className="ui-button ui-button-primary" onClick={close}>{t("common.done")}</button></footer>
            </>
          ) : (
            <>
              <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-4">
                <p dir="auto" className="text-[13px] leading-relaxed text-ink-secondary">{t("cloudTeam.dialog.lede", { team: team.name })}</p>
                <div className="flex flex-col gap-1">
                  <span id={emailsId} className="text-[13px] text-ink">{t("invite.emails.label")}</span>
                  <EmailChips chips={chips} draft={draft} onDraft={setDraft} onChange={setRaw} disabled={busy} labelId={emailsId} describedBy={hintId}
                    listedText={(value) => t(members.has(value.toLowerCase()) ? "cloudTeam.dialog.member" : "invite.emails.listed")} />
                  <p id={hintId} className="text-[12px] leading-relaxed text-ink-secondary">{t("cloudTeam.dialog.hint")}</p>
                </div>
                <div className="flex flex-col gap-1">
                  <Segmented attr="data-team-invite-role" label={t("people.colRole")} value={role} onChange={setRole}
                    options={[{ value: "member", label: t("people.roleMember") }, { value: "admin", label: t("people.roleAdmin") }]} />
                  <p className="text-[12px] leading-relaxed text-ink-secondary">{t("cloudTeam.dialog.roleHint")}</p>
                </div>
                {cost && <p role="note" data-team-invite-cost className="text-[13px] leading-relaxed text-ink-secondary">{cost}</p>}
                {error && <p role="alert" dir="auto" data-team-invite-error className="text-[12px] text-danger">{error}</p>}
              </div>
              <footer className="flex flex-wrap items-center justify-end gap-2 px-5 pb-4">
                {reason && <p role="status" data-team-invite-reason className="me-auto min-w-0 flex-1 basis-48 text-[12px] leading-relaxed text-ink-secondary">{reason}</p>}
                <button type="button" className="ui-button" onClick={close}>{t("common.cancel")}</button>
                <button type="button" onClick={() => void submit()} disabled={busy || reason !== null} data-team-invite-send className="ui-button ui-button-primary">
                  {busy && <Loader2 size={13} aria-hidden="true" className="animate-spin motion-reduce:animate-none" />}{sendLabel}
                </button>
              </footer>
            </>
          )}
        </div>
      </div>
    </SettingsLook.Provider>,
    document.body,
  );
}
