export declare const SHUTDOWN_MESSAGE: Readonly<{ type: "seira:shutdown" }>;
export declare function stopUtilityProcess(
  proc: { postMessage(message: unknown): void; kill(): unknown },
  exited: Promise<unknown>,
  timeoutMs: number,
  killWaitMs?: number,
): Promise<boolean>;
