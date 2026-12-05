// Screenshots of the composer's : list for seira-bot/seira#997, taken in an isolated fixture (fake engine, test bot
// "Pepper", throwaway data directory), following docs/verification/chat-ui.md and mobile-code-blocks-ui.e2e.test.ts.
// EMOJI_SHOTS_SIDE is "before" (the parent commit, no list) or "after" (the pull request commit).
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlSeira, type VerificationServer } from "../control-seira.ts";
import { waitForExit } from "../../server/testing/cleanup.ts";
import { ensureUiBrowser } from "./control-seira-ui.ts";
import { fixtureApi, mountPreview, type MountedPreview } from "./preview-fixture.ts";
import { NOTICES } from "../../src/lib/notices.ts";

const SIDE = process.env.EMOJI_SHOTS_SIDE === "before" ? "before" : "after";
const OUT = process.env.EMOJI_SHOTS_DIR || join(process.cwd(), ".seira-scratch", "emoji-shots");
const TEXT = "Looks good, ship it :fi";
const RTL_TEXT = "نعم، أرسلها :fi";
const BOX = `document.querySelector('textarea[aria-label="Message Pepper"]')`;
const LIST = `document.querySelector('[role="listbox"][data-ui="composer.emoji"]:not([inert])')`;
const ANY_LIST = `document.querySelector('[role="listbox"][data-ui="composer.emoji"]')`;

async function connect(url: string) {
  const socket = new WebSocket(url);
  const pending = new Map<number, { resolve(value: any): void; reject(error: Error): void }>();
  let next = 0;
  socket.addEventListener("message", event => {
    const value = JSON.parse(String(event.data));
    const waiting = pending.get(value.id);
    if (!waiting) return;
    pending.delete(value.id);
    if (value.error) waiting.reject(new Error(value.error.message));
    else waiting.resolve(value.result);
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { socket.close(); reject(new Error("Chrome connection timed out")); }, 20_000);
    socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("Chrome connection failed")); }, { once: true });
  });
  return {
    close() { socket.close(); },
    request(method: string, params: unknown = {}, sessionId?: string): Promise<any> {
      const id = ++next;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Chrome ${method} timed out`)); }, 30_000);
        pending.set(id, { resolve(value) { clearTimeout(timer); resolve(value); }, reject(error) { clearTimeout(timer); reject(error); } });
        socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      });
    },
  };
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

it(`shoots the : list (${SIDE})`, async () => {
  let fixture: VerificationServer | undefined;
  let preview: MountedPreview | undefined;
  let chrome: ChildProcess | undefined;
  let cdp: Awaited<ReturnType<typeof connect>> | undefined;
  mkdirSync(OUT, { recursive: true });
  const receipt: Record<string, any> = { side: SIDE, text: TEXT, shots: [], errors: [] };
  const save = () => writeFileSync(join(OUT, `receipt-${SIDE}.json`), JSON.stringify(receipt, null, 2));
  try {
    const tools = await ensureUiBrowser();
    if (!tools.chrome) throw new Error("This recipe needs the pinned Chrome for Testing");
    fixture = await launchVerificationServer({ ...process.env });
    const api = fixtureApi(fixture.info.url);
    await api("PATCH", "/api/config", { language: "en" });
    const { bots } = await api("GET", "/api/bots");
    for (const bot of bots.filter((bot: { defaultBot?: unknown }) => bot.defaultBot)) await api("PATCH", `/api/bots/${bot.id}`, { welcomed: true });
    await runControlSeira(["new-bot", "--name", "Pepper", "--url", fixture.info.url]);
    preview = await mountPreview(fixture, { entry: "/scripts/testing/threads-preview.tsx", route: "/__emoji.html", title: "Isolated emoji list", logLevel: "warn" });
    const profile = join(fixture.info.dataDir, "chrome");
    mkdirSync(profile, { recursive: true });
    const mouse = "--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2";
    chrome = spawn(tools.chrome, ["--headless=new", "--no-sandbox", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--password-store=basic", "--use-mock-keychain", "--font-render-hinting=none", mouse, "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], {
      env: { PATH: process.env.PATH, HOME: fixture.info.dataDir }, stdio: "ignore",
    });
    const portFile = join(profile, "DevToolsActivePort");
    await expect.poll(() => existsSync(portFile), { timeout: 30_000 }).toBe(true);
    const [port, endpoint] = readFileSync(portFile, "utf8").trim().split("\n");
    cdp = await connect(`ws://127.0.0.1:${port}${endpoint}`);
    const target = await cdp.request("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.request("Target.attachToTarget", { targetId: target.targetId, flatten: true });
    const request = (method: string, params: unknown = {}) => cdp!.request(method, params, sessionId);
    const evaluate = async (expression: string) => {
      const response = await request("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
      return response.result.value;
    };
    const frames = () => evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`);
    const shoot = async (name: string, clip?: { x: number; y: number; width: number; height: number }) => {
      const shot = await request("Page.captureScreenshot", { format: "png", ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
      writeFileSync(join(OUT, name), Buffer.from(shot.data, "base64"));
    };
    const geometry = () => evaluate(`(() => {
      const rect = element => { if (!element) return null; const r = element.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom) }; };
      const box = ${BOX};
      return { width: innerWidth, height: innerHeight, value: box?.value ?? null, box: rect(box), list: rect(${LIST}),
        options: Array.from(document.querySelectorAll('[data-ui="composer.emoji"] [role="option"]')).map(one => one.textContent),
        skin: document.documentElement.dataset.skin ?? null, coarse: matchMedia('(pointer:coarse)').matches };
    })()`);
    await request("Page.enable");
    await request("Runtime.enable");
    await request("Animation.enable");
    await request("Page.addScriptToEvaluateOnNewDocument", { source: `try { for (const notice of ${JSON.stringify(NOTICES)}) localStorage.setItem(notice, "1"); } catch {}` });
    await request("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await request("Page.navigate", { url: preview.previewUrl });
    await expect.poll(() => evaluate(`Boolean(${BOX})`), { timeout: 120_000 }).toBe(true);

    // Page.reload answers before the new page loads, and the app shows "Connecting to your bots" before the composer,
    // so wait for a fresh page whose message box has stayed in place for a second.
    const settled = async () => {
      let since = 0;
      await expect.poll(async () => {
        const ready = await evaluate(`!window.__emojiShotsStale && document.readyState === "complete" && Boolean(${BOX})`).catch(() => false);
        if (!ready) since = 0;
        else if (!since) since = Date.now();
        return ready && Date.now() - since >= 1_000;
      }, { timeout: 60_000, interval: 250 }).toBe(true);
    };
    const typeQuery = async (text = TEXT) => {
      await settled();
      await evaluate(`(() => { const box = ${BOX}; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, ''); box.dispatchEvent(new Event('input', { bubbles: true })); box.focus(); return true; })()`);
      await frames();
      await request("Input.insertText", { text });
      if (SIDE === "after") await expect.poll(() => evaluate(`Boolean(${LIST})`), { timeout: 10_000 }).toBe(true);
      await pause(500);
      await frames();
    };
    const setUp = async (skin: string, advanced: boolean) => {
      await evaluate(`localStorage.setItem('seira-skin', '${skin}'); localStorage.setItem('seira-advanced-mode', '${advanced ? "1" : "0"}'); true`);
      await evaluate(`window.__emojiShotsStale = true`);
      await request("Page.reload");
      await settled();
    };
    const pass = async (width: number, height: number, touch: boolean) => {
      if (touch) await request("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
      await request("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: touch ? 2 : 1, mobile: touch });
      for (const skin of ["midnight", "daylight"]) {
        for (const advanced of [false, true]) {
          const name = `${SIDE}-${skin}-${advanced ? "advanced" : "simple"}-${width}`;
          try {
            await setUp(skin, advanced);
            await typeQuery();
            const layout = await geometry();
            await shoot(`${name}.png`);
            receipt.shots.push({ name, ...layout });
            if (SIDE === "after") {
              expect(layout.options[0]).toContain("🔥");
              expect(layout.list.left).toBeGreaterThanOrEqual(0);
              expect(layout.list.right).toBeLessThanOrEqual(width);
              expect(layout.list.top).toBeGreaterThanOrEqual(0);
              expect(layout.list.bottom).toBeLessThanOrEqual(layout.box.bottom);
            } else {
              expect(await evaluate(`Boolean(${ANY_LIST})`)).toBe(false);
            }
            if (SIDE === "after" && touch && skin === "midnight" && !advanced) {
              const point = await evaluate(`(() => { const r = ${LIST}.querySelector('[role="option"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
              await request("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
              await request("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
              await expect.poll(() => evaluate(`${BOX}.value`), { timeout: 5_000 }).toBe("Looks good, ship it 🔥");
              await pause(500);
              await shoot(`${name}-tapped.png`);
              receipt.tapped = await geometry();
            }
          } catch (error) {
            receipt.errors.push({ name, error: String(error) });
            await shoot(`${name}-error.png`).catch(() => {});
          }
          save();
        }
      }
    };

    await pass(1440, 900, false);
    if (SIDE === "after") {
      await setUp("midnight", false);
      await request("Animation.setPlaybackRate", { playbackRate: 0.25 });
      await settled();
      const box = (await geometry()).box;
      const clip = { x: Math.max(0, box.left - 40), y: Math.max(0, box.top - 360), width: Math.min(900, 1440 - Math.max(0, box.left - 40)), height: Math.min(420, box.bottom + 20 - Math.max(0, box.top - 360)) };
      mkdirSync(join(OUT, "clip"), { recursive: true });
      let frame = 0;
      const record = async (ms: number) => {
        const until = Date.now() + ms;
        while (Date.now() < until) await shoot(join("clip", `frame-${String(frame++).padStart(3, "0")}.png`), clip);
      };
      await evaluate(`(() => { const box = ${BOX}; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, 'Looks good, ship it'); box.dispatchEvent(new Event('input', { bubbles: true })); box.focus(); box.setSelectionRange(box.value.length, box.value.length); return true; })()`);
      await record(600);
      for (const piece of [" ", ":", "f", "i"]) { await request("Input.insertText", { text: piece }); await record(250); }
      await record(1200);
      await request("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await request("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await record(1500);
      receipt.clip = { frames: frame, clip, playbackRate: 0.25 };
      await request("Animation.setPlaybackRate", { playbackRate: 1 });
    }
    // One right-to-left draft: the list should end at the caret and stay inside the window.
    await request("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    try {
      await setUp("midnight", false);
      await typeQuery(RTL_TEXT);
      const layout = await geometry();
      await shoot(`${SIDE}-midnight-simple-1440-rtl.png`);
      receipt.rtl = { direction: await evaluate(`getComputedStyle(${BOX}).direction`), ...layout };
      if (SIDE === "after") {
        expect(layout.options[0]).toContain("🔥");
        expect(layout.list.left).toBeGreaterThanOrEqual(0);
        expect(layout.list.right).toBeLessThanOrEqual(1440);
        expect(layout.list.bottom).toBeLessThanOrEqual(layout.box.bottom);
      } else {
        expect(await evaluate(`Boolean(${ANY_LIST})`)).toBe(false);
      }
    } catch (error) {
      receipt.errors.push({ name: `${SIDE}-rtl`, error: String(error) });
      await shoot(`${SIDE}-midnight-simple-1440-rtl-error.png`).catch(() => {});
    }
    save();
    await pass(390, 844, true);
    save();
    expect(receipt.errors).toEqual([]);
  } finally {
    cdp?.close();
    if (chrome) await waitForExit(chrome, { signal: "SIGTERM" });
    await Promise.allSettled([preview?.close(), fixture?.close()]);
    save();
  }
}, 900_000);
