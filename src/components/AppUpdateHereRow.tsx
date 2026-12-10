import { useEffect, useId, useState } from "react";
import { appUpdateHereView } from "@/lib/app-update-here";
import { t } from "@/lib/i18n";
import type { AppUpdateAnswer, AppUpdateWay } from "@/types/ogb";
import { SettingRow } from "./SettingsPrimitives";

/** The app's own update check on a server's page, where the app has no updater of its own. Main shows its own dialog before any install. */
export function AppUpdateHereRow({ title }: { title: string }) {
  const [way, setWay] = useState<AppUpdateWay | null>(null);
  const [answer, setAnswer] = useState<AppUpdateAnswer | null>(null);
  const [asking, setAsking] = useState(false);
  const statusId = useId();
  useEffect(() => {
    let alive = true;
    void Promise.resolve(window.ogb?.appUpdate?.way?.()).then((next) => { if (alive && next) setWay(next); }, () => {});
    return () => { alive = false; };
  }, []);
  const view = appUpdateHereView({ way, answer, asking });
  const press = () => {
    setAsking(true);
    let pending: Promise<AppUpdateAnswer>;
    try {
      pending = window.ogb!.appUpdate!.request();
    } catch {
      pending = Promise.resolve("failed");
    }
    void pending.catch((): AppUpdateAnswer => "failed").then((next) => { setAnswer(next); setAsking(false); });
  };
  return (
    <SettingRow title={title} subtitle={<span id={statusId} role="status" data-app-update-status="">{view.subtitle}</span>}>
      {view.action ? <button type="button" className="ui-button" data-app-update-here="" aria-describedby={statusId} disabled={view.busy} onClick={press}>{t("settings.updates.check")}</button> : null}
    </SettingRow>
  );
}
