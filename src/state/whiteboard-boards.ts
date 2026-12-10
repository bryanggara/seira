import { useEffect, useState } from "react";

import type { WhiteboardSummary } from "../../shared/whiteboard";
import type { ServerFrame } from "../../shared/wire";
import { listenLiveFrames } from "@/lib/live-events";
import { openWhiteboard } from "@/lib/whiteboard-open";
import { api } from "@/state/api";

const REFRESH_MS = 500;

export async function listWhiteboards(threadId: string): Promise<WhiteboardSummary[]> {
  const body = await api<{ whiteboards: WhiteboardSummary[] }>(`/api/whiteboards?threadId=${encodeURIComponent(threadId)}`);
  return body.whiteboards;
}

/** Makes an empty whiteboard in the conversation and shows it in the page pane. */
export async function createAndOpenWhiteboard(threadId: string): Promise<WhiteboardSummary> {
  const board = await api<WhiteboardSummary>("/api/whiteboards", { method: "POST", body: JSON.stringify({ threadId }) });
  openWhiteboard(threadId, { boardId: board.id });
  return board;
}

export interface UndoResult {
  restored: number;
  skipped: number;
}

export function undoWhiteboardWrite(writeId: string): Promise<UndoResult> {
  return api<UndoResult>(`/api/whiteboards/writes/${encodeURIComponent(writeId)}/undo`, { method: "POST" });
}

function concerns(frame: ServerFrame, threadId: string): boolean {
  return (frame.kind === "whiteboard.changed" || frame.kind === "whiteboard.deleted") && frame.threadId === threadId;
}

/** The whiteboards of a conversation, newest first. It reads them only while `enabled`, and again when one is made,
 * renamed or deleted. */
export function useThreadWhiteboards(threadId: string | undefined, enabled: boolean): readonly WhiteboardSummary[] {
  const [boards, setBoards] = useState<readonly WhiteboardSummary[]>([]);
  useEffect(() => {
    if (!enabled || !threadId) {
      setBoards([]);
      return;
    }
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const read = () => {
      listWhiteboards(threadId).then((list) => { if (alive) setBoards([...list].sort((a, b) => b.updatedAt - a.updatedAt)); }, () => undefined);
    };
    read();
    const stop = listenLiveFrames({
      onFrame: (frame) => {
        if (!concerns(frame, threadId) || (frame.kind === "whiteboard.changed" && !frame.board)) return;
        if (timer !== null) clearTimeout(timer);
        timer = setTimeout(read, REFRESH_MS);
      },
    });
    return () => {
      alive = false;
      if (timer !== null) clearTimeout(timer);
      stop();
    };
  }, [threadId, enabled]);
  return boards;
}
