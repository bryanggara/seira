// The server's own settings from the Settings pages, each applied with Undo. Writes go through PUT /api/config (or the one
// route the page itself calls), so that route's checks, side effects and broadcasts still run.
import { randomUUID } from "node:crypto";

import { z } from "zod";

import { IMAGE_COMPLEXITIES, IMAGE_MODEL_CHOICES, IMAGE_PROVIDERS, type ImageProvider } from "../../shared/image-generation.ts";
import { EFFORT_LEVELS } from "../../shared/wire.ts";
import { DEFAULT_WINDOW_MINUTES } from "../cache-keepwarm.ts";
import { botsTowardLimit } from "../../shared/bot-limit.ts";
import { browserEngineChoice } from "../browser/config.ts";
import { parseSocks5Proxy } from "../browser/egress/policy.ts";
import { CONFIG_PATCH_FIELDS as F, DEFAULT_CAPTURE_QUIET_MS, DEFAULT_TIDY_HOUR, MAX_THREAD_EVENT_LOG_BYTES, MIN_THREAD_EVENT_LOG_BYTES } from "../config.ts";
import { MAX_RECOVERY_BACKUPS } from "../model-selection-schema.ts";
import { decisionRetentionDays, decisionRetentionPinned } from "../decision-log.ts";
import { isLoopbackHost } from "../request-auth.ts";
import { threadLogCapOrDefault } from "../thread-log-rotation.ts";
import { hostOf, type Consequence, type ConsequenceCode } from "./confirm.ts";
import { display, withoutKeys, type RegistryDeps, type SettingEntry, type Where, type WritableSpec } from "./registry.ts";

/** Security: what a bot or card reads of a section never carries a key, token, secret or password field. */
const visible = (value: unknown): unknown => (value && typeof value === "object" && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).filter(([field]) => !/key|token|secret|password/i.test(field)).map(([field, inner]) => [field, visible(inner)]))
  : value);
const fields = (value: object) => Object.entries(value).map(([field, inner]) => `${field} ${display(inner) || "cleared"}`).join(", ");
const quoted = (text: string) => `"${text.length > 160 ? `${text.slice(0, 160)}…` : text}"`;
const nonEmpty = <T extends z.ZodType<object>>(schema: T) => schema.refine((value) => Object.keys(value).length > 0, "name at least one field");
type BrowserProfileChange = { id?: string; name: string; browser?: "chrome" };
const voiceProvider = F.tts.unwrap().shape.provider.unwrap();
type VoiceProvider = z.infer<typeof voiceProvider>;
/** Undo of a provider change puts the voice and model back too, which the server resets when the provider changes. */
type VoiceState = { provider: VoiceProvider; voice: string; model: string };
/** The voice providers that send the reply text to another company, as the card names them. */
const CLOUD_VOICES: Partial<Record<VoiceProvider, string>> = { elevenlabs: "ElevenLabs", fish: "Fish Audio", xai: "xAI", gemini: "Gemini", openai: "OpenAI", deepseek: "DeepSeek" };
const VOICE_NEEDS: Record<VoiceProvider, string> = {
  elevenlabs: "keys.ttsKey", fish: "keys.fishAudioKey", gemini: "keys.geminiTtsKey", xai: "keys.xaiApiKey", openai: "keys.openaiApiKey", deepseek: "keys.deepseekApiKey",
  chatterbox: "voice.baseUrl", system: "nothing: it uses the computer's own voice",
};
/** The host the saved Chatterbox address sends to, for a change to Chatterbox; null for any other voice. */
const voiceHost = (value: VoiceProvider | VoiceState, address: string | undefined): string | null => {
  if ((typeof value === "string" ? value : value.provider) !== "chatterbox") return null;
  const saved = address?.trim();
  return saved ? hostOf(saved) : null;
};
const memoryUpkeep = nonEmpty(z.object({
  captureQuietMs: z.number().int().min(1_000).max(24 * 60 * 60_000).optional(),
  tidyHour: z.number().int().min(0).max(23).optional(),
}).strict());
const imageSlot = z.object({ provider: z.enum(IMAGE_PROVIDERS), model: z.string().trim().max(200).optional() }).strict();
/** OpenRouter's live catalog holds more image models than its list; any of its vendor/model ids goes. A custom endpoint names its own. */
const imageModelKnown = (provider: ImageProvider, model: string) => provider === "custom" || IMAGE_MODEL_CHOICES[provider].some((choice) => choice.id === model)
  || (provider === "openrouter" && /^[a-z0-9][\w.-]*\/[\w.:-]+$/i.test(model));
const imageModels = (provider: ImageProvider) => IMAGE_MODEL_CHOICES[provider].map((choice) => `${choice.id} (${choice.name})`).join(", ");

export function configEntries(deps: Pick<RegistryDeps, "cfg" | "saveConfig" | "bots" | "call" | "read" | "paused" | "browserEngine" | "imageReady">, writable: (spec: WritableSpec) => SettingEntry): SettingEntry[] {
  const cfg = deps.cfg;
  /** A setting saved with PUT /api/config; `says` is the applied card's line, else it shows before → after. */
  const section = <V,>(spec: { id: string; label: string; help: string; where: Where; synonyms: string[]; value: z.ZodType<V>; allowed: string;
    current(): unknown; patch(value: V): Record<string, unknown>; says?(value: V): string; read?(): string; confirm?(value: V): Consequence | null;
    refuse?(value: V): string | null; more?(): Record<string, unknown>; review?(value: V): { before: string; after: string } }) => writable({
    id: spec.id, label: spec.label, help: spec.help, where: spec.where, synonyms: spec.synonyms, value: spec.value, allowed: spec.allowed,
    // Security: Undo writes back what `current` gives and keeps it on disk; a section saves merged, so its keys stay as they are.
    current: () => visible(spec.current()), read: spec.read ?? (() => display(visible(spec.current()))), write: (value: V) => deps.saveConfig(spec.patch(value)),
    ...(spec.says ? { describe: (value: V) => { const refusal = spec.refuse?.(value); return refusal ? { refusal } : { change: spec.says!(value) }; } } : {}),
    ...(spec.more ? { more: spec.more } : {}),
    ...(spec.confirm ? { confirm: spec.confirm } : {}),
    ...(spec.review ? { review: spec.review } : {}),
  });
  /** `onConfirm`: turning it on waits for the owner's tap, naming this. */
  const feature = (id: string, label: string, help: string, where: Where, synonyms: string[], field: string, onUnlessFalse: boolean, yes: string, no: string, onConfirm?: ConsequenceCode) => {
    const isOn = () => { const set = (cfg().features as Record<string, unknown> | undefined)?.[field]; return onUnlessFalse ? set !== false : set === true; };
    return section({
      id, label, help, where, synonyms, value: z.boolean(), allowed: "true or false",
      current: isOn,
      patch: (on: boolean) => ({ features: { [field]: on } }), says: (on: boolean) => (on ? yes : no),
      ...(onConfirm ? { confirm: (on: boolean) => (on && !isOn() ? { code: onConfirm } : null) } : {}),
    });
  };
  /** A provider other than the one in use now sends conversation text to a new place. */
  const newProvider = (now: string | undefined, next: string | undefined): Consequence | null =>
    (next && next !== "off" && next !== now ? { code: "dataTo", params: { provider: next } } : null);
  const libraryList = async () => ((await deps.read("skills", "/api/skills-library"))?.skills ?? []) as Array<{ name: string; enabled: boolean; everyBot: boolean }>;
  /** The bots a Starter Cloud's limit counts that are awake now, as POST /api/starter/awake takes them. */
  const awakeNow = () => { const paused = deps.paused(); return deps.bots().filter((bot) => botsTowardLimit([bot]) === 1 && !bot.chiefOfStaff && !paused.includes(bot.id)).map((bot) => bot.id); };
  const botName = (id: string) => deps.bots().find((bot) => bot.id === id)?.name;

  return [
    section({
      id: "ai.backupModel", label: "Automatic recovery", help: "When a bot's engine fails before any work starts, try a backup model, then any later backup models in order.", where: "backup-model",
      synonyms: ["backup model", "fallback", "recovery", "automatic recovery"], value: F.automaticRecovery.unwrap(), allowed: '{"enabled":false} or {"enabled":true,"backup":{"instanceId","model"}} from list_models',
      current: () => cfg().automaticRecovery ?? { enabled: false }, patch: (automaticRecovery) => ({ automaticRecovery }),
      says: ({ enabled, backup }) => (enabled && backup ? `Turn on automatic recovery: a bot whose engine fails before any work starts tries ${backup.instanceId} / ${backup.model} first, then any later backup models` : "Turn off automatic recovery"),
    }),
    section({
      id: "ai.laterBackupModels", label: "Later backup models", where: "backup-model",
      help: "The models Automatic recovery tries, in order and each once, after the backup model fails too, for a bot with no backups of its own. Used while Automatic recovery is on with a backup model; a usage-limit takeover may also use them while it is off, as long as a backup model is set. Without a backup model they stay saved, unused.",
      synonyms: ["backup models", "fallback chain", "more backups", "recovery chain"], value: F.automaticRecoveryLaterBackups.unwrap(),
      allowed: `[] or up to ${MAX_RECOVERY_BACKUPS - 1} {"instanceId","model"} from list_models, tried in order after ai.backupModel`,
      current: () => cfg().automaticRecoveryLaterBackups ?? [], patch: (automaticRecoveryLaterBackups) => ({ automaticRecoveryLaterBackups }),
      says: (later) => (later.length ? `After the backup model, Automatic recovery tries ${later.map((backup) => `${backup.instanceId} / ${backup.model}`).join(", then ")}` : "Automatic recovery tries only the backup model"),
    }),
    section({
      id: "ai.routing", label: "Decision and extraction", help: "The small model that decides who answers in rooms and sorts the inbox (Cloudflare Workers AI, Jev, OpenRouter, the Cloud plan's included one or the person's custom endpoint). Its keys and addresses are set only by the person.", where: "routing",
      synonyms: ["decision", "extraction", "routing", "who answers", "jev", "openrouter", "workers ai", "cloudflare", "custom endpoint", "system one"],
      // Security: each address is where a saved key goes, so only the person sets it.
      value: nonEmpty(withoutKeys(F.decider.unwrap().omit({ key: true, openrouterKey: true, workersAiToken: true, customKey: true, customBaseUrl: true, baseUrl: true, openrouterBaseUrl: true, workersAiBaseUrl: true }).strict())),
      allowed: '{"enabled"?,"provider"?:"jev"|"workersai"|"openrouter"|"custom"|"included"|"off","openrouterModel"?,"openrouterApi"?:"chat"|"decisions","customModel"?,"customApi"?:"systemone"|"decisions"|"chat","jobs"?:{"roomRouting"?,"inboxTriage"?,"inboxSort"?},"workersAiAccountId"?}',
      current: () => cfg().decider ?? {}, patch: (decider) => ({ decider }),
      says: (decider) => `Decision and extraction: ${fields(decider)}. Decisions send conversation text to the chosen provider, off this computer`,
      confirm: (decider) => newProvider(cfg().decider?.provider, decider.provider),
    }),
    section({
      id: "ai.images", label: "Image generation", help: "Which provider and model make images, a fallback, and how many images one turn may make. Keys are set with keys.* or in Settings.", where: "images",
      synonyms: ["images", "image generation", "picture", "generate"],
      value: nonEmpty(withoutKeys(z.object({ primary: imageSlot.optional(), fallback: imageSlot.nullable().optional(), maxPerTurn: z.number().int().min(1).max(10).optional(), complexity: z.enum(IMAGE_COMPLEXITIES).optional(), customUrl: z.string().trim().max(2048).optional() }).strict())),
      allowed: `{"primary"?:{"provider","model"?},"fallback"?:{...}|null,"maxPerTurn"?:1-10,"complexity"?:"low"|"medium"|"high" (GPT-Image-2.6 models only),"customUrl"?} with provider one of ${IMAGE_PROVIDERS.join(", ")}`,
      current: () => cfg().imageGen ?? {}, patch: (imageGen) => ({ imageGen }),
      says: (imageGen) => `Image generation: ${fields(imageGen)}. Image prompts go to the chosen provider, off this computer`,
      refuse: (imageGen) => {
        const wrong = [imageGen.primary, imageGen.fallback].find((slot) => slot?.model && !imageModelKnown(slot.provider, slot.model));
        return wrong ? `${wrong.model} is not a ${wrong.provider} image model. Use one of: ${imageModels(wrong.provider)}. Ask the user which one if they did not name it.` : null;
      },
      more: () => ({
        models: Object.fromEntries(IMAGE_PROVIDERS.filter((provider) => provider !== "custom").map((provider) => [provider, IMAGE_MODEL_CHOICES[provider].map((choice) => choice.id)])),
        ...(deps.imageReady ? { ready: Object.fromEntries(IMAGE_PROVIDERS.map((provider) => [provider, deps.imageReady!(provider)])),
          readyHelp: "A provider that is not ready needs its key (keys.* opens a secure card) or, for codex, the person's own Codex sign-in on this computer." } : {}),
      }),
      confirm: (imageGen) => (imageGen.customUrl && imageGen.customUrl !== cfg().imageGen?.customUrl ? { code: "keyTo", params: { service: "Image generation", host: hostOf(imageGen.customUrl) } }
        : newProvider(cfg().imageGen?.primary?.provider, imageGen.primary?.provider) ?? (imageGen.fallback ? newProvider(cfg().imageGen?.fallback?.provider ?? cfg().imageGen?.primary?.provider, imageGen.fallback.provider) : null)),
    }),
    section({
      id: "profile.name", label: "Your name", help: "What bots call you.", where: "about-you", synonyms: ["my name", "name", "profile", "about me"],
      value: z.string().trim().max(200), allowed: "your name, or empty to clear", current: () => cfg().profile?.name ?? "", patch: (name) => ({ profile: { name } }),
    }),
    section({
      id: "profile.email", label: "Your email", help: "Your email address, for bots that write on your behalf. It stays on this computer.", where: "about-you", synonyms: ["email", "my email", "profile"],
      value: z.union([z.literal(""), z.string().trim().email().max(320)]), allowed: "an email address, or empty to clear", current: () => cfg().profile?.email ?? "", patch: (email) => ({ profile: { email } }),
    }),
    section({
      id: "profile.aboutMe", label: "About you", help: "What every bot knows about you.", where: "about-you", synonyms: ["about me", "about you", "profile", "bio"],
      value: z.string().max(4000), allowed: "text up to 4000 characters, or empty to clear", current: () => cfg().profile?.aboutMe ?? "", read: () => cfg().profile?.aboutMe ?? "",
      patch: (aboutMe) => ({ profile: { aboutMe } }), says: (text) => (text ? `Tell every bot this about you: ${quoted(text)}` : "Clear what every bot knows about you"),
      confirm: (text) => (text !== (cfg().profile?.aboutMe ?? "") ? { code: "standingRule" } : null),
      review: (text) => ({ before: cfg().profile?.aboutMe ?? "", after: text }),
    }),
    section({
      id: "bots.everyBotRules", label: "Rules for every bot", help: "Instructions every bot follows, ahead of its own.", where: "about-you", synonyms: ["rules", "rules for every bot", "instructions", "every bot"],
      value: z.string().max(4000), allowed: "text up to 4000 characters, or empty to clear", current: () => cfg().everyBotRules ?? "", read: () => cfg().everyBotRules ?? "",
      patch: (everyBotRules) => ({ everyBotRules }), says: (text) => (text ? `Make every bot follow: ${quoted(text)}` : "Clear the rules every bot follows"),
      confirm: (text) => (text !== (cfg().everyBotRules ?? "") ? { code: "standingRule" } : null),
      review: (text) => ({ before: cfg().everyBotRules ?? "", after: text }),
    }),
    section({
      id: "bots.newBotEffort", label: "Effort for new bots", help: "The reasoning effort a new bot starts with when its model names none; null uses the engine's own.", where: "new-bots",
      synonyms: ["effort", "reasoning", "new bots", "thinking"], value: z.enum(EFFORT_LEVELS).nullable(), allowed: `${EFFORT_LEVELS.join(", ")}, or null`,
      current: () => cfg().newBots?.effort ?? null, patch: (effort) => ({ newBots: { effort } }),
    }),
    section({
      id: "bots.newBotTemplate", label: "New-bot template", help: "Everything a new bot starts with (profile, model, approval level, skills), as the new-bot dialog saves it. get shows the current template.", where: "new-bots",
      synonyms: ["new bots", "defaults", "template", "preset"], value: withoutKeys(F.newBotDefaults.unwrap()), allowed: "the whole template object, as get shows it",
      current: () => cfg().newBotDefaults, patch: (newBotDefaults) => ({ newBotDefaults }),
      says: (template) => `Replace the template every new bot starts from with: ${display(visible(template)).slice(0, 400)}`,
      confirm: () => ({ code: "newBots" }),
      review: (template) => ({ before: cfg().newBotDefaults ? JSON.stringify(visible(cfg().newBotDefaults), null, 2) : "", after: JSON.stringify(visible(template), null, 2) }),
    }),
    section({
      id: "bots.keepWarm", label: "Keep caches warm", help: "After a turn, keep each bot's prompt cache warm so its next reply is faster and cheaper; it costs a few tokens.", where: "limits",
      synonyms: ["keep warm", "cache", "prompt cache"], value: F.cacheKeepWarm.unwrap(), allowed: '{"enabled":true|false,"windowMinutes"?:15-1440}',
      current: () => cfg().cacheKeepWarm ?? { enabled: false }, patch: (cacheKeepWarm) => ({ cacheKeepWarm }),
      says: ({ enabled, windowMinutes }) => (enabled ? `Keep prompt caches warm for ${windowMinutes ?? DEFAULT_WINDOW_MINUTES} minutes after each turn (spends tokens)` : "Stop keeping prompt caches warm"),
    }),
    feature("bots.skillAuthoring", "Bots write their own skills", "Bots may draft skills for your review.", "early", ["skills", "write skills", "early", "experimental"], "skillAuthoring", true,
      "Let bots draft skills for your review", "Stop bots drafting skills"),
    section({
      id: "bots.skillReview", label: "Skill review", help: "The bot's engine reviews long conversations and updates its learned skills, every so many tool steps.", where: "early",
      synonyms: ["skill review", "learned skills", "early"], value: z.object({ enabled: z.boolean(), steps: z.number().int().min(3).max(100).optional() }).strict(), allowed: '{"enabled":true|false,"steps"?:3-100}',
      current: () => ({ enabled: cfg().features?.skillReview === true, ...(cfg().features?.skillReviewSteps ? { steps: cfg().features?.skillReviewSteps } : {}) }),
      patch: ({ enabled, steps }) => ({ features: { skillReview: enabled, ...(steps ? { skillReviewSteps: steps } : {}) } }),
      says: ({ enabled, steps }) => (enabled ? `Let each bot's engine review long conversations${steps ? ` every ${steps} tool steps` : ""} and update its skills` : "Stop reviewing conversations for skills"),
    }),
    section({
      id: "bots.shareLearnedSkills", label: "Share learned skills", help: "Whether a skill one bot learns goes to the shared library: off, ask you first, or automatically.", where: "early",
      synonyms: ["share skills", "skills library", "learned skills"], value: z.enum(["off", "ask", "auto"]), allowed: "off, ask or auto",
      current: () => cfg().features?.shareLearnedSkills ?? "off", patch: (shareLearnedSkills) => ({ features: { shareLearnedSkills } }),
    }),
    section({
      id: "threads.eventLogMaxBytes", label: "Thread log size limit", help: "The most bytes each conversation's event log keeps; null keeps up to 256 MiB, the default ceiling.", where: "storage",
      synonyms: ["log size", "storage", "event log", "cleanup"], value: z.number().int().min(MIN_THREAD_EVENT_LOG_BYTES).max(MAX_THREAD_EVENT_LOG_BYTES).nullable(),
      allowed: `${MIN_THREAD_EVENT_LOG_BYTES} to ${MAX_THREAD_EVENT_LOG_BYTES} bytes, or null for the default ceiling (256 MiB)`,
      current: () => cfg().threads?.eventLogMaxBytes ?? null, read: () => display(cfg().threads?.eventLogMaxBytes ?? "256 MiB (default ceiling)"), patch: (eventLogMaxBytes) => ({ threads: { eventLogMaxBytes } }),
      // A lower limit deletes logs at once, and Undo can't bring them back. No limit still trims at the default ceiling.
      confirm: (bytes) => (threadLogCapOrDefault(bytes) < threadLogCapOrDefault(cfg().threads?.eventLogMaxBytes ?? null) ? { code: "deletesLogs" } : null),
    }),
    section({
      id: "appearance.toolCalls", label: "Show tool calls", help: "Show each tool a bot runs in the conversation. Unset, Advanced mode shows them and Simple mode hides them.", where: "tool-calls",
      synonyms: ["tool calls", "tools", "show tools"], value: z.boolean(), allowed: "true or false",
      current: () => cfg().features?.showToolCalls ?? null,
      read: () => { const set = cfg().features?.showToolCalls; return set === undefined ? "on in Advanced mode, off in Simple mode" : display(set); },
      patch: (on: boolean) => ({ features: { showToolCalls: on } }), says: (on: boolean) => (on ? "Show each tool a bot runs in its conversation" : "Hide tool runs from conversations"),
    }),
    feature("desktops.browser", "Built-in browser", "Bots may use the built-in browser; each bot also has its own switch.", "browser", ["browser", "built-in browser"], "browser", true,
      "Let bots use the built-in browser", "Turn off the built-in browser for every bot", "browserOnAll"),
    section({
      id: "desktops.browserLocalNetwork", label: "Browser on your local network", help: "Whether bots' browsers may open sites on this computer's local network.", where: "browser",
      synonyms: ["local network", "lan", "browser sites", "intranet"], value: z.boolean(), allowed: "true or false",
      current: () => cfg().browserEngine?.egress?.localNetwork === true, patch: (localNetwork) => ({ browserEngine: { egress: { localNetwork } } }),
      says: (on) => (on ? "Let bots' browsers open sites on your local network" : "Keep bots' browsers off your local network"),
      confirm: (on) => (on && cfg().browserEngine?.egress?.localNetwork !== true ? { code: "browserLan" } : null),
    }),
    section({
      id: "desktops.browserProxy", label: "Browser proxy", help: "An unauthenticated SOCKS5 proxy bots' browsers reach public sites through; empty sends them direct. Its address is never shown, only whether one is set.",
      where: "browser", synonyms: ["proxy", "socks", "socks5", "browser proxy"],
      value: z.string().trim().max(512).refine((text) => text === "" || parseSocks5Proxy(text) !== null, "an unauthenticated socks5://host:port address, or empty"),
      allowed: 'an unauthenticated "socks5://host:port", or "" for no proxy', current: () => cfg().browserEngine?.egress?.proxy ?? "",
      read: () => (cfg().browserEngine?.egress?.proxy ? "set" : ""), patch: (proxy) => ({ browserEngine: { egress: { proxy } } }),
      says: (proxy) => (proxy ? "Send bots' browsers to public sites through the SOCKS5 proxy you named" : "Send bots' browsers to public sites directly, with no proxy"),
      confirm: (proxy) => (proxy && proxy !== (cfg().browserEngine?.egress?.proxy ?? "") ? { code: "browserProxy" } : null),
    }),
    section({
      id: "desktops.browserEngine", label: "Browser engine", help: "What runs bots' browsers: Seira's own Chrome driver (the default where this computer has a Chrome for it) or agent-browser.", where: "browser",
      synonyms: ["browser engine", "chrome", "new browser", "agent-browser"], value: z.enum(["agent-browser", "chrome"]), allowed: "agent-browser or chrome",
      current: () => deps.browserEngine?.() ?? browserEngineChoice(cfg()) ?? "agent-browser", patch: (engine) => ({ browserEngine: { engine } }),
    }),
    feature("desktops.savedSteps", "Saved steps", "Bots may repeat saved browser steps without AI.", "saved-steps", ["saved steps", "repeat", "without ai"], "savedSteps", true,
      "Let bots repeat saved steps without AI", "Turn off saved steps"),
    section({
      id: "desktops.privateDesktop", label: "Private desktops", help: "How bots share private desktops on this computer: one shared, one per bot, or a pool; how many; and minutes before an idle one stops.", where: "desktop-kinds",
      synonyms: ["private desktop", "vm", "docker", "podman", "container", "sandbox"],
      value: nonEmpty(F.localVm.unwrap().pick({ mode: true, maxInstances: true, idleTimeoutMinutes: true }).strict()), allowed: '{"mode"?:"shared"|"per-bot"|"pool","maxInstances"?,"idleTimeoutMinutes"?}',
      current: () => cfg().localVm ?? {}, patch: (localVm) => ({ localVm }), says: (localVm) => `Private desktops: ${fields(localVm)}`,
    }),
    feature("computer.sharing", "Computer sharing", "Whether every paired device may lend its computer to bots here. Each lent folder or app is still picked and confirmed on that device.", "page:desktops",
      ["share computer", "shared computers", "lend", "lending"], "sharedComputers", false,
      "Let every paired device lend its computer to bots here, not only your own. A lent folder can be used to reach a shell", "Stop every device, your own included, lending its computer to bots here", "lending"),
    writable({
      id: "desktops.browserProfiles", label: "Browser profiles", help: "Named browser profiles bots use, each keeping its own logins. Send the full list; leave out id for a new one. Removing one deletes its logins, so only the user does that.",
      where: "browser", synonyms: ["browser profiles", "profiles", "my chrome", "logins"],
      value: z.array(z.object({ id: z.string().regex(/^[a-z0-9-]{1,80}$/).optional(), name: z.string().trim().min(1).max(40), browser: z.literal("chrome").optional() }).strict()).max(20),
      allowed: '[{"id"?,"name","browser"?:"chrome"}]; "chrome" uses your own running Chrome',
      current: () => (cfg().browserProfiles ?? []).map(({ id, name, browser }) => ({ id, name, ...(browser ? { browser } : {}) })),
      read: () => (cfg().browserProfiles ?? []).map((profile) => `${profile.id}: ${profile.name}${profile.browser ? " (your Chrome)" : ""}`).join("; "),
      describe: (next: BrowserProfileChange[]) => {
        const current = cfg().browserProfiles ?? [];
        const gone = current.find((profile) => !next.some((wanted) => wanted.id === profile.id));
        if (gone) return { refusal: `Removing the browser profile "${gone.name}" deletes its saved logins, so only the user does that, in Settings → Desktops & browser. Send every current profile.` };
        const unknown = next.find((wanted) => wanted.id && !current.some((profile) => profile.id === wanted.id));
        if (unknown) return { refusal: `No browser profile has the id ${unknown.id}. Leave out id for a new profile.` };
        const where = (profile: BrowserProfileChange) => (profile.browser ? "your own running Chrome, with its logins" : "the built-in browser");
        const lines = next.flatMap((wanted) => {
          const before = current.find((profile) => profile.id === wanted.id);
          if (!before) return [`add the profile "${wanted.name}" on ${where(wanted)}`];
          return [...(before.name !== wanted.name ? [`rename "${before.name}" to "${wanted.name}"`] : []), ...(Boolean(before.browser) !== Boolean(wanted.browser) ? [`move "${wanted.name}" to ${where(wanted)}`] : [])];
        });
        return lines.length ? { change: `Browser profiles: ${lines.join("; ")}` } : { refusal: "That list is the same as the current one." };
      },
      confirm: (next: BrowserProfileChange[]) => {
        const current = cfg().browserProfiles ?? [];
        return next.some((wanted) => wanted.browser === "chrome" && !current.find((profile) => profile.id === wanted.id)?.browser) ? { code: "ownChrome" } : null;
      },
      write: (next: BrowserProfileChange[]) => {
        const current = (cfg().browserProfiles ?? []).map(({ id, name, browser }) => ({ id, name, ...(browser ? { browser } : {}) }));
        const browserProfiles = next.map((profile) => ({ ...profile, id: profile.id ?? `profile-${randomUUID().replaceAll("-", "")}` }));
        return deps.saveConfig({ browserProfiles, expectedBrowserProfiles: current });
      },
    }),
    writable({
      id: "bots.awake", label: "Bots kept awake", help: "On a Starter Cloud, which bots stay awake past the plan's limit; the rest pause. Send exactly as many as the plan keeps.", where: "page:bots",
      synonyms: ["awake", "paused bots", "starter", "limit"], value: z.array(z.string().regex(/^[\w-]{1,120}$/)).min(1).max(100), allowed: "a list of bot ids",
      current: awakeNow, read: () => (deps.paused().length ? `awake: ${awakeNow().map(botName).join(", ")}` : ""), describe: (ids: string[]) => { const missing = ids.find((id) => !botName(id)); return missing ? { refusal: `No bot has the id ${missing}. Use list_bots for the ids.` } : { change: `Keep ${ids.map(botName).join(", ")} awake; your other bots pause` }; },
      write: (awake: string[]) => deps.call("starterAwake", "POST", "/api/starter/awake", { awake }),
    }),
    writable({
      id: "skills.library", label: "Skills library", help: "Turn a library skill on or off, or give it to every bot. Library skills are listed in Settings.", where: "skills",
      synonyms: ["skills", "skill library", "library", "every bot skill"],
      value: z.object({ name: z.string().regex(/^[a-z0-9-]{1,64}$/), enabled: z.boolean().optional(), everyBot: z.boolean().optional() }).strict().refine((value) => (value.enabled === undefined) !== (value.everyBot === undefined), "send enabled or everyBot, one of them"),
      allowed: '{"name","enabled":true|false} or {"name","everyBot":true|false}', read: () => "",
      current: async ({ name, enabled }: { name: string; enabled?: boolean }) => {
        const skill = (await libraryList()).find((one) => one.name === name);
        return skill ? (enabled !== undefined ? { name, enabled: skill.enabled } : { name, everyBot: skill.everyBot }) : undefined;
      },
      describe: ({ name, enabled, everyBot }: { name: string; enabled?: boolean; everyBot?: boolean }) => ({ change: enabled !== undefined ? `${enabled ? "Turn on" : "Turn off"} the library skill ${name}` : `${everyBot ? "Give" : "Stop giving"} the library skill ${name} to every bot` }),
      write: ({ name, ...change }: { name: string; enabled?: boolean; everyBot?: boolean }) => deps.call("skills", "PATCH", `/api/skills-library/${name}`, change),
    }),
    writable({
      id: "bots.skills", label: "A bot's library skills", help: "Which library skills one bot uses. Send the full list.", where: "bot-settings", synonyms: ["skills", "assign skills", "bot skills"],
      value: z.object({ botId: z.string().regex(/^[\w-]{1,120}$/), skills: z.array(z.string().min(1).max(64)).max(200) }).strict(), allowed: '{"botId","skills":[names]}', read: () => "",
      current: ({ botId }: { botId: string }) => { const bot = deps.bots().find((one) => one.id === botId); return bot ? { botId, skills: bot.assignedSkills ?? [] } : undefined; },
      describe: ({ botId, skills }: { botId: string; skills: string[] }) => { const name = botName(botId); return name ? { change: skills.length ? `Give ${name} the library skills ${skills.join(", ")}` : `Take every library skill from ${name}` } : { refusal: `No bot has the id ${botId}. Use list_bots for the ids.` }; },
      write: ({ botId, skills }: { botId: string; skills: string[] }) => deps.call("skills", "PUT", `/api/bots/${encodeURIComponent(botId)}/skills-library`, { skills }),
    }),
    writable({
      id: "voice.provider", label: "Voice provider", help: "Which service speaks bots' voice replies, voice notes and call speech.", where: "bot-settings",
      synonyms: ["voice", "tts", "speech", "text to speech", "elevenlabs", "fish audio", "gemini", "grok", "openai", "deepseek", "chatterbox", "system voice"],
      value: voiceProvider.or(z.object({ provider: voiceProvider, voice: z.string(), model: z.string() }).strict()), allowed: `one of ${voiceProvider.options.join(", ")}`,
      current: (): VoiceState => ({ provider: cfg().tts?.provider ?? "elevenlabs", voice: cfg().tts?.voice ?? "", model: cfg().tts?.model ?? "" }),
      read: () => cfg().tts?.provider ?? "elevenlabs",
      write: (value: VoiceProvider | VoiceState) => deps.saveConfig({ tts: typeof value === "string" ? { provider: value } : { provider: value.provider, voice: value.voice, model: value.model } }),
      confirm: (value: VoiceProvider | VoiceState) => {
        const next = typeof value === "string" ? value : value.provider;
        if (next === (cfg().tts?.provider ?? "elevenlabs")) return null;
        if (CLOUD_VOICES[next]) return { code: "dataTo", params: { provider: CLOUD_VOICES[next]! } };
        // Chatterbox sends the text to the address saved for it: only a loopback address stays on this computer.
        const host = voiceHost(value, cfg().tts?.baseUrl);
        return host && !isLoopbackHost(host) ? { code: "dataTo", params: { provider: host } } : null;
      },
      // The card names this host, so Apply refuses when the saved address moved to another one after the card was shown.
      destination: (value: VoiceProvider | VoiceState) => voiceHost(value, cfg().tts?.baseUrl),
      more: () => ({ providers: Object.fromEntries(voiceProvider.options.map((provider) => [provider, `needs ${VOICE_NEEDS[provider]}`])), help: "Changing the provider resets the voice and model to that provider's defaults. A provider that needs a key has its own entry: set it with no value and a secure card asks the user." }),
    }),
    section({
      id: "decisions.retentionDays", label: "Approval history", help: "How many days Seira keeps the record of what bots were allowed or refused to do.", where: "storage",
      synonyms: ["approval history", "decision log", "audit", "audit log", "retention", "keep history", "history", "delete old"],
      value: z.number().int().min(1).max(3650), allowed: "1 to 3650 days",
      current: () => cfg().decisions?.retentionDays ?? null, read: () => `${decisionRetentionDays(cfg().decisions?.retentionDays)} days`,
      patch: (retentionDays) => ({ decisions: { retentionDays } }), says: (days) => `Keep approval history for ${days} days`,
      refuse: () => (decisionRetentionPinned() !== null ? "How long approval history is kept is fixed by this server's setup, so it can't be changed here. Tell the person in one line." : null),
      confirm: (days) => (days < decisionRetentionDays(cfg().decisions?.retentionDays) ? { code: "deletesHistory", params: { days: String(days) } } : null),
    }),
    section({
      id: "memory.upkeep", label: "Memory upkeep timing", help: "How long a conversation stays quiet before bots note new facts from it, and the hour each night when bots tidy memory.", where: "bot-settings",
      synonyms: ["memory", "upkeep", "tidy", "quiet time", "notice facts", "capture", "nightly"],
      value: memoryUpkeep, allowed: '{"captureQuietMs"?: 1000 to 86400000, "tidyHour"?: 0 to 23}',
      // Unset fields read as null, so Undo clears what the change set.
      current: () => ({ captureQuietMs: cfg().memory?.captureQuietMs ?? null, tidyHour: cfg().memory?.tidyHour ?? null }),
      read: () => `${Math.round((cfg().memory?.captureQuietMs ?? DEFAULT_CAPTURE_QUIET_MS) / 60_000)} minutes quiet, tidy at ${String(cfg().memory?.tidyHour ?? DEFAULT_TIDY_HOUR).padStart(2, "0")}:00`,
      patch: (memory) => ({ memory }),
      says: ({ captureQuietMs, tidyHour }) => [
        ...(captureQuietMs !== undefined ? [`bots note new facts after a conversation is quiet for ${Math.max(1, Math.round(captureQuietMs / 60_000))} minutes`] : []),
        ...(tidyHour !== undefined ? [`bots tidy memory at ${String(tidyHour).padStart(2, "0")}:00`] : []),
      ].join("; ").replace(/^./, (letter) => letter.toUpperCase()),
    }),
  ];
}
