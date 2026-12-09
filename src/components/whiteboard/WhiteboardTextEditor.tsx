import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";

import { textHeight, WHITEBOARD_LINE_HEIGHT, WHITEBOARD_PADDING, WHITEBOARD_TEXT_PX } from "../../../shared/whiteboard-geometry";
import type { WhiteboardBrand, WhiteboardElement, WhiteboardTextSize } from "../../../shared/whiteboard";
import { t } from "@/lib/i18n";
import { fillCss, textOfElement } from "./whiteboard-model";

export interface TextEdit {
  value: string;
  /** The height the text needs, when it is taller than the element. */
  height?: number;
}

interface Layout {
  style: CSSProperties;
  size: WhiteboardTextSize;
  centered: boolean;
  single: boolean;
}

function layoutOf(el: WhiteboardElement, value: string): Layout {
  switch (el.type) {
    case "sticky":
      return { size: "m", centered: false, single: false, style: { left: el.x, top: el.y, width: el.w, height: el.h, padding: WHITEBOARD_PADDING } };
    case "shape": {
      const size = el.size ?? "m";
      const inner = Math.max(el.w - 2 * WHITEBOARD_PADDING, 1);
      const top = Math.max(WHITEBOARD_PADDING, (el.h - textHeight(value === "" ? " " : value, size, inner)) / 2);
      return { size, centered: true, single: false, style: { left: el.x, top: el.y, width: el.w, height: el.h, padding: `${top}px ${WHITEBOARD_PADDING}px ${WHITEBOARD_PADDING}px` } };
    }
    case "frame":
      return { size: "s", centered: false, single: true, style: { left: el.x, top: el.y - 26, width: el.w, height: 24, padding: 0 } };
    case "text": {
      const size = el.size ?? "m";
      return { size, centered: el.align === "center", single: false, style: { left: el.x, top: el.y, width: el.w, minHeight: WHITEBOARD_TEXT_PX[size] * WHITEBOARD_LINE_HEIGHT, padding: 0, textAlign: el.align ?? "left" } };
    }
    default:
      return { size: "m", centered: false, single: false, style: { left: 0, top: 0, width: 0, height: 0 } };
  }
}

/** The one text field over the element being edited. The hint shows muted until the person types. */
export function WhiteboardTextEditor({ el, brand, onDone, onType }: {
  el: WhiteboardElement;
  brand?: WhiteboardBrand;
  onDone: (edit: TextEdit | null) => void;
  onType: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const finished = useRef(false);
  const [value, setValue] = useState(() => textOfElement(el));
  const layout = layoutOf(el, value);

  useLayoutEffect(() => {
    const node = field.current;
    if (!node) return;
    node.focus();
    node.setSelectionRange(node.value.length, node.value.length);
  }, []);

  const grow = (node: HTMLTextAreaElement) => {
    if (el.type === "text") {
      node.style.height = "auto";
      node.style.height = `${node.scrollHeight}px`;
    }
  };
  useLayoutEffect(() => { if (field.current) grow(field.current); });

  const finish = (keep: boolean) => {
    if (finished.current) return;
    finished.current = true;
    const node = field.current;
    if (!keep || !node) return onDone(null);
    const needed = Math.ceil(node.scrollHeight);
    const box = el.type === "sticky" || el.type === "shape" ? el.h : null;
    onDone({ value: node.value, ...(box !== null && needed > box ? { height: needed } : {}) });
  };

  const hint = "hint" in el ? el.hint : undefined;
  const fill = el.type === "sticky" ? fillCss(el.color, brand) : el.type === "shape" ? fillCss(el.fill, brand) : null;
  const hintColor = fill === null ? "var(--wb-muted)" : `color-mix(in srgb, var(--wb-ink-ink) 75%, ${fill})`;
  return (
    <textarea
      ref={field}
      data-wb-editor
      aria-label={t("whiteboard.editor")}
      dir="auto"
      rows={1}
      value={value}
      placeholder={hint}
      spellCheck
      onChange={(event) => { setValue(layout.single ? event.target.value.replace(/\n/g, " ") : event.target.value); onType(); }}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") { event.preventDefault(); finish(true); }
        else if (event.key === "Enter" && (event.ctrlKey || event.metaKey || layout.single)) { event.preventDefault(); finish(true); }
      }}
      onBlur={() => finish(true)}
      className="absolute resize-none overflow-hidden border-0 bg-transparent outline-none placeholder:text-[color:var(--wb-hint)]"
      style={{
        ...layout.style, boxSizing: "border-box", fontSize: WHITEBOARD_TEXT_PX[layout.size], lineHeight: WHITEBOARD_LINE_HEIGHT,
        color: "var(--wb-ink-ink)", ...(layout.centered ? { textAlign: "center" as const } : {}),
        boxShadow: "0 0 0 calc(2px * var(--wb-inv, 1)) var(--color-accent)", borderRadius: 4, fontFamily: "inherit", ["--wb-hint" as string]: hintColor,
      }}
    />
  );
}
