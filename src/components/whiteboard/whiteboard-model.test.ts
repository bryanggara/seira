import { describe, expect, it } from "vitest";

import { attachmentUrl } from "./whiteboard-model";

describe("attachmentUrl", () => {
  it("gives a path for a plain attachment name", () => {
    expect(attachmentUrl("abc123.png")).toBe("/api/attachments/abc123.png");
  });

  it("gives null for a name that is not a plain file name", () => {
    for (const bad of ["../x", "a/b", "%2e%2e", "", "a".repeat(201), "a..b", "a b", "x?y=1"]) expect(attachmentUrl(bad), bad).toBeNull();
    expect(attachmentUrl("a".repeat(200))).toBe(`/api/attachments/${"a".repeat(200)}`);
  });
});
