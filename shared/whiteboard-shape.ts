import type { WhiteboardShapeKind } from "./whiteboard.ts";

export function num(n: number): string {
  return String(Math.round(n * 100) / 100);
}

export interface ShapeGeometry {
  tag: "rect" | "ellipse" | "polygon" | "path";
  attrs: Array<[name: string, value: string]>;
}

/** The outline of a shape as the attributes of one SVG element. The server render and the desktop draw the same one. */
export function shapeGeometry(kind: WhiteboardShapeKind, box: { x: number; y: number; w: number; h: number }): ShapeGeometry {
  const { x, y, w, h } = box;
  const rect = (rx?: number): ShapeGeometry => ({
    tag: "rect",
    attrs: [["x", num(x)], ["y", num(y)], ["width", num(w)], ["height", num(h)], ...(rx === undefined ? [] : [["rx", num(rx)] as [string, string]])],
  });
  switch (kind) {
    case "rect": return rect();
    case "rounded": return rect(Math.min(16, w / 4, h / 4));
    case "pill": return rect(Math.min(w, h) / 2);
    case "ellipse":
      return { tag: "ellipse", attrs: [["cx", num(x + w / 2)], ["cy", num(y + h / 2)], ["rx", num(w / 2)], ["ry", num(h / 2)]] };
    case "diamond":
      return { tag: "polygon", attrs: [["points", `${num(x + w / 2)},${num(y)} ${num(x + w)},${num(y + h / 2)} ${num(x + w / 2)},${num(y + h)} ${num(x)},${num(y + h / 2)}`]] };
    case "hexagon":
      return { tag: "polygon", attrs: [["points", `${num(x + w * 0.25)},${num(y)} ${num(x + w * 0.75)},${num(y)} ${num(x + w)},${num(y + h / 2)} ${num(x + w * 0.75)},${num(y + h)} ${num(x + w * 0.25)},${num(y + h)} ${num(x)},${num(y + h / 2)}`]] };
    case "database": {
      const ry = Math.min(14, h / 6);
      return { tag: "path", attrs: [["d", `M${num(x)},${num(y + ry)} A${num(w / 2)},${num(ry)} 0 0 1 ${num(x + w)},${num(y + ry)} V${num(y + h - ry)} A${num(w / 2)},${num(ry)} 0 0 1 ${num(x)},${num(y + h - ry)} Z M${num(x)},${num(y + ry)} A${num(w / 2)},${num(ry)} 0 0 0 ${num(x + w)},${num(y + ry)}`]] };
    }
    case "cloud": {
      const p = (u: number, v: number) => `${num(x + u * w)},${num(y + v * h)}`;
      return { tag: "path", attrs: [["d", `M${p(0.25, 0.85)} C${p(0.05, 0.85)} ${p(0, 0.55)} ${p(0.2, 0.5)} C${p(0.12, 0.2)} ${p(0.45, 0.08)} ${p(0.55, 0.3)} C${p(0.65, 0.05)} ${p(0.97, 0.15)} ${p(0.88, 0.45)} C${p(1.05, 0.55)} ${p(0.98, 0.85)} ${p(0.78, 0.85)} Z`]] };
    }
  }
}

export function shapeMarkup(geometry: ShapeGeometry): string {
  return `<${geometry.tag} ${geometry.attrs.map(([name, value]) => `${name}="${value}"`).join(" ")}`;
}
