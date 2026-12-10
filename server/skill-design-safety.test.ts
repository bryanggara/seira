import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ROOT = join(process.cwd(), "skills");

interface Reply {
  status: number;
  body: string;
  type: string | undefined;
}

describe.each(["app-mockups", "whiteboard"])("%s preview server", (skill) => {
  let base: string;
  let outside: string;
  let child: ChildProcess | undefined;
  let port = 0;

  const start = async (folder = base) => {
    child = spawn(process.execPath, [join(ROOT, skill, "serve.mjs"), folder, "0"], { stdio: ["ignore", "pipe", "pipe"] });
    const line = await new Promise<string>((resolve, reject) => {
      child?.stdout?.once("data", (data) => resolve(String(data)));
      child?.once("error", reject);
      child?.once("exit", () => reject(new Error("server exited")));
    });
    port = Number(new URL(line.trim()).port);
  };

  const get = (path: string, o: { method?: string; host?: string } = {}) =>
    new Promise<Reply>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path, method: o.method ?? "GET", headers: o.host ? { host: o.host } : {}, timeout: 5000 }, (res) => {
        const parts: Buffer[] = [];
        res.on("data", (part) => parts.push(part));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts).toString("utf8"), type: res.headers["content-type"] }));
      });
      req.on("timeout", () => req.destroy(new Error("request timed out")));
      req.on("error", reject);
      req.end();
    });

  beforeEach(() => {
    const parent = mkdtempSync(join(tmpdir(), "skill-serve-"));
    base = join(parent, "site");
    outside = join(parent, "outside");
    mkdirSync(base);
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.txt"), "SECRET");
    writeFileSync(join(base, "page.txt"), "hello");
  });

  afterEach(() => {
    child?.kill("SIGKILL");
    child = undefined;
    rmSync(join(base, ".."), { recursive: true, force: true });
  });

  it("serves a file with its content type, and answers HEAD without a body", async () => {
    await start();
    const reply = await get("/page.txt");
    expect(reply).toMatchObject({ status: 200, body: "hello", type: "text/plain; charset=utf-8" });
    const head = await get("/page.txt", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.body).toBe("");
  });

  it("never leaves the folder through dot segments", async () => {
    await start();
    for (const path of ["/%2e%2e/outside/secret.txt", "/%2e%2e/%2e%2e/etc/passwd", "/..%5coutside%5csecret.txt", "/%5c..%5coutside%5csecret.txt", "/..%2foutside%2fsecret.txt"]) {
      const reply = await get(path);
      expect([403, 404], path).toContain(reply.status);
      expect(reply.body, path).not.toContain("SECRET");
    }
  });

  it("refuses a symlink that points outside the folder", async () => {
    symlinkSync(join(outside, "secret.txt"), join(base, "link.txt"));
    symlinkSync(outside, join(base, "linkdir"));
    await start();
    for (const path of ["/link.txt", "/linkdir/secret.txt", "/linkdir/"]) {
      const reply = await get(path);
      expect(reply.status, path).toBe(403);
      expect(reply.body, path).not.toContain("SECRET");
    }
  });

  it("serves a symlink that stays inside the folder", async () => {
    symlinkSync(join(base, "page.txt"), join(base, "alias.txt"));
    await start();
    expect((await get("/alias.txt")).body).toBe("hello");
  });

  it("answers a bad escape with 400 and keeps serving", async () => {
    await start();
    expect((await get("/%E0%A4%A")).status).toBe(400);
    expect((await get("/%00")).status).toBe(400);
    expect((await get("/page.txt")).status).toBe(200);
  });

  it.skipIf(process.platform === "win32")("refuses a FIFO without hanging", async () => {
    execFileSync("mkfifo", [join(base, "pipe")]);
    await start();
    expect((await get("/pipe")).status).toBe(403);
    expect((await get("/page.txt")).status).toBe(200);
  });

  const refused = (folder: string, home?: string) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const proc = spawn(process.execPath, [join(ROOT, skill, "serve.mjs"), folder, "0"], { env: { ...process.env, HOME: home ?? process.env.HOME, USERPROFILE: home ?? process.env.USERPROFILE }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      proc.stdout.on("data", (part) => (stdout += part));
      proc.stderr.on("data", (part) => (stderr += part));
      const timer = setTimeout(() => proc.kill("SIGKILL"), 5000);
      proc.on("error", reject);
      proc.on("exit", (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
    });

  it.skipIf(process.platform === "win32")("refuses to serve the filesystem root", async () => {
    const result = await refused("/");
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("new folder");
  });

  it("refuses to serve the home folder or a folder that holds it", async () => {
    const home = join(base, "home");
    mkdirSync(home);
    for (const folder of [home, base]) {
      const result = await refused(folder, home);
      expect(result.code, folder).toBe(1);
      expect(result.stdout, folder).toBe("");
    }
  });

  it("refuses a path that is not a folder", async () => {
    const result = await refused(join(base, "page.txt"));
    expect(result.code).toBe(1);
  });

  it("answers only GET and HEAD", async () => {
    await start();
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) expect((await get("/page.txt", { method })).status, method).toBe(405);
  });

  it("accepts only a local Host header", async () => {
    await start();
    expect((await get("/page.txt", { host: "evil.test" })).status).toBe(403);
    expect((await get("/page.txt", { host: `evil.test:${port}` })).status).toBe(403);
    expect((await get("/page.txt", { host: `localhost:${port}` })).status).toBe(200);
  });

  it("escapes file names in a listing", async () => {
    writeFileSync(join(base, "<img src=x onerror=alert(1)>.txt"), "x");
    await start();
    const reply = await get("/");
    expect(reply.status).toBe(200);
    expect(reply.body).not.toContain("<img");
    expect(reply.body).toContain("&lt;img src=x onerror=alert(1)&gt;.txt");
  });

  it("serves index.html for a folder, but not an index that points outside", async () => {
    mkdirSync(join(base, "a"));
    mkdirSync(join(base, "b"));
    writeFileSync(join(base, "a", "index.html"), "<p>home</p>");
    symlinkSync(join(outside, "secret.txt"), join(base, "b", "index.html"));
    await start();
    expect((await get("/a/")).body).toBe("<p>home</p>");
    expect((await get("/b/")).status).toBe(403);
  });
});

interface FontModule {
  fontCacheName(family: string, weight: number | string): string;
  fontFamilyAllowed(family: unknown): boolean;
  fontFileUrlAllowed(url: string): boolean;
  ensureFonts(brand: { fonts: Record<string, string> }, outDir: string): Promise<string[]>;
}

const FONT_CSS = (...urls: string[]) => urls.map((url, i) => `@font-face { font-family: 'X'; font-weight: ${i === 0 ? 400 : 700}; src: url(${url}) format('truetype'); }`).join("\n");
const GOOD = "https://fonts.gstatic.com/s/x/a.ttf";
const GOOD2 = "https://fonts.gstatic.com/s/x/b.ttf";

describe.each([["presentations", "deck.mjs"], ["motion-video", "film.mjs"]])("%s font cache", (skill, file) => {
  let mod: FontModule;
  let parent: string;
  let out: string;
  let cache: string;
  const fetchMock = vi.fn();

  const brand = (heading: string) => ({ fonts: { heading, body: heading, hand: heading } });
  const names = (dir: string) => readdirSync(dir).sort();

  beforeEach(async () => {
    mod ??= (await import(pathToFileURL(join(ROOT, skill, file)).href)) as FontModule;
    parent = mkdtempSync(join(tmpdir(), "skill-fonts-"));
    out = join(parent, "out");
    cache = join(out, ".fonts");
    mkdirSync(out);
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    rmSync(parent, { recursive: true, force: true });
  });

  it("builds a cache name without separators or dots in the stem", () => {
    const name = mod.fontCacheName("../../x", 400);
    expect(name).toBe("x-400.ttf");
    expect(name.slice(0, -4)).not.toMatch(/[/\\.]/);
    expect(mod.fontCacheName("Plus Jakarta Sans", 700)).toBe("plusjakartasans-700.ttf");
  });

  it("refuses family names that are not plain words", () => {
    for (const family of ["../../x", "a/b", "a\\b", "a.b", "", " Inter", "a".repeat(61), "Inter;x"]) expect(mod.fontFamilyAllowed(family), family).toBe(false);
    for (const family of ["Fraunces", "Plus Jakarta Sans", "Noto Sans 2"]) expect(mod.fontFamilyAllowed(family), family).toBe(true);
  });

  it("accepts a font file only from https fonts.gstatic.com", () => {
    expect(mod.fontFileUrlAllowed(GOOD)).toBe(true);
    for (const url of ["http://fonts.gstatic.com/s/x/a.ttf", "https://fonts.gstatic.com.evil.test/s/x/a.ttf", "https://evil.test/?fonts.gstatic.com", "https://fonts.gstatic.com@evil.test/a.ttf", "https://fonts.gstatic.com:8443/a.ttf", "https://evil.test/fonts.gstatic.com/a.ttf", "file:///etc/passwd", "not a url"]) {
      expect(mod.fontFileUrlAllowed(url), url).toBe(false);
    }
  });

  it("downloads into the cache folder only, through a timed fetch", async () => {
    fetchMock.mockImplementation(async (url: string) => (String(url).includes("googleapis") ? new Response(FONT_CSS(GOOD, GOOD2)) : new Response(new Uint8Array(16))));
    const files = await mod.ensureFonts(brand("Fraunces"), out);
    expect(names(cache)).toEqual(["fraunces-400.ttf", "fraunces-700.ttf"]);
    expect(files.map((path) => path.split("/").pop()).sort()).toEqual(["fraunces-400.ttf", "fraunces-700.ttf"]);
    expect(names(parent)).toEqual(["out"]);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(["fonts.googleapis.com", "fonts.gstatic.com"]).toContain(new URL(String(url)).hostname);
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("never fetches or writes for an unsafe family", async () => {
    const files = await mod.ensureFonts(brand("../../x"), out);
    expect(files).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(names(cache)).toEqual([]);
    expect(names(parent)).toEqual(["out"]);
  });

  it("skips font file URLs outside fonts.gstatic.com", async () => {
    fetchMock.mockImplementation(async () => new Response(FONT_CSS("http://fonts.gstatic.com/a.ttf", "https://fonts.gstatic.com.evil.test/b.ttf")));
    expect(await mod.ensureFonts(brand("Fraunces"), out)).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(names(cache)).toEqual([]);
  });

  it("refuses a font file above 5 MB and leaves no partial file", async () => {
    fetchMock.mockImplementation(async (url: string) => (String(url).includes("googleapis") ? new Response(FONT_CSS(GOOD, GOOD2)) : new Response(new Uint8Array(6 * 1024 * 1024))));
    expect(await mod.ensureFonts(brand("Fraunces"), out)).toEqual([]);
    expect(names(cache)).toEqual([]);
  });

  it("refuses a font file that declares more than 5 MB", async () => {
    fetchMock.mockImplementation(async (url: string) => (String(url).includes("googleapis") ? new Response(FONT_CSS(GOOD)) : new Response("x", { headers: { "content-length": String(6 * 1024 * 1024) } })));
    expect(await mod.ensureFonts(brand("Fraunces"), out)).toEqual([]);
    expect(names(cache)).toEqual([]);
  });

  it("refuses a stylesheet above 200 KB", async () => {
    fetchMock.mockImplementation(async () => new Response(`${FONT_CSS(GOOD)}${" ".repeat(201 * 1024)}`));
    expect(await mod.ensureFonts(brand("Fraunces"), out)).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(names(cache)).toEqual([]);
  });

  it("does not write through a symlink in the cache folder", async () => {
    mkdirSync(cache);
    const target = join(parent, "target.txt");
    writeFileSync(target, "keep");
    symlinkSync(target, join(cache, "fraunces-400.ttf"));
    fetchMock.mockImplementation(async (url: string) => (String(url).includes("googleapis") ? new Response(FONT_CSS(GOOD, GOOD2)) : new Response(new Uint8Array(16))));
    await mod.ensureFonts(brand("Fraunces"), out);
    expect(readdirSync(parent).includes("target.txt")).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("keep");
  });

  const download = () => fetchMock.mockImplementation(async (url: string) => (String(url).includes("googleapis") ? new Response(FONT_CSS(GOOD, GOOD2)) : new Response(new Uint8Array(16))));

  it("refuses a cache folder that is a symlink to another folder", async () => {
    const elsewhere = join(parent, "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, cache);
    download();
    expect(await mod.ensureFonts(brand("Fraunces"), out)).toEqual([]);
    expect(readdirSync(elsewhere)).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("NOTICE fonts not downloaded");
  });

  it("does not use a cached entry that is a symlink", async () => {
    mkdirSync(cache);
    const target = join(parent, "target.ttf");
    writeFileSync(target, "font");
    symlinkSync(target, join(cache, "fraunces-400.ttf"));
    writeFileSync(join(cache, "fraunces-700.ttf"), "font");
    download();
    await mod.ensureFonts(brand("Fraunces"), out);
    expect(fetchMock).toHaveBeenCalled();
    expect(readFileSync(target, "utf8")).toBe("font");
  });

  it("does not use a cached entry that is empty or above the limit", async () => {
    mkdirSync(cache);
    writeFileSync(join(cache, "fraunces-400.ttf"), "");
    writeFileSync(join(cache, "fraunces-700.ttf"), "font");
    truncateSync(join(cache, "fraunces-700.ttf"), 5 * 1024 * 1024 + 1);
    download();
    const files = await mod.ensureFonts(brand("Fraunces"), out);
    expect(fetchMock).toHaveBeenCalled();
    expect(files).toHaveLength(2);
    expect(readFileSync(join(cache, "fraunces-400.ttf")).length).toBe(16);
  });

  it("uses a valid cached entry without a download", async () => {
    mkdirSync(cache);
    writeFileSync(join(cache, "fraunces-400.ttf"), "font");
    writeFileSync(join(cache, "fraunces-700.ttf"), "font");
    expect(await mod.ensureFonts(brand("Fraunces"), out)).toHaveLength(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

it("loads roughjs with an integrity check", () => {
  const html = readFileSync(join(ROOT, "whiteboard", "board.html"), "utf8");
  const tag = html.match(/<script[^>]*roughjs[^>]*>/)?.[0] ?? "";
  expect(tag).toMatch(/integrity="sha384-[A-Za-z0-9+/=]+"/);
  expect(tag).toContain('crossorigin="anonymous"');
});
