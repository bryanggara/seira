import { describe, expect, it } from "vitest";

import type { WhiteboardCardData, WhiteboardMessageFields } from "../packages/phone-protocol/src/whiteboard.ts";
import type { WireMessage } from "./wire.ts";

describe("whiteboard fields of a wire message (AC-46)", () => {
  it("makes both fields optional, so a message without them is a complete WireMessage", () => {
    const plain = { id: "m1", role: "bot", kind: "text", text: "I drew on the whiteboard." } satisfies WireMessage;
    const none = {} satisfies WhiteboardMessageFields;
    expect(plain).not.toHaveProperty("whiteboardCard");
    expect(none).toEqual({});
  });

  it("carries the card through JSON, and a client that reads only text still finds the text", () => {
    const card: WhiteboardCardData = { boardId: "wb1", title: "Plan", page: "p1", seq: 3, writeId: "w1", added: 1, changed: 0, removed: 0 };
    const stored = JSON.parse(JSON.stringify({ id: "m2", role: "bot", kind: "text", text: "Added a sticky.", whiteboardCard: card } satisfies WireMessage)) as WireMessage;
    expect(stored.whiteboardCard).toEqual(card);
    const { text } = stored;
    expect(text).toBe("Added a sticky.");
  });
});
