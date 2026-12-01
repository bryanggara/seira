import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/state/api";

export type SharePhase = "off" | "needs-account" | "starting" | "on" | "error";
export type ShareProblem = "unavailable" | "busy" | "limit" | "phone" | "connector";

export interface ShareState {
  enabled: boolean;
  state: SharePhase;
  address: string | null;
  accountEmail?: string;
  problem?: ShareProblem;
}

export type ShareAccountProblem = "email" | "codeFormat" | "codeWrong" | "unavailable";

const POLL_MS = 2000;

export function shareAccountProblem(error: unknown): ShareAccountProblem {
  const code = error instanceof ApiError ? error.body?.code : null;
  return code === "email" || code === "codeFormat" || code === "codeWrong" ? code : "unavailable";
}

export interface ShareComputerControls {
  share: ShareState | null;
  busy: boolean;
  start(): Promise<void>;
  stop(): Promise<void>;
  requestCode(email: string): Promise<void>;
  verifyCode(email: string, code: string): Promise<void>;
}

/** `active` false: nothing is read. */
export function useShareComputer(active: boolean): ShareComputerControls {
  const [share, setShare] = useState<ShareState | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const apply = useCallback((next: ShareState) => { if (alive.current) setShare(next); }, []);
  const read = useCallback(() => api<ShareState>("/api/share-computer", { background: true }).then(apply).catch(() => undefined), [apply]);

  useEffect(() => {
    if (active) void read();
  }, [active, read]);

  const starting = share?.state === "starting";
  useEffect(() => {
    if (!active || !starting) return;
    const timer = setInterval(() => void read(), POLL_MS);
    return () => clearInterval(timer);
  }, [active, starting, read]);

  const run = useCallback(async <T,>(work: () => Promise<T>): Promise<T> => {
    setBusy(true);
    try {
      return await work();
    } finally {
      if (alive.current) setBusy(false);
    }
  }, []);
  const post = (path: string, body?: unknown) => api<ShareState>(path, { method: "POST", body: JSON.stringify(body ?? {}) });

  return {
    share,
    busy,
    start: () => run(() => post("/api/share-computer/start").then(apply)),
    stop: () => run(() => post("/api/share-computer/stop").then(apply)),
    requestCode: (email) => run(async () => { await api("/api/share-computer/account/code", { method: "POST", body: JSON.stringify({ email }) }); }),
    verifyCode: (email, code) => run(() => post("/api/share-computer/account/verify", { email, code }).then(apply)),
  };
}
