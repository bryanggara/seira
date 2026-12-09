import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { SKIN_MODE } from "@/lib/skins";
import { contrastRatio, WHITEBOARD_FILLS, WHITEBOARD_INKS, WHITEBOARD_PALETTE } from "../../../shared/whiteboard-palette";

const css = readFileSync(new URL("../../styles.css", import.meta.url), "utf8");

function block(selector: RegExp) {
  const found = css.match(selector);
  if (!found) throw new Error(`no block for ${selector}`);
  const tokens: Record<string, string> = {};
  for (const [, name, value] of found[1]!.matchAll(/(--wb-[\w-]+)\s*:\s*([^;]+);/g)) tokens[name!] = value!.trim();
  return { selectors: found[0]!.split("{")[0]!, tokens };
}
const dark = block(/(:root,\s*:is\([^)]*\)\s*\{[^}]*--wb-fill-yellow[^}]*\})/s);
const light = block(/(:is\(\[data-skin="atelier"\][^{]*\{[^}]*--wb-fill-yellow[^}]*\})/s);
const skinsOf = (selectors: string) => [...selectors.matchAll(/data-skin="([a-z-]+)"/g)].map((one) => one[1]!);
const value = (tokens: Record<string, string>, name: string) => tokens[name]!.toLowerCase();

function expected(mode: "light" | "dark") {
  const palette = WHITEBOARD_PALETTE[mode];
  return {
    ...Object.fromEntries(WHITEBOARD_FILLS.map((fill) => [`--wb-fill-${fill}`, palette.fills[fill]])),
    ...Object.fromEntries(WHITEBOARD_INKS.map((ink) => [`--wb-ink-${ink}`, palette.inks[ink]])),
    "--wb-muted": palette.muted,
    "--wb-bg": palette.background,
  };
}

describe("whiteboard colour tokens (AC-34)", () => {
  it("gives every palette name a dark and a light value that match the shared palette", () => {
    for (const [mode, tokens] of [["dark", dark.tokens], ["light", light.tokens]] as const) {
      for (const [name, hex] of Object.entries(expected(mode))) expect(value(tokens, name), `${mode} ${name}`).toBe(hex);
      expect(Object.keys(tokens).sort()).toEqual(Object.keys(expected(mode)).sort());
    }
  });

  it("puts every skin on the list that matches its mode, and no skin on both", () => {
    const darkSkins = skinsOf(dark.selectors).sort();
    const lightSkins = skinsOf(light.selectors).sort();
    expect(darkSkins).toEqual(Object.entries(SKIN_MODE).filter(([, mode]) => mode === "dark").map(([id]) => id).sort());
    expect(lightSkins).toEqual(Object.entries(SKIN_MODE).filter(([, mode]) => mode === "light").map(([id]) => id).sort());
    expect(dark.selectors).toMatch(/^:root,/);
  });

  it("keeps text at 4.5:1 or more on every fill and the page background, on every skin", () => {
    for (const tokens of [dark.tokens, light.tokens]) {
      const bg = value(tokens, "--wb-bg");
      for (const fill of WHITEBOARD_FILLS) {
        const surface = value(tokens, `--wb-fill-${fill}`);
        expect(contrastRatio(value(tokens, "--wb-ink-ink"), surface), `ink on ${fill}`).toBeGreaterThanOrEqual(4.5);
        const mixed = (a: string, b: string) => `#${[1, 3, 5].map((i) => Math.round(Number.parseInt(a.slice(i, i + 2), 16) * 0.75 + Number.parseInt(b.slice(i, i + 2), 16) * 0.25).toString(16).padStart(2, "0")).join("")}`;
        expect(contrastRatio(mixed(value(tokens, "--wb-ink-ink"), surface), surface), `hint on ${fill}`).toBeGreaterThanOrEqual(4.5);
      }
      for (const ink of WHITEBOARD_INKS) expect(contrastRatio(value(tokens, `--wb-ink-${ink}`), bg), `${ink} on page`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(value(tokens, "--wb-muted"), bg)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("reads colours from tokens only, never from a raw value", () => {
    for (const file of ["WhiteboardElement.tsx", "WhiteboardOverlay.tsx", "WhiteboardCanvas.tsx", "WhiteboardTextEditor.tsx", "WhiteboardToolbar.tsx", "WhiteboardEmpty.tsx", "WhiteboardOutline.tsx", "WhiteboardPane.tsx"]) {
      const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      expect(source, file).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    }
  });
});
