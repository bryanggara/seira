import type { CSSProperties, ReactNode } from "react";

import type { WhiteboardPoint } from "../../../shared/whiteboard-geometry";
import type { WhiteboardBox, WhiteboardClaim, WhiteboardElement } from "../../../shared/whiteboard";
import { t } from "@/lib/i18n";
import { strokePath } from "./WhiteboardElement";
import { unionBox } from "./whiteboard-model";
import type { ElementMap, CreateTool } from "./whiteboard-model";

export type Live =
  | { kind: "move"; ids: string[]; dx: number; dy: number }
  | { kind: "resize"; id: string; box: WhiteboardBox }
  | { kind: "marquee"; box: WhiteboardBox }
  | { kind: "draft"; tool: CreateTool; box: WhiteboardBox }
  | { kind: "arrow"; from: WhiteboardPoint; to: WhiteboardPoint }
  | { kind: "pen"; points: number[] }
  | { kind: "erase"; ids: string[] };

export const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
export type Handle = (typeof HANDLES)[number];

const AT: Record<Handle, [number, number]> = { nw: [0, 0], n: [50, 0], ne: [100, 0], e: [100, 50], se: [100, 100], s: [50, 100], sw: [0, 100], w: [0, 50] };
const CURSOR: Record<Handle, string> = { nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize", n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize" };
const SIDES_ONLY: readonly Handle[] = ["e", "w"];

/** The handles an element can be resized by. */
export function handlesFor(el: WhiteboardElement): readonly Handle[] {
  if (el.type === "arrow" || el.type === "stroke") return [];
  return el.type === "text" || el.type === "table" ? SIDES_ONLY : HANDLES;
}

const inv = (px: number) => `calc(${px}px * var(--wb-inv, 1))`;
const place = (box: WhiteboardBox): CSSProperties => ({ left: box.x, top: box.y, width: box.w, height: box.h });
const FRAME_COLOR = "var(--color-accent)";

function BotMark({ children, label, at }: { children: ReactNode; label: string; at: "top-left" | "top-right" }) {
  return (
    <div role="img" aria-label={label} title={label} className="absolute" style={{ [at === "top-left" ? "left" : "right"]: 0, top: 0, transformOrigin: at === "top-left" ? "left bottom" : "right bottom", transform: `translateY(-100%) scale(var(--wb-inv, 1))` }}>
      <div className="rounded-full border border-hairline bg-app p-px">{children}</div>
    </div>
  );
}

export function WhiteboardOverlay({
  elements, bounds, selected, resizable, live, claims, marks, page, connectFrom, avatar, botName,
}: {
  elements: ElementMap;
  bounds: (el: WhiteboardElement) => WhiteboardBox;
  selected: readonly string[];
  resizable: boolean;
  live: Live | null;
  claims: readonly WhiteboardClaim[];
  marks: Readonly<Record<string, string>>;
  page: string;
  connectFrom: string | null;
  avatar: (botId: string, size: number) => ReactNode;
  botName: (botId: string) => string;
}) {
  const chosen = selected.flatMap((id) => elements.get(id) ?? []);
  const only = chosen.length === 1 ? chosen[0]! : null;
  const handles = resizable && only ? handlesFor(only) : [];
  const handleBox = only && live?.kind === "resize" && live.id === only.id ? live.box : only ? bounds(only) : null;
  return (
    <div data-wb-overlay aria-hidden="false" className="pointer-events-none absolute left-0 top-0" style={{ width: 0, height: 0 }}>
      {claims.filter((claim) => claim.page === page).map((claim) => {
        const box = claim.area ?? unionBox((claim.ids ?? []).flatMap((id) => (elements.get(id) ? [bounds(elements.get(id)!)] : [])));
        if (!box) return null;
        const name = botName(claim.botId);
        return (
          <div key={claim.botId} data-wb-claim={claim.botId} role="img" aria-label={t("whiteboard.claim", { bot: name })} className="absolute rounded-md"
            style={{ ...place({ x: box.x - 6, y: box.y - 6, w: box.w + 12, h: box.h + 12 }), border: `${inv(2)} dashed ${FRAME_COLOR}` }}>
            <BotMark at="top-left" label={t("whiteboard.claim", { bot: name })}>{avatar(claim.botId, 20)}</BotMark>
          </div>
        );
      })}
      {Object.entries(marks).map(([id, botId]) => {
        const el = elements.get(id);
        if (!el) return null;
        const box = bounds(el);
        const name = botName(botId);
        return (
          <div key={id} data-wb-mark={id} className="absolute animate-fade-in motion-reduce:animate-none" style={place(box)}>
            <BotMark at="top-right" label={t("whiteboard.marked", { bot: name })}>{avatar(botId, 16)}</BotMark>
          </div>
        );
      })}
      {chosen.map((el) => {
        const box = live?.kind === "resize" && live.id === el.id ? live.box : bounds(el);
        return <div key={el.id} data-wb-selected={el.id} className="absolute" style={{ ...place(box), outline: `${inv(1.5)} solid ${FRAME_COLOR}`, outlineOffset: inv(2) }} />;
      })}
      {connectFrom && elements.get(connectFrom) && (
        <div data-wb-connect-from={connectFrom} className="absolute" style={{ ...place(bounds(elements.get(connectFrom)!)), outline: `${inv(1.5)} dashed ${FRAME_COLOR}`, outlineOffset: inv(5) }} />
      )}
      {handleBox && handles.map((handle) => (
        <div key={handle} data-wb-handle={handle} className="pointer-events-auto absolute rounded-sm border border-hairline bg-app"
          style={{ left: handleBox.x + (handleBox.w * AT[handle][0]) / 100, top: handleBox.y + (handleBox.h * AT[handle][1]) / 100, width: inv(10), height: inv(10), transform: "translate(-50%, -50%)", cursor: CURSOR[handle] }} />
      ))}
      {live?.kind === "marquee" && <div data-wb-marquee className="absolute" style={{ ...place(live.box), border: `${inv(1)} solid ${FRAME_COLOR}`, background: "color-mix(in srgb, var(--color-accent) 10%, transparent)" }} />}
      {live?.kind === "draft" && <div data-wb-draft className="absolute rounded-md" style={{ ...place(live.box), border: `${inv(1.5)} dashed ${FRAME_COLOR}` }} />}
      {live?.kind === "erase" && live.ids.map((id) => {
        const el = elements.get(id);
        return el ? <div key={id} data-wb-erase={id} className="absolute rounded" style={{ ...place(bounds(el)), background: "color-mix(in srgb, var(--color-danger) 18%, transparent)" }} /> : null;
      })}
      {live?.kind === "arrow" && (
        <svg width={1} height={1} className="absolute left-0 top-0 overflow-visible" aria-hidden="true">
          <line data-wb-arrow-draft x1={live.from.x} y1={live.from.y} x2={live.to.x} y2={live.to.y} stroke={FRAME_COLOR} strokeWidth={2} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
        </svg>
      )}
      {live?.kind === "pen" && (
        <svg width={1} height={1} className="absolute left-0 top-0 overflow-visible" aria-hidden="true">
          <path data-wb-pen-draft d={strokePath(live.points, 4)} fill="var(--wb-ink-ink)" />
        </svg>
      )}
    </div>
  );
}
