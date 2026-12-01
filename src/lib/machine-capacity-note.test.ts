import { describe, expect, it } from "vitest";

import { capacityNote, countedBots } from "./machine-capacity-note";

describe("capacityNote", () => {
  it.each([[1, false], [14, false], [15, true], [28, true], [100, true]])("with 7 bots at once, %i bots: note %s", (after, shown) => {
    expect(capacityNote({ botsAtOnce: 7 }, after) !== null).toBe(shown);
  });
  it("gives the facts for the note", () => {
    expect(capacityNote({ botsAtOnce: 7 }, 20)).toEqual({ atOnce: 7, count: 20 });
  });
  it("gives no note when the size is unknown", () => {
    expect(capacityNote(undefined, 50)).toBeNull();
    expect(capacityNote({}, 50)).toBeNull();
    expect(capacityNote({ botsAtOnce: 0 }, 50)).toBeNull();
  });
  it("counts the bots the person sees", () => {
    expect(countedBots([{}, { hidden: true }, { hidden: false }])).toBe(2);
  });
});
