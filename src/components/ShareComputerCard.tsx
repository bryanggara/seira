import { useState } from "react";
import { Check, Copy, X } from "lucide-react";
import { useCopyFeedback } from "@/lib/copy-text";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { shareAccountProblem, type ShareAccountProblem, type ShareComputerControls, type ShareProblem } from "@/lib/share-computer";
import { SETTINGS_INPUT, SettingRow, SettingsFormFoot, SettingsGroup, SettingsRows } from "./SettingsPrimitives";

const PROBLEM_KEY: Record<ShareProblem, LocaleKey> = {
  unavailable: "settings.share.problem.unavailable",
  busy: "settings.share.problem.busy",
  limit: "settings.share.problem.limit",
  phone: "settings.share.problem.phone",
  connector: "settings.share.problem.connector",
};

const ACCOUNT_KEY: Record<ShareAccountProblem, LocaleKey> = {
  email: "settings.share.account.email",
  codeFormat: "settings.share.account.codeFormat",
  codeWrong: "settings.share.account.codeWrong",
  unavailable: "settings.share.problem.unavailable",
};

function AddressRow({ address }: { address: string }) {
  const { state, copy } = useCopyFeedback(address);
  return (
    <SettingRow title={t("settings.share.address")} subtitle={t("settings.share.addressHint")}>
      <div className="flex min-w-0 items-center gap-2">
        <code data-share-address="" className="min-w-0 select-all break-all text-[12px] text-ink">{address}</code>
        <button type="button" className="ui-button ui-button-sm shrink-0" onClick={copy}>
          {state === "copied" ? <Check size={14} strokeWidth={1.75} /> : state === "failed" ? <X size={14} strokeWidth={1.75} /> : <Copy size={14} strokeWidth={1.75} />}
          {t(state === "copied" ? "people.copied" : state === "failed" ? "common.copyFailed" : "people.copy")}
        </button>
      </div>
    </SettingRow>
  );
}

function AccountSteps({ controls }: { controls: ShareComputerControls }) {
  const [email, setEmail] = useState(controls.share?.accountEmail ?? "");
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [problem, setProblem] = useState<ShareAccountProblem | null>(null);
  const attempt = async (work: () => Promise<void>) => {
    setProblem(null);
    try {
      await work();
    } catch (error) {
      setProblem(shareAccountProblem(error));
    }
  };
  const sendCode = () => attempt(async () => { await controls.requestCode(email.trim()); setSent(true); });
  const verify = () => attempt(async () => {
    await controls.verifyCode(email.trim(), code);
    await controls.start();
  });
  return (
    <div data-share-account="" className="flex flex-col gap-3 px-4 py-3">
      <p className="text-[13px] leading-[18px] text-ink-secondary">{t("settings.share.account.intro")}</p>
      <label className="flex flex-col gap-1.5">
        <span className="text-[13px] font-medium leading-[18px] text-ink">{t("settings.share.account.emailLabel")}</span>
        <input type="email" autoComplete="email" value={email} disabled={controls.busy || sent} className={SETTINGS_INPUT}
          onChange={(event) => setEmail(event.target.value)} />
      </label>
      {sent && <label className="flex flex-col gap-1.5">
        <span className="text-[13px] font-medium leading-[18px] text-ink">{t("settings.share.account.codeLabel")}</span>
        <input inputMode="numeric" autoComplete="one-time-code" value={code} disabled={controls.busy} className={SETTINGS_INPUT}
          onChange={(event) => setCode(event.target.value)} />
      </label>}
      <SettingsFormFoot status={problem ? <span role="alert">{t(ACCOUNT_KEY[problem])}</span> : undefined}>
        {sent
          ? <button type="button" data-share-verify="" className="ui-button ui-button-primary ui-button-pill" disabled={controls.busy || code.trim() === ""} onClick={verify}>{t("settings.share.account.verify")}</button>
          : <button type="button" data-share-send="" className="ui-button ui-button-primary ui-button-pill" disabled={controls.busy || email.trim() === ""} onClick={sendCode}>{t("settings.share.account.send")}</button>}
      </SettingsFormFoot>
    </div>
  );
}

export function ShareComputerCard({ controls }: { controls: ShareComputerControls }) {
  const { share, busy } = controls;
  if (!share) return null;
  const on = share.state === "on";
  const subtitle = share.state === "starting" ? t("settings.share.starting") : t("settings.share.about");
  return (
    <SettingsGroup label={t("settings.share.title")} block="share" description={t("settings.share.safety")} footnote={t("settings.share.sleepNote")}>
      <SettingsRows>
        <SettingRow title={t("settings.share.title")} subtitle={subtitle}>
          {share.state === "off" || share.state === "error"
            ? <button type="button" data-share-on="" className="ui-button ui-button-primary ui-button-pill" disabled={busy} onClick={() => void controls.start()}>{t("settings.share.turnOn")}</button>
            : share.state === "needs-account"
              ? null
              : <button type="button" data-share-off="" className="ui-button ui-button-pill" disabled={busy} onClick={() => void controls.stop()}>{t("settings.share.turnOff")}</button>}
        </SettingRow>
        {share.state === "error" && share.problem && <div role="alert" data-share-problem="" className="px-4 py-3 text-[13px] leading-[18px] text-danger">{t(PROBLEM_KEY[share.problem])}</div>}
        {share.state === "needs-account" && <AccountSteps controls={controls} />}
        {on && share.address && <AddressRow address={share.address} />}
      </SettingsRows>
    </SettingsGroup>
  );
}
