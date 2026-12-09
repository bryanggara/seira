import { StickyNote } from "lucide-react";

import { t } from "@/lib/i18n";
import { SeiraCharacter } from "../seira-character";

export function WhiteboardEmpty({ readOnly, onAdd }: { readOnly: boolean; onAdd: () => void }) {
  return (
    <div data-wb-empty className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
      <SeiraCharacter state="sleep" size={72} />
      <p className="text-[15px] leading-snug text-ink">{t("whiteboard.empty")}</p>
      {!readOnly && (
        <button type="button" onClick={onAdd} className="ui-button ui-button-primary pointer-events-auto">
          <StickyNote size={16} aria-hidden />{t("whiteboard.empty.action")}
        </button>
      )}
    </div>
  );
}
