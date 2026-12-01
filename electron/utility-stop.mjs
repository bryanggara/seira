const KILL_WAIT_MS = 2_000;

/** Asks the server for the graceful shutdown that SIGTERM starts on Linux and macOS. */
export const SHUTDOWN_MESSAGE = Object.freeze({ type: "seira:shutdown" });

function exitedWithin(exited, ms) {
  let timer;
  return Promise.race([
    exited.then(() => true),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Windows has no signal a Node child can catch, so a kill() there ends the server without its graceful shutdown. The
 * process gets the shutdown message first and the kill only after `timeoutMs`. True when the process exited. */
export async function stopUtilityProcess(proc, exited, timeoutMs, killWaitMs = KILL_WAIT_MS) {
  let asked = true;
  try {
    proc.postMessage(SHUTDOWN_MESSAGE);
  } catch {
    asked = false;
  }
  if (asked && (await exitedWithin(exited, timeoutMs))) return true;
  try {
    proc.kill();
  } catch {
  }
  return exitedWithin(exited, killWaitMs);
}
