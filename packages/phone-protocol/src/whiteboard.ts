export const WHITEBOARD_LIMITS = {
  pages: 20,
  elementsPerPage: 4_000,
  elementsPerBoard: 20_000,
  opsPerWrite: 200,
  title: 120,
  pageName: 60,
  text: 4_000,
  hint: 200,
  label: 200,
  alt: 300,
  strokePoints: 2_000,
  strokeWidth: 24,
  svgBytes: 100_000,
  tableRows: 30,
  tableCols: 8,
  tableCell: 200,
  coordinate: 1_000_000,
  size: 20_000,
  keptChanges: 5_000,
  readLines: 300,
  readBytes: 24_000,
  readIds: 50,
  selectedIds: 20,
  thumbnailElements: 1_000,
  frameElements: 50,
  frameBytes: 16_000,
  claimTtlMs: 120_000,
  textBusyMs: 30_000,
  undoSteps: 100,
  deletedKeepDays: 30,
  imageBytes: 10 * 1024 * 1024,
} as const;

export const WHITEBOARD_ID_PATTERN = /^[A-Za-z0-9_.~:@+-]{1,40}$/;

export const WHITEBOARD_FILLS = ["yellow", "peach", "pink", "green", "blue", "purple", "white"] as const;
export const WHITEBOARD_INKS = ["ink", "red", "blue", "green", "purple"] as const;
/** The keys of a skill's `brand.json` colours. A board's brand palette uses only these. */
export const WHITEBOARD_BRAND_KEYS = ["brand", "brandSoft", "accent", "alert", "ink", "muted", "onBrand", "paper", "surface"] as const;
export type WhiteboardFill = (typeof WHITEBOARD_FILLS)[number];
export type WhiteboardInk = (typeof WHITEBOARD_INKS)[number];
export type WhiteboardBrandKey = (typeof WHITEBOARD_BRAND_KEYS)[number];
/** A colour from the board's brand palette. It falls back to `ink` or `white` when the board has no such colour. */
export type WhiteboardBrandColor = `brand:${WhiteboardBrandKey}`;
export type WhiteboardFillColor = WhiteboardFill | WhiteboardBrandColor;
export type WhiteboardInkColor = WhiteboardInk | WhiteboardBrandColor;

export type WhiteboardSide = "top" | "right" | "bottom" | "left";
export type WhiteboardStyle = "clean" | "marker";
export type WhiteboardShapeKind = "rect" | "rounded" | "ellipse" | "diamond" | "pill" | "database" | "cloud" | "hexagon";
export type WhiteboardTextSize = "s" | "m" | "l" | "xl";

/** Who made the last change to an element. */
export type WhiteboardAuthor = { kind: "person"; id: string } | { kind: "bot"; id: string };

/** An arrow end: an element and, if given, the side it leaves or enters by; or a free point on the page. */
export type WhiteboardEnd = { id: string; side?: WhiteboardSide } | { x: number; y: number };

export interface WhiteboardBox { x: number; y: number; w: number; h: number }

/** Fields every element has. `z` is a fractional index: elements draw in ascending `z`. `rev` rises by 1 on each
 * change. `hint` is the bot's guess, drawn muted until a person types text. */
export interface WhiteboardElementBase {
  id: string;
  page: string;
  z: string;
  rev: number;
  by: WhiteboardAuthor;
  updatedAt: number;
  group?: string;
  locked?: true;
  style?: WhiteboardStyle;
  hint?: string;
}

export interface WhiteboardSticky extends WhiteboardElementBase, WhiteboardBox { type: "sticky"; text: string; color: WhiteboardFillColor }
export interface WhiteboardShape extends WhiteboardElementBase, WhiteboardBox {
  type: "shape";
  kind: WhiteboardShapeKind;
  text?: string;
  fill?: WhiteboardFillColor;
  stroke?: WhiteboardInkColor;
  size?: WhiteboardTextSize;
}
/** `w` is the wrap width. The height follows from the text. */
export interface WhiteboardText extends WhiteboardElementBase {
  type: "text";
  x: number;
  y: number;
  w: number;
  text: string;
  size?: WhiteboardTextSize;
  align?: "left" | "center" | "right";
  weight?: "normal" | "bold";
  color?: WhiteboardInkColor;
}
export interface WhiteboardArrow extends WhiteboardElementBase {
  type: "arrow";
  from: WhiteboardEnd;
  to: WhiteboardEnd;
  label?: string;
  head?: "end" | "both" | "none";
  dash?: true;
  route?: "straight" | "elbow";
  color?: WhiteboardInkColor;
}
/** `points` is a flat list of integer pairs relative to (`x`, `y`): [x0, y0, x1, y1, …]. */
export interface WhiteboardStroke extends WhiteboardElementBase {
  type: "stroke";
  x: number;
  y: number;
  points: number[];
  color: WhiteboardInkColor;
  width: number;
}
export interface WhiteboardFrameElement extends WhiteboardElementBase, WhiteboardBox { type: "frame"; title: string }
/** Exactly one of `attachment` (an uploaded picture's path) or `svg` (a sanitized drawing from a bot) is set. Clients
 * show `svg` only as the source of an image, never as inline markup. */
export interface WhiteboardImage extends WhiteboardElementBase, WhiteboardBox {
  type: "image";
  alt: string;
  attachment?: string;
  svg?: string;
}
/** `rows[0]` is the header row. `w` is the table width; columns share it equally. */
export interface WhiteboardTable extends WhiteboardElementBase {
  type: "table";
  x: number;
  y: number;
  w: number;
  rows: string[][];
  fills?: Array<{ r: number; c: number; color: WhiteboardFillColor }>;
}
export type WhiteboardElement =
  | WhiteboardSticky | WhiteboardShape | WhiteboardText | WhiteboardArrow | WhiteboardStroke
  | WhiteboardFrameElement | WhiteboardImage | WhiteboardTable;
export type WhiteboardElementType = WhiteboardElement["type"];

type ServerOwned = "rev" | "by" | "updatedAt";
type DistOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** The fields a writer sends. `id`, `page` and `z` are optional on an add: the server picks them when they are absent. */
export type WhiteboardElementInput = DistOmit<WhiteboardElement, ServerOwned | "id" | "page" | "z"> & {
  id?: string;
  page?: string;
  z?: string;
};
/** Changed fields only. `type` never changes. A field set to `null` is removed. */
export type WhiteboardElementPatch = { [K in string]?: unknown };

/** Place an added element beside another one, `gap` units away, without overlap. */
export interface WhiteboardNear { id: string; side: WhiteboardSide; gap?: number }
/** Lay out the added elements that have no `x` and `y`, in op order, from `at` or beside `near`. */
export interface WhiteboardLayout {
  kind: "row" | "column" | "grid";
  gap?: number;
  columns?: number;
  at?: { x: number; y: number };
  near?: WhiteboardNear;
}

export type WhiteboardOp =
  | { op: "add"; element: WhiteboardElementInput; near?: WhiteboardNear }
  | { op: "update"; id: string; ifRev?: number; set: WhiteboardElementPatch }
  | { op: "delete"; id: string; ifRev?: number };
/** One write is one transaction: every op applies, or none does. */
export interface WhiteboardWrite { ops: WhiteboardOp[]; layout?: WhiteboardLayout }

export type WhiteboardProblemCode =
  | "whiteboard_shape" | "whiteboard_not_found" | "whiteboard_page_missing" | "whiteboard_unknown_element"
  | "whiteboard_duplicate_id" | "whiteboard_changed" | "whiteboard_limit" | "whiteboard_text_too_long"
  | "whiteboard_arrow_end" | "whiteboard_svg_refused" | "whiteboard_locked" | "whiteboard_busy"
  | "whiteboard_not_yours" | "whiteboard_read_only" | "whiteboard_resync";
/** One refused op. `stored` is the element as the server has it, so a writer can merge and try again. */
export interface WhiteboardRefusedOp {
  index: number;
  id?: string;
  code: WhiteboardProblemCode;
  message: string;
  stored?: WhiteboardElement;
}

export type WhiteboardIssueKind = "text_overflow" | "overlap" | "arrow_crosses" | "outside_frame";
/** A layout problem found without a render. Higher `severity` is worse. */
export interface WhiteboardIssue { kind: WhiteboardIssueKind; ids: string[]; severity: number; message: string }

export interface WhiteboardWriteResult {
  writeId: string;
  seq: number;
  revs: Record<string, number>;
  added: string[];
  changed: string[];
  removed: string[];
  issues: WhiteboardIssue[];
  moreIssues: number;
}

export interface WhiteboardPage { id: string; name: string; at: number }
/** At most 9 colours, keyed as in `brand.json`, each `#rrggbb`. */
export interface WhiteboardBrand { name?: string; colors: Partial<Record<WhiteboardBrandKey, string>> }

export interface WhiteboardSummary {
  id: string;
  threadId: string;
  title: string;
  pages: WhiteboardPage[];
  seq: number;
  elementCount: number;
  createdBy: WhiteboardAuthor;
  createdAt: number;
  updatedAt: number;
  brand?: WhiteboardBrand;
  deletedAt?: number;
}
/** A board with the elements of one page. `claims` lists the bots that work on the board now. */
export interface Whiteboard extends WhiteboardSummary { page: string; elements: WhiteboardElement[]; claims?: WhiteboardClaim[] }

/** The changes after a `seq`. `resync`: that `seq` is older than the kept changes, so load the board again. */
export type WhiteboardChanges =
  | { seq: number; elements: WhiteboardElement[]; removed: string[]; board?: WhiteboardSummary }
  | { seq: number; resync: true };

/** The area or the elements a bot works on now. It ends with the bot's last write of its turn, or at `expiresAt`. */
export interface WhiteboardClaim { botId: string; page: string; area?: WhiteboardBox; ids?: string[]; expiresAt: number }

export type WhiteboardFrame =
  /** `boardSeq` is the board's `seq`; the event stream stamps its own `seq` on every frame. `elements` and `removed` are
   * absent when the write was too large to carry: fetch the changes since `boardSeq`. */
  | { kind: "whiteboard.changed"; boardId: string; threadId: string; boardSeq: number; elements?: WhiteboardElement[]; removed?: string[]; board?: WhiteboardSummary }
  | { kind: "whiteboard.claim"; boardId: string; threadId: string; botId: string; claim: WhiteboardClaim | null }
  | { kind: "whiteboard.deleted"; boardId: string; threadId: string };

/** A bot's write, shown in the chat. `undone` is set after a person picks Undo. */
export interface WhiteboardCardData {
  boardId: string;
  title: string;
  page: string;
  seq: number;
  writeId: string;
  added: number;
  changed: number;
  removed: number;
  undone?: { restored: number; skipped: number };
}
/** The whiteboard open beside the chat when the person sent the message. `selected`: newest last, at most 20. */
export interface WhiteboardViewRef { boardId: string; page: string; seq: number; selected?: string[] }
export interface WhiteboardMessageFields {
  whiteboardCard?: WhiteboardCardData;
  whiteboardView?: WhiteboardViewRef;
}
