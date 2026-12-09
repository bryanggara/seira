import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type RefObject } from "react";

import { WHITEBOARD_LIMITS } from "../../../shared/whiteboard";
import type { WhiteboardElementInput } from "../../../shared/whiteboard";
import { randomUuid } from "@/lib/random-uuid";
import type { WhiteboardEditor } from "./use-whiteboard-undo";
import type { View } from "./whiteboard-camera";

const PICTURE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const MAX_SIDE = 480;
const FALLBACK = { w: 320, h: 240 };
const NOTICE_MS = 8_000;
const COLUMN_W = 140;
const L = WHITEBOARD_LIMITS;

export type DropProblem = "tooBig" | "notPicture" | "full" | "failed" | "tableTooBig";
export interface DropNotice { id: number; x: number; y: number; problem: DropProblem }

interface Point { x: number; y: number }

async function naturalSize(file: File): Promise<{ w: number; h: number }> {
  try {
    const bitmap = await createImageBitmap(file);
    const size = { w: bitmap.width, h: bitmap.height };
    bitmap.close();
    return size.w > 0 && size.h > 0 ? size : FALLBACK;
  } catch {
    return FALLBACK;
  }
}

function fitted(size: { w: number; h: number }): { w: number; h: number } {
  const scale = Math.min(1, MAX_SIDE / Math.max(size.w, size.h));
  return { w: Math.max(24, Math.round(size.w * scale)), h: Math.max(24, Math.round(size.h * scale)) };
}

/** Rows of cells from text copied out of a spreadsheet (tabs between cells, a new line between rows). Null when it is not a table. */
export function tableFromText(text: string): string[][] | null {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n");
  if (lines.length < 2 || !lines.every((line) => line.includes("\t"))) return null;
  return lines.map((line) => line.split("\t").map((cell) => cell.trim().slice(0, L.tableCell)));
}

async function upload(boardId: string, file: File): Promise<{ name: string } | DropProblem> {
  try {
    const response = await fetch(`/api/whiteboards/${encodeURIComponent(boardId)}/images?uploadId=${randomUuid()}`, { method: "POST", headers: { "content-type": file.type }, body: file });
    if (response.ok) {
      const body = await response.json() as { attachment?: unknown };
      return typeof body.attachment === "string" ? { name: body.attachment } : "failed";
    }
    return response.status === 413 ? "tooBig" : response.status === 507 ? "full" : "failed";
  } catch {
    return "failed";
  }
}

/** Dropping or pasting a picture puts it on the page. A file that is too big, or a full store, leaves a note at the
 * drop point and adds nothing. Pasting cells copied from a spreadsheet adds a table. `pick` opens the file picker. */
export function useWhiteboardDrop({ boardId, readOnly, viewport, camera, editor, select }: {
  boardId: string;
  readOnly: boolean;
  viewport: RefObject<HTMLElement | null>;
  camera: () => View;
  editor: WhiteboardEditor;
  select: (ids: string[]) => void;
}) {
  const [notices, setNotices] = useState<readonly DropNotice[]>([]);
  const counter = useRef(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const picker = useRef<HTMLInputElement | null>(null);
  useEffect(() => () => { for (const timer of timers.current) clearTimeout(timer); }, []);

  const toWorld = useCallback((screen: Point): Point => {
    const view = camera();
    return { x: (screen.x - view.x) / view.scale, y: (screen.y - view.y) / view.scale };
  }, [camera]);
  const local = useCallback((client: Point): Point => {
    const bounds = viewport.current?.getBoundingClientRect();
    return { x: client.x - (bounds?.left ?? 0), y: client.y - (bounds?.top ?? 0) };
  }, [viewport]);
  const center = useCallback((): Point => {
    const bounds = viewport.current?.getBoundingClientRect();
    return { x: (bounds?.width ?? 0) / 2, y: (bounds?.height ?? 0) / 2 };
  }, [viewport]);

  const notify = useCallback((screen: Point, problem: DropProblem) => {
    const id = (counter.current += 1);
    setNotices((now) => [...now, { id, x: screen.x, y: screen.y, problem }]);
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      setNotices((now) => now.filter((one) => one.id !== id));
    }, NOTICE_MS);
    timers.current.add(timer);
  }, []);
  const dismiss = useCallback((id: number) => setNotices((now) => now.filter((one) => one.id !== id)), []);

  const addFiles = useCallback(async (files: readonly File[], screen: Point) => {
    const added: string[] = [];
    let offset = 0;
    for (const file of files) {
      const at = { x: screen.x + offset, y: screen.y + offset };
      offset += 24;
      if (!PICTURE_TYPES.includes(file.type)) { notify(at, "notPicture"); continue; }
      if (file.size > L.imageBytes) { notify(at, "tooBig"); continue; }
      const sent = await upload(boardId, file);
      if (typeof sent === "string") { notify(at, sent); continue; }
      const size = fitted(await naturalSize(file));
      const world = toWorld(at);
      const input: WhiteboardElementInput = {
        type: "image", x: Math.round(world.x - size.w / 2), y: Math.round(world.y - size.h / 2), ...size,
        alt: (file.name || "Picture").slice(0, L.alt), attachment: sent.name,
      };
      added.push(...editor.add([input]));
    }
    if (added.length > 0) select(added);
  }, [boardId, editor, notify, select, toWorld]);

  const addTable = useCallback((rows: string[][], screen: Point) => {
    if (rows.length > L.tableRows || rows.some((row) => row.length > L.tableCols)) { notify(screen, "tableTooBig"); return; }
    const columns = Math.max(...rows.map((row) => row.length));
    const world = toWorld(screen);
    const w = columns * COLUMN_W;
    select(editor.add([{ type: "table", x: Math.round(world.x - w / 2), y: Math.round(world.y), w, rows }]));
  }, [editor, notify, select, toWorld]);

  const pick = useCallback(() => picker.current?.click(), []);
  const pictures = (list: FileList | readonly File[] | null | undefined) => [...(list ?? [])].filter((file) => file.type.startsWith("image/"));

  const handlers = {
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (readOnly || !event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      const files = [...(event.dataTransfer?.files ?? [])];
      if (readOnly || files.length === 0) return;
      event.preventDefault();
      void addFiles(files, local({ x: event.clientX, y: event.clientY }));
    },
    onPaste: (event: ClipboardEvent<HTMLElement>) => {
      if (readOnly || (event.target instanceof HTMLElement && event.target.matches("input, textarea, select, [contenteditable=true]"))) return;
      const files = pictures(event.clipboardData?.files);
      if (files.length > 0) {
        event.preventDefault();
        void addFiles(files, center());
        return;
      }
      const rows = tableFromText(event.clipboardData?.getData("text/plain") ?? "");
      if (rows) {
        event.preventDefault();
        addTable(rows, center());
      }
    },
  };

  return {
    handlers,
    notices,
    dismiss,
    inputRef: picker,
    pick,
    onPicked: (files: FileList | null) => { if (files && files.length > 0) void addFiles([...files], center()); },
  };
}
