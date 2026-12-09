import { PanelRight, Undo2 } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { WhiteboardCardData } from "../../../shared/whiteboard";
import { t } from "@/lib/i18n";
import { SKIN_MODE, readSkin, subscribeSkin } from "@/lib/skins";
import { openWhiteboard } from "@/lib/whiteboard-open";
import { undoWhiteboardWrite } from "@/state/whiteboard-boards";
import type { Message } from "@/state/store";

type Outcome = NonNullable<WhiteboardCardData["undone"]>;

export function countsLine(card: Pick<WhiteboardCardData, "added" | "changed" | "removed">): string {
  const parts = [
    card.added > 0 ? t("whiteboard.card.added", { count: card.added }) : "",
    card.changed > 0 ? t("whiteboard.card.changed", { count: card.changed }) : "",
    card.removed > 0 ? t("whiteboard.card.removed", { count: card.removed }) : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : t("whiteboard.card.none");
}

export function undoLine(outcome: Outcome): string {
  return outcome.skipped > 0
    ? t("whiteboard.card.undoneSome", { restored: outcome.restored, skipped: outcome.skipped })
    : t("whiteboard.card.undone", { restored: outcome.restored });
}

/** True once the element has been in view; it never goes back, so the thumbnail loads one time. */
export function useSeenInView<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (seen || !node) return;
    if (typeof IntersectionObserver === "undefined") {
      setSeen(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setSeen(true);
        observer.disconnect();
      }
    }, { rootMargin: "200px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [seen]);
  return [ref, seen];
}

/** A bot's change to a whiteboard, as a line in the chat: what changed, a picture of the board, Open and Undo. */
export function WhiteboardCard({ threadId, message, viewOnly }: { threadId?: string; message: Message; viewOnly?: boolean }) {
  const card = message.whiteboardCard;
  const [ref, seen] = useSeenInView<HTMLDivElement>();
  const mode = useSyncExternalStore(subscribeSkin, () => SKIN_MODE[readSkin()], () => "dark" as const);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [broken, setBroken] = useState(false);
  if (!card) return null;
  const undone = outcome ?? card.undone ?? null;
  const canUndo = !viewOnly && undone === null && card.added + card.changed + card.removed > 0;

  const undo = () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    undoWhiteboardWrite(card.writeId).then(setOutcome, () => setFailed(true)).finally(() => setBusy(false));
  };
  const picture = `/api/whiteboards/${encodeURIComponent(card.boardId)}/thumbnail?theme=${mode}&seq=${card.seq}`;

  return (
    <div ref={ref} data-whiteboard-card={card.boardId} className="flex justify-start">
      <div className="flex w-full max-w-[420px] flex-col overflow-hidden rounded-xl border border-hairline/60 bg-panel">
        <div className="aspect-[16/9] w-full bg-raised">
          {seen && !broken && (
            <img src={picture} alt="" draggable={false} loading="lazy" onError={() => setBroken(true)} className="h-full w-full object-contain" />
          )}
        </div>
        <div className="flex flex-col gap-2 p-3">
          <div className="min-w-0">
            <div className="truncate text-[14px] font-semibold text-ink"><bdi dir="auto">{card.title}</bdi></div>
            <div className="text-[13px] leading-[18px] text-ink-secondary">{countsLine(card)}</div>
          </div>
          {undone !== null && <div role="status" className="text-[13px] leading-[18px] text-ink-secondary">{undoLine(undone)}</div>}
          {failed && <div role="alert" className="text-[13px] leading-[18px] text-danger">{t("whiteboard.card.undoFailed")}</div>}
          <div className="flex items-center gap-2">
            {threadId && (
              <button type="button" className="ui-button ui-button-sm" onClick={() => openWhiteboard(threadId, { boardId: card.boardId, page: card.page })}>
                <PanelRight size={16} aria-hidden />{t("whiteboard.card.open")}
              </button>
            )}
            {canUndo && (
              <button type="button" className="ui-button ui-button-sm" disabled={busy} onClick={undo}>
                <Undo2 size={16} aria-hidden />{t("whiteboard.card.undo")}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
