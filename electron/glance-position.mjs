// Where the Glance visor sits once the person drags it: a spot kept per device in desktop-prefs.json.
// A spot is measured from the edges of one display's work area, so the visor grows away from the edge it is near.

/** A visor dropped this close (px) to an edge of the work area sticks to it. */
export const GLANCE_SNAP_PX = 24;
const SIDES = Object.freeze(["left", "middle", "right"]), ENDS = Object.freeze(["top", "bottom"]);
const FAR = 100_000;
const distance = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= FAR;

/**
 * A saved spot, or null. `display`: the id of the display it is on. `side`: "left" and "right" keep `x` px from that edge,
 * "middle" keeps the visor's centre `x` px from the left edge. `end`: "top" or "bottom" keeps `y` px from that edge.
 */
export function validPosition(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { display, side, x, end, y } = raw;
  if (typeof display !== "number" || !Number.isFinite(display) || !SIDES.includes(side) || !ENDS.includes(end) || !distance(x) || !distance(y)) return null;
  return { display, side, x: Math.round(x), end, y: Math.round(y) };
}

/** The part of a display the visor may use: its work area, below a top panel the work area does not show (`topInset`). */
export function visorArea(display, topInset = 0) {
  const work = display.workArea, top = Math.max(work.y, display.bounds.y + topInset);
  return { x: work.x, y: top, width: work.width, height: Math.max(0, work.y + work.height - top) };
}

const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high));

/** The visor's bounds at a saved spot, always inside `area`; null when the spot does not exist in this area any more, or the visor does not fit in it. */
export function boundsAt(position, area, size) {
  const width = Math.round(size.width), height = Math.round(size.height);
  if (width > area.width || height > area.height || position.x > area.width || position.y > area.height) return null;
  const x = position.side === "left" ? area.x + position.x : position.side === "right" ? area.x + area.width - position.x - width : area.x + position.x - width / 2;
  const y = position.end === "top" ? area.y + position.y : area.y + area.height - position.y - height;
  return { x: Math.round(clamp(x, area.x, area.x + area.width - width)), y: Math.round(clamp(y, area.y, area.y + area.height - height)), width, height };
}

/**
 * The spot for a visor dropped at `bounds` on `display`. Near an edge it snaps there, `gap` px off it; else it keeps its centre
 * and the edge of the half it is in, so a visor at the bottom grows upwards.
 */
export function positionFromDrop(bounds, display, { topInset = 0, gap = 8, snap = GLANCE_SNAP_PX } = {}) {
  const area = visorArea(display, topInset);
  const width = Math.round(bounds.width), height = Math.round(bounds.height);
  const x = clamp(Math.round(bounds.x), area.x, area.x + area.width - width), y = clamp(Math.round(bounds.y), area.y, area.y + area.height - height);
  const left = x - area.x, right = area.x + area.width - x - width, top = y - area.y, bottom = area.y + area.height - y - height;
  const across = left <= snap ? { side: "left", x: gap } : right <= snap ? { side: "right", x: gap } : { side: "middle", x: Math.round(left + width / 2) };
  const down = top <= snap ? { end: "top", y: gap } : bottom <= snap ? { end: "bottom", y: gap } : top + height / 2 < area.height / 2 ? { end: "top", y: top } : { end: "bottom", y: bottom };
  return validPosition({ display: display.id, ...across, ...down });
}
