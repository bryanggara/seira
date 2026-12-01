import { useEffect, useState } from "react";

import { BOT_PROFILE_LIMITS } from "../../shared/bot-profile";
import { cn } from "@/lib/cn";
import { intlLocale, t } from "@/lib/i18n";
import { utf8Bytes } from "@/lib/soul";
import type { Bot } from "@/state/store";
import { inputCls } from "./bot-settings/field";

export function MemberInstructionsField({ bot, onPatch }: { bot: Bot; onPatch: (patch: { memberInstructions: string }) => void }) {
  const limit = BOT_PROFILE_LIMITS.memberInstructions;
  const [draft, setDraft] = useState(bot.memberInstructions ?? "");
  useEffect(() => {
    setDraft(bot.memberInstructions ?? "");
  }, [bot.id, bot.memberInstructions]);

  const bytes = utf8Bytes(draft);
  const over = bytes > limit;
  const change = (value: string) => {
    setDraft(value);
    if (utf8Bytes(value) <= limit) onPatch({ memberInstructions: value });
  };
  const id = `bot-member-instructions-${bot.id}`;

  return (
    <div className="block" data-panel-row="member-instructions">
      <label htmlFor={id} className="mb-1.5 block text-[12px] text-ink-secondary">
        {t("botSettings.memberInstructions.label")}
      </label>
      <textarea
        id={id}
        aria-describedby={`${id}-help`}
        aria-invalid={over || undefined}
        className={cn(inputCls, "min-h-[100px] resize-y rounded-xl text-[14px] leading-relaxed", over && "ring-2 ring-red-500/60")}
        value={draft}
        onChange={(e) => change(e.target.value)}
      />
      <div id={`${id}-help`} className="mt-1.5 flex items-start justify-between gap-3 text-[11px] text-ink-secondary">
        <span>{t("botSettings.memberInstructions.help", { name: bot.name })}</span>
        {over && (
          <span className="shrink-0 font-medium tabular-nums text-red-500">
            {t("botIdentity.soul.bytesOver", { bytes: bytes.toLocaleString(intlLocale()), limit: limit.toLocaleString(intlLocale()) })}
          </span>
        )}
      </div>
    </div>
  );
}
