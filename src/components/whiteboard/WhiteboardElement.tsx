import { createElement, memo, useMemo, type CSSProperties } from "react";
import { getStroke } from "perfect-freehand";

import { WHITEBOARD_LINE_HEIGHT, WHITEBOARD_PADDING, WHITEBOARD_TEXT_PX } from "../../../shared/whiteboard-geometry";
import type { WhiteboardPoint } from "../../../shared/whiteboard-geometry";
import { boxLoop, MARKER_FONT_FAMILY, markerLine, markerPath, shapeLoop } from "../../../shared/whiteboard-marker";
import { shapeGeometry } from "../../../shared/whiteboard-shape";
import type { WhiteboardArrow, WhiteboardBrand, WhiteboardElement, WhiteboardShapeKind, WhiteboardTextSize } from "../../../shared/whiteboard";
import { t } from "@/lib/i18n";
import { attachmentUrl, fillCss, inkCss, svgDataUrl } from "./whiteboard-model";
import { WhiteboardTable } from "./WhiteboardTable";

const MUTED = "var(--wb-muted)";
const INK = "var(--wb-ink-ink)";
const EDGE = "color-mix(in srgb, var(--wb-ink-ink) 15%, transparent)";
const HEAD = 10;
/** A hint on a coloured fill: ink faded toward the fill, kept at 4.5:1 or more on every palette fill. */
const hintOn = (fill: string) => `color-mix(in srgb, ${INK} 75%, ${fill})`;

const handOf = (el: { style?: string }): CSSProperties => (el.style === "marker" ? { fontFamily: MARKER_FONT_FAMILY } : {});

const textStyle = (size: WhiteboardTextSize | undefined, color: string) => ({
  fontSize: WHITEBOARD_TEXT_PX[size ?? "m"],
  lineHeight: WHITEBOARD_LINE_HEIGHT,
  color,
  whiteSpace: "pre-wrap" as const,
  overflowWrap: "anywhere" as const,
});

export function strokePath(points: readonly number[], width: number): string {
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i + 1 < points.length; i += 2) pairs.push([points[i]!, points[i + 1]!]);
  if (pairs.length === 0) return "";
  const outline = getStroke(pairs, { size: width, thinning: 0.4, smoothing: 0.5, streamline: 0.4 });
  if (outline.length === 0) return "";
  let d = `M${outline[0]![0]!.toFixed(1)},${outline[0]![1]!.toFixed(1)}`;
  for (let i = 1; i < outline.length; i += 1) d += ` L${outline[i]![0]!.toFixed(1)},${outline[i]![1]!.toFixed(1)}`;
  return `${d} Z`;
}

function MarkerOutline({ id, color, box, kind, line }: { id: string; color: string; box?: { w: number; h: number }; kind?: WhiteboardShapeKind; line?: readonly WhiteboardPoint[] }) {
  const d = useMemo(() => {
    if (line) return markerLine(line, id);
    const area = { x: 0, y: 0, w: box!.w, h: box!.h };
    return markerPath(kind ? shapeLoop(kind, area) : boxLoop(area), id, true);
  }, [id, box?.w, box?.h, kind, line]);
  return (
    <svg width={1} height={1} className="pointer-events-none absolute left-0 top-0 overflow-visible" aria-hidden="true" data-wb-marker>
      <path d={d} fill={color} />
    </svg>
  );
}

function arrowHead(tip: WhiteboardPoint, from: WhiteboardPoint): string {
  const dx = tip.x - from.x;
  const dy = tip.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const bx = tip.x - ux * HEAD;
  const by = tip.y - uy * HEAD;
  const nx = -uy * HEAD * 0.5;
  const ny = ux * HEAD * 0.5;
  return `${tip.x},${tip.y} ${bx + nx},${by + ny} ${bx - nx},${by - ny}`;
}

function midpoint(line: readonly WhiteboardPoint[]): WhiteboardPoint {
  let total = 0;
  for (let i = 1; i < line.length; i += 1) total += Math.hypot(line[i]!.x - line[i - 1]!.x, line[i]!.y - line[i - 1]!.y);
  let walk = total / 2;
  for (let i = 1; i < line.length; i += 1) {
    const seg = Math.hypot(line[i]!.x - line[i - 1]!.x, line[i]!.y - line[i - 1]!.y);
    if (walk <= seg && seg > 0) {
      const f = walk / seg;
      return { x: line[i - 1]!.x + (line[i]!.x - line[i - 1]!.x) * f, y: line[i - 1]!.y + (line[i]!.y - line[i - 1]!.y) * f };
    }
    walk -= seg;
  }
  return line[0]!;
}

function Arrow({ el, line, brand }: { el: WhiteboardArrow; line: readonly WhiteboardPoint[]; brand?: WhiteboardBrand }) {
  if (line.length < 2) return null;
  const color = inkCss(el.color, brand);
  const heads = el.head ?? "end";
  const points = line.map((p) => `${p.x},${p.y}`).join(" ");
  const mid = el.label ? midpoint(line) : null;
  return (
    <>
      <svg width={1} height={1} className="absolute left-0 top-0 overflow-visible" style={{ pointerEvents: "none" }} aria-hidden="true">
        <polyline points={points} fill="none" stroke="transparent" strokeWidth={14} style={{ pointerEvents: "stroke" }} />
        {el.style === "marker"
          ? <MarkerOutline id={el.id} color={color} line={line} />
          : <polyline points={points} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" {...(el.dash ? { strokeDasharray: "8 6" } : {})} />}
        {heads !== "none" && <polygon points={arrowHead(line.at(-1)!, line.at(-2)!)} fill={color} />}
        {heads === "both" && <polygon points={arrowHead(line[0]!, line[1]!)} fill={color} />}
      </svg>
      {mid && (
        <div className="absolute rounded px-1.5 text-center" style={{ left: mid.x, top: mid.y, transform: "translate(-50%, -50%)", maxWidth: 228, background: "var(--wb-bg)", ...textStyle("s", INK), ...handOf(el) }}>
          {el.label}
        </div>
      )}
    </>
  );
}

export interface WhiteboardElementProps {
  el: WhiteboardElement;
  line?: readonly WhiteboardPoint[];
  lineKey?: string;
  brand?: WhiteboardBrand;
  editing?: boolean;
}

function Body({ el, line, brand, editing }: WhiteboardElementProps) {
  switch (el.type) {
    case "sticky": {
      const hinted = el.text === "" && el.hint !== undefined;
      return (
        <>
        <div data-wb-box className="h-full w-full overflow-hidden rounded" data-hint={hinted ? "true" : undefined}
          style={{ background: fillCss(el.color, brand), border: el.style === "marker" ? "none" : `1px solid ${EDGE}`, padding: WHITEBOARD_PADDING, ...textStyle("m", hinted ? hintOn(fillCss(el.color, brand)) : INK), ...handOf(el) }}>
          {editing ? null : hinted ? el.hint : el.text}
        </div>
        {el.style === "marker" && <MarkerOutline id={el.id} color={INK} box={el} />}
        </>
      );
    }
    case "shape": {
      const geometry = shapeGeometry(el.kind, { x: 0, y: 0, w: el.w, h: el.h });
      const label = el.text ?? "";
      const hinted = label === "" && el.hint !== undefined;
      const shown = editing ? "" : label !== "" ? label : el.hint ?? "";
      return (
        <>
          <svg width={el.w} height={el.h} className="absolute left-0 top-0 overflow-visible" aria-hidden="true">
            {createElement(geometry.tag, {
              ...Object.fromEntries(geometry.attrs), fill: fillCss(el.fill, brand), ...(el.style === "marker" ? { stroke: "none" } : { stroke: inkCss(el.stroke, brand), strokeWidth: 2, strokeLinejoin: "round" }),
            })}
          </svg>
          {el.style === "marker" && <MarkerOutline id={el.id} color={inkCss(el.stroke, brand)} box={el} kind={el.kind} />}
          <div data-hint={hinted ? "true" : undefined} className="absolute inset-0 flex items-center justify-center overflow-hidden text-center"
            style={{ padding: WHITEBOARD_PADDING, ...textStyle(el.size, hinted ? hintOn(fillCss(el.fill, brand)) : INK), ...handOf(el) }}>
            {shown}
          </div>
        </>
      );
    }
    case "text": {
      const hinted = el.text === "" && el.hint !== undefined;
      return (
        <div data-hint={hinted ? "true" : undefined}
          style={{ ...textStyle(el.size, hinted ? MUTED : inkCss(el.color, brand)), textAlign: el.align ?? "left", fontWeight: el.weight === "bold" ? 600 : 400, minHeight: WHITEBOARD_TEXT_PX[el.size ?? "m"] * WHITEBOARD_LINE_HEIGHT, ...handOf(el) }}>
          {editing ? null : hinted ? el.hint : el.text}
        </div>
      );
    }
    case "frame":
      return (
        <>
          {el.style === "marker"
            ? <MarkerOutline id={el.id} color={MUTED} box={el} />
            : <div className="absolute inset-0 rounded-md" style={{ border: `1.5px solid ${MUTED}`, pointerEvents: "none" }} />}
          <div data-wb-frame-title className="absolute left-0 truncate" style={{ top: -26, maxWidth: el.w, fontSize: 14, lineHeight: "20px", fontWeight: 600, color: MUTED, ...handOf(el) }}>
            {editing ? null : el.title}
          </div>
        </>
      );
    case "stroke":
      return (
        <svg width={1} height={1} className="absolute left-0 top-0 overflow-visible" aria-hidden="true">
          <path d={strokePath(el.points, el.width)} fill={inkCss(el.color, brand)} style={{ pointerEvents: "visiblePainted" }} />
        </svg>
      );
    case "image": {
      const src = el.svg !== undefined ? svgDataUrl(el.svg) : el.attachment !== undefined ? attachmentUrl(el.attachment) : null;
      if (src === null) {
        return <div className="flex h-full w-full items-center justify-center rounded text-center" style={{ background: "color-mix(in srgb, var(--wb-muted) 15%, transparent)", padding: WHITEBOARD_PADDING, ...textStyle("s", MUTED) }}>{el.alt}</div>;
      }
      return <img src={src} alt={el.alt} draggable={false} className="h-full w-full select-none object-contain" />;
    }
    case "table":
      return <WhiteboardTable el={el} {...(brand ? { brand } : {})} />;
    case "arrow":
      return <Arrow el={el} line={line ?? []} {...(brand ? { brand } : {})} />;
  }
}

function wrapperStyle(el: WhiteboardElement): CSSProperties {
  switch (el.type) {
    case "arrow":
      return { left: 0, top: 0, width: 0, height: 0, pointerEvents: "none" };
    case "stroke":
      return { left: el.x, top: el.y, width: 0, height: 0 };
    case "text": case "table":
      return { left: el.x, top: el.y, width: el.w };
    default:
      return { left: el.x, top: el.y, width: el.w, height: el.h };
  }
}

function WhiteboardElementNode(props: WhiteboardElementProps) {
  const { el } = props;
  return (
    <div data-wb-id={el.id} data-wb-type={el.type} role="group" aria-label={t(`whiteboard.kind.${el.type}`)} className="absolute" style={wrapperStyle(el)}>
      <Body {...props} />
    </div>
  );
}

export const WhiteboardElementView = memo(WhiteboardElementNode, (a, b) =>
  a.el === b.el && a.lineKey === b.lineKey && a.brand === b.brand && a.editing === b.editing);
