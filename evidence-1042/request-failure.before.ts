import { BOT_HELD_CODE, BOT_PAUSED_CODE } from "../shared/bot-limit.ts";
import type { ServerErrorBody } from "../shared/server-text.ts";
import { publicErrorText } from "./public-error.ts";
import { userErrorFields } from "./user-errors.ts";

const CLIENT_CODES: ReadonlySet<string> = new Set([
  "guarded_busy", "guarded_branch", "guarded_permissions", "guarded_request_changed", "guarded_request_untracked",
  "outside_workspace", "file_too_large", "no_ai", BOT_PAUSED_CODE, BOT_HELD_CODE,
]);

export interface RequestFailure {
  status: number;
  body: ServerErrorBody;
}

export function requestFailure(error: unknown, where: string): RequestFailure {
  const status = (error as { status?: number } | null)?.status ?? 500;
  const own = (error as { code?: unknown } | null)?.code;
  const code = typeof own === "string" && CLIENT_CODES.has(own) ? own : undefined;
  return { status, body: { error: publicErrorText(error, where), ...(code ? { code } : {}), ...userErrorFields(error) } };
}
