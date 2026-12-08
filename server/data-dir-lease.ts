import { isAbsolute, relative, resolve } from "node:path";

// Plain ESM so Electron's main process and the server enforce exactly the same lease protocol.
import { acquireDataDirLeaseForProcess, DataDirLeaseError, describeDataDirLease } from "../electron/data-dir-lease.mjs";
import type { DataDirLease } from "../electron/data-dir-lease.mjs";

export {
  acquireDataDirLease,
  acquireDataDirLeaseForProcess,
  clearRecordsFromEarlierRunOfThisContainer,
  clearRecordsFromOtherMachines,
  DataDirLeaseError,
  describeDataDirLease,
} from "../electron/data-dir-lease.mjs";

export type {
  DataDirLease,
  DataDirLeaseHolder,
  DelegatedDataDirLease,
  OwnedDataDirLease,
} from "../electron/data-dir-lease.mjs";

/** The server's release for every exit path (process exit, graceful close, crash guard): the first call releases, later
 * calls do nothing, and a failure is logged, never thrown, so exiting is never stopped by the lease. */
export function releaseOnceAtExit(lease: Pick<DataDirLease, "release">): () => void {
  let attempted = false;
  return () => {
    if (attempted) return;
    attempted = true;
    try {
      lease.release();
    } catch (error) {
      console.error(`[data-directory] lease release failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
}

/** What a person reads when a live Seira already holds the data folder (it may still be starting); null when none does. */
export function runningServerLine(dataDir: string, describe: typeof describeDataDirLease = describeDataDirLease): string | null {
  try {
    return describe(dataDir).state === "alive"
      ? "Seira is already running with this data. It may still be starting. Wait a minute, or stop it, then start again."
      : null;
  } catch {
    return null;
  }
}

function errorField(error: unknown, field: "code" | "path"): unknown {
  return error && typeof error === "object" && field in error ? (error as Record<string, unknown>)[field] : undefined;
}

interface FailedLocation {
  subject: string;
  pathOf: string;
}

const WITHOUT_PATH: FailedLocation = { subject: "its data directory", pathOf: "its data directory path" };

function failedLocation(error: unknown, dataDir: string): FailedLocation {
  const path = errorField(error, "path");
  const quotedDataDir = JSON.stringify(dataDir);
  if (typeof path !== "string" || resolve(path) === resolve(dataDir)) {
    return { subject: `its data directory ${quotedDataDir}`, pathOf: `its data directory path ${quotedDataDir}` };
  }
  const fromDataDir = relative(resolve(dataDir), resolve(path));
  const insideDataDir = fromDataDir !== "" && !fromDataDir.startsWith("..") && !isAbsolute(fromDataDir);
  const where = insideDataDir ? `in its data directory ${quotedDataDir}` : `(needed for its data directory ${quotedDataDir})`;
  return { subject: `${JSON.stringify(path)} ${where}`, pathOf: `the path ${JSON.stringify(path)} ${where}` };
}

function startupDataDirectoryFailure(error: unknown, dataDir?: string): string | null {
  const code = errorField(error, "code");
  const { subject, pathOf } = dataDir === undefined ? WITHOUT_PATH : failedLocation(error, dataDir);
  switch (code) {
    case "ENOSPC":
      return "Seira cannot start because the disk holding its data directory is full (ENOSPC). Free up disk space or point SEIRA_DATA_DIR to a writable location with enough space, then start again.";
    case "EROFS":
      return `Seira cannot start because ${subject} is on a read-only file system (EROFS). Point SEIRA_DATA_DIR to a writable location, then start again.`;
    case "EACCES":
    case "EPERM":
      return `Seira cannot start because it lacks permission to write to ${subject} (${code}). Fix the directory permissions or point SEIRA_DATA_DIR to a writable location, then start again.`;
  }
  if (dataDir === undefined) return null;
  switch (code) {
    case "EEXIST":
      return `Seira cannot start because ${subject} is a file, not a folder (EEXIST). Move that file or point SEIRA_DATA_DIR to a folder, then start again.`;
    case "ENOTDIR":
      return `Seira cannot start because part of ${pathOf} is a file, not a folder (ENOTDIR). Move that file or point SEIRA_DATA_DIR to a folder, then start again.`;
    case "ENOENT":
      return `Seira cannot start because ${subject} cannot be created, often because it is a broken symbolic link (ENOENT). Fix or remove the link, or point SEIRA_DATA_DIR to another location, then start again.`;
    default:
      return null;
  }
}

/** Runs the startup steps that create the data directory; a path that cannot be one is one plain line naming it and
 * exit code 1, never a stack trace. An error it does not recognise is thrown unchanged. */
export function prepareDataDirOrExit(prepare: () => void, dataDir: string): void {
  try {
    prepare();
  } catch (error) {
    const line = startupDataDirectoryFailure(error, dataDir);
    if (!line) throw error;
    console.error(line);
    process.exit(1);
  }
}

/** The server's lease at start: a refusal is one plain line and exit code 1, never a stack trace. */
export function acquireDataDirLeaseOrExit(
  dataDir: string,
  environment: NodeJS.ProcessEnv = process.env,
  exit: (code: number) => never = (code) => process.exit(code),
): DataDirLease {
  try {
    return acquireDataDirLeaseForProcess(dataDir, environment);
  } catch (error) {
    if (!(error instanceof DataDirLeaseError)) throw error;
    console.error(runningServerLine(dataDir) ?? startupDataDirectoryFailure(error.cause) ?? error.message);
    return exit(1);
  }
}
