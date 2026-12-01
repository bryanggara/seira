import { atLeast, type BotAccessLevel } from "../../shared/bot-access.ts";
import { themeRecipeSchema, THEME_IDEAS_COUNT, THEME_RECIPE_LIMITS, type ThemeIdeasRequest, type ThemeRecipe } from "../../shared/theme-ideas.ts";
import { USAGE_CAP_CODE } from "../host/usage-cap-gate.ts";
import type { SideJobText } from "../side-jobs.ts";

export const THEME_IDEAS_TIMEOUT_MS = 45_000;
/** A fixed sentence the prompt always carries, so a test engine can answer it. */
export const THEME_IDEAS_MARKER = "Make colour themes for the Seira chat app.";

type Request = Pick<ThemeIdeasRequest, "words" | "brandColour" | "pictureColours" | "refine" | "base">;

export function themeIdeasPrompt(request: Request): string {
  const lines = [
    THEME_IDEAS_MARKER,
    `Reply with only a JSON array of exactly ${THEME_IDEAS_COUNT} different themes and nothing else.`,
    'Each theme is {"name": string, "description": string, "light": {"canvas": hex, "accent": hex}, "dark": {"canvas": hex, "accent": hex}}.',
    "Every colour is a hex colour like #1a2b3c. Write no CSS and no other keys.",
    `name: at most ${THEME_RECIPE_LIMITS.name} characters. description: one plain line of at most ${THEME_RECIPE_LIMITS.description} characters about how the theme feels.`,
    "canvas is the window's background: a light colour in light, a dark colour in dark. accent is the colour of buttons and highlights.",
    "Write name and description in the language of the person's words, or in English when there are none.",
  ];
  if (request.base && request.refine) {
    lines.push(
      `The person already has this theme: ${JSON.stringify(request.base)}`,
      `Give ${THEME_IDEAS_COUNT} small variations of it. Keep its idea and change only this: ${JSON.stringify(request.refine)}.`,
    );
  }
  if (request.words) lines.push(`The person describes the look they want: ${JSON.stringify(request.words)}`);
  if (request.brandColour) lines.push(`Build the themes around this brand colour: ${request.brandColour}`);
  if (request.pictureColours?.length) lines.push(`The person chose a picture. Its main colours, the most common first: ${request.pictureColours.join(", ")}. Make the themes feel like the picture.`);
  return lines.join("\n");
}

/** The last JSON array of objects in the reply, fences and prose around it ignored. */
function lastObjectArray(reply: string): unknown[] | null {
  const body = reply.replace(/```[A-Za-z]*/g, "");
  for (let start = body.lastIndexOf("["); start >= 0; start = start ? body.lastIndexOf("[", start - 1) : -1) {
    for (let end = body.indexOf("]", start); end >= 0; end = body.indexOf("]", end + 1)) {
      try {
        const value: unknown = JSON.parse(body.slice(start, end + 1));
        if (Array.isArray(value) && value.length && value.every((item) => typeof item === "object" && item !== null && !Array.isArray(item))) return value;
        break;
      } catch {
        continue;
      }
    }
  }
  return null;
}

const clip = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : value);

/** Up to three valid, different recipes; none when the reply holds no usable one. A name or line that is too long is cut, not dropped. */
export function parseThemeIdeas(reply: string): ThemeRecipe[] {
  const seen = new Set<string>();
  const recipes: ThemeRecipe[] = [];
  for (const item of lastObjectArray(reply) ?? []) {
    const raw = item as Record<string, unknown>;
    const parsed = themeRecipeSchema.safeParse({ ...raw, name: clip(raw.name, THEME_RECIPE_LIMITS.name), description: clip(raw.description, THEME_RECIPE_LIMITS.description) });
    if (!parsed.success) continue;
    const { name, light, dark } = parsed.data;
    const keys = [name.toLowerCase(), `${light.canvas}${light.accent}${dark.canvas}${dark.accent}`];
    if (keys.some((key) => seen.has(key))) continue;
    for (const key of keys) seen.add(key);
    recipes.push(parsed.data);
    if (recipes.length === THEME_IDEAS_COUNT) break;
  }
  return recipes;
}

export interface IdeaBot {
  id: string;
  hidden?: boolean;
  movedTo?: unknown;
  defaultBot?: unknown;
}

/** The bot that makes theme ideas for a person: the asked bot when they may chat with it and it runs here, else their
 * default bot, else their first such bot. Undefined: they have none. A bot they may only view does not start paid work. */
export function ideaBotId(bots: readonly IdeaBot[], level: (botId: string) => BotAccessLevel, asked: string | undefined): string | undefined {
  const usable = (bot: IdeaBot) => !bot.hidden && !bot.movedTo && atLeast(level(bot.id), "chat");
  const chosen = (asked ? bots.find((bot) => bot.id === asked && usable(bot)) : undefined) ?? bots.find((bot) => bot.defaultBot && usable(bot)) ?? bots.find(usable);
  return chosen?.id;
}

/** How many requests one person may make: `burst` in any `burstMs`, and `day` in any `dayMs`. */
export interface IdeaLimits {
  burst: number;
  burstMs: number;
  day: number;
  dayMs: number;
}

export const THEME_IDEAS_ALLOWANCE: IdeaLimits = { burst: 8, burstMs: 10 * 60_000, day: 40, dayMs: 24 * 60 * 60_000 };

export interface IdeaAllowance {
  /** Counts one request for this person. When they have none left, counts nothing and gives the time they have one again. */
  take(person: string): { retryAt: number } | null;
}

export function createIdeaAllowance(now: () => number = Date.now, limits: IdeaLimits = THEME_IDEAS_ALLOWANCE): IdeaAllowance {
  const taken = new Map<string, number[]>();
  return {
    take(person) {
      const at = now();
      for (const [key, times] of taken) {
        const kept = times.filter((time) => time > at - limits.dayMs);
        if (kept.length) taken.set(key, kept);
        else taken.delete(key);
      }
      const times = taken.get(person) ?? [];
      const recent = times.filter((time) => time > at - limits.burstMs);
      const retryAt = Math.max(
        times.length >= limits.day ? times[times.length - limits.day]! + limits.dayMs : 0,
        recent.length >= limits.burst ? recent[recent.length - limits.burst]! + limits.burstMs : 0,
      );
      if (retryAt) return { retryAt };
      taken.set(person, [...times, at]);
      return null;
    },
  };
}

export type ThemeIdeasOutcome = { recipes: ThemeRecipe[] } | { failed: true } | { noWriter: true } | { limited: { message: string; retryAt?: number } };

function spendLimit(error: unknown): { message: string; retryAt?: number } | null {
  if (!(error instanceof Error) || (error as { code?: unknown }).code !== USAGE_CAP_CODE) return null;
  const resetsAt = (error as { resetsAt?: unknown }).resetsAt;
  return { message: error.message, ...(typeof resetsAt === "number" ? { retryAt: resetsAt } : {}) };
}

/** Asks the writer for recipes. A reply with no usable theme, an error, a timeout or the person leaving all count as
 * failed: nothing is saved or worn. A `null` writer: no bot can write here. `limited`: a spending limit stopped the call. */
export async function makeThemeIdeas(writer: SideJobText | null, request: Request, signal?: AbortSignal): Promise<ThemeIdeasOutcome> {
  if (!writer) return { noWriter: true };
  try {
    const reply = await writer.generateText(themeIdeasPrompt(request), { timeoutMs: THEME_IDEAS_TIMEOUT_MS, signal: AbortSignal.any([AbortSignal.timeout(THEME_IDEAS_TIMEOUT_MS * 2), ...(signal ? [signal] : [])]) });
    const recipes = parseThemeIdeas(reply);
    return recipes.length ? { recipes } : { failed: true };
  } catch (error) {
    const limited = spendLimit(error);
    return limited ? { limited } : { failed: true };
  }
}
