import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { VITEST_SHARDS, VITEST_WORKERS } from "./ci-scope.mjs";

interface Step {
  id?: string;
  name?: string;
  uses?: string;
  shell?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
}

interface Job {
  name?: string;
  "runs-on"?: string | string[];
  needs?: string | string[];
  if?: string;
  outputs?: Record<string, string>;
  uses?: string;
  "timeout-minutes"?: number;
  environment?: unknown;
  permissions?: Record<string, string> | string;
  strategy?: { "fail-fast"?: boolean; matrix?: { shard?: number[]; include?: Record<string, string>[]; worker?: string; runner?: string[] } };
  with?: Record<string, unknown>;
  secrets?: Record<string, string> | string;
  steps?: Step[];
}

interface Workflow {
  on: Record<string, unknown>;
  concurrency?: Record<string, string>;
  permissions?: Record<string, string>;
  jobs: Record<string, Job>;
}

const directory = new URL("../.github/workflows/", import.meta.url);
const files = readdirSync(directory).sort();
const texts = new Map(files.map((file) => [file, readFileSync(new URL(file, directory), "utf8")]));
const workflows = new Map(files.map((file) => [file, parse(texts.get(file)!) as Workflow]));
const workflow = workflows.get("ci.yml")!;
const packageFiles = files.filter((file) => /^package-[a-z0-9-]+\.yml$/.test(file));
const packageWorkflows = packageFiles.map((file) => [file, workflows.get(file)!] as const);
const IMAGE = "server-image.yml";
const NPM = "npm-publish.yml";
const MILESTONES = "milestones.yml";
const CLAIMS = "issue-claims.yml";
const SMOKE = "server-image-smoke.yml";
// Uploads the desktop snap to the Snap Store from the `snap-store` environment, when a release is published.
const SNAP = "snap-publish.yml";
// Submits the Windows Store package to the Microsoft Store from the `microsoft-store` environment, when a release is published.
const MSSTORE = "msstore-publish.yml";
// Artifact-only candidate build of the patched Windows browser engine. It never publishes and has no secret.
const VENDOR = "browser-vendor-windows.yml";
const image = workflows.get(IMAGE)!;
const smoke = workflows.get(SMOKE)!;
const LOGIN = "${{ secrets.GITHUB_TOKEN }}";
const FLAGGED = "${{ needs.gate.outputs.pass == 'false' }}";
const APPROVED_NOW = "needs.approval.result == 'success' && needs.approval.outputs.attempt == github.run_attempt";
const GATE_CLEAR = `needs.gate.result == 'success' && (needs.gate.outputs.pass == 'true' || (${APPROVED_NOW}))`;
const MAIN_REF = "github.ref == 'refs/heads/main'";
const REDISPATCH = "redispatch";
const GATE_SCRIPT = "release-gate.mjs";
const MACOS = "package-macos.yml";
const WINDOWS = "package-windows.yml";
// The automatic release. It tags, builds, attaches and publishes, and it starts the server image workflow.
const RELEASE = "release.yml";
const READ_TOKEN = "GH_TOKEN: ${{ github.token }}";
// The token of the release App, as a step output. Only RELEASE may pass it on.
const APP_TOKEN = /GH_TOKEN: \$\{\{ steps\.[a-z]+\.outputs\.token \}\}/g;
const APP_TOKEN_ACTION = "actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc";
const APP_SECRETS = { "app-id": "${{ secrets.RELEASE_APP_ID }}", "private-key": "${{ secrets.RELEASE_APP_PRIVATE_KEY }}" };
const FLATPAK_ENV = "flatpak";
const ATTACH = "attach";
const isAttach = (file: string, id: string) => (file === MACOS || file === WINDOWS) && id === ATTACH;
const isCaller = (file: string, id: string) => file === RELEASE && (id === "windows" || id === "macos");
const APPLE_SECRETS = ["MAC_CERT_P12_BASE64", "MAC_CERT_PASSWORD", "APPLE_API_KEY_P8_BASE64", "APPLE_API_KEY_ID", "APPLE_API_ISSUER_ID"];
const APPLE_PASS = Object.fromEntries(APPLE_SECRETS.map((name) => [name, `\${{ secrets.${name} }}`]));
// GitHub gives a called workflow an environment secret only when the caller passes its name. This is the one job that passes secrets.
const passesApple = (file: string, id: string) => file === RELEASE && id === "macos";
const WINDOWS_ATTACH_IF = `\${{ !cancelled() && needs.package.result == 'success' && startsWith(inputs.ref, 'v') && ${MAIN_REF} && ${GATE_CLEAR} }}`;
const WINDOWS_FILES = ["Seira-$VERSION-setup.exe", "Seira-$VERSION-setup.exe.blockmap", "latest.yml", "Seira-setup.exe", "SHA256SUMS-windows-x64.txt"];
const ATTACH_IF = `\${{ !cancelled() && needs.package.result == 'success' && needs.package.outputs.signed == 'true' && startsWith(inputs.ref, 'v') && ${MAIN_REF} && ${GATE_CLEAR} }}`;
const MAC_FILES = [
  "Seira-$VERSION-arm64.dmg", "Seira-$VERSION-x64.dmg",
  "Seira-$VERSION-arm64.zip", "Seira-$VERSION-x64.zip",
  "Seira-$VERSION-arm64.dmg.blockmap", "Seira-$VERSION-x64.dmg.blockmap",
  "Seira-$VERSION-arm64.zip.blockmap", "Seira-$VERSION-x64.zip.blockmap",
  "latest-mac.yml", "Seira.dmg", "Seira-intel.dmg", "SHA256SUMS-mac.txt",
];
const scripts = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  scripts: Record<string, string>;
}).scripts;

const stepsOf = (job: Job) => job.steps ?? [];
const allSteps = () => [...workflows.values()].flatMap((flow) => Object.values(flow.jobs).flatMap(stepsOf));
const allRuns = () => allSteps().flatMap((step) => (step.run === undefined ? [] : [step.run]));
const runs = (job: Job) => stepsOf(job).flatMap((step) => (step.run === undefined ? [] : [step.run]));

describe("snap publish workflow", () => {
  const flow = workflows.get(SNAP)!;
  const text = texts.get(SNAP)!;
  const { redispatch, commit, gate, approval, build, publish } = flow.jobs as Record<string, Job>;
  const find = (job: Job, name: string) => stepsOf(job).find((step) => step.name === name)!;
  const check = find(commit!, "Find the commit of the tag");
  const RUN_IF = `!cancelled() && github.event_name == 'workflow_dispatch' && ${MAIN_REF} && needs.commit.result == 'success'`;
  const CLEAR = `needs.gate.result == 'success' && (needs.gate.outputs.pass == 'true' || (${APPROVED_NOW}))`;

  // Runs the shell of the `commit` job with `gh` and `git` replaced by fakes, to see which release states it rejects.
  const runCommit = (env: { ref?: string; tag?: string; channel?: string; position?: string; release?: string | null; sha?: string }) => {
    const sha = env.sha ?? "a".repeat(40);
    const dir = mkdtempSync(join(tmpdir(), "snap-commit-"));
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const tag = env.tag ?? "v1.2.3";
    const lsRemote = sha === "" ? "exit 0" : `printf '%s\\trefs/tags/${tag}\\n' ${sha}; exit 0`;
    writeFileSync(join(bin, "git"), `#!/bin/bash\n[ "$1" = ls-remote ] && { ${lsRemote}; }\nexit 1\n`, { mode: 0o755 });
    const release = env.release === undefined ? "false\\tfalse" : env.release;
    writeFileSync(join(bin, "gh"), [
      "#!/bin/bash",
      'case "$2" in',
      `  */compare/*) echo "${env.position ?? "behind"}" ;;`,
      release === null ? "  */releases/tags/*) exit 1 ;;" : `  */releases/tags/*) printf '${release}\\n' ;;`,
      "esac", "",
    ].join("\n"), { mode: 0o755 });
    const out = join(dir, "out");
    const result = spawnSync("bash", ["-c", check.run!], {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: "o/r", GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: join(dir, "sum"),
        REF: env.ref ?? "refs/heads/main", TAG: tag, CHANNEL: env.channel ?? "stable", GH_TOKEN: "x",
      },
    });
    const written = existsSync(out) ? readFileSync(out, "utf8") : "";
    rmSync(dir, { recursive: true, force: true });
    return { status: result.status, output: result.stdout + result.stderr, written };
  };

  it("starts on a published release and by hand, with a tag and a channel", () => {
    expect(Object.keys(flow.on).sort()).toEqual(["release", "workflow_dispatch"]);
    expect(flow.on.release).toEqual({ types: ["published"] });
    const channel = (flow.on.workflow_dispatch as { inputs: { channel: { default: string; options: string[] } } }).inputs.channel;
    expect(channel.default).toBe("stable");
    expect(channel.options).toEqual(["stable", "candidate", "beta", "edge"]);
    expect(flow.concurrency).toEqual({ group: "snap-publish", "cancel-in-progress": false });
  });

  it("starts the run on main for a release, and skips a draft and a prerelease", () => {
    expect(redispatch!.if).toContain("github.event_name == 'release'");
    expect(redispatch!.if).toContain("!github.event.release.draft");
    expect(redispatch!.if).toContain("!github.event.release.prerelease");
    expect(redispatch!.permissions).toEqual({ actions: "write", contents: "read" });
    expect(redispatch!.environment).toBeUndefined();
    expect(runs(redispatch!).join("\n")).toContain('--ref main -f tag="$TAG" -f channel=stable');
  });

  it("runs the release gate on the commit of the tag, and asks a person to approve a flagged run", () => {
    expect(commit!.if).toBe("github.event_name == 'workflow_dispatch'");
    expect(gate!.needs).toBe("commit");
    expect(find(gate!, "Run the release gate").env?.SHA).toBe("${{ needs.commit.outputs.sha }}");
    expect(find(gate!, "Run the release gate").run).toContain('--tag "$TAG" --sha "$SHA"');
    expect(approval!.needs).toBe("gate");
  });

  it("builds and uploads only on main, after the gate passed or after an approval in this attempt", () => {
    expect(build!.needs).toEqual(["commit", "gate", "approval"]);
    expect(build!.if).toBe(`\${{ ${RUN_IF} && ${CLEAR} }}`);
    expect(publish!.needs).toEqual(["commit", "gate", "approval", "build"]);
    expect(publish!.if).toBe(`\${{ ${RUN_IF} && needs.build.result == 'success' && ${CLEAR} }}`);
    for (const job of [build!, publish!]) expect(job.if).not.toContain("'skipped'");
  });

  it("builds the commit SHA, never the tag name, and checks the checkout", () => {
    const checkout = stepsOf(build!).find((step) => step.uses?.startsWith("actions/checkout@"))!;
    expect(checkout.with?.ref).toBe("${{ needs.commit.outputs.sha }}");
    expect(text).not.toContain("refs/tags/${{");
    expect(find(build!, "Check the version").run).toContain('"$(git rev-parse HEAD)" = "$SHA"');
    expect(find(build!, "Check the version").run).toContain('[ "$TAG" = "v$version" ]');
    expect(build!.environment).toBeUndefined();
    expect(JSON.stringify(build)).not.toContain("secrets.");
    expect(runs(build!).join("\n")).toContain("node scripts/check-snap.mjs");
    expect(runs(build!).join("\n")).toContain("pnpm package:snap");
    expect(scripts["package:snap"]).toMatch(/electron-builder --linux snap --x64 --publish never$/);
  });

  it("uploads only from the snap-store environment, with the secret in the env of one step, and runs no repository code", () => {
    expect(publish!.environment).toBe("snap-store");
    expect(publish!.permissions).toEqual({ contents: "read" });
    expect(stepsOf(publish!).some((step) => step.uses?.startsWith("actions/checkout@"))).toBe(false);
    const upload = stepsOf(publish!).find((step) => step.run?.includes("snapcraft upload"))!;
    expect(upload.env?.SNAPCRAFT_STORE_CREDENTIALS).toBe("${{ secrets.SNAPCRAFT_STORE_CREDENTIALS }}");
    expect(upload.env?.CHANNEL).toBe("${{ needs.commit.outputs.channel }}");
    expect(upload.run).toContain("exit 1");
    expect(upload.run).toContain('--release="$CHANNEL"');
  });

  it("allows a release that is published, not a prerelease, and in main", () => {
    const result = runCommit({});
    expect(result.status, result.output).toBe(0);
    expect(result.written).toContain(`sha=${"a".repeat(40)}`);
    expect(result.written).toContain("channel=stable");
  });

  it("allows a non-stable channel for a commit in main without a release", () => {
    for (const channel of ["edge", "beta", "candidate"]) {
      const result = runCommit({ channel, release: null, position: "identical" });
      expect(result.status, result.output).toBe(0);
      expect(result.written).toContain(`channel=${channel}`);
    }
  });

  it("rejects a run on a ref that is not main", () => {
    for (const ref of ["refs/heads/m21/snap-publish", "refs/tags/v1.2.3", "refs/pull/1/merge"]) {
      const result = runCommit({ ref });
      expect(result.status, ref).toBe(1);
      expect(result.output).toContain("Run it from main");
      expect(result.written).toBe("");
    }
  });

  it("rejects a draft, a prerelease and a missing release for the stable channel", () => {
    for (const release of ["true\\tfalse", "false\\ttrue", "true\\ttrue", null]) {
      const result = runCommit({ release });
      expect(result.status, String(release)).toBe(1);
      expect(result.output).toContain("stable channel needs a published");
      expect(result.written).toBe("");
    }
  });

  it("rejects a commit that is not in the history of main, and a tag that does not exist", () => {
    for (const position of ["ahead", "diverged"]) {
      const result = runCommit({ position, channel: "edge" });
      expect(result.status, position).toBe(1);
      expect(result.output).toContain("not in the history of main");
    }
    const none = runCommit({ sha: "" });
    expect(none.status).toBe(1);
    expect(none.output).toContain("no commit for this tag");
  });

  it("rejects a tag and a channel that have the wrong shape", () => {
    for (const tag of ["1.2.3", "v1.2", "v1.2.3-rc.1", "main"]) expect(runCommit({ tag }).status, tag).toBe(1);
    expect(runCommit({ channel: "latest" }).status).toBe(1);
  });

  it("refuses an upload with no store credentials", () => {
    const upload = stepsOf(publish!).find((step) => step.run?.includes("snapcraft upload"))!;
    const result = spawnSync("bash", ["-c", upload.run!], { encoding: "utf8", env: { PATH: process.env.PATH, FILE: "x.snap", CHANNEL: "stable", TAG: "v1.2.3", SHA: "a" } });
    expect(result.status).toBe(1);
    expect(result.stderr + result.stdout).toContain("SNAPCRAFT_STORE_CREDENTIALS is missing");
  });

  // Runs the upload step with `snapcraft` replaced by a fake that prints `output` and exits with `status`.
  const runUpload = (output: string, status: number, teeFails = false) => {
    const upload = stepsOf(publish!).find((step) => step.run?.includes("snapcraft upload"))!;
    const dir = mkdtempSync(join(tmpdir(), "snap-upload-"));
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "snapcraft"), `#!/bin/bash\ncat <<'EOF'\n${output}\nEOF\nexit ${status}\n`, { mode: 0o755 });
    if (teeFails) writeFileSync(join(bin, "tee"), "#!/bin/bash\ncat > /dev/null\nexit 1\n", { mode: 0o755 });
    const summary = join(dir, "sum");
    const result = spawnSync("bash", ["-c", upload.run!], {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env.PATH}`, GITHUB_STEP_SUMMARY: summary, SNAPCRAFT_STORE_CREDENTIALS: "x",
        FILE: "x.snap", CHANNEL: "stable", TAG: "v1.2.3", SHA: "a",
      },
    });
    const written = existsSync(summary) ? readFileSync(summary, "utf8") : "";
    rmSync(dir, { recursive: true, force: true });
    return { status: result.status, output: result.stdout + result.stderr, written };
  };

  it("passes with a warning when the store holds the upload behind the review of an earlier upload", () => {
    const result = runUpload([
      "Status: error while processing",
      "Issues while processing snap:",
      "- Waiting for previous upload(s) to complete their review process. If you want to prioritize this last one, go to the other upload(s) page.",
    ].join("\n"), 2);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("::warning::");
    expect(result.written).toContain("Nothing was uploaded");
  });

  it("fails on any other upload error", () => {
    const result = runUpload("Status: error while processing\n- binary_sha3_384: the snap is already uploaded", 2);
    expect(result.status, result.output).toBe(1);
    expect(result.written).toBe("");
  });

  it("fails when the review issue comes with another issue", () => {
    const result = runUpload([
      "Status: error while processing",
      "- Waiting for previous upload(s) to complete their review process. If you want to prioritize this last one, go to the other upload(s) page.",
      "- binary_sha3_384: the snap is already uploaded",
    ].join("\n"), 2);
    expect(result.status, result.output).toBe(1);
    expect(result.output).not.toContain("::warning::");
    expect(result.written).toBe("");
  });

  it("fails when the log of the upload cannot be written", () => {
    const result = runUpload("Revision 4 created for 'seira' and released to 'stable'", 0, true);
    expect(result.status, result.output).toBe(1);
    expect(result.output).toContain("::error::");
    expect(result.written).toBe("");
  });

  it("writes the summary after a good upload", () => {
    const result = runUpload("Revision 4 created for 'seira' and released to 'stable'", 0);
    expect(result.status, result.output).toBe(0);
    expect(result.written).toContain("Uploaded `x.snap` for `v1.2.3`");
  });
});

describe("msstore publish workflow", () => {
  const flow = workflows.get(MSSTORE)!;
  const text = texts.get(MSSTORE)!;
  const { redispatch, commit, gate, approval, build, publish } = flow.jobs as Record<string, Job>;
  const find = (job: Job, name: string) => stepsOf(job).find((step) => step.name === name)!;
  const check = find(commit!, "Find the commit of the tag");
  const RUN_IF = `!cancelled() && github.event_name == 'workflow_dispatch' && ${MAIN_REF} && needs.commit.result == 'success'`;
  const SECRETS = ["MSSTORE_TENANT_ID", "MSSTORE_SELLER_ID", "MSSTORE_CLIENT_ID", "MSSTORE_CLIENT_SECRET"];
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });
  const tempFolder = (prefix: string) => {
    const folder = mkdtempSync(join(tmpdir(), prefix));
    folders.push(folder);
    return folder;
  };

  const runCommit = (env: { ref?: string; tag?: string; position?: string; release?: string | null; sha?: string }) => {
    const sha = env.sha ?? "a".repeat(40);
    const dir = tempFolder("msstore-commit-");
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const tag = env.tag ?? "v1.2.3";
    const lsRemote = sha === "" ? "exit 0" : `printf '%s\\trefs/tags/${tag}\\n' ${sha}; exit 0`;
    writeFileSync(join(bin, "git"), `#!/bin/bash\n[ "$1" = ls-remote ] && { ${lsRemote}; }\nexit 1\n`, { mode: 0o755 });
    const release = env.release === undefined ? "false\\tfalse" : env.release;
    writeFileSync(join(bin, "gh"), [
      "#!/bin/bash",
      'case "$2" in',
      `  */compare/*) echo "${env.position ?? "behind"}" ;;`,
      release === null ? "  */releases/tags/*) exit 1 ;;" : `  */releases/tags/*) printf '${release}\\n' ;;`,
      "esac", "",
    ].join("\n"), { mode: 0o755 });
    const out = join(dir, "out");
    const result = spawnSync("bash", ["-c", check.run!], {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: "o/r", GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: join(dir, "sum"),
        REF: env.ref ?? "refs/heads/main", TAG: tag, GH_TOKEN: "x",
      },
    });
    const written = existsSync(out) ? readFileSync(out, "utf8") : "";
    return { status: result.status, output: result.stdout + result.stderr, written };
  };

  // The inline Node scripts run for real. A fake `fetch`, loaded with --import, serves scripted answers and records each request.
  const FAKE_FETCH = [
    'import { appendFileSync, readFileSync } from "node:fs";',
    'const rules = JSON.parse(readFileSync(process.env.FAKE_RULES, "utf8"));',
    "const counts = new Map();",
    "globalThis.fetch = async (url, init = {}) => {",
    '  const method = init.method ?? "GET";',
    '  appendFileSync(process.env.FAKE_LOG, JSON.stringify({ method, url: String(url), body: init.body ? String(init.body) : null, auth: init.headers?.Authorization ?? null }) + "\\n");',
    "  const index = rules.findIndex((rule) => rule.method === method && String(url).endsWith(rule.suffix));",
    '  if (index === -1) return new Response("no rule", { status: 404 });',
    "  const seen = counts.get(index) ?? 0;",
    "  counts.set(index, seen + 1);",
    "  const answers = rules[index].answers;",
    "  const answer = answers[Math.min(seen, answers.length - 1)];",
    '  if (answer.error) throw new TypeError(`fetch failed: message-leak ${url}`, { cause: { code: answer.error } });',
    '  return new Response(answer.text ?? (answer.body === undefined ? "" : JSON.stringify(answer.body)), { status: answer.status ?? 200 });',
    "};",
    "",
  ].join("\n");

  interface Rule { method: string; suffix: string; answers: { status?: number; body?: unknown; text?: string; error?: string }[] }
  interface Seen { method: string; url: string; body: string | null; auth: string | null }
  const inlineScript = (step: Step) => step.run!.split("<<'EOF'\n")[1]!.split("\nEOF")[0]!;
  const runInline = (step: Step, env: Record<string, string>, rules: Rule[]) => {
    const dir = tempFolder("msstore-inline-");
    const script = join(dir, "script.mjs");
    const fake = join(dir, "fake-fetch.mjs");
    const log = join(dir, "requests.log");
    const summary = join(dir, "summary.md");
    writeFileSync(script, inlineScript(step));
    writeFileSync(fake, FAKE_FETCH);
    writeFileSync(join(dir, "rules.json"), JSON.stringify(rules));
    const result = spawnSync(process.execPath, [script], {
      encoding: "utf8",
      timeout: 30_000,
      env: {
        PATH: process.env.PATH, NODE_OPTIONS: `--import ${pathToFileURL(fake).href}`,
        FAKE_RULES: join(dir, "rules.json"), FAKE_LOG: log, GITHUB_STEP_SUMMARY: summary, RETRY_SECONDS: "0.001", ...env,
      },
    });
    const seen: Seen[] = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Seen) : [];
    return {
      status: result.status, output: result.stdout + result.stderr, seen,
      summary: existsSync(summary) ? readFileSync(summary, "utf8") : "",
    };
  };

  const secretEnv = { MSSTORE_TENANT_ID: "tenant-1", MSSTORE_SELLER_ID: "seller-1", MSSTORE_CLIENT_ID: "client-1", MSSTORE_CLIENT_SECRET: "test-secret", PRODUCT_ID: "PRODUCT1", FILE: "Seira-1.2.3-x64.msix", STORE_VERSION: "2.2.3.0" };
  const TOKEN: Rule = { method: "POST", suffix: "/oauth2/token", answers: [{ body: { access_token: "tok-1" } }] };
  const PUBLISHED = { id: "PRODUCT1", lastPublishedApplicationSubmission: { id: "1152921500000000000" } };
  const APPLICATION = (pending: unknown): Rule => ({ method: "GET", suffix: "/applications/PRODUCT1", answers: [{ body: pending === null ? PUBLISHED : { ...PUBLISHED, pendingApplicationSubmission: pending } }] });
  const checkStep = find(publish!, "Check the credentials and Partner Center");
  const commitStep = find(publish!, "Set What's new, commit and wait");

  it("starts on a published release and by hand, with a tag and an optional submission to delete", () => {
    expect(Object.keys(flow.on).sort()).toEqual(["release", "workflow_dispatch"]);
    expect(flow.on.release).toEqual({ types: ["published"] });
    const inputs = (flow.on.workflow_dispatch as { inputs: Record<string, { required: boolean; type: string }> }).inputs;
    expect(Object.keys(inputs)).toEqual(["tag", "delete_submission"]);
    expect(inputs.tag).toMatchObject({ required: true, type: "string" });
    expect(inputs.delete_submission).toMatchObject({ required: false, type: "string", default: "" });
    expect(flow.concurrency).toEqual({ group: "msstore-publish", "cancel-in-progress": false });
  });

  it("starts the run on main for a release, and skips a draft and a prerelease", () => {
    expect(redispatch!.if).toContain("github.event_name == 'release'");
    expect(redispatch!.if).toContain("!github.event.release.draft");
    expect(redispatch!.if).toContain("!github.event.release.prerelease");
    expect(redispatch!.permissions).toEqual({ actions: "write", contents: "read" });
    expect(redispatch!.environment).toBeUndefined();
    expect(runs(redispatch!).join("\n")).toContain('gh workflow run msstore-publish.yml --repo "$GITHUB_REPOSITORY" --ref main -f tag="$TAG"');
  });

  it("runs the release gate on the commit of the tag, and asks a person to approve a flagged run", () => {
    expect(commit!.if).toBe("github.event_name == 'workflow_dispatch'");
    expect(gate!.needs).toBe("commit");
    expect(find(gate!, "Run the release gate").env?.SHA).toBe("${{ needs.commit.outputs.sha }}");
    expect(find(gate!, "Run the release gate").run).toContain('--tag "$TAG" --sha "$SHA"');
    expect(approval!.needs).toBe("gate");
  });

  it("builds and submits only on main, after the gate passed or after an approval in this attempt", () => {
    expect(build!.needs).toEqual(["commit", "gate", "approval"]);
    expect(build!.if).toBe(`\${{ ${RUN_IF} && ${GATE_CLEAR} }}`);
    expect(publish!.needs).toEqual(["commit", "gate", "approval", "build"]);
    expect(publish!.if).toBe(`\${{ ${RUN_IF} && needs.build.result == 'success' && ${GATE_CLEAR} }}`);
    for (const job of [build!, publish!]) expect(job.if).not.toContain("'skipped'");
  });

  it("builds the commit SHA with no secret, checks the Store package and uploads one artifact", () => {
    expect(build!["runs-on"]).toBe("windows-2025");
    expect(build!.environment).toBeUndefined();
    expect(JSON.stringify(build)).not.toContain("secrets.");
    const checkout = stepsOf(build!).find((step) => step.uses?.startsWith("actions/checkout@"))!;
    expect(checkout.with?.ref).toBe("${{ needs.commit.outputs.sha }}");
    expect(text).not.toContain("refs/tags/${{");
    expect(find(build!, "Check the version").run).toContain('"$(git rev-parse HEAD)" = "$SHA"');
    expect(find(build!, "Check the version").run).toContain('[ "$TAG" = "v$version" ]');
    const commands = runs(build!).join("\n");
    expect(commands).toContain("pnpm package:appx");
    expect(commands).toContain("node scripts/check-appx.mjs");
    expect(commands).toContain("seira-job-fence.exe");
    expect(commands).toContain('node scripts/store-whats-new.mjs --version "$VERSION"');
    expect(scripts["package:appx"]).toBe("pnpm package:prepare && pnpm build:cua:win && pnpm build:job-fence && electron-builder --win appx --x64 --publish never");
    const uploads = stepsOf(build!).filter((step) => step.uses?.startsWith("actions/upload-artifact@"));
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.with).toMatchObject({ name: "msstore", "if-no-files-found": "error", "retention-days": 1 });
    expect(find(build!, "Stage the Store package").run).toContain("SHA256SUMS-msstore.txt");
    expect(build!.outputs).toEqual({ file: "${{ steps.stage.outputs.file }}", sha256: "${{ steps.stage.outputs.sha256 }}", store_version: "${{ steps.stage.outputs.store_version }}" });
    const stage = find(build!, "Stage the Store package").run!;
    const line = stage.split("\n").find((each) => each.startsWith("store_version="))!;
    const mapped = spawnSync("bash", ["-c", `${line}\necho "$store_version"`], { encoding: "utf8", env: { ...process.env, VERSION: "0.1.198" } });
    expect(mapped.stdout.trim(), mapped.stderr).toBe("1.1.198.0");
  });

  it("submits only from the microsoft-store environment, runs no repository code and reads the four secrets in step env", () => {
    expect(publish!.environment).toBe("microsoft-store");
    expect(publish!.permissions).toEqual({ contents: "read" });
    expect(stepsOf(publish!).some((step) => step.uses?.startsWith("actions/checkout@"))).toBe(false);
    const readers = stepsOf(publish!).filter((step) => JSON.stringify(step).includes("secrets."));
    expect(readers.map((step) => step.name)).toEqual(["Check the credentials and Partner Center", "Upload the package", "Set What's new, commit and wait"]);
    for (const name of SECRETS) expect(find(publish!, "Upload the package").env?.[name]).toBe(`\${{ secrets.${name} }}`);
    expect(Object.keys(commitStep.env!).filter((name) => String(commitStep.env![name]).includes("secrets."))).toEqual(["MSSTORE_TENANT_ID", "MSSTORE_CLIENT_ID", "MSSTORE_CLIENT_SECRET"]);
    for (const name of text.match(/secrets\.[A-Z_]+/g)!) expect(SECRETS).toContain(name.slice("secrets.".length));
  });

  it("checks the digest of the msstore tool before every step that reads a Store credential, then the credentials and Partner Center before the upload", () => {
    const steps = stepsOf(publish!);
    const names = steps.map((step) => step.name ?? step.uses);
    const at = (name: string) => names.findIndex((each) => each?.startsWith(name));
    expect(at("Check the package")).toBeLessThan(at("Install the msstore tool"));
    expect(at("Install the msstore tool")).toBeLessThan(at("Check the credentials and Partner Center"));
    expect(at("Check the credentials and Partner Center")).toBeLessThan(at("Upload the package"));
    expect(at("Upload the package")).toBeLessThan(at("Set What's new"));
    // Every step that reads a MSSTORE_* secret comes after the digest gate.
    const gate = at("Install the msstore tool");
    const readers = steps.flatMap((step, index) => (JSON.stringify(step).includes("secrets.MSSTORE_") ? [index] : []));
    expect(readers.length).toBeGreaterThanOrEqual(3);
    for (const index of readers) expect(index).toBeGreaterThan(gate);
    expect(text).not.toContain("microsoft-store-apppublisher");
    const install = find(publish!, "Install the msstore tool");
    expect(install.env).toEqual({
      MSSTORE_CLI_URL: "https://github.com/microsoft/msstore-cli/releases/download/v0.4.4/MSStoreCLI-win-x64.zip",
      MSSTORE_CLI_SHA256: "d288a324541dc68244a683eb5b6445e9239bb47d1e6acf5cca4d1476017f1447",
    });
    // The digest check fails the job, and runs before the archive is opened or put in PATH. The step reads no secret.
    expect(install.run).toContain('sha256sum < "$zip"');
    expect(install.run).toMatch(/\[ "\$actual" != "\$MSSTORE_CLI_SHA256" \][\s\S]*exit 1[\s\S]*7z x/);
    expect(JSON.stringify(install)).not.toContain("secrets.");
    const upload = find(publish!, "Upload the package");
    expect(upload.run).toContain("msstore reconfigure");
    expect(upload.run).toContain('msstore publish "msstore/$FILE" -id "$PRODUCT_ID" --noCommit');
    expect(upload.env?.PRODUCT_ID).toBe("9MVFVK4VTFDH");
  });

  // Git Bash on a Windows runner gives RUNNER_TEMP with backslashes. GNU sha256sum escapes such a file name and puts "\" before the digest.
  const ARCHIVE = "fake msstore archive";
  const ARCHIVE_SHA256 = createHash("sha256").update(ARCHIVE).digest("hex");
  const runInstall = (digest: string) => {
    const install = find(publish!, "Install the msstore tool");
    const dir = tempFolder("msstore-install-");
    const runnerTemp = join(dir, "D:\\a\\_temp");
    const bin = join(dir, "bin");
    const log = join(dir, "7z.log");
    const githubPath = join(dir, "github-path");
    mkdirSync(runnerTemp);
    mkdirSync(bin);
    writeFileSync(join(bin, "curl"), `#!/bin/bash\nwhile [ $# -gt 0 ]; do [ "$1" = --output ] && { printf '%s' '${ARCHIVE}' > "$2"; exit 0; }; shift; done\nexit 1\n`, { mode: 0o755 });
    writeFileSync(join(bin, "7z"), '#!/bin/bash\necho "$*" >> "$SEVEN_LOG"\nfor arg; do case "$arg" in -o*) mkdir -p "${arg#-o}" && : > "${arg#-o}/msstore.exe" ;; esac; done\n', { mode: 0o755 });
    const result = spawnSync("bash", ["-c", install.run!], {
      encoding: "utf8",
      env: { ...(install.env as Record<string, string>), MSSTORE_CLI_SHA256: digest, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: runnerTemp, GITHUB_PATH: githubPath, SEVEN_LOG: log },
    });
    return {
      status: result.status, output: result.stdout + result.stderr, runnerTemp,
      extracted: existsSync(log), githubPath: existsSync(githubPath) ? readFileSync(githubPath, "utf8") : "",
    };
  };

  it("installs the msstore tool when the archive matches the digest, also from a temp folder with backslashes in its path", () => {
    const result = runInstall(ARCHIVE_SHA256);
    expect(result.output).toBe("");
    expect(result.status).toBe(0);
    expect(result.extracted).toBe(true);
    expect(result.githubPath).toBe(`${result.runnerTemp}/msstorecli\n`);
  });

  it("stops before it opens the archive when the archive does not match the digest", () => {
    const result = runInstall("0".repeat(64));
    expect(result.status).toBe(1);
    expect(result.output).toContain(`The msstore tool has SHA-256 ${ARCHIVE_SHA256}, not ${"0".repeat(64)}. The job stops before it uses a credential.`);
    expect(result.extracted).toBe(false);
    expect(result.githubPath).toBe("");
  });

  it("allows a release that is published, not a prerelease, and in main", () => {
    const result = runCommit({});
    expect(result.status, result.output).toBe(0);
    expect(result.written).toContain(`sha=${"a".repeat(40)}`);
    expect(result.written).toContain("tag=v1.2.3");
  });

  it("rejects a run on a ref that is not main", () => {
    for (const ref of ["refs/heads/ci/msstore-publish", "refs/tags/v1.2.3", "refs/pull/1/merge"]) {
      const result = runCommit({ ref });
      expect(result.status, ref).toBe(1);
      expect(result.output).toContain("Run it from main");
      expect(result.written).toBe("");
    }
  });

  it("rejects a draft, a prerelease and a missing release", () => {
    for (const release of ["true\\tfalse", "false\\ttrue", "true\\ttrue", null]) {
      const result = runCommit({ release });
      expect(result.status, String(release)).toBe(1);
      expect(result.output).toContain("needs a published");
      expect(result.written).toBe("");
    }
  });

  it("rejects a commit that is not in the history of main, and a tag that does not exist", () => {
    for (const position of ["ahead", "diverged"]) {
      const result = runCommit({ position });
      expect(result.status, position).toBe(1);
      expect(result.output).toContain("not in the history of main");
    }
    const none = runCommit({ sha: "" });
    expect(none.status).toBe(1);
    expect(none.output).toContain("no commit for this tag");
  });

  it("rejects a tag that has the wrong shape", () => {
    for (const tag of ["1.2.3", "v1.2", "v1.2.3-rc.1", "main"]) expect(runCommit({ tag }).status, tag).toBe(1);
  });

  it("stops with one message that names each missing secret and makes no request", () => {
    const result = runInline(checkStep, { ...secretEnv, MSSTORE_SELLER_ID: "", MSSTORE_CLIENT_SECRET: "" }, [TOKEN]);
    expect(result.status).toBe(1);
    expect(result.output).toContain("MSSTORE_SELLER_ID, MSSTORE_CLIENT_SECRET");
    expect(result.output).not.toContain("MSSTORE_TENANT_ID");
    expect(result.output).toContain("Nothing was uploaded");
    expect(result.output).toContain("docs/releasing.md");
    expect(result.seen).toEqual([]);
    const all = runInline(checkStep, { PRODUCT_ID: "PRODUCT1" }, [TOKEN]);
    expect(all.status).toBe(1);
    for (const name of SECRETS) expect(all.output).toContain(name);
    expect(all.seen).toEqual([]);
  });

  const ID = "1152921500000000001";
  const PENDING_URL = `/applications/PRODUCT1/submissions/${ID}`;
  const THIS_PACKAGE = { fileName: "Seira-1.2.3-x64.msix", version: "2.2.3.0" };
  const OLD_PACKAGE = { fileName: "Seira-1.2.2-x64.msix", version: "2.2.2.0" };
  type Package = { fileName?: string; version?: string };
  const submissionAnswer = (status: string, packages: Package[]) =>
    ({ body: { id: ID, status, applicationPackages: packages.map((item) => ({ ...item, fileStatus: "Uploaded", id: "secret-free" })) } });
  const pendingSubmission = (status: string, packages: Package[]): Rule => ({ method: "GET", suffix: PENDING_URL, answers: [submissionAnswer(status, packages)] });
  const applicationSeq = (...pending: (string | null)[]): Rule =>
    ({ method: "GET", suffix: "/applications/PRODUCT1", answers: pending.map((id) => ({ body: id === null ? PUBLISHED : { ...PUBLISHED, pendingApplicationSubmission: { id } } })) });
  const deletion = (...answers: Rule["answers"]): Rule => ({ method: "DELETE", suffix: PENDING_URL, answers });
  const withInput = { ...secretEnv, TAG: "v1.2.3", DELETE_SUBMISSION: ID };
  const deletes = (seen: Seen[]) => seen.filter((each) => each.method === "DELETE");

  it("stops before the upload when Partner Center already holds a submission and no input names it, and changes nothing", () => {
    const result = runInline(checkStep, { ...secretEnv, TAG: "v1.2.3" }, [TOKEN, APPLICATION({ id: ID }), pendingSubmission("PendingCommit", [OLD_PACKAGE])]);
    expect(result.status).toBe(1);
    expect(result.output).toContain("already has a submission in progress");
    expect(result.output).toContain("did not change it");
    expect(result.output).toContain("Seira-1.2.2-x64.msix");
    expect(result.output).not.toContain("delete_submission=");
    expect(result.seen.map((each) => `${each.method} ${each.url.split("/").slice(-2).join("/")}`)).toEqual(["POST oauth2/token", "GET applications/PRODUCT1", `GET submissions/${ID}`]);
    expect(result.output).not.toContain("test-secret");
    expect(result.output).not.toContain("tok-1");
  });

  it("stops, deletes nothing, and prints the command for the next run, when no input names an uncommitted submission of this version", () => {
    const result = runInline(checkStep, { ...secretEnv, TAG: "v1.2.3" }, [TOKEN, APPLICATION({ id: ID }), pendingSubmission("PendingCommit", [OLD_PACKAGE, THIS_PACKAGE]), deletion({})]);
    expect(result.status).toBe(1);
    expect(result.output).toContain("already has a submission in progress");
    expect(result.output).toContain(`gh workflow run msstore-publish.yml --ref main -f tag=v1.2.3 -f delete_submission=${ID}`);
    expect(deletes(result.seen)).toEqual([]);
  });

  it("stops before any request when the input is not the number of a submission", () => {
    for (const input of ["S0", "12; rm -rf /", "1".repeat(31)]) {
      const result = runInline(checkStep, { ...withInput, DELETE_SUBMISSION: input }, [TOKEN, APPLICATION({ id: ID }), pendingSubmission("PendingCommit", [THIS_PACKAGE]), deletion({})]);
      expect(result.status, input).toBe(1);
      expect(result.output).toContain("must be the number of a submission");
      expect(result.seen, input).toEqual([]);
    }
  });

  it("stops, and deletes nothing, when the input names another submission", () => {
    const result = runInline(checkStep, { ...withInput, DELETE_SUBMISSION: "1152921500000000002" }, [TOKEN, APPLICATION({ id: ID }), pendingSubmission("PendingCommit", [THIS_PACKAGE]), deletion({})]);
    expect(result.status).toBe(1);
    expect(result.output).toContain(`names 1152921500000000002, but the submission in progress is ${ID}`);
    expect(deletes(result.seen)).toEqual([]);
  });

  it("stops, and deletes nothing, when the named submission is committed or holds no package of this version", () => {
    for (const rule of [pendingSubmission("PendingCommit", [OLD_PACKAGE]), pendingSubmission("Certification", [OLD_PACKAGE, THIS_PACKAGE]), pendingSubmission("PendingCommit", [])]) {
      const result = runInline(checkStep, withInput, [TOKEN, APPLICATION({ id: ID }), rule, deletion({})]);
      expect(result.status).toBe(1);
      expect(result.output).toContain("is committed or holds no package of this version");
      expect(deletes(result.seen)).toEqual([]);
    }
  });

  it("stops, and reads or deletes nothing more, when the submission in progress has an id that is not a number", () => {
    for (const id of ["S0", "../x", Number(ID), undefined]) {
      const application: Rule = { method: "GET", suffix: "/applications/PRODUCT1", answers: [{ body: { ...PUBLISHED, pendingApplicationSubmission: { id } } }] };
      const result = runInline(checkStep, withInput, [TOKEN, application, pendingSubmission("PendingCommit", [THIS_PACKAGE]), deletion({})]);
      expect(result.status, String(id)).toBe(1);
      expect(result.output).toContain("an id that is not known");
      expect(result.seen.map((each) => each.method)).toEqual(["POST", "GET"]);
    }
  });

  it("deletes the named uncommitted submission that holds the package of this version, found by file name or by Store version, and goes on", () => {
    for (const item of [{ fileName: "Seira-1.2.3-x64.msix" }, { version: "2.2.3.0" }]) {
      const result = runInline(checkStep, withInput, [TOKEN, applicationSeq(ID, null), pendingSubmission("PendingCommit", [OLD_PACKAGE, item]), deletion({})]);
      expect(result.status, result.output).toBe(0);
      expect(deletes(result.seen).map((each) => each.url)).toEqual([`https://manage.devcenter.microsoft.com/v1.0/my${PENDING_URL}`]);
      expect(deletes(result.seen)[0]!.auth).toBe("Bearer tok-1");
      expect(result.output).toContain(`Deleted submission ${ID}`);
      expect(result.output).toContain("The credentials work");
    }
  });

  it("deletes the submission once when the deletion answers 5xx but the submission is gone", () => {
    const result = runInline(checkStep, withInput, [TOKEN, applicationSeq(ID, null), pendingSubmission("PendingCommit", [THIS_PACKAGE]), deletion({ status: 500, body: { code: "InternalServerError" } })]);
    expect(result.status, result.output).toBe(0);
    expect(deletes(result.seen)).toHaveLength(1);
    expect(result.output).toContain(`Deleted submission ${ID}`);
  });

  it("checks the submission again before it tries the deletion again", () => {
    const result = runInline(checkStep, withInput, [TOKEN, applicationSeq(ID, ID, null), pendingSubmission("PendingCommit", [THIS_PACKAGE]), deletion({ status: 503 }, {})]);
    expect(result.status, result.output).toBe(0);
    expect(deletes(result.seen)).toHaveLength(2);
    const order = result.seen.map((each) => `${each.method} ${each.url.split("/").pop()}`);
    expect(order).toEqual(["POST token", "GET PRODUCT1", `GET ${ID}`, `DELETE ${ID}`, "GET PRODUCT1", `GET ${ID}`, `DELETE ${ID}`, "GET PRODUCT1"]);
  });

  it("does not try the deletion again when the submission changed after a deletion that did not pass", () => {
    for (const changed of [submissionAnswer("CommitStarted", [THIS_PACKAGE]), submissionAnswer("PendingCommit", [OLD_PACKAGE])]) {
      const submission: Rule = { method: "GET", suffix: PENDING_URL, answers: [submissionAnswer("PendingCommit", [THIS_PACKAGE]), changed] };
      const result = runInline(checkStep, withInput, [TOKEN, applicationSeq(ID, ID), submission, deletion({ status: 500 }, {})]);
      expect(result.status).toBe(1);
      expect(result.output).toContain("changed after a deletion that did not pass");
      expect(deletes(result.seen)).toHaveLength(1);
    }
  });

  it("uploads nothing when a submission is in progress after the deletion", () => {
    const result = runInline(checkStep, withInput, [TOKEN, applicationSeq(ID, "1152921500000000002"), pendingSubmission("PendingCommit", [THIS_PACKAGE]), deletion({})]);
    expect(result.status).toBe(1);
    expect(result.output).toContain("has a submission in progress after the deletion. Nothing was uploaded.");
    expect(result.output).not.toContain("The credentials work");
  });

  it("stops, and uploads nothing, when an answer for the application is incomplete or names another product", () => {
    const answers: Rule["answers"] = [
      { text: "" }, { body: {} }, { body: { id: "PRODUCT1" } }, { body: { ...PUBLISHED, id: "PRODUCT2" } },
      { body: { ...PUBLISHED, lastPublishedApplicationSubmission: { id: 7 } } }, { body: { ...PUBLISHED, pendingApplicationSubmission: "S0" } },
      { body: { ...PUBLISHED, pendingApplicationSubmission: false } },
    ];
    for (const answer of answers) {
      const result = runInline(checkStep, secretEnv, [TOKEN, { method: "GET", suffix: "/applications/PRODUCT1", answers: [answer] }]);
      expect(result.status, JSON.stringify(answer)).toBe(1);
      expect(result.output).toContain("without the expected fields. Nothing was uploaded.");
      expect(result.output).not.toContain("The credentials work");
    }
    const afterDelete = runInline(checkStep, withInput, [TOKEN, { method: "GET", suffix: "/applications/PRODUCT1", answers: [{ body: { ...PUBLISHED, pendingApplicationSubmission: { id: ID } } }, { body: {} }] }, pendingSubmission("PendingCommit", [THIS_PACKAGE]), deletion({})]);
    expect(afterDelete.status).toBe(1);
    expect(deletes(afterDelete.seen)).toHaveLength(1);
    expect(afterDelete.output).toContain("without the expected fields. Nothing was uploaded.");
    expect(afterDelete.output).not.toContain("The credentials work");
  });

  it("deletes nothing and goes on when the input is set but no submission is in progress", () => {
    const result = runInline(checkStep, withInput, [TOKEN, APPLICATION(null), deletion({})]);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("deleted nothing");
    expect(deletes(result.seen)).toEqual([]);
  });

  it("passes when Partner Center holds no submission, and sends the token as a Bearer header", () => {
    const result = runInline(checkStep, secretEnv, [TOKEN, APPLICATION(null)]);
    expect(result.status, result.output).toBe(0);
    expect(result.seen[0]!.url).toBe("https://login.microsoftonline.com/tenant-1/oauth2/token");
    expect(result.seen[0]!.body).toBe("grant_type=client_credentials&client_id=client-1&client_secret=test-secret&resource=https%3A%2F%2Fmanage.devcenter.microsoft.com");
    expect(result.seen[1]!.url).toBe("https://manage.devcenter.microsoft.com/v1.0/my/applications/PRODUCT1");
    expect(result.seen[1]!.auth).toBe("Bearer tok-1");
    expect(result.output).not.toContain("test-secret");
    expect(result.output).not.toContain("tok-1");
  });

  it("fails with the status code and body when a call is refused, tries it once, and never prints the secret", () => {
    const result = runInline(checkStep, secretEnv, [{ method: "POST", suffix: "/oauth2/token", answers: [{ status: 401, body: { error: "invalid_client" } }] }]);
    expect(result.status).toBe(1);
    expect(result.output).toContain("401");
    expect(result.output).toContain("invalid_client");
    expect(result.output).not.toContain("test-secret");
    expect(result.seen).toHaveLength(1);
    const forbidden = runInline(checkStep, secretEnv, [TOKEN, { method: "GET", suffix: "/applications/PRODUCT1", answers: [{ status: 403, body: { code: "Forbidden" } }] }]);
    expect(forbidden.status).toBe(1);
    expect(forbidden.output).toContain("403");
    expect(forbidden.seen.filter((each) => each.method === "GET")).toHaveLength(1);
  });

  const SERVER_ERROR = { status: 500, body: { code: "InternalServerError", innererror: { code: "UnknownInternalFailure" } } };
  const gets = (seen: Seen[]) => seen.filter((each) => each.method === "GET").length;

  it("tries a call again after a 5xx, a 429 or a network error, and goes on when a later try passes", () => {
    const flaky: Rule = { method: "GET", suffix: "/applications/PRODUCT1", answers: [SERVER_ERROR, { status: 429 }, { error: "ECONNRESET" }, { body: PUBLISHED }] };
    const result = runInline(checkStep, secretEnv, [TOKEN, flaky]);
    expect(result.status, result.output).toBe(0);
    expect(gets(result.seen)).toBe(4);
    expect(result.output).toContain("::warning::The request for the application answered 500");
    expect(result.output).toContain("::warning::The request for the application answered 429");
    expect(result.output).toContain("::warning::The request for the application failed with the network error ECONNRESET Try 4 of 5");
    expect(result.output).toContain("The credentials work");
    const token = runInline(checkStep, secretEnv, [{ ...TOKEN, answers: [{ status: 503 }, ...TOKEN.answers] }, APPLICATION(null)]);
    expect(token.status, token.output).toBe(0);
    expect(token.seen.filter((each) => each.method === "POST")).toHaveLength(2);
    expect(token.output).not.toContain("test-secret");
  });

  it("stops after 5 tries when Partner Center keeps answering 5xx", () => {
    const result = runInline(checkStep, secretEnv, [TOKEN, { method: "GET", suffix: "/applications/PRODUCT1", answers: [SERVER_ERROR] }]);
    expect(result.status).toBe(1);
    expect(gets(result.seen)).toBe(5);
    expect(result.output).toContain("::error::The request for the application answered 500");
    expect(result.output).toContain("UnknownInternalFailure");
    expect(result.output).toContain("(5 tries)");
  });

  it("prints only the error codes of a failed call, never its text, another field or a body that is not JSON", () => {
    const leaky = { status: 500, body: { code: "InternalServerError", innererror: { code: "UnknownInternalFailure", message: "inner-leak" }, message: "message-leak", access_token: "token-leak", details: [{ value: "detail-leak" }] } };
    const page: Rule["answers"][number] = { status: 502, text: "<html>page-leak</html>" };
    const odd = { status: 503, body: { code: "Busy for client_secret=code-leak", error_description: "description-leak" } };
    const refused = { status: 403, body: { code: "Forbidden", error: "access_denied", message: "message-leak", error_description: "description-leak", client_secret: "secret-leak" } };
    const result = runInline(checkStep, secretEnv, [TOKEN, { method: "GET", suffix: "/applications/PRODUCT1", answers: [leaky, page, odd, refused] }]);
    expect(result.status).toBe(1);
    expect(result.output).toContain("answered 500: code=InternalServerError, innererror=UnknownInternalFailure Try 2 of 5");
    expect(result.output).toContain("answered 502: a body of 22 characters that is not JSON Try 3 of 5");
    expect(result.output).toContain("answered 503: code=(not shown)");
    expect(result.output).toContain("answered 403: code=Forbidden, error=access_denied");
    for (const leak of ["inner-leak", "message-leak", "token-leak", "detail-leak", "page-leak", "code-leak", "description-leak", "secret-leak", "test-secret", "tok-1"]) expect(result.output, leak).not.toContain(leak);
  });

  it("prints a fixed line for a network error and for a success answer that is not JSON, never their text", () => {
    const network = runInline(checkStep, secretEnv, [TOKEN, { method: "GET", suffix: "/applications/PRODUCT1", answers: [{ error: "code with client_secret=code-leak" }] }]);
    expect(network.status).toBe(1);
    expect(network.output).toContain("The request for the application failed with the network error (not shown) (5 tries)");
    for (const leak of ["message-leak", "code-leak", "PRODUCT1", "test-secret"]) expect(network.output, leak).not.toContain(leak);
    const page = runInline(checkStep, secretEnv, [TOKEN, { method: "GET", suffix: "/applications/PRODUCT1", answers: [{ text: "<html>ok-leak</html>" }] }]);
    expect(page.status).toBe(1);
    expect(page.output).toContain("The request for the application answered 200 with a body of 20 characters that is not JSON.");
    expect(page.output).not.toContain("ok-leak");
    expect(gets(page.seen)).toBe(1);
  });

  it("uses one helper text for every Partner Center call of the publish job", () => {
    const helper = (step: Step) => {
      const script = inlineScript(step);
      const start = script.indexOf("const fail =");
      return script.slice(start, script.indexOf("\n};\n", script.indexOf("const call =", start)));
    };
    expect(helper(checkStep)).toContain("const call = async");
    expect(helper(commitStep)).toBe(helper(checkStep));
  });

  const SUBMISSION = {
    id: "S1",
    pricing: { trialPeriod: "NoFreeTrial", priceId: "Free" },
    applicationPackages: [{ fileName: "Seira.msix", fileStatus: "Uploaded" }],
    listings: {
      "en-us": { baseListing: { title: "Seira", description: "A description", releaseNotes: "old notes" } },
      "id-id": { baseListing: { title: "Seira ID" } },
    },
  };
  const NOTES = "- First change\n- Second change\n";
  const SUBMISSION_URL = "/applications/PRODUCT1/submissions/S1";
  const commitRules = (statuses: { status: string; statusDetails?: unknown }[]): Rule[] => [
    TOKEN,
    APPLICATION({ id: "S1" }),
    { method: "GET", suffix: SUBMISSION_URL, answers: [{ body: SUBMISSION }] },
    { method: "PUT", suffix: SUBMISSION_URL, answers: [{ body: SUBMISSION }] },
    { method: "POST", suffix: `${SUBMISSION_URL}/commit`, answers: [{ body: { status: "CommitStarted" } }] },
    { method: "GET", suffix: `${SUBMISSION_URL}/status`, answers: statuses.map((body) => ({ body })) },
  ];
  const runCommitStep = (rules: Rule[], extra: Record<string, string> = {}) => {
    const file = join(tempFolder("msstore-notes-"), "whats-new.txt");
    writeFileSync(file, NOTES);
    const env = { ...secretEnv, NOTES_FILE: file, TAG: "v1.2.3", SHA: "b".repeat(40), POLL_SECONDS: "0.01", ...extra };
    return runInline(commitStep, env, rules);
  };

  it("sets the release notes of each listing, keeps every other field, commits, and waits until the status leaves CommitStarted", () => {
    const result = runCommitStep(commitRules([{ status: "CommitStarted" }, { status: "PreProcessing" }]));
    expect(result.status, result.output).toBe(0);
    const calls = result.seen.map((each) => `${each.method} ${each.url.split("/v1.0/my")[1] ?? "token"}`);
    expect(calls).toEqual([
      "POST token",
      "GET /applications/PRODUCT1",
      `GET ${SUBMISSION_URL}`,
      `PUT ${SUBMISSION_URL}`,
      `POST ${SUBMISSION_URL}/commit`,
      `GET ${SUBMISSION_URL}/status`,
      `GET ${SUBMISSION_URL}/status`,
    ]);
    const put = JSON.parse(result.seen.find((each) => each.method === "PUT")!.body!) as typeof SUBMISSION;
    expect(put.pricing).toEqual(SUBMISSION.pricing);
    expect(put.applicationPackages).toEqual(SUBMISSION.applicationPackages);
    expect(put.listings["en-us"].baseListing).toEqual({ title: "Seira", description: "A description", releaseNotes: "- First change\n- Second change" });
    expect(put.listings["id-id"].baseListing).toEqual({ title: "Seira ID", releaseNotes: "- First change\n- Second change" });
    expect(result.summary).toContain("v1.2.3");
    expect(result.summary).toContain("b".repeat(40));
    expect(result.summary).toContain("S1");
    expect(result.summary).toContain("PreProcessing");
    expect(result.output).not.toContain("test-secret");
    expect(result.output).not.toContain("tok-1");
  });

  it("fails and prints only the error codes when the commit status becomes CommitFailed", () => {
    const failed = { status: "CommitFailed", statusDetails: { errors: [{ code: "InvalidPackage", details: "details-leak" }, { code: "Code with secret-leak", details: "more-leak" }] } };
    const result = runCommitStep(commitRules([{ status: "CommitStarted" }, failed]));
    expect(result.status).toBe(1);
    expect(result.output).toContain("Partner Center error codes: InvalidPackage, (not shown)");
    for (const leak of ["details-leak", "secret-leak", "more-leak"]) expect(result.output, leak).not.toContain(leak);
    expect(result.summary).toBe("");
  });

  it("fails when the commit does not finish in time", () => {
    const result = runCommitStep(commitRules([{ status: "CommitStarted" }]), { WAIT_MINUTES: "0.0001" });
    expect(result.status).toBe(1);
    expect(result.output).toContain("did not finish in time");
  });

  it("fails and calls no update or commit when the upload made no submission", () => {
    const result = runCommitStep([TOKEN, APPLICATION(null)]);
    expect(result.status).toBe(1);
    expect(result.output).toContain("made no submission");
    expect(result.seen.filter((each) => each.method === "PUT" || each.url.endsWith("/commit"))).toEqual([]);
  });

  it("goes on after a 5xx while it reads the submission, updates it or polls the status", () => {
    const rules = commitRules([{ status: "PreProcessing" }]).map((rule) =>
      rule.suffix === SUBMISSION_URL || rule.suffix.endsWith("/status") ? { ...rule, answers: [SERVER_ERROR, ...rule.answers] } : rule);
    const result = runCommitStep(rules);
    expect(result.status, result.output).toBe(0);
    expect(result.seen.filter((each) => each.url.endsWith(SUBMISSION_URL)).map((each) => each.method)).toEqual(["GET", "GET", "PUT", "PUT"]);
    expect(result.seen.filter((each) => each.url.endsWith("/status"))).toHaveLength(2);
    expect(result.seen.filter((each) => each.url.endsWith("/commit"))).toHaveLength(1);
    expect(result.summary).toContain("PreProcessing");
  });

  it("does not send the commit again when the commit answered 5xx but the status shows that it started", () => {
    const rules = commitRules([{ status: "CommitStarted" }, { status: "PreProcessing" }]).map((rule) =>
      rule.suffix.endsWith("/commit") ? { ...rule, answers: [SERVER_ERROR] } : rule);
    const result = runCommitStep(rules);
    expect(result.status, result.output).toBe(0);
    expect(result.seen.filter((each) => each.url.endsWith("/commit"))).toHaveLength(1);
    expect(result.summary).toContain("PreProcessing");
  });

  it("sends the commit again when the commit answered 5xx and the status is still PendingCommit", () => {
    const rules = commitRules([{ status: "PendingCommit" }, { status: "PreProcessing" }]).map((rule) =>
      rule.suffix.endsWith("/commit") ? { ...rule, answers: [SERVER_ERROR, ...rule.answers] } : rule);
    const result = runCommitStep(rules);
    expect(result.status, result.output).toBe(0);
    expect(result.seen.filter((each) => each.url.endsWith("/commit"))).toHaveLength(2);
    expect(result.summary).toContain("PreProcessing");
  });

  it("reports the submission only for a known success status after the commit", () => {
    for (const status of ["PreProcessing", "Certification", "Release", "PendingPublication", "Publishing", "Published"]) {
      const result = runCommitStep(commitRules([{ status }]));
      expect(result.status, `${status}: ${result.output}`).toBe(0);
      expect(result.summary).toContain(status);
    }
  });

  it("fails, and reports no submission, when the status after the commit is a failure, uncommitted, unknown or missing", () => {
    for (const status of ["PreProcessingFailed", "CertificationFailed", "Canceled", "None", "PendingCommit", "SomethingNew", "Not a status: leak", undefined]) {
      const failure = { status, statusDetails: { errors: [{ code: "SomeError", details: "details-leak" }] } };
      const result = runCommitStep(commitRules([status === undefined ? {} as { status: string } : failure as { status: string }]));
      expect(result.status, String(status)).toBe(1);
      const shown = status === undefined || status.includes(" ") ? "(not shown)" : status;
      expect(result.output).toContain(`has the status ${shown} after the commit`);
      expect(result.output).not.toContain("leak");
      expect(result.summary, String(status)).toBe("");
    }
  });

  it("does not send the commit again, and fails, when the commit answered 5xx and the status became Canceled or None", () => {
    for (const status of ["Canceled", "None"]) {
      const rules = commitRules([{ status }]).map((rule) => (rule.suffix.endsWith("/commit") ? { ...rule, answers: [SERVER_ERROR, ...rule.answers] } : rule));
      const result = runCommitStep(rules);
      expect(result.status, status).toBe(1);
      expect(result.seen.filter((each) => each.url.endsWith("/commit"))).toHaveLength(1);
      expect(result.output).toContain(`has the status ${status} after the commit`);
      expect(result.summary).toBe("");
    }
  });

  it("fails with the status code and body, and does not commit, when the update is refused", () => {
    const refused: Rule = { method: "PUT", suffix: SUBMISSION_URL, answers: [{ status: 400, body: { code: "InvalidParameterValue" } }] };
    const result = runCommitStep([...commitRules([{ status: "PreProcessing" }]).filter((rule) => rule.method !== "PUT"), refused]);
    expect(result.status).toBe(1);
    expect(result.output).toContain("400");
    expect(result.output).toContain("InvalidParameterValue");
    expect(result.seen.some((each) => each.url.endsWith("/commit"))).toBe(false);
  });
});

describe("CI workflows", () => {
  it("keeps the CI workflow, the issue claims workflow, the milestones workflow, the Microsoft Store publish workflow, the npm publish workflow, the package workflows, the release workflow, the Windows browser vendor build, the deploy e2e workflow, the server sandbox e2e workflow, the two server image workflows and the snap publish workflow only", () => {
    expect(files).toEqual([VENDOR, "ci.yml", "deploy-e2e.yml", "docs-links.yml", CLAIMS, MILESTONES, MSSTORE, NPM, ...packageFiles, RELEASE, SMOKE, IMAGE, "server-sandbox-e2e.yml", SNAP]);
  });

  it("runs on pull requests, merge queue entries, pushes to main and manual starts only", () => {
    expect(Object.keys(workflow.on).sort()).toEqual(["merge_group", "pull_request", "push", "workflow_dispatch"]);
    expect(workflow.on.push).toEqual({ branches: ["main"] });
    expect(workflow.on.merge_group).toEqual({ types: ["checks_requested"] });
    for (const [file, flow] of workflows) {
      for (const trigger of ["pull_request_target", "workflow_run", ...(file === CLAIMS ? [] : ["issue_comment"])]) {
        expect(flow.on, `${file} uses ${trigger}`).not.toHaveProperty(trigger);
      }
    }
  });

  it("gives every workflow a read-only token, and write access only to a job behind the release environment, except the milestones job, the issue claims job, the redispatch jobs, the two package caller jobs and the server image job of the release workflow", () => {
    for (const [file, flow] of workflows) {
      expect(flow.permissions, file).toEqual({ contents: "read" });
      for (const [id, job] of Object.entries(flow.jobs)) {
        if (file === CLAIMS && id === "claims") {
          expect(job.permissions, `${file} job ${id}`).toEqual({ contents: "read", issues: "write", "pull-requests": "write" });
          expect(job.environment, `${file} job ${id}`).toBeUndefined();
          continue;
        }
        if (file === MILESTONES && id === "milestones") {
          expect(job.permissions, `${file} job ${id}`).toEqual({ contents: "read", issues: "write", "pull-requests": "write" });
          expect(job.environment, `${file} job ${id}`).toBeUndefined();
          continue;
        }
        const grants = JSON.stringify(job.permissions ?? {});
        if ((file === NPM || file === SNAP || file === MSSTORE) && id === REDISPATCH) {
          expect(job.permissions, `${file} job ${id}`).toEqual({ actions: "write", contents: "read" });
          expect(job.environment, `${file} job ${id}`).toBeUndefined();
          continue;
        }
        if (isCaller(file, id)) {
          expect(job.permissions, `${file} job ${id}`).toEqual({ contents: "write", "pull-requests": "read" });
          expect(job.environment, `${file} job ${id}`).toBeUndefined();
          continue;
        }
        if (file === RELEASE && id === "server-image") {
          expect(job.permissions, `${file} job ${id}`).toEqual({ actions: "write", contents: "read" });
          expect(job.environment, `${file} job ${id}`).toBeUndefined();
          continue;
        }
        if (grants.includes("write")) expect(job.environment, `${file} job ${id}`).toBe("release");
      }
    }
  });

  it("uses the release-approval environment only in a job with no permission, no secret and one exact condition", () => {
    for (const [file, flow] of workflows) {
      for (const [id, job] of Object.entries(flow.jobs)) {
        const where = `${file} job ${id}`;
        if (job.environment === undefined) continue;
        if (file === SNAP && id === "publish") {
          expect(job.environment, where).toBe("snap-store");
          continue;
        }
        if (file === MSSTORE && id === "publish") {
          expect(job.environment, where).toBe("microsoft-store");
          continue;
        }
        if (file === RELEASE && id === "flatpak") {
          expect(job.environment, where).toBe(FLATPAK_ENV);
          continue;
        }
        expect(["release", "release-approval"], where).toContain(job.environment);
        if (job.environment !== "release-approval") continue;
        expect(id, where).toBe("approval");
        expect(job.permissions, where).toEqual({});
        expect(JSON.stringify(job), where).not.toContain("secrets.");
        expect(job.needs, where).toBe("gate");
        expect(job.if, where).toBe(FLAGGED);
        expect(job.outputs, where).toEqual({ attempt: "${{ github.run_attempt }}" });
      }
    }
  });

  it("runs a job behind the release environment only on main, after the gate passed or after an approval in the same attempt", () => {
    const gated = [...workflows].flatMap(([file, flow]) =>
      Object.entries(flow.jobs)
        .filter(([, job]) => job.environment === "release")
        .map(([id, job]) => ({ where: `${file} job ${id}`, job })),
    );
    expect(gated.length).toBeGreaterThan(0);
    for (const { where, job } of gated) {
      expect([job.needs].flat(), where).toEqual(expect.arrayContaining(["gate", "approval"]));
      expect(job.if, where).toContain(MAIN_REF);
      expect(job.if, where).toContain(GATE_CLEAR);
      expect(job.if, where).not.toContain("'skipped'");
    }
  });

  it("uses no RELEASE_MAINTAINERS list anywhere", () => {
    for (const [file, text] of texts) expect(text, file).not.toContain("RELEASE_MAINTAINERS");
  });

  it("runs the release gate in a read-only job before every approval, with the reviewer list and no secret", () => {
    for (const file of [NPM, IMAGE, MACOS, WINDOWS, RELEASE, SNAP, MSSTORE]) {
      const gate = workflows.get(file)!.jobs.gate!;
      expect(gate.permissions, file).toEqual({ contents: "read", "pull-requests": "read" });
      expect(gate.environment, file).toBeUndefined();
      expect(gate.outputs, file).toEqual({ pass: "${{ steps.gate.outputs.pass }}", ...(file === IMAGE ? { sha: "${{ steps.gate.outputs.sha }}" } : {}) });
      expect(JSON.stringify(gate), file).not.toContain("secrets.");
      const step = stepsOf(gate).find((each) => each.id === "gate")!;
      expect(step.run, file).toContain(`node scripts/${GATE_SCRIPT}`);
      expect(step.env?.GH_TOKEN, file).toBe("${{ github.token }}");
      expect(step.env?.RELEASE_HUMAN_REVIEWERS, file).toBe("${{ vars.RELEASE_HUMAN_REVIEWERS }}");
      expect(step.run, file).toContain('1) echo "pass=false" >> "$GITHUB_OUTPUT"');
      expect(step.run, file).toContain("*) exit 1");
      expect(stepsOf(gate).find((each) => each.uses?.startsWith("actions/checkout@"))?.with?.["persist-credentials"], file).toBe(false);
    }
  });

  it("reads no token, except the server image workflow once to sign in to the registry, the macOS commit step once to read the repository, the macOS and Windows attach steps once each to upload to the release, the release workflow once in each job that calls the GitHub API with the job token, and the release App token in the jobs that tag and publish, the milestones step once to call the GitHub API and the issue claims step once to call the GitHub API", () => {
    expect(texts.get(IMAGE)!.split(LOGIN)).toHaveLength(2);
    expect(texts.get(IMAGE)!.split(READ_TOKEN)).toHaveLength(2);
    expect(texts.get(NPM)!.split(READ_TOKEN)).toHaveLength(3);
    expect(texts.get(SNAP)!.split(READ_TOKEN)).toHaveLength(4);
    expect(texts.get(MSSTORE)!.split(READ_TOKEN)).toHaveLength(4);
    expect(texts.get(MACOS)!.split(READ_TOKEN)).toHaveLength(4);
    expect(texts.get(WINDOWS)!.split(READ_TOKEN)).toHaveLength(4);
    expect(texts.get(RELEASE)!.split(READ_TOKEN)).toHaveLength(8);
    expect(texts.get(MILESTONES)!.split(READ_TOKEN)).toHaveLength(2);
    expect(texts.get(CLAIMS)!.split(READ_TOKEN)).toHaveLength(2);
    for (const [file, original] of texts) {
      const text = (file === IMAGE ? original.replace(LOGIN, "") : original).replaceAll(READ_TOKEN, "").replaceAll(file === RELEASE ? APP_TOKEN : "\0", "");
      for (const forbidden of ["github.token", "GITHUB_TOKEN", "GH_TOKEN"]) {
        expect(text, `${file} reads ${forbidden}`).not.toContain(forbidden);
      }
    }
  });

  it("reads a secret only in a job behind the release environment", () => {
    const count = (text: string) => text.split("secrets.").length - 1;
    for (const [file, flow] of workflows) {
      const jobs = Object.entries(flow.jobs);
      const inJobs = jobs.reduce((sum, [, job]) => sum + count(JSON.stringify(job)), 0);
      expect(count(texts.get(file)!), `${file} reads a secret outside a job`).toBe(inJobs);
      for (const [id, job] of jobs) {
        if (passesApple(file, id)) {
          expect(job.secrets, `${file} job ${id}`).toEqual(APPLE_PASS);
          expect(count(JSON.stringify({ ...job, secrets: undefined })), `${file} job ${id}`).toBe(0);
          continue;
        }
        expect(job, `${file} job ${id} passes secrets on`).not.toHaveProperty("secrets");
        const owner = file === SNAP ? "snap-store" : file === MSSTORE ? "microsoft-store" : file === RELEASE && id === "flatpak" ? FLATPAK_ENV : "release";
        if (count(JSON.stringify(job)) > 0) expect(job.environment, `${file} job ${id}`).toBe(owner);
      }
    }
  });

  it("puts a secret only into a step's env, never into a command line or an action input", () => {
    for (const [file, flow] of workflows) {
      for (const [id, job] of Object.entries(flow.jobs)) {
        const passed = passesApple(file, id) ? { secrets: undefined } : {};
        expect(JSON.stringify({ ...job, steps: undefined, ...passed }), `${file} job ${id}`).not.toContain("secrets.");
        for (const step of stepsOf(job)) {
          const where = `${file} job ${id} step ${step.name ?? step.uses}`;
          // The release App token action takes the App id and the key as inputs. Its pinned version and the two exact secret names are the only exception.
          const appToken = file === RELEASE && step.uses === APP_TOKEN_ACTION;
          if (appToken) {
            expect(step.with, where).toMatchObject(APP_SECRETS);
            expect(JSON.stringify({ ...step, with: undefined, env: undefined }), where).not.toContain("secrets.");
          } else expect(JSON.stringify({ ...step, env: undefined }), where).not.toContain("secrets.");
          for (const value of Object.values(step.env ?? {})) {
            if (String(value).includes("secrets.")) expect(value, where).toMatch(/^\$\{\{ secrets\.[A-Z][A-Z0-9_]* \}\}$/);
          }
        }
      }
    }
  });

  it("reads a secret only in the Microsoft Store publish workflow, in the macOS package workflow, for the Apple signature, in the release workflow, in the server image workflow and in the snap publish workflow", () => {
    expect(files.filter((file) => texts.get(file)!.includes("secrets."))).toEqual([MSSTORE, "package-macos.yml", RELEASE, IMAGE, SNAP]);
  });

  it("drops the credentials of every checkout", () => {
    const checkouts = allSteps().filter((step) => step.uses?.startsWith("actions/checkout@"));
    expect(checkouts.length).toBeGreaterThan(0);
    for (const step of checkouts) expect(step.with?.["persist-credentials"]).toBe(false);
  });

  it("pins every action to a full commit SHA, and calls a workflow of this repository only by its path", () => {
    const uses = [...workflows.values()].flatMap((flow) => Object.values(flow.jobs).flatMap((job) => [
      ...(job.uses === undefined ? [] : [job.uses]),
      ...stepsOf(job).flatMap((step) => (step.uses === undefined ? [] : [step.uses])),
    ]));
    expect(uses.length).toBeGreaterThan(0);
    for (const value of uses) {
      if (value.startsWith("./")) {
        expect(value).toMatch(/^\.\/\.github\/workflows\/[a-z0-9-]+\.yml$/);
        expect(files).toContain(value.replace("./.github/workflows/", ""));
      } else {
        expect(value).toMatch(/^[^@\s]+@[0-9a-f]{40}$/);
      }
    }
  });

  it("passes event values and inputs through env, never into a command line", () => {
    for (const run of allRuns()) expect(run).not.toMatch(/\$\{\{[^}]*\b(github\.event|github\.head_ref|inputs\.)/);
  });

  it("never creates a tag or publishes a release or a package from a command line, except the server image and npm publish jobs", () => {
    for (const [file, flow] of workflows) {
      for (const [id, job] of Object.entries(flow.jobs)) {
        const publishes = file === IMAGE && id === "publish";
        const publishesToNpm = file === NPM && id === "publish";
        for (const run of runs(job)) {
          const createsDraft = file === RELEASE && id === "draft";
          for (const forbidden of [...(createsDraft ? [] : ["gh release"]), "git tag", "git push", ...(publishesToNpm ? [] : ["npm publish"])]) expect(run).not.toContain(forbidden);
          if (createsDraft) expect(run).not.toMatch(/gh release (?!create |--)/);
          if (!publishes) {
            expect(run, `${file} job ${id}`).not.toContain("docker push");
            expect(run, `${file} job ${id}`).not.toContain("imagetools create");
          }
          expect(run).not.toMatch(/--publish(?!\s+never\b)/);
        }
      }
    }
  });
});

describe("Milestones workflow", () => {
  const flow = workflows.get(MILESTONES)!;
  const text = texts.get(MILESTONES)!;
  const job = flow.jobs.milestones!;

  it("starts only on a push to main and on a published release", () => {
    expect(flow.on).toEqual({ push: { branches: ["main"] }, release: { types: ["published"] } });
  });

  it("has no concurrency group, so no run is dropped", () => {
    expect(flow).not.toHaveProperty("concurrency");
  });

  it("has one job on a GitHub-hosted runner, with a timeout, no environment, no needs and no condition", () => {
    expect(Object.keys(flow.jobs)).toEqual(["milestones"]);
    expect(job["runs-on"]).toBe("ubuntu-24.04");
    expect(job).toHaveProperty("timeout-minutes");
    expect(job.environment).toBeUndefined();
    expect(job.needs).toBeUndefined();
    expect(job.if).toBeUndefined();
  });

  it("checks out main without credentials and only the two scripts, then runs the script with the token in env", () => {
    const steps = stepsOf(job);
    expect(steps).toHaveLength(2);
    expect(steps[0]!.uses).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
    expect(steps[0]!.with).toEqual({
      ref: "main",
      "persist-credentials": false,
      "sparse-checkout": "scripts/milestones.mjs",
      "sparse-checkout-cone-mode": false,
    });
    expect(steps[1]!.run).toBe("node scripts/milestones.mjs");
    expect(steps[1]!.env).toEqual({ GH_TOKEN: "${{ github.token }}" });
  });

  it("reads no secret and installs no dependency", () => {
    for (const forbidden of ["secrets.", "pnpm", "npm install", "npm ci"]) expect(text).not.toContain(forbidden);
  });
});

describe("Issue claims workflow", () => {
  const flow = workflows.get(CLAIMS)!;
  const text = texts.get(CLAIMS)!;
  const job = flow.jobs.claims!;

  it("starts on a new comment, a label, the hourly sweep and a manual start only", () => {
    expect(flow.on).toEqual({
      issue_comment: { types: ["created"] },
      issues: { types: ["labeled"] },
      schedule: [{ cron: "17 * * * *" }],
      workflow_dispatch: null,
    });
  });

  it("keeps one run per issue and one for the sweep, and never cancels a running job", () => {
    expect(flow.concurrency).toEqual({ group: "issue-claims-${{ github.event.issue.number || 'sweep' }}", "cancel-in-progress": false });
  });

  it("has one job on a GitHub-hosted runner, with a timeout, no environment and no needs", () => {
    expect(Object.keys(flow.jobs)).toEqual(["claims"]);
    expect(job["runs-on"]).toBe("ubuntu-24.04");
    expect(job).toHaveProperty("timeout-minutes");
    expect(job.environment).toBeUndefined();
    expect(job.needs).toBeUndefined();
  });

  it("starts no runner for a comment on a pull request, a comment from a bot or a comment that does not start with a command", () => {
    for (const part of [
      "!github.event.issue.pull_request",
      "github.event.comment.user.type != 'Bot'",
      "startsWith(github.event.comment.body, '/take')",
      "startsWith(github.event.comment.body, '/untake')",
    ]) expect(job.if).toContain(part);
  });

  it("checks out main without credentials and only the two scripts, then runs the script with the token in env", () => {
    const steps = stepsOf(job);
    expect(steps).toHaveLength(2);
    expect(steps[0]!.uses).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
    expect(steps[0]!.with).toEqual({
      ref: "main",
      "persist-credentials": false,
      "sparse-checkout": "scripts/issue-claims.mjs\nscripts/agent-pick.mjs\n",
      "sparse-checkout-cone-mode": false,
    });
    expect(steps[1]!.run).toBe("node scripts/issue-claims.mjs");
    expect(steps[1]!.env).toEqual({
      GH_TOKEN: "${{ github.token }}",
      AGENT_PICK_AGENT_LOGINS: "${{ vars.AGENT_PICK_AGENT_LOGINS }}",
    });
  });

  it("reads no secret and installs no dependency", () => {
    for (const forbidden of ["secrets.", "pnpm", "npm install", "npm ci"]) expect(text).not.toContain(forbidden);
  });
});

describe("Server image smoke workflow", () => {
  const build = smoke.jobs.image!;

  it("is called by other workflows only, with a tag and a save flag", () => {
    expect(Object.keys(smoke.on)).toEqual(["workflow_call"]);
    expect(smoke.on.workflow_call).toEqual({
      inputs: {
        tag: { description: expect.any(String), required: false, type: "string", default: "" },
        sha: { description: expect.any(String), required: false, type: "string", default: "" },
        save: { description: expect.any(String), required: false, type: "boolean", default: false },
      },
    });
    expect(smoke.concurrency).toBeUndefined();
    expect(Object.keys(smoke.jobs)).toEqual(["image", "cloud-home", "connector"]);
  });

  it("builds the connector image for amd64 from connector/, saves it, and publishes it only from the publish job on main", () => {
    const connector = smoke.jobs.connector!;
    expect(connector.permissions).toBeUndefined();
    expect(connector.environment).toBeUndefined();
    expect(runs(connector).join("\n")).toContain("-t seira-connector:ci connector");
    expect(runs(connector).join("\n")).not.toMatch(/docker (login|push)/);
    const publish = image.jobs.publish!;
    expect(publish.if).toContain("github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'");
    expect(publish.environment).toBe("release");
    const step = stepsOf(publish).find((each) => each.name === "Publish the connector image")!;
    expect(step.run).toContain('image="ghcr.io/${REPOSITORY,,}"');
    expect(step.run).toContain('image="$image-connector"');
    expect(step.run).toContain("imagetools create");
  });

  it("checks the commit that is built: the gate resolves the tag once, and the connector publish compares the image revision with it", () => {
    const gate = stepsOf(image.jobs.gate!).find((each) => each.id === "gate")!;
    expect(gate.env?.TAG).toBe("${{ inputs.tag }}");
    expect(gate.run).toContain('commits/refs/tags/$TAG');
    expect(gate.run).toContain('node scripts/release-gate.mjs --tag "$TAG" --sha "$sha"');
    expect(gate.run).toContain('node scripts/release-gate.mjs --sha "$sha"');
    expect(gate.run).toContain('echo "sha=$sha" >> "$GITHUB_OUTPUT"');
    const step = stepsOf(image.jobs.publish!).find((each) => each.name === "Publish the connector image")!;
    expect(step.env?.CHECKED_SHA).toBe("${{ needs.gate.outputs.sha }}");
    expect(step.run).toContain('[ "$revision" = "$CHECKED_SHA" ]');
    expect(step.run.indexOf('"$revision" = "$CHECKED_SHA"')).toBeLessThan(step.run.indexOf("imagetools create"));
  });

  it("builds the commit that the gate approved for a release run, and keeps the normal checkout otherwise", () => {
    expect(image.jobs.image!.needs).toBe("gate");
    expect(image.jobs.image!.if).toBe("${{ !cancelled() && (needs.gate.result == 'success' || needs.gate.result == 'skipped') }}");
    for (const id of ["image", "cloud-home", "connector"]) {
      const checkout = stepsOf(smoke.jobs[id]!).find((each) => each.uses?.startsWith("actions/checkout@"))!;
      expect(checkout.with?.ref, id).toBe("${{ inputs.sha || (inputs.tag && format('refs/tags/{0}', inputs.tag)) || '' }}");
    }
  });

  it("checks the loaded connector image revision before the first registry push", () => {
    const run = stepsOf(image.jobs.publish!).find((each) => each.name === "Publish the connector image")!.run;
    const check = run.indexOf('[ "$loaded" = "$CHECKED_SHA" ]');
    expect(run).toContain("docker image inspect -f '{{index .Config.Labels \"org.opencontainers.image.revision\"}}' seira-connector:amd64");
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(run.indexOf("docker push"));
  });

  it("keeps the single connector manifest when it adds the release tags", () => {
    const run = stepsOf(image.jobs.publish!).find((each) => each.name === "Publish the connector image")!.run;
    expect(run).toContain('docker buildx imagetools create --prefer-index=false "${targets[@]}" "$ref"');
  });

  it("promotes the digest that this job's push reported, under a build tag of this run, and checks the result", () => {
    const step = stepsOf(image.jobs.publish!).find((each) => each.name === "Publish the connector image")!;
    expect(step.run).toContain('build="$image:build-amd64-$RUN_ID-$RUN_ATTEMPT"');
    expect(step.run).toContain("grep -Eo 'digest: sha256:[0-9a-f]{64}'");
    expect(step.run).toContain('ref="$image@$digest"');
    expect(step.run).toContain('"${targets[@]}" "$ref"');
    expect(step.run).not.toMatch(/imagetools inspect "\$image:build-amd64"/);
    expect(step.run).toContain('= "$digest" ]');
  });

  it("uses GitHub's own actions only", () => {
    const uses = stepsOf(build).flatMap((step) => (step.uses === undefined ? [] : [step.uses]));
    for (const value of uses) expect(value).toMatch(/^actions\//);
  });

  it("builds and smoke-tests each platform on its own GitHub-hosted runner, without permissions, secrets or an environment", () => {
    expect(build.strategy?.matrix?.include).toEqual([
      { arch: "amd64", runner: "ubuntu-24.04" },
      { arch: "arm64", runner: "ubuntu-24.04-arm" },
    ]);
    expect(build.strategy?.["fail-fast"]).toBe(false);
    expect(build["runs-on"]).toBe("${{ matrix.runner }}");
    expect(build.permissions).toBeUndefined();
    expect(build.environment).toBeUndefined();
    expect(JSON.stringify(smoke)).not.toContain("secrets.");
    expect(runs(build).join("\n")).not.toMatch(/docker (login|push)/);
  });

  it("checks the release tag with the job token, tries again only for a transient answer, and fails closed on a 404", () => {
    for (const id of ["image", "cloud-home"]) {
      const step = stepsOf(smoke.jobs[id]!).find((each) => each.name === "Check the release tag")!;
      expect(step.env?.GH_TOKEN, id).toBe("${{ github.token }}");
      expect(step.run, id).toContain('gh api --include "repos/$REPOSITORY/releases/tags/$TAG"');
      expect(step.run, id).not.toContain("curl");
      expect(step.run, id).toContain("404) echo");
      expect(step.run, id).toContain("for try in 1 2 3");
      expect(step.run, id).toContain("The tag was not checked.");
    }
    expect(smoke.permissions).toEqual({ contents: "read" });
  });

  it("boots the container and checks the server, the UI, the user and the Cloud computer clients", () => {
    const boot = stepsOf(build).find((step) => step.name === "Boot the container and prove the server and UI answer");
    expect(boot?.run).toContain("docker run -d -e SEIRA_COMPOSIO_BROKER=off --name seira seira-server:ci");
    expect(boot?.run).toContain("http://127.0.0.1:8799/api/health");
    expect(boot?.run).toContain("UI not served");
    expect(boot?.run).toContain("server does not run as seira");
    expect(boot?.run).toContain("docker exec seira ssh -V");
    expect(boot?.run).toContain("docker exec seira docker --version");
  });

  it("saves and uploads the image only when the caller asks", () => {
    const uploads = stepsOf(build).filter((step) => step.uses?.startsWith("actions/upload-artifact@"));
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.if).toBe("${{ inputs.save }}");
    expect(uploads[0]!.with?.["if-no-files-found"]).toBe("error");
    expect(stepsOf(build).find((step) => step.name === "Save the image for the publish job")?.if).toBe("${{ inputs.save }}");
  });

  it("checks out a release tag only by its full tag name, and the commit of the caller when there is no tag", () => {
    const checkouts = stepsOf(build).filter((step) => step.uses?.startsWith("actions/checkout@"));
    expect(checkouts).toHaveLength(1);
    expect(checkouts[0]!.with?.ref).toBe("${{ inputs.sha || (inputs.tag && format('refs/tags/{0}', inputs.tag)) || '' }}");
  });

  it("reads the tag only through env, and labels the image with the tag or main", () => {
    for (const step of stepsOf(build)) {
      if (step.run?.includes("TAG")) expect(step.env?.TAG, step.name).toBe("${{ inputs.tag }}");
    }
    expect(runs(build).join("\n")).toContain('--label "org.opencontainers.image.version=${TAG:-main}"');
  });

  it("uses no build cache", () => {
    expect(stepsOf(build).some((step) => step.uses?.startsWith("actions/cache"))).toBe(false);
    expect(runs(build).join("\n")).not.toMatch(/--cache-(from|to)\b/);
  });
});

describe("Server image workflow", () => {
  const build = image.jobs.image!;
  const approval = image.jobs.approval!;
  const gate = image.jobs.gate!;
  const publish = image.jobs.publish!;
  const ON_MAIN = "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'";

  it("starts by hand only", () => {
    expect(Object.keys(image.on)).toEqual(["workflow_dispatch"]);
  });

  it("never cancels a publish that is running", () => {
    expect(image.concurrency?.["cancel-in-progress"]).toBe(false);
  });

  it("calls the smoke workflow with the tag, and saves the images only on main", () => {
    expect(build.uses).toBe("./.github/workflows/server-image-smoke.yml");
    expect(build.with).toEqual({ tag: "${{ inputs.tag }}", sha: "${{ needs.gate.outputs.sha }}", save: "${{ github.ref == 'refs/heads/main' }}" });
    expect(build.steps).toBeUndefined();
    expect(build.permissions).toBeUndefined();
    expect(build.environment).toBeUndefined();
  });

  it("runs the release gate on main only, on the commit of the run, or on the commit of the tag for a tagged run", () => {
    expect(gate.if).toBe(ON_MAIN);
    expect(gate.needs).toBeUndefined();
    const step = stepsOf(gate).find((each) => each.id === "gate")!;
    expect(step.env?.SHA).toBe("${{ github.sha }}");
    expect(step.run).toContain('sha="$SHA"');
    expect(step.run).toContain('node scripts/release-gate.mjs --sha "$sha"');
  });

  it("asks a person to approve a run that the gate flagged", () => {
    expect(approval.needs).toBe("gate");
    expect(approval.if).toBe(FLAGGED);
    expect(approval.environment).toBe("release-approval");
    expect(approval.permissions).toEqual({});
    expect(approval["runs-on"]).toBe("ubuntu-24.04");
  });

  it("publishes only from a manual run on main, after a successful build and the gate or the approval, behind the release environment", () => {
    expect(publish.needs).toEqual(["image", "gate", "approval"]);
    expect(publish.if).toBe(
      `\${{ !cancelled() && ${ON_MAIN} && needs.image.result == 'success' && ${GATE_CLEAR} }}`,
    );
    expect(publish.environment).toBe("release");
    expect(publish.permissions).toEqual({ contents: "read", packages: "write" });
    expect(publish["runs-on"]).toBe("ubuntu-24.04");
  });

  it("runs no code of the repository in the publish job, and uses no build cache", () => {
    expect(stepsOf(publish).some((step) => step.uses?.startsWith("actions/checkout@"))).toBe(false);
    const steps = Object.values(image.jobs).flatMap(stepsOf);
    expect(steps.some((step) => step.uses?.startsWith("actions/cache"))).toBe(false);
    expect(Object.values(image.jobs).flatMap(runs).join("\n")).not.toMatch(/--cache-(from|to)\b/);
  });

  it("downloads the images that the smoke workflow saved", () => {
    const download = stepsOf(publish).find((step) => step.uses?.startsWith("actions/download-artifact@"));
    expect(download?.with?.pattern).toBe("seira-server-*");
  });

  it("publishes to this repository's own package only", () => {
    const step = stepsOf(publish).find((each) => each.run?.includes("imagetools create"));
    expect(step?.env?.REPOSITORY).toBe("${{ github.repository }}");
    expect(step?.run).toContain('image="ghcr.io/${REPOSITORY,,}"');
    for (const run of runs(publish)) {
      for (const [name] of run.matchAll(/ghcr\.io\S*/g)) expect(["ghcr.io", 'ghcr.io/${REPOSITORY,,}"']).toContain(name);
    }
  });
});

describe("Package workflows", () => {
  it("stops a macOS release build that has no Apple secret, and keeps the unsigned test build for a manual run", () => {
    const mode = stepsOf(workflows.get(MACOS)!.jobs.package!).find((step) => step.id === "mode")!;
    expect(mode.env).toEqual({ ...APPLE_PASS, GATED: "${{ inputs.gated }}" });
    const dir = mkdtempSync(join(tmpdir(), "seira-macos-mode-"));
    try {
      const run = (gated: string, set: string[]) => {
        const out = join(dir, `out-${gated}-${set.length}`);
        writeFileSync(out, "");
        const env: Record<string, string> = { PATH: process.env.PATH!, GITHUB_OUTPUT: out, GATED: gated };
        for (const name of APPLE_SECRETS) env[name] = set.includes(name) ? "value" : "";
        const result = spawnSync("bash", ["-c", mode.run!], { encoding: "utf8", env });
        return { status: result.status, stdout: result.stdout, output: readFileSync(out, "utf8") };
      };
      const release = run("true", []);
      expect(release.status).toBe(1);
      expect(release.stdout).toContain("::error::A release build needs all five Apple secrets");
      expect(release.output).toBe("");
      const manual = run("", []);
      expect(manual.status).toBe(0);
      expect(manual.output).toBe("signed=false\n");
      for (const gated of ["true", ""]) {
        const signed = run(gated, APPLE_SECRETS);
        expect(signed.status, gated).toBe(0);
        expect(signed.output, gated).toBe("signed=true\n");
        expect(run(gated, APPLE_SECRETS.slice(1)).status, gated).toBe(1);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("include the Windows installer and the macOS apps", () => {
    expect(packageFiles).toContain("package-windows.yml");
    expect(packageFiles).toContain("package-macos.yml");
  });

  it("start only by hand or from the release workflow, so a pull request never runs them", () => {
    for (const [file, flow] of packageWorkflows) expect(Object.keys(flow.on), file).toEqual(["workflow_dispatch", "workflow_call"]);
  });

  it("ask for no job permission, so the token stays read-only", () => {
    for (const [file, flow] of packageWorkflows) {
      for (const [id, job] of Object.entries(flow.jobs)) {
        const expected = id === "approval" ? {} : id === "gate" ? { contents: "read", "pull-requests": "read" } : isAttach(file, id) ? { contents: "write" } : undefined;
        expect(job.permissions, `${file} job ${id}`).toEqual(expected);
      }
    }
  });

  it("use an environment only to read the signing secrets, and only the release environment", () => {
    for (const [file, flow] of packageWorkflows) {
      for (const [id, job] of Object.entries(flow.jobs)) {
        if (job.environment === undefined || id === "approval") continue;
        expect(job.environment, `${file} job ${id}`).toBe("release");
        if (isAttach(file, id)) continue;
        expect(JSON.stringify(job), `${file} job ${id}`).toContain("secrets.");
      }
    }
  });

  it("run the release gate, and ask a person to approve a flagged run, before the job that reads the secrets", () => {
    for (const [file, flow] of packageWorkflows) {
      const gated = Object.entries(flow.jobs).filter(([id, job]) => job.environment === "release" && !isAttach(file, id));
      if (gated.length === 0) continue;
      expect(flow.jobs.approval?.environment, file).toBe("release-approval");
      expect(flow.jobs.approval?.if, file).toBe(FLAGGED);
      expect(flow.jobs.approval?.needs, file).toBe("gate");
      expect(flow.jobs.gate?.needs, file).toBe("commit");
      for (const [id, job] of gated) {
        expect(job.needs, `${file} job ${id}`).toEqual(["commit", "gate", "approval"]);
        expect(job.if, `${file} job ${id}`).toBe(
          `\${{ !cancelled() && needs.commit.result == 'success' && ${MAIN_REF} && ${GATE_CLEAR} }}`,
        );
      }
    }
  });

  it("use no dependency cache, so no other run can change what a package contains", () => {
    for (const [file, flow] of packageWorkflows) {
      const steps = Object.values(flow.jobs).flatMap(stepsOf);
      expect(steps.some((step) => step.uses?.startsWith("actions/cache")), file).toBe(false);
      const nodes = steps.filter((step) => step.uses?.startsWith("actions/setup-node@"));
      expect(nodes.length, file).toBeGreaterThan(0);
      for (const step of nodes) {
        expect(step.with?.cache, file).toBeUndefined();
        expect(step.with?.["package-manager-cache"], file).toBe(false);
      }
      if (file !== SNAP) continue;
      for (const step of steps.filter((step) => step.uses?.startsWith("pnpm/action-setup@"))) {
        expect(step.with?.cache, file).toBe(false);
      }
    }
  });

  it("run on GitHub-hosted runners only", () => {
    for (const [file, flow] of packageWorkflows) {
      for (const [id, job] of Object.entries(flow.jobs)) {
        expect(job["runs-on"], `${file} job ${id}`).toMatch(/^(ubuntu|windows|macos)-[0-9a-z.-]+$/);
      }
    }
  });

  it("package only through package.json scripts that never publish", () => {
    for (const [file, flow] of packageWorkflows) {
      const commands = Object.values(flow.jobs).flatMap(runs);
      expect(commands.some((run) => run.includes("electron-builder")), file).toBe(false);
      const used = commands.flatMap((run) => [...run.matchAll(/\bpnpm (package:[\w:-]+)/g)].map(([, name]) => name));
      expect(used.length, file).toBeGreaterThan(0);
      for (const name of used) {
        expect(scripts[name], `${file} runs ${name}`).toMatch(/electron-builder .*--publish never$/);
      }
    }
  });

  it("upload their packages as one workflow artifact and fail when no file matches", () => {
    for (const [file, flow] of packageWorkflows) {
      const uploads = Object.values(flow.jobs).flatMap(stepsOf).filter((step) => step.uses?.startsWith("actions/upload-artifact@"));
      expect(uploads.length, file).toBe(file === "package-windows.yml" ? 2 : 1);
      for (const upload of uploads) expect(upload.with?.["if-no-files-found"], file).toBe("error");
    }
  });

  it("upload the Microsoft Store package apart from the Windows installer", () => {
    const uploads = Object.values(workflows.get("package-windows.yml")!.jobs).flatMap(stepsOf).filter((step) => step.uses?.startsWith("actions/upload-artifact@"));
    expect(uploads.map((step) => step.with?.name)).toEqual([
      "seira-${{ steps.version.outputs.version }}-windows-x64",
      "seira-${{ steps.version.outputs.version }}-windows-x64-store",
    ]);
    expect(uploads[1].with?.path).toBe("${{ runner.temp }}/seira-windows-x64-store/");
    expect(uploads[1].with?.["retention-days"]).toBe(14);
  });
});

describe("macOS attach job", () => {
  const flow = workflows.get(MACOS)!;
  const text = texts.get(MACOS)!;
  const job = flow.jobs[ATTACH]!;
  const steps = stepsOf(job);
  const upload = steps.find((step) => step.run?.includes('release-assets.mjs" upload'))!;
  const check = steps.find((step) => step.run?.includes("sha256sum -c SHA256SUMS-mac.txt"))!;
  const download = steps.findIndex((step) => step.uses?.startsWith("actions/download-artifact@"));

  it("is the last job of the macOS workflow, and the package job hands it three outputs", () => {
    expect(Object.keys(flow.jobs)).toEqual(["commit", "gate", "approval", "package", ATTACH]);
    expect(flow.jobs.package!.outputs).toEqual({
      signed: "${{ steps.mode.outputs.signed }}",
      version: "${{ steps.version.outputs.version }}",
      artifact: "${{ steps.version.outputs.artifact }}",
    });
  });

  it("runs only for a signed build of a v* tag on main, after the package job succeeded, after the gate passed or after an approval in the same attempt", () => {
    expect(job.if).toBe(ATTACH_IF);
  });

  it("needs the commit, gate, approval and package jobs", () => {
    expect(job.needs).toEqual(["commit", "gate", "approval", "package"]);
  });

  it("runs on a GitHub-hosted runner with a bounded timeout, behind the release environment", () => {
    expect(job["runs-on"]).toBe("ubuntu-24.04");
    expect(job["timeout-minutes"]).toBe(45);
    expect(job.environment).toBe("release");
  });

  it("asks for the write permission on contents and nothing else", () => {
    expect(job.permissions).toEqual({ contents: "write" });
  });

  it("reads no secret", () => {
    expect(JSON.stringify(job)).not.toContain("secrets.");
    expect(job).not.toHaveProperty("secrets");
    expect(text.slice(text.indexOf("\n  attach:"))).not.toContain("secrets.");
  });

  it("checks out only the script, from the workflow commit, without credentials", () => {
    const checkouts = steps.filter((step) => step.uses?.startsWith("actions/checkout@"));
    expect(checkouts).toHaveLength(1);
    expect(checkouts[0]!.with).toEqual({
      ref: "${{ github.sha }}",
      "persist-credentials": false,
      "sparse-checkout": "scripts/release-assets.mjs",
      "sparse-checkout-cone-mode": false,
    });
  });

  it("downloads the artifact that the package job names, into a folder of the runner", () => {
    const downloads = steps.filter((step) => step.uses?.startsWith("actions/download-artifact@"));
    expect(downloads).toHaveLength(1);
    expect(downloads[0]!.uses).toMatch(/^actions\/download-artifact@[0-9a-f]{40}$/);
    expect(downloads[0]!.with).toEqual({
      name: "${{ needs.package.outputs.artifact }}",
      path: "${{ runner.temp }}/seira-macos",
    });
  });

  it("checks the file set and the SHA-256 sums after the download and before the upload", () => {
    expect(steps.indexOf(check)).toBeGreaterThan(download);
    expect(steps.indexOf(check)).toBeLessThan(steps.indexOf(upload));
    expect(check.run).toContain("set -euo pipefail");
    expect(check.run).toContain("exactly the twelve expected files");
    for (const file of MAC_FILES) expect(check.run, file).toContain(file);
  });

  it("uploads the twelve files in the documented order, to this repository, then checks the release", () => {
    expect(upload.run).toContain('release-assets.mjs" upload "$TAG"');
    expect(upload.run).toContain('--repo "$GITHUB_REPOSITORY"');
    const listed = [...upload.run!.matchAll(/"(Seira-\$VERSION-[^"]+)"|\b(latest-mac\.yml|Seira\.dmg|Seira-intel\.dmg|SHA256SUMS-mac\.txt)\b/g)].map(
      (match) => match[1] ?? match[2],
    );
    expect(listed).toEqual(MAC_FILES);
    const checkCommand = 'release-assets.mjs" check "$TAG" --repo "$GITHUB_REPOSITORY"';
    expect(upload.run!.indexOf(checkCommand)).toBeGreaterThan(upload.run!.indexOf('--repo "$GITHUB_REPOSITORY"'));
  });

  it("stops when the ref is not v plus the version of the build", () => {
    expect(upload.run).toContain('[ "$TAG" = "v$VERSION" ]');
  });

  it("passes the token, the tag and the version through env only", () => {
    expect(upload.env).toEqual({
      GH_TOKEN: "${{ github.token }}",
      TAG: "${{ inputs.ref }}",
      VERSION: "${{ needs.package.outputs.version }}",
      STAGE: "${{ runner.temp }}/seira-macos",
    });
    for (const run of runs(job)) expect(run).not.toContain("${{");
  });

  it("never publishes, creates, edits or uploads a release from a command line", () => {
    const all = runs(job).join("\n");
    for (const forbidden of ["publish", "gh release create", "gh release edit", "gh release upload", "gh release", "git tag", "git push"]) {
      expect(all, forbidden).not.toContain(forbidden);
    }
  });

  it("leaves every other job of the package workflows without a write permission", () => {
    for (const [file, flow] of packageWorkflows) {
      for (const [id, other] of Object.entries(flow.jobs)) {
        if (isAttach(file, id)) continue;
        expect(other.permissions, `${file} job ${id}`).toEqual(id === "approval" ? {} : id === "gate" ? { contents: "read", "pull-requests": "read" } : undefined);
      }
    }
  });
});

describe("CI vitest job", () => {
  const job = workflow.jobs.vitest;
  const shards = VITEST_SHARDS["ubuntu-latest"];

  it("runs the shard count that scripts/ci-scope.mjs names", () => {
    expect(job.strategy?.matrix?.shard).toEqual(Array.from({ length: shards }, (_, index) => index + 1));
    expect(job.name).toContain(`/${shards}`);
    const command = runs(job).find((run) => run.includes("--shard="));
    expect(command).toContain(`--shard=\${{ matrix.shard }}/${shards}`);
  });

  it("runs the worker count that scripts/ci-scope.mjs names", () => {
    const tests = stepsOf(job).find((step) => step.run?.includes("--shard="));
    expect(Number(tests?.env?.SEIRA_VITEST_WORKERS)).toBe(VITEST_WORKERS["ubuntu-latest"]);
  });
});

describe("CI Electron download", () => {
  it("retries the download before the first step that loads Electron", () => {
    const firstLoad = { vitest: (run: string) => run.includes("--shard="), build: (run: string) => run.includes("pnpm check:electron") };
    for (const [name, loads] of Object.entries(firstLoad)) {
      const steps = stepsOf(workflow.jobs[name]!);
      const prepare = steps.findIndex((step) => step.run === "node scripts/prepare-electron.mjs");
      const load = steps.findIndex((step) => loads(step.run ?? ""));
      expect(prepare, `${name} job has the prepare step`).toBeGreaterThanOrEqual(0);
      expect(load, `${name} job loads Electron`).toBeGreaterThanOrEqual(0);
      expect(prepare, `${name} job prepares Electron first`).toBeLessThan(load);
    }
  });

  it("never loads Electron inline in a step", () => {
    for (const job of Object.values(workflow.jobs)) {
      for (const run of runs(job)) expect(run).not.toContain("require('electron')");
    }
  });
});

describe("CI workers job", () => {
  const job = workflow.jobs.workers!;

  it("starts after checks and takes its matrix from the scope output", () => {
    expect(job.needs).toBe("checks");
    expect(job.strategy?.matrix?.worker).toBe("${{ fromJSON(needs.checks.outputs.workers) }}");
    expect(job.strategy?.["fail-fast"]).toBe(false);
    expect(job.name).toBe("worker (${{ matrix.worker.name }})");
    expect(workflow.jobs.checks.outputs?.workers).toBe("${{ steps.scope.outputs.workers }}");
  });

  it("skips a draft pull request, and a run with no Worker in scope", () => {
    expect(job.if).toBe("${{ github.event.pull_request.draft != true && needs.checks.outputs.workers != '[]' }}");
  });

  it("runs the check and the test of the Worker through env", () => {
    const check = stepsOf(job).find((step) => step.run === 'pnpm run "$CHECK"');
    const test = stepsOf(job).find((step) => step.run === 'pnpm run "$TEST"');
    expect(check?.env).toEqual({ CHECK: "${{ matrix.worker.check }}" });
    expect(test?.env).toEqual({ TEST: "${{ matrix.worker.test }}" });
    expect(runs(job).some((run) => run.includes("pnpm install --frozen-lockfile"))).toBe(true);
  });

  it("has a GitHub-hosted runner, no permission, no secret and no environment, and never deploys", () => {
    expect(job["runs-on"]).toBe("ubuntu-24.04");
    expect(job.permissions).toBeUndefined();
    expect(job.environment).toBeUndefined();
    expect(JSON.stringify(job)).not.toContain("secrets.");
    for (const run of runs(job)) expect(run).not.toMatch(/deploy|wrangler/);
  });

  it("leaves the Worker and Electron unit tests out of the Vitest shards", () => {
    const shardRuns = runs(workflow.jobs.vitest).join("\n");
    expect(shardRuns).not.toContain("broker:test");
    expect(shardRuns).not.toContain("test:electron");
    const electron = stepsOf(workflow.jobs.build).find((step) => step.name === "Electron unit tests");
    expect(electron?.run).toBe("pnpm test:electron");
    expect(electron?.if).toBeUndefined();
  });
});

describe("CI native job", () => {
  const job = workflow.jobs.native!;

  it("starts after checks, and skips a draft and a change that cannot break the native files", () => {
    expect(job.needs).toBe("checks");
    expect(job.if).toBe("${{ github.event.pull_request.draft != true && needs.checks.outputs.native == 'true' }}");
    expect(workflow.jobs.checks.outputs?.native).toBe("${{ steps.scope.outputs.native }}");
  });

  it("runs on a GitHub-hosted Windows and macOS runner, with no permission, no secret and no environment", () => {
    expect(job.strategy?.matrix?.runner).toEqual(["windows-2025", "macos-15"]);
    expect(job.strategy?.["fail-fast"]).toBe(false);
    expect(job["runs-on"]).toBe("${{ matrix.runner }}");
    expect(job.permissions).toBeUndefined();
    expect(job.environment).toBeUndefined();
    expect(JSON.stringify(job)).not.toContain("secrets.");
  });

  it("builds the helper on Windows only, and runs the native tests without the dependencies", () => {
    const build = stepsOf(job).find((step) => step.run?.includes("prepare-job-fence"));
    expect(build?.run).toBe("node scripts/prepare-job-fence.mjs --test");
    expect(build?.if).toBe("${{ runner.os == 'Windows' }}");
    expect(runs(job)).toContain('node --test "native/**/*.test.mjs"');
    expect(runs(job).some((run) => run.includes("pnpm"))).toBe(false);
  });
});

describe("CI go job", () => {
  const job = workflow.jobs.go!;

  it("starts after checks, runs on every pull request, and the gate waits for it", () => {
    expect(job.needs).toBe("checks");
    expect(job.if).toBeUndefined();
    expect(workflow.jobs.gate.needs).toContain("go");
  });

  it("runs on the fixed ubuntu-24.04 runner (no vars expression), with no permission, secret or environment", () => {
    expect(job["runs-on"]).toBe("ubuntu-24.04");
    expect(String(job["runs-on"])).not.toContain("vars.");
    expect(job.permissions).toBeUndefined();
    expect(job.environment).toBeUndefined();
    expect(JSON.stringify(job)).not.toContain("secrets.");
  });

  it("verifies, vets and tests the seira-wa module, and passes with a notice while the module is absent", () => {
    expect(runs(job)).toEqual(expect.arrayContaining(["go mod verify", "go vet ./...", "go test -p 4 ./..."]));
    expect(runs(job).join("\n")).toContain("seira-wa/go.mod");
    const setup = stepsOf(job).find((step) => step.uses?.startsWith("actions/setup-go@"));
    expect(setup?.uses).toMatch(/^actions\/setup-go@[0-9a-f]{40}$/);
    expect(texts.get("ci.yml")!).toMatch(/uses: actions\/setup-go@[0-9a-f]{40} # v\d/);
    expect(setup?.with?.cache).toBe(false);
  });
});

describe("CI reset smoke job", () => {
  const job = workflow.jobs["reset-smoke"]!;

  it("starts after checks, and skips a draft and a change that cannot break the reset", () => {
    expect(job.needs).toBe("checks");
    expect(job.if).toBe("${{ github.event.pull_request.draft != true && needs.checks.outputs.reset == 'true' }}");
    expect(job.name).toBe("reset smoke (${{ matrix.runner }})");
    expect(workflow.jobs.checks.outputs?.reset).toBe("${{ steps.scope.outputs.reset }}");
  });

  it("runs on a GitHub-hosted Windows and macOS runner, with no permission, no secret and no environment", () => {
    expect(job.strategy?.matrix?.runner).toEqual(["windows-2025", "macos-15"]);
    expect(job.strategy?.["fail-fast"]).toBe(false);
    expect(job["runs-on"]).toBe("${{ matrix.runner }}");
    expect(job["timeout-minutes"]).toBe(15);
    expect(job.permissions).toBeUndefined();
    expect(job.environment).toBeUndefined();
    expect(JSON.stringify(job)).not.toContain("secrets.");
  });

  it("installs Electron alone, with no project dependency, and runs the smoke", () => {
    const commands = runs(job);
    expect(commands).toContain('node scripts/reset-smoke/install-electron.mjs "${{ runner.temp }}/electron"');
    expect(commands).toContain('node scripts/reset-smoke/run.mjs "${{ runner.temp }}/electron"');
    expect(commands.some((run) => run.includes("pnpm"))).toBe(false);
    for (const step of stepsOf(job).filter((entry) => entry.uses?.startsWith("actions/checkout"))) expect(step.with).toEqual({ "persist-credentials": false });
    for (const step of stepsOf(job).filter((entry) => entry.uses)) expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
  });
});

describe("CI server image job", () => {
  const job = workflow.jobs["server-image"]!;

  it("calls the smoke workflow when the heavy jobs run, and not for a draft", () => {
    expect(job.uses).toBe("./.github/workflows/server-image-smoke.yml");
    expect(job.needs).toBe("checks");
    expect(job.if).toBe("${{ github.event.pull_request.draft != true && needs.checks.outputs.heavy == 'true' }}");
    expect(job.with).toBeUndefined();
    expect(job.permissions).toBeUndefined();
  });
});

describe("CI required checks", () => {
  it("runs the locale, lint and local-detail checks in the checks job", () => {
    const commands = runs(workflow.jobs.checks);
    for (const command of ["pnpm i18n:check", "pnpm lint", "node scripts/check-local-leaks.mjs", "node scripts/check-brand-names.mjs"]) {
      expect(commands.some((run) => run.includes(command)), command).toBe(true);
    }
  });

  it("runs the type check in the build job", () => {
    expect(runs(workflow.jobs.build).some((run) => run.includes("pnpm typecheck"))).toBe(true);
  });
});

const SOME_WORKERS = '[{"name":"push-relay","check":"push:check","test":"push:test"}]';

describe("CI gate", () => {
  const gate = workflow.jobs.gate;
  const others = Object.keys(workflow.jobs).filter((id) => id !== "gate");

  /** Run the real gate script, not a copy of its logic. */
  function runGate(needs: Record<string, { result: string }>, extra: Record<string, string> = {}) {
    const command = runs(gate).find((run) => run.includes("node --input-type=module")) as string;
    const script = /node --input-type=module -e '([^']+)'/.exec(command);
    expect(script).not.toBeNull();
    const check = spawnSync(process.execPath, ["--input-type=module", "-e", script![1]], {
      env: { ...process.env, DRAFT: "", HEAVY: "true", WORKERS: SOME_WORKERS, ...extra, NEEDS: JSON.stringify(needs) },
      encoding: "utf8",
      timeout: 10_000,
    });
    expect(check.error).toBeUndefined();
    return check;
  }

  const allWith = (result: string) => Object.fromEntries(others.map((id) => [id, { result }]));

  it("is the one required check, named CI, and runs even after a failure", () => {
    expect(gate.name).toBe("CI");
    expect(gate.if).toBe("${{ !cancelled() }}");
    expect(others.length).toBeGreaterThan(0);
  });

  it("waits for every other job", () => {
    const needs = Array.isArray(gate.needs) ? gate.needs : [gate.needs];
    expect([...needs].sort()).toEqual([...others].sort());
  });

  it("passes when every job succeeded", () => {
    const check = runGate(allWith("success"));
    expect(check.status, check.stderr).toBe(0);
  });

  it.each(["failure", "cancelled", "skipped"])("fails when a job ends as %s", (result) => {
    const check = runGate({ ...allWith("success"), [others[0]]: { result } });
    expect(check.status).toBe(1);
    expect(check.stderr).toContain(others[0]);
  });
});

describe("CI skips jobs only when it may", () => {
  const gate = workflow.jobs.gate;
  const heavy = ["build", "vitest", "server-image"];
  const NONE = "[]";
  type Needs = Record<string, { result: string }>;
  const needs = (result: string): Needs => ({
    checks: { result: "success" },
    build: { result },
    vitest: { result },
    workers: { result },
    "server-image": { result },
    native: { result },
    // `go` never skips: the gate accepts only success for it.
    go: { result: "success" },
    "reset-smoke": { result },
  });
  const run = (extra: Record<string, string>, jobs: Needs) => {
    const command = runs(gate).find((line) => line.includes("node --input-type=module")) as string;
    const script = /node --input-type=module -e '([^']+)'/.exec(command)![1];
    return spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, DRAFT: "", HEAVY: "true", WORKERS: SOME_WORKERS, ...extra, NEEDS: JSON.stringify(jobs) }, encoding: "utf8", timeout: 10_000,
    });
  };
  const skipped = (...ids: string[]): Needs => ({ ...needs("success"), ...Object.fromEntries(ids.map((id) => [id, { result: "skipped" }])) });

  it("listens for a draft that becomes ready, with the default types", () => {
    expect((workflow.on.pull_request as { types: string[] }).types).toEqual(["opened", "synchronize", "reopened", "ready_for_review"]);
  });

  it("skips build, the shards and the image on a draft, and on a pull request that changes light files only", () => {
    for (const id of heavy) {
      const condition = String(workflow.jobs[id].if);
      expect(condition, id).toContain("github.event.pull_request.draft != true");
      expect(condition, id).toContain("needs.checks.outputs.heavy == 'true'");
      expect(workflow.jobs[id].needs, id).toBe("checks");
    }
    expect(workflow.jobs.checks.if).toBeUndefined();
    expect(workflow.jobs.checks.outputs?.heavy).toBe("${{ steps.scope.outputs.heavy }}");
  });

  it("passes when a draft skipped every job after checks", () => {
    expect(run({ DRAFT: "true" }, needs("skipped")).status).toBe(0);
  });

  it("passes when the scope skipped the heavy jobs and no Worker is in scope", () => {
    expect(run({ HEAVY: "false", WORKERS: NONE, NATIVE: "false", RESET: "false" }, needs("skipped")).status).toBe(0);
  });

  it("passes when no Worker is in scope and the heavy jobs ran", () => {
    expect(run({ WORKERS: NONE }, skipped("workers")).status).toBe(0);
  });

  it("passes when the heavy jobs were skipped and a Worker ran", () => {
    expect(run({ HEAVY: "false" }, skipped(...heavy)).status).toBe(0);
  });

  it("fails when workers was skipped while a Worker is in scope", () => {
    const check = run({}, skipped("workers"));
    expect(check.status).toBe(1);
    expect(check.stderr).toContain("workers");
  });

  it("fails when the go job was skipped", () => {
    const check = run({ DRAFT: "true" }, { ...needs("skipped"), go: { result: "skipped" } });
    expect(check.status).toBe(1);
    expect(check.stderr).toContain("go");
  });

  it("passes when the native job was skipped because its files are not in scope", () => {
    expect(run({ NATIVE: "false" }, skipped("native")).status).toBe(0);
  });

  it("passes when the reset smoke job was skipped because its files are not in scope", () => {
    expect(run({ RESET: "false" }, skipped("reset-smoke")).status).toBe(0);
  });

  it("fails when the reset smoke job was skipped while its files are in scope", () => {
    const check = run({ RESET: "true" }, skipped("reset-smoke"));
    expect(check.status).toBe(1);
    expect(check.stderr).toContain("reset-smoke");
  });

  it("fails when the native job was skipped while its files are in scope", () => {
    const check = run({ NATIVE: "true" }, skipped("native"));
    expect(check.status).toBe(1);
    expect(check.stderr).toContain("native");
  });

  it("fails when the server image was skipped while the heavy jobs run", () => {
    const check = run({}, skipped("server-image"));
    expect(check.status).toBe(1);
    expect(check.stderr).toContain("server-image");
  });

  it("fails when build or the shards were skipped without a reason", () => {
    const check = run({}, skipped("build", "vitest"));
    expect(check.status).toBe(1);
    expect(check.stderr).toContain("build, vitest");
  });

  it("fails when checks did not pass, even on a draft, and when its outputs are empty", () => {
    for (const result of ["failure", "skipped", "cancelled"]) {
      expect(run({ DRAFT: "true" }, { ...needs("skipped"), checks: { result } }).status, result).toBe(1);
    }
    expect(run({ HEAVY: "", WORKERS: "" }, { ...needs("skipped"), checks: { result: "failure" } }).status).toBe(1);
  });

  it.each(["failure", "cancelled"])("fails when any job ends as %s, even when it could be skipped", (result) => {
    for (const id of ["build", "vitest", "workers", "server-image", "native", "reset-smoke", "go"]) {
      expect(run({ DRAFT: "true" }, { ...needs("skipped"), [id]: { result } }).status, id).toBe(1);
      expect(run({ HEAVY: "false", WORKERS: NONE, NATIVE: "false", RESET: "false" }, { ...needs("skipped"), [id]: { result } }).status, id).toBe(1);
    }
  });

  it("cancels an older run of the same pull request only, never a run on main, in the merge queue or a manual start", () => {
    expect(workflow.concurrency?.["cancel-in-progress"]).toBe("${{ github.event_name == 'pull_request' }}");
    expect(workflow.concurrency?.group).toContain("format('pr-{0}', github.event.pull_request.number)");
    expect(workflow.concurrency?.group).toContain("format('manual-{0}', github.run_id)");
    expect(workflow.concurrency?.group).toContain("github.ref");
  });

  it("decides the scope from the base and head commits of a pull request or a merge queue entry through env", () => {
    const step = stepsOf(workflow.jobs.checks).find((item) => item.id === "scope");
    expect(step?.run).toBe("node scripts/ci-heavy.mjs");
    expect(step?.env).toEqual({
      EVENT_NAME: "${{ github.event_name }}",
      BASE_SHA: "${{ github.event.pull_request.base.sha || github.event.merge_group.base_sha }}",
      HEAD_SHA: "${{ github.event.pull_request.head.sha || github.event.merge_group.head_sha }}",
    });
  });
});

describe("Release job conditions", () => {
  type Result = "success" | "failure" | "skipped";
  interface Case {
    name: string;
    pass?: string;
    gate?: Result;
    approval: Result;
    approvalAttempt?: number;
    attempt?: number;
    ref?: string;
    first?: Result;
    runs: boolean;
  }

  const cases: Case[] = [
    { name: "runs with no person when the gate passed", pass: "true", approval: "skipped", runs: true },
    { name: "runs again with no person when the gate passes in a later attempt", pass: "true", approval: "skipped", attempt: 2, runs: true },
    { name: "runs when the gate flagged the run and the wait ended in this attempt", pass: "false", approval: "success", approvalAttempt: 1, runs: true },
    { name: "does not run when the gate flagged the run and nobody approved", pass: "false", approval: "skipped", runs: false },
    { name: "does not run when the approval is rejected", pass: "false", approval: "failure", runs: false },
    { name: "does not run on an approval of an earlier attempt", pass: "false", approval: "success", approvalAttempt: 1, attempt: 2, runs: false },
    { name: "runs on an approval of this attempt after a re-run of all jobs", pass: "false", approval: "success", approvalAttempt: 2, attempt: 2, runs: true },
    { name: "does not run when the gate refused", gate: "failure", approval: "skipped", runs: false },
    { name: "does not run when the gate was skipped", gate: "skipped", approval: "skipped", runs: false },
    { name: "does not run when the gate gave no answer", pass: "", approval: "skipped", runs: false },
    { name: "does not run outside main, even when the gate passed", pass: "true", approval: "skipped", ref: "refs/heads/feature", runs: false },
    { name: "does not run outside main, even after an approval", pass: "false", approval: "success", approvalAttempt: 1, ref: "refs/tags/v1.0.0", runs: false },
    { name: "does not run when the first job failed", pass: "true", approval: "skipped", first: "failure", runs: false },
  ];

  const evaluate = (condition: string, scope: Record<string, unknown>) => {
    const expression = condition.trim().replace(/^\$\{\{/, "").replace(/\}\}$/, "").replace(/needs\.([a-z]+(?:-[a-z]+)+)\./g, 'needs["$1"].');
    const startsWith = (text: unknown, start: unknown) =>
      String(text ?? "").toLowerCase().startsWith(String(start).toLowerCase());
    const names = ["needs", "github", "inputs", "cancelled", "startsWith"];
    const values = [scope.needs, scope.github, scope.inputs, () => false, startsWith];
    return Boolean(new Function(...names, `return (${expression});`)(...values));
  };

  const flows = [
    { file: MACOS, job: "package", first: "commit" },
    { file: NPM, job: "publish", first: "commit" },
    { file: IMAGE, job: "publish", first: "image" },
    { file: SNAP, job: "build", first: "commit" },
    { file: MSSTORE, job: "build", first: "commit" },
  ];

  for (const flow of flows) {
    describe(`${flow.file} job ${flow.job}`, () => {
      it.each(cases)("$name", (each) => {
        const needs: Record<string, unknown> = {
          [flow.first]: { result: each.first ?? "success", outputs: {} },
          gate: { result: each.gate ?? "success", outputs: { pass: each.pass } },
          approval: {
            result: each.approval,
            outputs: each.approvalAttempt === undefined ? {} : { attempt: each.approvalAttempt },
          },
        };
        const github = { run_attempt: each.attempt ?? 1, ref: each.ref ?? "refs/heads/main", event_name: "workflow_dispatch" };
        const condition = workflows.get(flow.file)!.jobs[flow.job]!.if!;
        expect(evaluate(condition, { needs, github, inputs: {} })).toBe(each.runs);
      });
    });
  }

  it("never runs the npm publish job for a release event", () => {
    const needs = { commit: { result: "success", outputs: {} }, gate: { result: "success", outputs: { pass: "true" } }, approval: { result: "skipped", outputs: {} } };
    const github = { run_attempt: 1, ref: "refs/heads/main", event_name: "release" };
    expect(evaluate(workflows.get(NPM)!.jobs.publish!.if!, { needs, github, inputs: {} })).toBe(false);
  });

  for (const file of [SNAP, MSSTORE]) {
    it.each(cases)(`${file} job publish: $name`, (each) => {
      const needs: Record<string, unknown> = {
        commit: { result: each.first ?? "success", outputs: {} },
        build: { result: "success", outputs: {} },
        gate: { result: each.gate ?? "success", outputs: { pass: each.pass } },
        approval: { result: each.approval, outputs: each.approvalAttempt === undefined ? {} : { attempt: each.approvalAttempt } },
      };
      const github = { run_attempt: each.attempt ?? 1, ref: each.ref ?? "refs/heads/main", event_name: "workflow_dispatch" };
      expect(evaluate(workflows.get(file)!.jobs.publish!.if!, { needs, github, inputs: {} })).toBe(each.runs);
    });

    it(`does not run the ${file} publish job when the build failed or was skipped`, () => {
      for (const result of ["failure", "skipped", "cancelled"]) {
        const needs = { commit: { result: "success", outputs: {} }, build: { result, outputs: {} }, gate: { result: "success", outputs: { pass: "true" } }, approval: { result: "skipped", outputs: {} } };
        const github = { run_attempt: 1, ref: "refs/heads/main", event_name: "workflow_dispatch" };
        expect(evaluate(workflows.get(file)!.jobs.publish!.if!, { needs, github, inputs: {} }), result).toBe(false);
      }
    });

    it(`never runs the ${file} build or publish job for a release event`, () => {
      const needs = { commit: { result: "success", outputs: {} }, build: { result: "success", outputs: {} }, gate: { result: "success", outputs: { pass: "true" } }, approval: { result: "skipped", outputs: {} } };
      const github = { run_attempt: 1, ref: "refs/heads/main", event_name: "release" };
      for (const id of ["build", "publish"]) expect(evaluate(workflows.get(file)!.jobs[id]!.if!, { needs, github, inputs: {} }), id).toBe(false);
    });
  }

  it.each([
    { pass: "false", asks: true },
    { pass: "true", asks: false },
    { pass: "", asks: false },
    { pass: undefined, asks: false },
  ])("asks for approval when the gate output is $pass: $asks", ({ pass, asks }) => {
    for (const flow of flows) {
      const condition = workflows.get(flow.file)!.jobs.approval!.if!;
      expect(evaluate(condition, { needs: { gate: { outputs: { pass } } }, github: {}, inputs: {} }), flow.file).toBe(asks);
    }
  });
});

describe("Release gate step", () => {
  const SHA = "0123456789abcdef0123456789abcdef01234567";
  const GATE_FLOWS: { file: string; cases: { name: string; env: Record<string, string> }[] }[] = [
    { file: IMAGE, cases: [{ name: "tag", env: { TAG: "v0.1.1" } }, { name: "commit", env: { TAG: "" } }] },
    { file: NPM, cases: [{ name: "tag", env: { TAG: "v0.1.1" } }] },
    { file: SNAP, cases: [{ name: "tag", env: { TAG: "v0.1.1" } }] },
    { file: MSSTORE, cases: [{ name: "tag", env: { TAG: "v0.1.1" } }] },
    { file: MACOS, cases: [{ name: "tag", env: { REF: "v0.1.1" } }, { name: "branch", env: { REF: "main" } }] },
    { file: WINDOWS, cases: [{ name: "tag", env: { REF: "v0.1.1" } }, { name: "branch", env: { REF: "main" } }] },
    { file: RELEASE, cases: [{ name: "commit", env: {} }] },
  ];
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  // GitHub starts a `shell: bash` step as `bash --noprofile --norc -eo pipefail`, so the step must survive a non-zero gate exit status.
  const run = (file: string, env: Record<string, string>, gateStatus: number) => {
    const folder = mkdtempSync(join(tmpdir(), "gate-step-"));
    folders.push(folder);
    const bin = join(folder, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "node"), `#!/bin/sh\nexit ${gateStatus}\n`, { mode: 0o755 });
    writeFileSync(join(bin, "gh"), `#!/bin/sh\necho ${SHA}\n`, { mode: 0o755 });
    const output = join(folder, "output");
    writeFileSync(output, "");
    const step = stepsOf(workflows.get(file)!.jobs.gate!).find((each) => each.id === "gate")!;
    expect(step.shell, file).toBe("bash");
    const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", step.run!], {
      env: { PATH: `${bin}:${process.env.PATH}`, GITHUB_OUTPUT: output, GH_TOKEN: "token", REPOSITORY: "owner/repo", SHA, TAG: "", REF: "", ...env },
      encoding: "utf8",
      timeout: 10_000,
    });
    return { status: result.status, lines: readFileSync(output, "utf8").split("\n").filter(Boolean) };
  };

  for (const { file, cases } of GATE_FLOWS) {
    describe(file, () => {
      it.each(cases)("writes pass=true when the gate passes ($name run)", ({ env }) => {
        const result = run(file, env, 0);
        expect(result.status).toBe(0);
        expect(result.lines).toContain("pass=true");
        expect(result.lines).not.toContain("pass=false");
      });

      it.each(cases)("writes pass=false and succeeds when the gate flags the run, so the approval job can ask ($name run)", ({ env }) => {
        const result = run(file, env, 1);
        expect(result.status).toBe(0);
        expect(result.lines).toContain("pass=false");
        expect(result.lines).not.toContain("pass=true");
      });

      it.each(cases)("fails and writes no pass when the gate refuses the run or fails ($name run)", ({ env }) => {
        for (const gateStatus of [2, 127]) {
          const result = run(file, env, gateStatus);
          expect(result.status, `exit ${gateStatus}`).toBe(1);
          expect(result.lines.filter((line) => line.startsWith("pass=")), `exit ${gateStatus}`).toEqual([]);
        }
      });
    });
  }

  it("covers every workflow that runs the release gate", () => {
    const gated = [...workflows]
      .filter(([, flow]) => Object.values(flow.jobs).some((job) => runs(job).some((line) => line.includes(`node scripts/${GATE_SCRIPT}`))))
      .map(([file]) => file)
      .sort();
    expect(gated).toEqual(GATE_FLOWS.map((flow) => flow.file).sort());
  });
});

describe("Release workflow", () => {
  const release = workflows.get(RELEASE)!;
  const jobs = Object.entries(release.jobs);
  const WRITE_JOBS = ["blockers", "tag", "draft", "flatpak", "linux-attach", "windows", "macos", "publish"];
  const holdsPower = ([id, job]: [string, Job]) => id !== "flatpak" && job.steps !== undefined && (job.environment !== undefined && job.environment !== "release-approval" || (typeof job.permissions === "object" && Object.values(job.permissions).includes("write")));
  const TRUSTED_SCRIPT = /^node (?:"\$GITHUB_WORKSPACE\/)?scripts\/release-(?:assets|blockers|preflight)\.mjs"?(?: |$)/;

  it("starts only from a push to main that changes package.json, a schedule on main, or by hand", () => {
    expect(Object.keys(release.on).sort()).toEqual(["push", "schedule", "workflow_dispatch"]);
    expect(release.on.push).toEqual({ branches: ["main"], paths: ["package.json"] });
    expect(release.on.schedule).toEqual([{ cron: "41 */2 * * *" }]);
    for (const trigger of ["workflow_run", "pull_request", "pull_request_target", "issue_comment", "workflow_call"]) {
      expect(release.on, trigger).not.toHaveProperty(trigger);
    }
  });

  it("runs one release at a time and never cancels one that runs", () => {
    expect(release.concurrency).toEqual({ group: "release", "cancel-in-progress": false });
    expect(release.permissions).toEqual({ contents: "read" });
  });

  it("pins every action and every called workflow", () => {
    for (const [id, job] of jobs) {
      if (job.uses !== undefined) expect(job.uses, id).toMatch(/^\.\/\.github\/workflows\/package-(?:windows|macos)\.yml$/);
      for (const step of stepsOf(job)) if (step.uses !== undefined) expect(step.uses, `job ${id}`).toMatch(/^[^@\s]+@[0-9a-f]{40}$/);
    }
  });

  it("uses the release-approval environment only in the approval job, after the gate flagged the run", () => {
    expect(jobs.filter(([, job]) => job.environment === "release-approval").map(([id]) => id)).toEqual(["approval"]);
    const approval = release.jobs.approval!;
    expect(approval.needs).toBe("gate");
    expect(approval.if).toBe(FLAGGED);
    expect(approval.permissions).toEqual({});
    expect(stepsOf(approval).every((step) => step.uses === undefined)).toBe(true);
  });

  it("holds every job that writes behind the release gate on main, and the blocker check before the tag", () => {
    for (const id of WRITE_JOBS) {
      expect(release.jobs[id]!.if, id).toContain(MAIN_REF);
      expect(release.jobs[id]!.if, id).toContain(GATE_CLEAR);
    }
    expect(release.jobs.blockers!.needs).toEqual(["decide", "gate", "approval"]);
    expect(release.jobs.tag!.needs).toContain("blockers");
    expect(release.jobs.tag!.if).toContain("needs.blockers.result == 'success'");
    expect(release.jobs.draft!.needs).toContain("tag");
    for (const id of ["linux", "windows", "macos"]) expect(release.jobs[id]!.needs, id).toContain("draft");
  });

  it("gives the flatpak signing key and storage settings to one step of one job", () => {
    const withSecrets = jobs.flatMap(([id, job]) => stepsOf(job).filter((step) => JSON.stringify(step).includes("secrets.") && step.uses !== APP_TOKEN_ACTION).map((step) => [id, step] as const));
    expect(withSecrets).toHaveLength(1);
    const [id, step] = withSecrets[0]!;
    expect(id).toBe("flatpak");
    expect(release.jobs.flatpak!.environment).toBe(FLATPAK_ENV);
    expect(step.env).toEqual({ FLATPAK_GPG_PRIVATE_KEY: "${{ secrets.FLATPAK_GPG_PRIVATE_KEY }}", FLATPAK_RCLONE_CONF: "${{ secrets.FLATPAK_RCLONE_CONF }}" });
    expect(JSON.stringify({ ...step, env: undefined })).not.toContain("secrets.");
  });

  it("mints the App token only in a job of the release environment, from the two App secrets", () => {
    for (const [id, job] of jobs) {
      for (const step of stepsOf(job).filter((each) => each.uses === APP_TOKEN_ACTION)) {
        expect(job.environment, `job ${id}`).toBe("release");
        expect(step.with, `job ${id}`).toMatchObject(APP_SECRETS);
        expect(Object.keys(step.with ?? {}).filter((key) => key.startsWith("permission-")), `job ${id}`).toSatisfy((keys: string[]) => keys.every((key) => key === "permission-contents"));
      }
    }
    expect(jobs.filter(([, job]) => stepsOf(job).some((step) => step.uses === APP_TOKEN_ACTION)).map(([id]) => id)).toEqual(["blockers", "tag", "publish"]);
  });

  it("runs no code from the release commit in a job that holds a write token or the App token", () => {
    const powerful = jobs.filter(holdsPower);
    expect(powerful.map(([id]) => id)).toEqual(["blockers", "tag", "draft", "linux-attach", "publish", "server-image"]);
    for (const [id, job] of powerful) {
      for (const step of stepsOf(job)) {
        const where = `job ${id} step ${step.name ?? step.uses}`;
        if (step.uses?.startsWith("actions/checkout@")) {
          expect(step.with?.ref, where).toBe("${{ github.sha }}");
          expect(String(step.with?.["sparse-checkout"] ?? ""), where).toMatch(/^(?:scripts\/release-[a-z]+\.mjs\n?)+$/);
        }
        for (const line of (step.run ?? "").split("\n").map((each) => each.trim()).filter((each) => /(?:^|\s)(?:node|pnpm|npm|bun|bash|sh|python3?) /.test(each) && !/^(?:#|echo|\[|if |elif |\{)/.test(each))) {
          if (line.startsWith("node ")) expect(line, where).toMatch(TRUSTED_SCRIPT);
          else expect(line, where).not.toMatch(/^(?:pnpm|npm|bun|bash|sh|python3?|\.\/)/);
        }
      }
    }
  });

  it("builds the packages in jobs that hold no write token and no secret", () => {
    for (const id of ["linux"]) {
      const job = release.jobs[id]!;
      expect(job.environment, id).toBeUndefined();
      expect(job.permissions, id).toBeUndefined();
      expect(JSON.stringify(job), id).not.toContain("secrets.");
    }
  });

  it("calls the Windows and macOS workflows with the release tag and gated true", () => {
    for (const [id, file] of [["windows", WINDOWS], ["macos", MACOS]] as const) {
      expect(release.jobs[id]!.uses, id).toBe(`./.github/workflows/${file}`);
      expect(release.jobs[id]!.with, id).toEqual({ ref: "${{ needs.decide.outputs.tag }}", gated: true });
      expect(release.jobs[id]!.environment, id).toBeUndefined();
    }
  });

  it("passes the five Apple secrets by name to the macOS workflow, and no secret to the Windows workflow", () => {
    expect(release.jobs.macos!.secrets).toEqual(APPLE_PASS);
    expect(release.jobs.windows!.secrets).toBeUndefined();
    const call = workflows.get(MACOS)!.on.workflow_call as { secrets?: Record<string, { required?: boolean }> };
    expect(call.secrets).toEqual(Object.fromEntries(APPLE_SECRETS.map((name) => [name, { required: false }])));
    expect((workflows.get(WINDOWS)!.on.workflow_call as { secrets?: unknown }).secrets).toBeUndefined();
  });

  it("lets the Windows and macOS workflows be called with a ref and a gated input that is false by default", () => {
    for (const file of [WINDOWS, MACOS]) {
      const call = workflows.get(file)!.on.workflow_call as { inputs: Record<string, { required?: boolean; default?: unknown; type: string }> };
      expect(Object.keys(call.inputs).sort(), file).toEqual(["gated", "ref"]);
      expect(call.inputs.ref, file).toMatchObject({ required: true, type: "string" });
      expect(call.inputs.gated, file).toMatchObject({ required: false, default: false, type: "boolean" });
      expect(workflows.get(file)!.on.workflow_dispatch, file).toBeDefined();
      expect(JSON.stringify((workflows.get(file)!.on.workflow_dispatch as { inputs: object }).inputs), file).not.toContain("gated");
    }
  });

  it("attaches the Windows files to the draft release only for a v* tag on main, after the package job and the gate", () => {
    const flow = workflows.get(WINDOWS)!;
    const job = flow.jobs[ATTACH]!;
    expect(Object.keys(flow.jobs)).toEqual(["commit", "gate", "approval", "package", ATTACH]);
    expect(job.if).toBe(WINDOWS_ATTACH_IF);
    expect(job.needs).toEqual(["commit", "gate", "approval", "package"]);
    expect(job.environment).toBe("release");
    const upload = stepsOf(job).find((step) => step.run?.includes('release-assets.mjs" upload'))!;
    for (const name of WINDOWS_FILES) expect(upload.run, name).toContain(name);
  });

  it("starts the server image workflow only after the release is published", () => {
    const job = release.jobs["server-image"]!;
    expect(job.needs).toEqual(["decide", "publish"]);
    expect(job.if).toContain("needs.publish.result == 'success'");
  });

  it("fails the outcome job when a release was due and this run did not publish it", () => {
    const job = release.jobs.outcome!;
    expect(job.needs).toEqual(["decide", "publish"]);
    expect(job.if).toBe("${{ !cancelled() && needs.decide.result == 'success' && needs.decide.outputs.release == 'true' }}");
    expect(job.permissions).toEqual({});
    expect(job.environment).toBeUndefined();
    const [script] = runs(job);
    const run = (publish: string) => spawnSync("bash", ["-c", script!], { encoding: "utf8", env: { PATH: process.env.PATH, PUBLISH: publish, TAG: "v1.2.3" } });
    expect(run("success").status).toBe(0);
    for (const result of ["skipped", "failure", "cancelled"]) {
      const failed = run(result);
      expect(failed.status, result).toBe(1);
      expect(failed.stdout, result).toContain(`The publish job result is ${result}.`);
      expect(failed.stdout, result).toContain("Start a new run of the Release workflow on main.");
    }
  });

  it("does not delete or rewrite a tag, a release or a branch", () => {
    for (const [id, job] of jobs) {
      for (const run of runs(job)) {
        for (const forbidden of ["git push", "git tag", "--force", "-X DELETE", "--method DELETE", "gh release delete", "gh release edit", "rm -rf /"]) {
          expect(run, `job ${id} runs ${forbidden}`).not.toContain(forbidden);
        }
      }
    }
  });

  describe("draft job", () => {
    const [draftRun] = runs(release.jobs.draft!);

    // `existing` is the line that the release list gives before the job creates a draft. `hiddenReads` is how many reads after the create still miss the new draft.
    const runDraft = ({ existing, hiddenReads = 0 }: { existing?: string; hiddenReads?: number }) => {
      const dir = mkdtempSync(join(tmpdir(), "release-draft-"));
      const bin = join(dir, "bin");
      mkdirSync(bin);
      const log = join(dir, "gh.log");
      const created = join(dir, "created");
      const reads = join(dir, "reads");
      writeFileSync(join(bin, "sleep"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
      writeFileSync(join(bin, "gh"), [
        "#!/bin/bash",
        `echo "$*" >> "${log}"`,
        `[ "$1 $2" = "release create" ] && { touch "${created}"; exit 0; }`,
        'case "$2" in',
        "  */assets*) exit 0 ;;",
        "  */releases\\?*)",
        `    if [ ! -e "${created}" ]; then printf '%s\\n' "${existing ?? "null null"}"; exit 0; fi`,
        `    n=$(( $(cat "${reads}" 2>/dev/null || echo 0) + 1 )); echo "$n" > "${reads}"`,
        `    if [ "$n" -le ${hiddenReads} ]; then echo "null null"; else echo "42 true"; fi ;;`,
        "esac", "",
      ].join("\n"), { mode: 0o755 });
      const out = join(dir, "out");
      const result = spawnSync("bash", ["-c", draftRun!], {
        encoding: "utf8",
        env: { PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: "o/r", GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: join(dir, "sum"), GH_TOKEN: "x", TAG: "v1.2.3", VERSION: "1.2.3" },
      });
      const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
      const written = existsSync(out) ? readFileSync(out, "utf8") : "";
      rmSync(dir, { recursive: true, force: true });
      return { status: result.status, output: result.stdout + result.stderr, calls, written };
    };
    const creates = (calls: string[]) => calls.filter((call) => call.startsWith("release create")).length;

    it("reads the release list again until a new draft shows", () => {
      const result = runDraft({ hiddenReads: 3 });
      expect(result.status, result.output).toBe(0);
      expect(creates(result.calls)).toBe(1);
      expect(result.calls).toContain("api repos/o/r/releases/42/assets?per_page=100 --jq .[] | select(.state == \"uploaded\") | .name");
      expect(result.written).toContain("linux_done=false");
    });

    it("stops with a clear message when the new draft never shows in the list", () => {
      const result = runDraft({ hiddenReads: 100 });
      expect(result.status).toBe(1);
      expect(result.output).toContain("The release list does not show the draft of v1.2.3.");
      expect(result.output).not.toContain("is not a draft");
      expect(creates(result.calls)).toBe(1);
    });

    it("uses a draft that exists and creates no second one", () => {
      const result = runDraft({ existing: "7 true" });
      expect(result.status, result.output).toBe(0);
      expect(creates(result.calls)).toBe(0);
      expect(result.calls).toContain("api repos/o/r/releases/7/assets?per_page=100 --jq .[] | select(.state == \"uploaded\") | .name");
    });

    it("stops when the release exists and is not a draft", () => {
      const result = runDraft({ existing: "7 false" });
      expect(result.status).toBe(1);
      expect(result.output).toContain("Release v1.2.3 is not a draft.");
      expect(creates(result.calls)).toBe(0);
    });
  });
});

describe("server sandbox e2e workflow images", () => {
  const text = texts.get("server-sandbox-e2e.yml")!;
  const DIGEST = /@sha256:[0-9a-f]{64}$/;
  const registry = [...text.matchAll(/docker run\b[^\n]*?\s(registry:[^\s]+)/g)].map((match) => match[1]!);
  const builder = [...text.matchAll(/--driver-opt\s+(?:[\w-]+=[^\s,]+,)*image=([^\s,]+)/g)].map((match) => match[1]!);

  it("starts the registry from an image pinned by digest", () => {
    expect(registry).toHaveLength(1);
    expect(registry[0]).toMatch(DIGEST);
  });

  it("sets the buildkit image of the builder, pinned by digest", () => {
    expect(builder).toHaveLength(1);
    expect(builder[0]).toMatch(/^moby\/buildkit:v\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/);
  });
});
