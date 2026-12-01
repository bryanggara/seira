import { describe, expect, it } from "vitest";
import { extraSeats, extraSeatsMonthly } from "./cloud-team";

const seats = (used: number, pending: number) => ({ included: 5, used, pending, max: 20 });

describe("extraSeats", () => {
  it.each([
    ["no free seat", seats(5, 0), 1, 1],
    ["no free seat, three people", seats(5, 0), 3, 3],
    ["exactly enough free seats", seats(3, 1), 1, 0],
    ["exactly the free seats, several", seats(2, 0), 3, 0],
    ["crosses the limit by one", seats(3, 1), 2, 1],
    ["crosses the limit by more than one", seats(4, 0), 4, 3],
    ["pending invites hold free seats", seats(2, 3), 1, 1],
    ["seats beyond the included ones", seats(8, 2), 2, 2],
    ["nobody", seats(5, 0), 0, 0],
  ])("%s", (_name, held, count, expected) => {
    expect(extraSeats(held, count)).toBe(expected);
  });
});

describe("extraSeatsMonthly", () => {
  const price = (extraSeatAmount: number) => ({ currency: "IDR" as const, interval: "month" as const, amount: 250_000, extraSeatAmount });
  it("multiplies the rate of one extra seat by the extra seats", () => expect(extraSeatsMonthly(price(50_000), 3)).toBe(150_000));
  it("answers null when no seat is extra", () => expect(extraSeatsMonthly(price(50_000), 0)).toBeNull());
  it("answers null when the Cloud gives no usable rate", () => {
    expect(extraSeatsMonthly(price(0), 2)).toBeNull();
    expect(extraSeatsMonthly(price(Number.NaN), 2)).toBeNull();
  });
});
