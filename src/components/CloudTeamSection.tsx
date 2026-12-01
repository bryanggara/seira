import { useCallback, useEffect, useRef, useState } from "react";
import type { CloudAccountState } from "../../electron/cloud-account.mjs";
import type { CloudTeam } from "../../electron/cloud-home.mjs";
import { openExternalLink } from "@/lib/app-links";
import { canManageTeam, cloudTeamBridge, failureText, roleText, teamPlanRuns, withAnswer } from "@/lib/cloud-team";
import { t } from "@/lib/i18n";
import { teamsAction } from "@/lib/teams-whats-new";
import type { CloudTeamBridge, CloudTeamFailure, CloudTeamPeople } from "../../shared/cloud-team";
import { Card } from "./SettingsPrimitives";
import { TeamInviteDialog } from "./TeamInviteDialog";

type Loaded = { kind: "loading" } | { kind: "failed" } | { kind: "ready"; people: CloudTeamPeople };
const FEW = 8;

function ManagedTeam({ team, bridge, self }: { team: CloudTeam; bridge: CloudTeamBridge; self: string | undefined }) {
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const [inviting, setInviting] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const load = useCallback(async () => {
    try {
      const answer = await bridge.get(team.id);
      if (!live.current) return;
      if (answer.outcome === "ok") setLoaded({ kind: "ready", people: answer });
      else setLoaded({ kind: "failed" });
    } catch {
      if (live.current) setLoaded({ kind: "failed" });
    }
  }, [bridge, team.id]);
  useEffect(() => { void load(); }, [load]);

  const change = async (run: () => ReturnType<CloudTeamBridge["revoke"]>, update: (people: CloudTeamPeople) => CloudTeamPeople) => {
    if (busy || loaded.kind !== "ready") return;
    setBusy(true); setError(null); setAsking(null);
    try {
      const answer = await run();
      if (!live.current) return;
      if (answer.outcome === "ok") setLoaded((current) => (current.kind === "ready" ? { kind: "ready", people: withAnswer(update(current.people), answer) } : current));
      else { setError(failureText(answer as CloudTeamFailure)); void load(); }
    } catch {
      if (live.current) { setError(t("cloudTeam.error.unreachable")); void load(); }
    } finally {
      if (live.current) setBusy(false);
    }
  };

  const people = loaded.kind === "ready" ? loaded.people : null;
  const runs = people ? teamPlanRuns(people.planStatus) : true;
  return (
    <Card title={team.name} subtitle={t("cloudTeam.roleLine", { role: roleText(team.role) })}>
      <div data-team-card={team.id} className="flex flex-col items-start gap-3">
        {loaded.kind === "loading" && <p role="status" className="text-[13px] text-ink-secondary">{t("cloudTeam.loading")}</p>}
        {loaded.kind === "failed" && (
          <div className="flex flex-col items-start gap-2">
            <p role="alert" className="text-[13px] text-danger">{t("cloudTeam.loadFailed")}</p>
            <button type="button" className="ui-button" onClick={() => { setLoaded({ kind: "loading" }); void load(); }}>{t("common.tryAgain")}</button>
          </div>
        )}
        {people && (
          <>
            <p data-team-seat-count className="text-[13px] text-ink-secondary">{t("cloudTeam.seats", { used: people.seats.used, included: people.seats.included, max: people.seats.max })}</p>
            <details open={people.members.length <= FEW} className="w-full" data-team-members>
              <summary className="cursor-pointer text-[13px] font-medium text-ink">{t(people.members.length === 1 ? "cloudTeam.membersOne" : "cloudTeam.membersMany", { count: people.members.length })}</summary>
              <ul className="mt-1 flex flex-col">
                {people.members.map((member) => (
                  <li key={member.accountId} data-team-member={member.email} className="flex min-h-9 items-center justify-between gap-2 py-1 text-[13px]">
                    <span className="min-w-0"><span dir="auto" className="block truncate text-ink">{member.email}</span><span className="block text-[12px] text-ink-secondary">{roleText(member.role)}</span></span>
                    {member.role !== "owner" && member.accountId !== self && (asking === member.accountId ? (
                      <span className="flex shrink-0 items-center gap-2">
                        <span className="text-[12px] text-ink-secondary">{t("cloudTeam.removeAsk", { email: member.email })}</span>
                        <button type="button" disabled={busy} data-danger="" data-team-remove-confirm="" className="ui-button" onClick={() => void change(() => bridge.remove(team.id, member.accountId), (current) => ({ ...current, members: current.members.filter((entry) => entry.accountId !== member.accountId) }))}>{t("people.remove")}</button>
                        <button type="button" className="ui-button" onClick={() => setAsking(null)}>{t("cloudTeam.keep")}</button>
                      </span>
                    ) : (
                      <button type="button" disabled={busy} data-team-remove="" aria-label={t("cloudTeam.removeLabel", { email: member.email })} className="settings-quiet cursor-pointer" onClick={() => setAsking(member.accountId)}>{t("people.remove")}</button>
                    ))}
                  </li>
                ))}
              </ul>
            </details>
            {people.invites.length > 0 && (
              <details open={people.invites.length <= FEW} className="w-full" data-team-pending>
                <summary className="cursor-pointer text-[13px] font-medium text-ink">{t(people.invites.length === 1 ? "cloudTeam.pendingOne" : "cloudTeam.pendingMany", { count: people.invites.length })}</summary>
                <ul className="mt-1 flex flex-col">
                  {people.invites.map((invite) => (
                    <li key={invite.id} data-team-invite-row={invite.email} className="flex min-h-9 items-center justify-between gap-2 py-1 text-[13px]">
                      <span className="min-w-0"><span dir="auto" className="block truncate text-ink">{invite.email}</span><span className="block text-[12px] text-ink-secondary">{roleText(invite.role)}</span></span>
                      <button type="button" disabled={busy} data-team-cancel="" aria-label={t("cloudTeam.cancelLabel", { email: invite.email })} className="settings-quiet cursor-pointer"
                        onClick={() => void change(() => bridge.revoke(team.id, invite.id), (current) => ({ ...current, invites: current.invites.filter((entry) => entry.id !== invite.id) }))}>{t("cloudTeam.cancel")}</button>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {!runs && <p role="note" data-team-stopped className="text-[12px] text-ink-secondary">{t("cloudTeam.planStopped")}</p>}
            <button type="button" className="ui-button ui-button-primary" data-team-invite-open="" disabled={!runs} onClick={() => setInviting(true)}>{t("cloudTeam.invite", { team: team.name })}</button>
          </>
        )}
        {error && <p role="alert" data-team-error className="text-[12px] text-danger">{error}</p>}
      </div>
      {inviting && people && <TeamInviteDialog team={team} people={people} bridge={bridge} onClose={() => setInviting(false)} onChanged={() => void load()} />}
    </Card>
  );
}

function MemberTeam({ team }: { team: CloudTeam }) {
  return (
    <Card title={team.name}>
      <p data-team-card={team.id} data-team-member-line className="text-[13px] text-ink-secondary">{t("cloudTeam.memberLine", { team: team.name, role: roleText(team.role) })}</p>
    </Card>
  );
}

function StartTeam({ account }: { account: CloudAccountState }) {
  const action = teamsAction({ team: null, viewer: null, account, canAddCloud: false });
  if (action.kind !== "start") return null;
  return (
    <Card title={t("cloudTeam.startTitle")}>
      <div data-team-start className="flex flex-col items-start gap-3">
        <p className="text-[13px] text-ink-secondary">{t("cloudTeam.startBody")}</p>
        <button type="button" className="ui-button" onClick={() => void openExternalLink(action.url)}>{t("cloudTeam.start")}</button>
      </div>
    </Card>
  );
}

/** The teams of the signed-in Seira Cloud account: people, invites and seats for an Owner or Admin, the role alone for a user,
 * and a way to start a team for an account with none. */
export function CloudTeamSection({ account }: { account: CloudAccountState }) {
  const bridge = cloudTeamBridge();
  if (account.status !== "connected") return null;
  const teams = account.teams ?? [];
  if (teams.length === 0) return <StartTeam account={account} />;
  return (
    <>
      {teams.map((team) => (canManageTeam(team.role) && bridge
        ? <ManagedTeam key={team.id} team={team} bridge={bridge} self={account.account?.id} />
        : <MemberTeam key={team.id} team={team} />))}
    </>
  );
}
