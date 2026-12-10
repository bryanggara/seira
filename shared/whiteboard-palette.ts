import { WHITEBOARD_FILLS, WHITEBOARD_INKS } from "./whiteboard.ts";
import type { WhiteboardBrand, WhiteboardFill, WhiteboardFillColor, WhiteboardInk, WhiteboardInkColor } from "./whiteboard.ts";

export { WHITEBOARD_FILLS, WHITEBOARD_INKS };

export type WhiteboardTheme = "light" | "dark";

export interface WhiteboardThemePalette {
  fills: Record<WhiteboardFill, string>;
  inks: Record<WhiteboardInk, string>;
  muted: string;
  background: string;
}

export const WHITEBOARD_PALETTE: Record<WhiteboardTheme, WhiteboardThemePalette> = {
  light: {
    fills: { yellow: "#fff1a8", peach: "#ffd9b8", pink: "#ffd1dc", green: "#cdefc4", blue: "#cfe3ff", purple: "#e3d4fa", white: "#ffffff" },
    inks: { ink: "#1b1b1d", red: "#c62828", blue: "#1565c0", green: "#2e7d32", purple: "#6a1b9a" },
    muted: "#6b6b70",
    background: "#fafaf8",
  },
  dark: {
    fills: { yellow: "#5e4f14", peach: "#613c1f", pink: "#632b3e", green: "#2f4f2b", blue: "#284467", purple: "#483664", white: "#2a2a2e" },
    inks: { ink: "#f2f2f2", red: "#ff8a80", blue: "#82b1ff", green: "#81c784", purple: "#ce93d8" },
    muted: "#a0a0a8",
    background: "#1b1b1d",
  },
};

const HEX = /^#[0-9a-fA-F]{6}$/;

function brandValue(color: string, brand: WhiteboardBrand | undefined): string | null {
  if (!color.startsWith("brand:")) return null;
  const value = brand?.colors[color.slice(6) as keyof WhiteboardBrand["colors"]];
  return value !== undefined && HEX.test(value) ? value.toLowerCase() : "";
}

export function fillColor(c: WhiteboardFillColor | undefined, theme: WhiteboardTheme, brand?: WhiteboardBrand): string {
  const fills = WHITEBOARD_PALETTE[theme].fills;
  const key = c ?? "white";
  const fromBrand = brandValue(key, brand);
  if (fromBrand !== null) return fromBrand || fills.white;
  return fills[key as WhiteboardFill] ?? fills.white;
}

export function inkColor(c: WhiteboardInkColor | undefined, theme: WhiteboardTheme, brand?: WhiteboardBrand): string {
  const inks = WHITEBOARD_PALETTE[theme].inks;
  const key = c ?? "ink";
  const fromBrand = brandValue(key, brand);
  if (fromBrand !== null) return fromBrand || inks.ink;
  return inks[key as WhiteboardInk] ?? inks.ink;
}

export function mutedColor(theme: WhiteboardTheme): string {
  return WHITEBOARD_PALETTE[theme].muted;
}

export function backgroundColor(theme: WhiteboardTheme): string {
  return WHITEBOARD_PALETTE[theme].background;
}

function channel(hex: string, offset: number): number {
  const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

export function luminance(hex: string): number {
  return 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
}

/** The WCAG contrast ratio of two `#rrggbb` colours. */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
