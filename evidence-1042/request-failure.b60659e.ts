import { BOT_HELD_CODE, BOT_PAUSED_CODE } from "../shared/bot-limit.ts";
import type { ServerErrorBody } from "../shared/server-text.ts";
import { hostFaultOf } from "./host-fault.ts";
import { publicErrorText } from "./public-error.ts";
import { userErrorFields } from "./user-errors.ts";

const CLIENT_CODES: ReadonlySet<string> = new Set([
  "guarded_busy", "guarded_branch", "guarded_permissions", "guarded_request_changed", "guarded_request_untracked",
  "outside_workspace", "file_too_large", "no_ai", BOT_PAUSED_CODE, BOT_HELD_CODE,
]);

const FILE_WRITE_SYSCALLS: ReadonlySet<string> = new Set([
  "open", "write", "fsync", "fdatasync", "close", "ftruncate", "rename", "copyfile", "cp", "mkdir", "mkdtemp",
  "unlink", "rmdir", "rm", "link", "symlink", "chmod", "fchmod", "chown", "fchown", "utime", "futime",
]);
const NOT_WRITABLE: ReadonlySet<string> = new Set(["EACCES", "EPERM", "EROFS"]);

function saveFailureCode(error: unknown): "disk_full" | "data_dir_not_writable" | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    const { code, syscall } = current as NodeJS.ErrnoException;
    if (typeof code === "string" && typeof syscall === "string" && FILE_WRITE_SYSCALLS.has(syscall)) {
      if (hostFaultOf(code) === "disk_full") return "disk_full";
      if (NOT_WRITABLE.has(code)) return "data_dir_not_writable";
    }
    current = current.cause;
  }
  return undefined;
}

export interface RequestFailure {
  status: number;
  body: ServerErrorBody;
}

/** The reply to a request whose handler threw. Its text stays generic for an internal error (`publicErrorText`); the
 * code names only a cause listed here, never a path or the error's own words. */
export function requestFailure(error: unknown, where: string): RequestFailure {
  const status = (error as { status?: number } | null)?.status ?? 500;
  const own = (error as { code?: unknown } | null)?.code;
  const code = typeof own === "string" && CLIENT_CODES.has(own) ? own : saveFailureCode(error);
  return { status, body: { error: publicErrorText(error, where), ...(code ? { code } : {}), ...userErrorFields(error) } };
}
