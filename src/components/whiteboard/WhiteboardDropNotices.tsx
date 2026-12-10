import { X } from "lucide-react";

import { t } from "@/lib/i18n";
import type { DropNotice } from "./use-whiteboard-drop";

/** The notes at the places where a drop or a paste added nothing, and the file picker that the Image tool opens. */
export function WhiteboardDropNotices({ notices, dismiss, inputRef, onPicked }: {
  notices: readonly DropNotice[];
  dismiss: (id: number) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onPicked: (files: FileList | null) => void;
}) {
  return (
    <>
      <input ref={inputRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden data-wb-picker tabIndex={-1}
        onChange={(event) => { onPicked(event.target.files); event.target.value = ""; }} />
      {notices.map((notice) => (
        <div key={notice.id} role="alert" data-wb-drop-notice className="absolute z-[2] flex max-w-[260px] items-start gap-2 rounded-xl border border-hairline/60 bg-panel py-1.5 pe-1.5 ps-3 text-[13px] leading-[18px] text-ink"
          style={{ left: notice.x, top: notice.y, transform: "translate(-50%, -50%)" }}>
          <span>{t(`whiteboard.drop.${notice.problem}`)}</span>
          <button type="button" aria-label={t("whiteboard.dismiss")} onClick={() => dismiss(notice.id)} className="ui-icon-button"><X size={16} aria-hidden /></button>
        </div>
      ))}
    </>
  );
}
