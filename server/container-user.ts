import { chownSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const USER = "seira";

export type RootDropPlan =
  | { kind: "stay" }
  | { kind: "fail"; line: string }
  | { kind: "drop"; uid: number; gid: number; user: string; chown: string[] };

export function rootDropPlan(input: { uid: number | undefined; env: NodeJS.ProcessEnv; passwd: string | null; owner: (path: string) => number | null }): RootDropPlan {
  const { env } = input;
  if (env.SEIRA_DROP_ROOT !== "1" || input.uid !== 0) return { kind: "stay" };
  const fields = input.passwd?.split("\n").map((line) => line.split(":")).find((parts) => parts[0] === USER);
  const uid = Number(fields?.[2]), gid = Number(fields?.[3]);
  if (!fields || !Number.isInteger(uid) || !Number.isInteger(gid)) {
    return { kind: "fail", line: `SEIRA_DROP_ROOT is set, but this system has no user named ${USER}. The server does not start.` };
  }
  const candidates = [env.HOME, env.SEIRA_DATA_DIR || (env.HOME ? join(env.HOME, ".seira") : undefined)];
  const paths = [...new Set(candidates.filter((path): path is string => Boolean(path)))];
  return { kind: "drop", uid, gid, user: USER, chown: paths.filter((path) => input.owner(path) === 0) };
}

export function dropRootIfAsked(env: NodeJS.ProcessEnv = process.env, log: (line: string) => void = console.log): void {
  const plan = rootDropPlan({
    uid: process.getuid?.(),
    env,
    passwd: (() => { try { return readFileSync("/etc/passwd", "utf8"); } catch { return null; } })(),
    owner: (path) => { try { return statSync(path).uid; } catch { return null; } },
  });
  if (plan.kind === "stay") return;
  if (plan.kind === "fail") {
    console.error(plan.line);
    process.exit(1);
  }
  try {
    for (const path of plan.chown) chownSync(path, plan.uid, plan.gid);
    // @types/node declares no process.initgroups, which Node has on POSIX.
    (process as NodeJS.Process & { initgroups?: (user: string, group: number) => void }).initgroups?.(plan.user, plan.gid);
    process.setgid?.(plan.gid);
    process.setuid?.(plan.uid);
  } catch (error) {
    console.error(`The server cannot continue as ${plan.user}: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  log(plan.chown.length
    ? `Started as root. Gave ${plan.chown.join(" and ")} to ${plan.user} and continued as ${plan.user}.`
    : `Started as root. Continued as ${plan.user}.`);
}
