import { describe, expect, it } from "vitest";

import {
  backgroundColor, contrastRatio, fillColor, inkColor, mutedColor, WHITEBOARD_FILLS, WHITEBOARD_INKS, WHITEBOARD_PALETTE,
} from "./whiteboard-palette.ts";

const themes = ["light", "dark"] as const;

describe("palette values", () => {
  it("has a #rrggbb value for every colour in both themes", () => {
    for (const theme of themes) {
      const palette = WHITEBOARD_PALETTE[theme];
      for (const fill of WHITEBOARD_FILLS) expect(palette.fills[fill]).toMatch(/^#[0-9a-f]{6}$/);
      for (const ink of WHITEBOARD_INKS) expect(palette.inks[ink]).toMatch(/^#[0-9a-f]{6}$/);
      expect(palette.muted).toMatch(/^#[0-9a-f]{6}$/);
      expect(palette.background).toMatch(/^#[0-9a-f]{6}$/);
    }
  });
});

describe("contrast", () => {
  it("measures known pairs", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 0);
    expect(contrastRatio("#777777", "#777777")).toBe(1);
  });

  it("keeps ink text at 4.5:1 or more on every fill in both themes", () => {
    for (const theme of themes) {
      for (const fill of WHITEBOARD_FILLS) {
        expect(contrastRatio(inkColor("ink", theme), fillColor(fill, theme)), `${theme} ${fill}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("keeps every ink and the muted colour readable on the page background", () => {
    for (const theme of themes) {
      for (const ink of WHITEBOARD_INKS) {
        expect(contrastRatio(inkColor(ink, theme), backgroundColor(theme)), `${theme} ${ink}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrastRatio(mutedColor(theme), backgroundColor(theme))).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("fillColor and inkColor", () => {
  it("returns the palette value for each theme", () => {
    expect(fillColor("yellow", "light")).toBe(WHITEBOARD_PALETTE.light.fills.yellow);
    expect(fillColor("yellow", "dark")).toBe(WHITEBOARD_PALETTE.dark.fills.yellow);
    expect(inkColor("red", "dark")).toBe(WHITEBOARD_PALETTE.dark.inks.red);
  });

  it("defaults to white and ink", () => {
    expect(fillColor(undefined, "light")).toBe(WHITEBOARD_PALETTE.light.fills.white);
    expect(inkColor(undefined, "light")).toBe(WHITEBOARD_PALETTE.light.inks.ink);
  });

  it("uses a brand colour when the board has it", () => {
    const brand = { colors: { brand: "#AA2200", ink: "#112233" } };
    expect(fillColor("brand:brand", "light", brand)).toBe("#aa2200");
    expect(inkColor("brand:ink", "dark", brand)).toBe("#112233");
  });

  it("falls back to white or ink without a brand colour", () => {
    expect(fillColor("brand:brand", "light")).toBe(WHITEBOARD_PALETTE.light.fills.white);
    expect(fillColor("brand:accent", "dark", { colors: { brand: "#aa2200" } })).toBe(WHITEBOARD_PALETTE.dark.fills.white);
    expect(inkColor("brand:muted", "light")).toBe(WHITEBOARD_PALETTE.light.inks.ink);
  });

  it("falls back when a brand value is not #rrggbb", () => {
    const brand = { colors: { brand: "red\" onload=\"x" } };
    expect(fillColor("brand:brand", "light", brand)).toBe(WHITEBOARD_PALETTE.light.fills.white);
    expect(inkColor("brand:brand", "light", brand)).toBe(WHITEBOARD_PALETTE.light.inks.ink);
  });
});
