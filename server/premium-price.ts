import { PREMIUM_PRICE_URL } from "../shared/plan-keys.ts";
import type { PremiumPrice } from "../shared/people-plan.ts";

export interface PremiumPriceOptions {
  url?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  ttlMs?: number;
  failTtlMs?: number;
  timeoutMs?: number;
  waitMs?: number;
}

function readPrice(body: unknown): PremiumPrice | null {
  const price = (body as { price?: Record<string, unknown> | null } | null)?.price;
  if (!price || typeof price !== "object") return null;
  const { amount, currency, interval } = price;
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount <= 0) return null;
  if (currency !== "IDR" || interval !== "month") return null;
  return { amount, currency, interval };
}

function within<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
    timer.unref?.();
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export function createPremiumPrice({ url = PREMIUM_PRICE_URL, fetchImpl = fetch, now = Date.now, ttlMs = 600_000, failTtlMs = 60_000, timeoutMs = 4_000, waitMs = 1_500 }: PremiumPriceOptions = {}) {
  let cached: { price: PremiumPrice | null; until: number } | null = null;
  let flight: Promise<PremiumPrice | null> | null = null;

  const load = async (): Promise<PremiumPrice | null> => {
    try {
      const reply = await fetchImpl(url, { headers: { accept: "application/json" }, credentials: "omit", signal: AbortSignal.timeout(timeoutMs) });
      if (!reply.ok) throw new Error(`status ${reply.status}`);
      const price = readPrice(await reply.json());
      cached = { price, until: now() + (price ? ttlMs : failTtlMs) };
    } catch {
      cached = { price: cached?.price ?? null, until: now() + failTtlMs };
    }
    return cached.price;
  };

  return {
    get(): Promise<PremiumPrice | null> {
      if (cached && now() < cached.until) return Promise.resolve(cached.price);
      flight ??= load().finally(() => { flight = null; });
      if (cached?.price) return Promise.resolve(cached.price);
      return within(flight, waitMs, null);
    },
  };
}
