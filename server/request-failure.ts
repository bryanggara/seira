import { BOT_HELD_CODE, BOT_PAUSED_CODE } from "../shared/bot-limit.ts";
import type { ServerErrorBody } from "../shared/server-text.ts";
import { isFailedSave } from "./atomic.ts";
import { hostFaultOf } from "./host-fault.ts";
import { publicErrorText } from "./public-error.ts";
import { userErrorFields } from "./user-errors.ts";

const CLIENT_CODES: ReadonlySet<string> = new Set([
  "guarded_busy", "guarded_branch", "guarded_permissions", "guarded_request_changed", "guarded_request_untracked",
  "outside_workspace", "file_too_large", "no_ai", BOT_PAUSED_CODE, BOT_HELD_CODE,
]);

/** Calls that only write. */
const WRITE_SYSCALLS: ReadonlySet<string> = new Set([
  "write", "fsync", "fdatasync", "close", "ftruncate", "rename", "mkdir", "mkdtemp", "unlink", "rmdir", "rm", "link",
  "symlink", "chmod", "fchmod", "chown", "fchown", "utime", "futime",
]);
/** Calls that may read: an open, or a copy whose source is read. A refusal there names a save only when writeFileAtomic
 * threw it (a refused read gets no code); a full disk can only come from the side that writes. */
const READ_OR_WRITE_SYSCALLS: ReadonlySet<string> = new Set(["open", "copyfile", "cp"]);
const NOT_WRITABLE: ReadonlySet<string> = new Set(["EACCES", "EPERM", "EROFS"]);
/** The thrown error and up to three causes under it (a RegistrySaveError wraps the file-system error once). */
const ERRORS_CHECKED = 4;

function saveFailureCode(error: unknown): "disk_full" | "data_dir_not_writable" | undefined {
  let current: unknown = error;
  for (let checked = 0; checked < ERRORS_CHECKED && current instanceof Error; checked += 1) {
    const { code, syscall } = current as NodeJS.ErrnoException;
    if (typeof code === "string" && typeof syscall === "string") {
      const writes = WRITE_SYSCALLS.has(syscall);
      const mayRead = READ_OR_WRITE_SYSCALLS.has(syscall);
      if (hostFaultOf(code) === "disk_full" && (writes || mayRead)) return "disk_full";
      if (NOT_WRITABLE.has(code) && (writes || (mayRead && isFailedSave(current)))) return "data_dir_not_writable";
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
