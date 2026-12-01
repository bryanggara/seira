import { describe, expect, it, vi } from "vitest";
import { createPremiumPrice } from "./premium-price.ts";

const good = { price: { amount: 12345, currency: "IDR", interval: "month" } };
const reply = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response;
const make = (impl: () => Promise<Response>, clock = { t: 0 }) => {
  const fetchImpl = vi.fn(impl) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
  return { fetchImpl, clock, price: createPremiumPrice({ url: "https://price.test/p", fetchImpl, now: () => clock.t, ttlMs: 1000, failTtlMs: 100 }) };
};

describe("premium price", () => {
  it("reads a good answer", async () => {
    const { price } = make(async () => reply(good));
    expect(await price.get()).toEqual({ amount: 12345, currency: "IDR", interval: "month" });
  });
  it("sends no cookies", async () => {
    const { price, fetchImpl } = make(async () => reply(good));
    await price.get();
    const init = fetchImpl.mock.calls[0]![1] as RequestInit;
    expect(init.credentials).toBe("omit");
    expect(Object.keys(init.headers as object)).toEqual(["accept"]);
  });
  it.each([
    ["a wrong currency", { price: { amount: 5, currency: "USD", interval: "month" } }],
    ["a wrong interval", { price: { amount: 5, currency: "IDR", interval: "year" } }],
    ["a fractional amount", { price: { amount: 5.5, currency: "IDR", interval: "month" } }],
    ["a zero amount", { price: { amount: 0, currency: "IDR", interval: "month" } }],
    ["a text amount", { price: { amount: "5", currency: "IDR", interval: "month" } }],
    ["no price", { price: null }],
    ["a missing body", null],
  ])("gives null for %s", async (_name, body) => {
    const { price } = make(async () => reply(body));
    expect(await price.get()).toBeNull();
  });
  it("gives null on an HTTP error", async () => {
    const { price } = make(async () => reply(good, false));
    expect(await price.get()).toBeNull();
  });
  it("gives null when the request throws", async () => {
    const { price } = make(async () => { throw new Error("down"); });
    expect(await price.get()).toBeNull();
  });
  it("keeps a good answer until the ttl ends", async () => {
    const { price, fetchImpl, clock } = make(async () => reply(good));
    await price.get();
    clock.t = 999;
    await price.get();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    clock.t = 1001;
    await price.get();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it("answers an old price at once while a new one loads", async () => {
    let answer: () => Promise<Response> = async () => reply(good);
    const { price, clock } = make(() => answer());
    await price.get();
    clock.t = 1001;
    answer = () => new Promise<Response>(() => {});
    expect(await price.get()).toEqual({ amount: 12345, currency: "IDR", interval: "month" });
  });
  it("keeps the last price when a new read fails", async () => {
    let answer: () => Promise<Response> = async () => reply(good);
    const { price, clock } = make(() => answer());
    await price.get();
    clock.t = 1001;
    answer = async () => { throw new Error("down"); };
    await price.get();
    await new Promise((resolve) => setTimeout(resolve, 0));
    clock.t = 1050;
    expect(await price.get()).toEqual({ amount: 12345, currency: "IDR", interval: "month" });
  });
  it("clears the price when the site publishes none", async () => {
    let answer: () => Promise<Response> = async () => reply(good);
    const { price, clock } = make(() => answer());
    await price.get();
    clock.t = 1001;
    answer = async () => reply({ price: null });
    await price.get();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await price.get()).toBeNull();
  });
  it("stops waiting for a first price after the wait", async () => {
    const fetchImpl = vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    const price = createPremiumPrice({ url: "https://price.test/p", fetchImpl, waitMs: 20 });
    expect(await price.get()).toBeNull();
  });
  it("keeps a failure only for the short ttl", async () => {
    const { price, fetchImpl, clock } = make(async () => reply(good, false));
    await price.get();
    clock.t = 99;
    await price.get();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    clock.t = 101;
    await price.get();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it("shares one request in flight", async () => {
    let release!: () => void;
    const { price, fetchImpl } = make(() => new Promise<Response>((resolve) => { release = () => resolve(reply(good)); }));
    const first = price.get();
    const second = price.get();
    release();
    expect(await first).toEqual(await second);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
