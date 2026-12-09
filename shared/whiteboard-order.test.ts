import { describe, expect, it } from "vitest";

import { keyBetween, keysBetween } from "./whiteboard-order.ts";

const sorted = (keys: string[]) => [...keys].sort();

describe("keyBetween", () => {
  it("returns a key for an empty list", () => {
    expect(keyBetween(null, null)).toMatch(/^[0-9A-Za-z]+$/);
  });

  it("sorts between two keys", () => {
    const a = keyBetween(null, null);
    const c = keyBetween(a, null);
    const b = keyBetween(a, c);
    expect(a < b && b < c).toBe(true);
  });

  it("sorts before the first and after the last key", () => {
    const first = keyBetween(null, null);
    expect(keyBetween(null, first) < first).toBe(true);
    expect(keyBetween(first, null) > first).toBe(true);
  });

  it("never ends in the lowest digit", () => {
    let key = keyBetween(null, null);
    for (let i = 0; i < 200; i += 1) {
      key = keyBetween(null, key);
      expect(key.endsWith("0")).toBe(false);
    }
  });

  it("refuses bad bounds", () => {
    expect(() => keyBetween("b", "a")).toThrow();
    expect(() => keyBetween("a", "a")).toThrow();
    expect(() => keyBetween("a0", null)).toThrow();
    expect(() => keyBetween("a-", null)).toThrow();
  });

  it("keeps order after 1,000 inserts at the same place", () => {
    const first = keyBetween(null, null);
    const last = keyBetween(first, null);
    const keys = [first, last];
    for (let i = 0; i < 1_000; i += 1) keys.splice(1, 0, keyBetween(keys[0]!, keys[1]!));
    expect(keys).toEqual(sorted(keys));
    expect(new Set(keys).size).toBe(keys.length);
    expect(Math.max(...keys.map((key) => key.length))).toBeLessThan(250);
  });

  it("keeps order after 1,000 inserts at the front", () => {
    let key = keyBetween(null, null);
    const keys = [key];
    for (let i = 0; i < 1_000; i += 1) {
      key = keyBetween(null, key);
      keys.unshift(key);
    }
    expect(keys).toEqual(sorted(keys));
    expect(Math.max(...keys.map((item) => item.length))).toBeLessThan(250);
  });

  it("keeps keys short when elements are appended", () => {
    let key: string | null = null;
    const keys: string[] = [];
    for (let i = 0; i < 1_000; i += 1) {
      key = keyBetween(key, null);
      keys.push(key);
    }
    expect(keys).toEqual(sorted(keys));
    expect(Math.max(...keys.map((item) => item.length))).toBeLessThan(220);
  });
});

describe("keysBetween", () => {
  it("returns n keys in order between the bounds", () => {
    const a = keyBetween(null, null);
    const b = keyBetween(a, null);
    const keys = keysBetween(a, b, 50);
    expect(keys).toHaveLength(50);
    expect(keys).toEqual(sorted(keys));
    expect(keys[0]! > a).toBe(true);
    expect(keys[49]! < b).toBe(true);
    expect(new Set(keys).size).toBe(50);
  });

  it("works with open bounds", () => {
    const base = keyBetween(null, null);
    expect(keysBetween(null, null, 5)).toEqual(sorted(keysBetween(null, null, 5)));
    const before = keysBetween(null, base, 5);
    expect(before).toEqual(sorted(before));
    expect(before.every((key) => key < base)).toBe(true);
    const after = keysBetween(base, null, 5);
    expect(after).toEqual(sorted(after));
    expect(after.every((key) => key > base)).toBe(true);
  });

  it("handles zero and one", () => {
    expect(keysBetween(null, null, 0)).toEqual([]);
    expect(keysBetween(null, null, 1)).toHaveLength(1);
  });

  it("keeps keys short for a large batch", () => {
    const keys = keysBetween(null, null, 500);
    expect(keys).toEqual(sorted(keys));
    expect(Math.max(...keys.map((key) => key.length))).toBeLessThan(8);
  });
});
