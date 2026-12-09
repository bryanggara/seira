import { useMemo } from "react";

import { elementBounds } from "../../../shared/whiteboard-geometry";
import { readingOrder } from "../../../shared/whiteboard-outline";
import type { WhiteboardElement, WhiteboardEnd } from "../../../shared/whiteboard";
import { t } from "@/lib/i18n";
import { textField, textOfElement } from "./whiteboard-model";
import type { ElementMap } from "./whiteboard-model";

function kindOf(el: WhiteboardElement): string {
  return el.type === "shape" ? t("whiteboard.kind.shape") : t(`whiteboard.kind.${el.type}`);
}

function endName(end: WhiteboardEnd, elements: ElementMap): string {
  if (!("id" in end)) return t("whiteboard.outline.point");
  const el = elements.get(end.id);
  if (!el) return t("whiteboard.outline.point");
  const text = textOfElement(el).trim();
  return text === "" ? kindOf(el) : text;
}

/** The text an element shows, and whether it is the bot's guess. */
export function outlineText(el: WhiteboardElement, elements: ElementMap): { text: string; hint: boolean } {
  switch (el.type) {
    case "arrow": {
      const route = t("whiteboard.outline.arrow", { from: endName(el.from, elements), to: endName(el.to, elements) });
      return { text: el.label ? `${route}: ${el.label}` : route, hint: false };
    }
    case "image": return { text: el.alt, hint: false };
    case "table": return { text: (el.rows[0] ?? []).join(" | "), hint: false };
    case "stroke": return { text: "", hint: false };
    default: {
      const text = textField(el) === null ? "" : textOfElement(el);
      if (text === "" && "hint" in el && el.hint) return { text: el.hint, hint: true };
      return { text, hint: false };
    }
  }
}

export function WhiteboardOutline({ elements, selected, onPick }: { elements: ElementMap; selected: readonly string[]; onPick: (id: string) => void }) {
  const items = useMemo(
    () => readingOrder([...elements.values()].map((el) => ({ el, box: elementBounds(el, elements as Map<string, WhiteboardElement>) }))).map((item) => item.el),
    [elements],
  );
  return (
    <div data-wb-outline className="min-h-0 flex-1 overflow-y-auto bg-app px-4 py-3">
      {items.length === 0 ? (
        <p className="text-[13px] leading-[18px] text-ink-secondary">{t("whiteboard.empty")}</p>
      ) : (
        <ol aria-label={t("whiteboard.outline.label")} className="mx-auto flex max-w-2xl flex-col gap-0.5">
          {items.map((el) => {
            const { text, hint } = outlineText(el, elements);
            return (
              <li key={el.id} data-wb-outline-item={el.id}>
                <button type="button" onClick={() => onPick(el.id)} aria-current={selected.includes(el.id) ? "true" : undefined}
                  className="flex w-full items-baseline gap-2 rounded-md px-2 py-1.5 text-start text-[13px] leading-[18px] hover:bg-ink/[0.06] focus-visible:outline-2 focus-visible:outline-accent aria-[current=true]:bg-raised">
                  <span className="shrink-0 text-ink-secondary">{kindOf(el)}</span>
                  {text !== "" && <span dir="auto" className={hint ? "min-w-0 text-ink-tertiary" : "min-w-0 text-ink"}>{text}</span>}
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
