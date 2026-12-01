import { describe, expect, it } from "vitest";
import { inviteChips, splitAddresses } from "./invite-emails";

describe("splitAddresses", () => {
  it("splits on commas, semicolons, spaces and new lines", () => {
    expect(splitAddresses("a@x.co, b@x.co;c@x.co  d@x.co\ne@x.co\r\nf@x.co")).toEqual(["a@x.co", "b@x.co", "c@x.co", "d@x.co", "e@x.co", "f@x.co"]);
  });
  it("drops empty parts", () => {
    expect(splitAddresses(" , ;\n ")).toEqual([]);
    expect(splitAddresses("")).toEqual([]);
  });
  it("reads a pasted multi-line list", () => {
    expect(splitAddresses("ada@acme.co\nbudi@acme.co\n\ncici@acme.co\n")).toEqual(["ada@acme.co", "budi@acme.co", "cici@acme.co"]);
  });
});

describe("inviteChips", () => {
  const known = { listed: ["boss@acme.co", "@corp.test"] };
  it("marks a valid address as new and lowercases it", () => {
    expect(inviteChips(["Ada@Acme.co"], known)).toEqual([{ value: "ada@acme.co", state: "new" }]);
  });
  it("keeps the trimmed text of an invalid entry", () => {
    expect(inviteChips(["  nope ", "a@b"], known)).toEqual([{ value: "nope", state: "invalid" }, { value: "a@b", state: "invalid" }]);
  });
  it("marks an address or domain already on the list", () => {
    expect(inviteChips(["BOSS@acme.co", "@corp.test", "@other.test"], known)).toEqual([
      { value: "boss@acme.co", state: "listed" },
      { value: "@corp.test", state: "listed" },
      { value: "@other.test", state: "new" },
    ]);
  });
  it("drops a duplicate, first one wins, ignoring case", () => {
    expect(inviteChips(["a@x.co", "A@X.co", "bad", "bad"], known)).toEqual([{ value: "a@x.co", state: "new" }, { value: "bad", state: "invalid" }]);
  });
  it("matches a listed entry case-insensitively", () => {
    expect(inviteChips(["x@y.co"], { listed: ["X@Y.co"] })).toEqual([{ value: "x@y.co", state: "listed" }]);
  });
});
