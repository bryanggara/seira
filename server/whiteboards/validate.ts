import { z } from "zod";

import { elementBounds } from "../../shared/whiteboard-geometry.ts";
import { keyBetween } from "../../shared/whiteboard-order.ts";
import { placeElements } from "../../shared/whiteboard-place.ts";
import { sanitizeBoardSvg } from "../../shared/whiteboard-svg.ts";
import {
  WHITEBOARD_BRAND_KEYS,
  WHITEBOARD_FILLS,
  WHITEBOARD_ID_PATTERN,
  WHITEBOARD_INKS,
  WHITEBOARD_LIMITS,
  type WhiteboardAuthor,
  type WhiteboardElement,
  type WhiteboardLayout,
  type WhiteboardNear,
  type WhiteboardPage,
  type WhiteboardProblemCode,
  type WhiteboardRefusedOp,
} from "../../shared/whiteboard.ts";

const L = WHITEBOARD_LIMITS;
const MAX_REFUSED = 50;
const FILLS: readonly string[] = WHITEBOARD_FILLS;
const INKS: readonly string[] = WHITEBOARD_INKS;
const BRAND = new Set<string>(WHITEBOARD_BRAND_KEYS);
const Z_PATTERN = /^[0-9A-Za-z]{0,127}[1-9A-Za-z]$/;
const ATTACHMENT_NAME = /^[A-Za-z0-9-]+\.[A-Za-z0-9]{1,10}$/;
const ORDER_DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** A key above `top` that grows by one character per 61 adds at most, where `keyBetween(top, null)` grows by one per 4. */
function above(top: string | null): string {
  if (top === null) return keyBetween(null, null);
  let end = top.length;
  while (end > 0 && top[end - 1] === "z") end -= 1;
  if (end === 0) return `${top}1`;
  return top.slice(0, end - 1) + ORDER_DIGITS[ORDER_DIGITS.indexOf(top[end - 1]!) + 1];
}
const E_ID = /^e(\d+)$/;
const SERVER_OWNED = new Set(["rev", "by", "updatedAt"]);
const PLACEABLE = new Set(["sticky", "shape", "text", "frame", "image", "table"]);

const brandColor = (value: string) => value.startsWith("brand:") && BRAND.has(value.slice(6));
const fillColor = z.string().refine((value) => FILLS.includes(value) || brandColor(value), "colour");
const inkColor = z.string().refine((value) => INKS.includes(value) || brandColor(value), "colour");
const idText = z.string().regex(WHITEBOARD_ID_PATTERN);
const zText = z.string().regex(Z_PATTERN);
const num = z.number();
const int = z.number().int();
const side = z.enum(["top", "right", "bottom", "left"]);
const end = z.union([z.strictObject({ id: idText, side: side.optional() }), z.strictObject({ x: num, y: num })]);

function elementSchema(form: "input" | "full") {
  const input = form === "input";
  const common = {
    id: input ? idText.optional() : idText,
    page: input ? idText.optional() : idText,
    z: input ? zText.optional() : zText,
    group: idText.optional(),
    locked: z.literal(true).optional(),
    style: z.enum(["clean", "marker"]).optional(),
    hint: z.string().optional(),
  };
  const server = input ? {} : { rev: int, by: z.strictObject({ kind: z.enum(["person", "bot"]), id: z.string() }), updatedAt: num };
  const at = input ? num.optional() : num;
  const dims = { x: at, y: at, w: num, h: num };
  const textSize = z.enum(["s", "m", "l", "xl"]);
  const base = { ...common, ...server };
  return z.discriminatedUnion("type", [
    z.strictObject({ ...base, type: z.literal("sticky"), ...dims, text: input ? z.string().default("") : z.string(), color: input ? fillColor.default("yellow") : fillColor }),
    z.strictObject({
      ...base, type: z.literal("shape"), ...dims,
      kind: z.enum(["rect", "rounded", "ellipse", "diamond", "pill", "database", "cloud", "hexagon"]),
      text: z.string().optional(), fill: fillColor.optional(), stroke: inkColor.optional(), size: textSize.optional(),
    }),
    z.strictObject({
      ...base, type: z.literal("text"), x: at, y: at, w: num, text: z.string(), size: textSize.optional(),
      align: z.enum(["left", "center", "right"]).optional(), weight: z.enum(["normal", "bold"]).optional(), color: inkColor.optional(),
    }),
    z.strictObject({
      ...base, type: z.literal("arrow"), from: end, to: end, label: z.string().optional(), head: z.enum(["end", "both", "none"]).optional(),
      dash: z.literal(true).optional(), route: z.enum(["straight", "elbow"]).optional(), color: inkColor.optional(),
    }),
    z.strictObject({ ...base, type: z.literal("stroke"), x: num, y: num, points: z.array(int), color: input ? inkColor.default("ink") : inkColor, width: input ? num.default(3) : num }),
    z.strictObject({ ...base, type: z.literal("frame"), ...dims, title: input ? z.string().default("") : z.string() }),
    z.strictObject({
      ...base, type: z.literal("image"), ...dims, alt: input ? z.string().default("") : z.string(),
      attachment: z.string().max(120).regex(ATTACHMENT_NAME).optional(), svg: z.string().optional(),
    }),
    z.strictObject({
      ...base, type: z.literal("table"), x: at, y: at, w: num, rows: z.array(z.array(z.string())),
      fills: z.array(z.strictObject({ r: int, c: int, color: fillColor })).optional(),
    }),
  ]);
}

const inputSchema = elementSchema("input");
const fullSchema = elementSchema("full");
const MAX_GAP = 2_000;
const nearSchema = z.strictObject({ id: idText, side, gap: num.min(0).max(MAX_GAP).optional() });
const layoutSchema = z.strictObject({
  kind: z.enum(["row", "column", "grid"]), gap: num.min(0).max(MAX_GAP).optional(), columns: int.min(1).max(L.opsPerWrite).optional(),
  at: z.strictObject({ x: num.min(-L.coordinate).max(L.coordinate), y: num.min(-L.coordinate).max(L.coordinate) }).optional(), near: nearSchema.optional(),
});
const opSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("add"), element: z.record(z.string(), z.unknown()), near: nearSchema.optional() }),
  z.strictObject({ op: z.literal("update"), id: idText, ifRev: int.optional(), set: z.record(z.string(), z.unknown()) }),
  z.strictObject({ op: z.literal("delete"), id: idText, ifRev: int.optional() }),
]);

type Op = z.infer<typeof opSchema>;
type Fields = Record<string, unknown>;

export interface WriteBoard {
  elements: ReadonlyMap<string, WhiteboardElement>;
  pages: readonly WhiteboardPage[];
  pageCounts: ReadonlyMap<string, number>;
  total: number;
  nextE: number;
}

export interface WriteOptions {
  actor: WhiteboardAuthor;
  now: number;
  /** True while a person types in the element: a bot may not change it. */
  busy?: (id: string) => boolean;
  /** Whether a picture of the attachment store may go on this board. Without it every attachment is refused. */
  attachmentOk?: (name: string) => boolean;
}

/** `prior` is the element as it was before the write; null when the write added it. */
export interface PriorElement { id: string; prior: WhiteboardElement | null }

export interface AppliedWrite {
  upserts: WhiteboardElement[];
  removed: string[];
  added: string[];
  changed: string[];
  before: PriorElement[];
  /** The rev each added and changed element has after the write. */
  revs: Record<string, number>;
  nextE: number;
}

export type WriteCheck = { ok: true; applied: AppliedWrite } | { ok: false; refused: WhiteboardRefusedOp[] };

interface Entry {
  base: WhiteboardElement | null;
  el: WhiteboardElement | null;
  index: number;
  pendingPlace?: { w: number; h: number; near?: WhiteboardNear };
}

const refusal = (index: number, code: WhiteboardProblemCode, message: string, id?: string, stored?: WhiteboardElement): WhiteboardRefusedOp =>
  ({ index, code, message, ...(id !== undefined ? { id } : {}), ...(stored ? { stored } : {}) });

function shapeMessage(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "This is not a valid whiteboard element.";
  if (issue.code === "unrecognized_keys") return `Unknown field ${issue.keys.map((key) => `"${key}"`).join(", ")}.`;
  const path = issue.path.filter((part) => typeof part === "string" || typeof part === "number").join(".");
  if (issue.code === "invalid_union" && issue.path.length === 0) return "Use one of the element types: sticky, shape, text, arrow, stroke, frame, image or table.";
  return path ? `The field "${path}" is not valid.` : "This is not a valid whiteboard element.";
}

const inRange = (value: unknown, max: number) => typeof value === "number" && Math.abs(value) <= max;

/** Checks the limits that have their own problem code. `el` already passed its schema. */
function limitProblem(el: Fields): { code: WhiteboardProblemCode; message: string } | null {
  const tooLong = (text: unknown, max: number) => typeof text === "string" && text.length > max;
  const long = (what: string, max: number) => ({ code: "whiteboard_text_too_long" as const, message: `${what} can have at most ${max} characters.` });
  if (tooLong(el.text, L.text)) return long("Text", L.text);
  if (tooLong(el.hint, L.hint)) return long("A hint", L.hint);
  if (tooLong(el.label, L.label)) return long("A label", L.label);
  if (tooLong(el.title, L.label)) return long("A title", L.label);
  if (tooLong(el.alt, L.alt)) return long("An alt text", L.alt);
  for (const key of ["x", "y"] as const) {
    if (el[key] !== undefined && !inRange(el[key], L.coordinate)) return { code: "whiteboard_limit", message: `Keep ${key} within ${L.coordinate}.` };
  }
  for (const key of ["w", "h"] as const) {
    const value = el[key];
    if (value !== undefined && !(typeof value === "number" && value >= 1 && value <= L.size)) return { code: "whiteboard_limit", message: `Keep ${key} from 1 to ${L.size}.` };
  }
  if (el.type === "arrow") {
    for (const key of ["from", "to"] as const) {
      const point = el[key] as { x?: number; y?: number };
      if (point.x !== undefined && (!inRange(point.x, L.coordinate) || !inRange(point.y, L.coordinate))) return { code: "whiteboard_limit", message: `Keep the arrow end within ${L.coordinate}.` };
    }
  }
  if (el.type === "stroke") {
    const points = el.points as number[];
    if (points.length % 2 !== 0) return { code: "whiteboard_shape", message: "A stroke needs pairs of numbers: x0, y0, x1, y1." };
    if (points.length > L.strokePoints * 2) return { code: "whiteboard_limit", message: `A stroke can have ${L.strokePoints} points at most.` };
    if (points.length === 0) return { code: "whiteboard_shape", message: "A stroke needs at least one point." };
    if (points.some((point) => Math.abs(point) > L.size)) return { code: "whiteboard_limit", message: `Keep stroke points within ${L.size}.` };
    if (!(typeof el.width === "number" && el.width >= 1 && el.width <= L.strokeWidth)) return { code: "whiteboard_limit", message: `Use a stroke width from 1 to ${L.strokeWidth}.` };
  }
  if (el.type === "table") {
    const rows = el.rows as string[][];
    if (rows.length === 0) return { code: "whiteboard_shape", message: "A table needs at least one row." };
    if (rows.length > L.tableRows || rows.some((row) => row.length > L.tableCols)) return { code: "whiteboard_limit", message: `A table can have ${L.tableRows} rows and ${L.tableCols} columns at most.` };
    if (rows.some((row) => row.some((cell) => cell.length > L.tableCell))) return long("A table cell", L.tableCell);
    const columns = Math.max(...rows.map((row) => row.length));
    const fills = (el.fills ?? []) as Array<{ r: number; c: number }>;
    if (fills.some((fill) => fill.r < 0 || fill.c < 0 || fill.r >= rows.length || fill.c >= columns)) return { code: "whiteboard_shape", message: "A cell fill points outside the table." };
  }
  if (el.type === "image") {
    if ((el.attachment === undefined) === (el.svg === undefined)) return { code: "whiteboard_shape", message: "An image needs either an attachment or an svg, not both." };
    if (typeof el.svg === "string" && Buffer.byteLength(el.svg) > L.svgBytes) return { code: "whiteboard_svg_refused", message: `A drawing can be ${L.svgBytes} bytes at most.` };
  }
  return null;
}

const hasEnd = (point: unknown): point is { id: string } => Boolean(point) && typeof (point as { id?: unknown }).id === "string";

export function parseWrite(raw: unknown): { ok: true; ops: unknown[]; layout?: WhiteboardLayout } | { ok: false; refused: WhiteboardRefusedOp[] } {
  const fail = (code: WhiteboardProblemCode, message: string) => ({ ok: false as const, refused: [refusal(0, code, message)] });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail("whiteboard_shape", "Send an object with a list of ops.");
  const { ops, layout, ...rest } = raw as Fields;
  if (!Array.isArray(ops) || ops.length === 0) return fail("whiteboard_shape", "Send at least one op.");
  if (Object.keys(rest).length > 0) return fail("whiteboard_shape", `Unknown field "${Object.keys(rest)[0]}".`);
  if (ops.length > L.opsPerWrite) return { ok: false, refused: [refusal(L.opsPerWrite, "whiteboard_limit", `A write can hold ${L.opsPerWrite} ops at most.`)] };
  if (layout === undefined) return { ok: true, ops };
  const parsed = layoutSchema.safeParse(layout);
  return parsed.success ? { ok: true, ops, layout: parsed.data as WhiteboardLayout } : fail("whiteboard_shape", shapeMessage(parsed.error));
}

/** Applies every op in memory against the board as it is. Any refused op refuses the whole write. */
export function applyWrite(raw: unknown, board: WriteBoard, options: WriteOptions): WriteCheck {
  const parsed = parseWrite(raw);
  if (!parsed.ok) return parsed;
  const { actor, now } = options;
  const isBot = actor.kind === "bot";
  const refused: WhiteboardRefusedOp[] = [];
  const work = new Map<string, Entry>();
  const counts = new Map(board.pageCounts);
  let total = board.total;
  let nextE = board.nextE;
  const removedAt = new Map<string, number>();
  const topZ = new Map<string, string | null>();

  const current = (id: string): WhiteboardElement | null | undefined => {
    const entry = work.get(id);
    return entry ? entry.el : board.elements.get(id);
  };
  const stage = (id: string, index: number): Entry => {
    let entry = work.get(id);
    if (!entry) {
      entry = { base: board.elements.get(id) ?? null, el: board.elements.get(id) ?? null, index };
      work.set(id, entry);
    }
    entry.index = index;
    return entry;
  };
  const bump = (page: string, by: number) => counts.set(page, (counts.get(page) ?? 0) + by);
  const top = (page: string): string | null => {
    if (!topZ.has(page)) {
      let max: string | null = null;
      for (const el of board.elements.values()) if (el.page === page && (max === null || el.z > max)) max = el.z;
      topZ.set(page, max);
    }
    return topZ.get(page) ?? null;
  };
  const raise = (page: string, key: string) => {
    const known = top(page);
    if (known === null || key > known) topZ.set(page, key);
  };
  const fits = (page: string): string | null => {
    if (total + 1 > L.elementsPerBoard) return `A whiteboard can hold ${L.elementsPerBoard} elements.`;
    if ((counts.get(page) ?? 0) + 1 > L.elementsPerPage) return `A page can hold ${L.elementsPerPage} elements.`;
    return null;
  };
  const refuse = (index: number, code: WhiteboardProblemCode, message: string, id?: string, stored?: WhiteboardElement) => {
    if (refused.length < MAX_REFUSED) refused.push(refusal(index, code, message, id, stored));
  };
  const prepareSvg = (el: Fields, prior: Fields | null): { code: WhiteboardProblemCode; message: string } | null => {
    if (el.type !== "image" || typeof el.svg !== "string" || prior?.svg === el.svg) return null;
    const clean = sanitizeBoardSvg(el.svg);
    if (!clean.ok) return { code: "whiteboard_svg_refused", message: `This drawing was refused: ${clean.reason}` };
    el.svg = clean.svg;
    return null;
  };
  const attachmentProblem = (el: Fields, prior: Fields | null): { code: WhiteboardProblemCode; message: string } | null => {
    if (el.type !== "image" || typeof el.attachment !== "string" || prior?.attachment === el.attachment) return null;
    return options.attachmentOk?.(el.attachment) ? null : { code: "whiteboard_shape", message: "This picture is not available to this whiteboard. Upload it again." };
  };
  const guard = (index: number, known: WhiteboardElement, base: WhiteboardElement | null, ifRev: number | undefined): boolean => {
    const id = known.id;
    const stored = base ?? undefined;
    if (ifRev !== undefined && ifRev !== (base ? base.rev : 1)) {
      refuse(index, "whiteboard_changed", "This element changed after you read it. Read it again, then retry.", id, stored);
      return false;
    }
    if (isBot && known.locked) {
      refuse(index, "whiteboard_locked", "A person locked this element. Only a person can change it.", id, stored);
      return false;
    }
    if (isBot && base && options.busy?.(id)) {
      refuse(index, "whiteboard_busy", "A person is typing in this element. Try again in a moment.", id, stored);
      return false;
    }
    return true;
  };
  const hasPage = (id: unknown) => board.pages.some((page) => page.id === id);

  const ops = parsed.ops;
  for (let index = 0; index < ops.length && refused.length < MAX_REFUSED; index += 1) {
    const checked = opSchema.safeParse(ops[index]);
    if (!checked.success) {
      refuse(index, "whiteboard_shape", shapeMessage(checked.error));
      continue;
    }
    const op: Op = checked.data;

    if (op.op === "add") {
      const result = inputSchema.safeParse(op.element);
      if (!result.success) {
        refuse(index, "whiteboard_shape", shapeMessage(result.error), typeof op.element.id === "string" ? op.element.id : undefined);
        continue;
      }
      const input = result.data as Fields;
      let id = input.id as string | undefined;
      if (isBot && input.locked) {
        refuse(index, "whiteboard_locked", "Only a person can lock an element.", id);
        continue;
      }
      if (id !== undefined && current(id)) {
        refuse(index, "whiteboard_duplicate_id", `The id "${id}" is already used on this whiteboard.`, id);
        continue;
      }
      const page = (input.page as string | undefined) ?? board.pages[0]?.id;
      if (page === undefined || !hasPage(page)) {
        refuse(index, "whiteboard_page_missing", `The page "${page ?? ""}" does not exist.`, id);
        continue;
      }
      const limit = limitProblem(input) ?? attachmentProblem(input, null) ?? prepareSvg(input, null);
      if (limit) {
        refuse(index, limit.code, limit.message, id);
        continue;
      }
      const room = fits(page);
      if (room) {
        refuse(index, "whiteboard_limit", room, id);
        continue;
      }
      if (id === undefined) {
        do {
          id = `e${nextE}`;
          nextE += 1;
        } while (current(id));
      } else {
        const match = E_ID.exec(id);
        if (match && Number(match[1]) >= nextE) nextE = Number(match[1]) + 1;
      }
      let key = input.z as string | undefined;
      if (key === undefined) key = above(top(page));
      raise(page, key);
      const el = { ...input, id, page, z: key, rev: 1, by: actor, updatedAt: now } as unknown as WhiteboardElement;
      const entry: Entry = { base: null, el, index };
      if ((input.x === undefined) !== (input.y === undefined)) {
        refuse(index, "whiteboard_shape", "Give both x and y, or neither.", id);
        continue;
      }
      if (PLACEABLE.has(input.type as string) && input.x === undefined) {
        const probe = elementBounds({ ...el, x: 0, y: 0 } as WhiteboardElement);
        entry.pendingPlace = { w: probe.w, h: probe.h, ...(op.near ? { near: op.near } : {}) };
      } else if (op.near) {
        refuse(index, "whiteboard_shape", "Use near only when the element has no x and y.", id);
        continue;
      }
      work.set(id, entry);
      bump(page, 1);
      total += 1;
      continue;
    }

    const known = current(op.id);
    if (!known) {
      refuse(index, "whiteboard_unknown_element", `There is no element "${op.id}" on this whiteboard.`, op.id);
      continue;
    }
    const base = board.elements.get(op.id) ?? null;
    if (!guard(index, known, base, op.ifRev)) continue;

    if (op.op === "delete") {
      const entry = stage(op.id, index);
      entry.el = null;
      removedAt.set(op.id, index);
      bump(known.page, -1);
      total -= 1;
      continue;
    }

    const set = op.set;
    if (Object.keys(set).length === 0) {
      refuse(index, "whiteboard_shape", "Send at least one field to change.", op.id);
      continue;
    }
    if (work.get(op.id)?.pendingPlace) {
      refuse(index, "whiteboard_shape", "Give x and y when you add this element before you change it in the same write.", op.id);
      continue;
    }
    let setProblem: { code: WhiteboardProblemCode; message: string } | null = null;
    for (const [key, value] of Object.entries(set)) {
      if (key === "__proto__" || key === "type" || key === "id" || SERVER_OWNED.has(key)) setProblem = { code: "whiteboard_shape", message: `The field "${key}" cannot be changed.` };
      else if (key === "locked" && isBot && value !== null) setProblem = { code: "whiteboard_locked", message: "Only a person can lock an element." };
      if (setProblem) break;
    }
    if (setProblem) {
      refuse(index, setProblem.code, setProblem.message, op.id, base ?? undefined);
      continue;
    }
    const merged: Fields = { ...(known as unknown as Fields) };
    for (const [key, value] of Object.entries(set)) {
      if (value === null) delete merged[key];
      else merged[key] = value;
    }
    const result = fullSchema.safeParse(merged);
    if (!result.success) {
      refuse(index, "whiteboard_shape", shapeMessage(result.error), op.id);
      continue;
    }
    const next = result.data as Fields;
    const limit = limitProblem(next) ?? attachmentProblem(next, known as unknown as Fields) ?? prepareSvg(next, known as unknown as Fields);
    if (limit) {
      refuse(index, limit.code, limit.message, op.id);
      continue;
    }
    if (next.page !== known.page) {
      if (!hasPage(next.page)) {
        refuse(index, "whiteboard_page_missing", `The page "${String(next.page)}" does not exist.`, op.id);
        continue;
      }
      const room = fits(next.page as string);
      if (room) {
        refuse(index, "whiteboard_limit", room, op.id);
        continue;
      }
      bump(known.page, -1);
      bump(next.page as string, 1);
      removedAt.set(op.id, index);
    }
    if (next.z !== known.z) raise(next.page as string, next.z as string);
    stage(op.id, index).el = next as unknown as WhiteboardElement;
  }
  if (refused.length > 0) return { ok: false, refused };

  const live = (id: string) => current(id) ?? null;
  const pending = [...work.entries()].filter(([, entry]) => entry.el && entry.pendingPlace);
  if (pending.length > 0) {
    const byPage = new Map<string, Array<[string, Entry]>>();
    for (const item of pending) {
      const page = item[1].el!.page;
      byPage.set(page, [...(byPage.get(page) ?? []), item]);
    }
    for (const [page, group] of byPage) {
      const present: WhiteboardElement[] = [];
      for (const el of board.elements.values()) if (el.page === page && !work.has(el.id)) present.push(el);
      for (const entry of work.values()) if (entry.el && entry.el.page === page && !entry.pendingPlace) present.push(entry.el);
      const adds = group.map(([, entry]) => ({ index: entry.index, ...entry.pendingPlace! }));
      let broken = false;
      for (const add of adds) {
        if (add.near && !present.some((el) => el.id === add.near!.id)) {
          refuse(add.index, "whiteboard_unknown_element", `There is no element "${add.near.id}" on this page to place beside.`);
          broken = true;
        }
      }
      if (parsed.layout?.near && !present.some((el) => el.id === parsed.layout!.near!.id)) {
        refuse(group[0]![1].index, "whiteboard_unknown_element", `There is no element "${parsed.layout.near.id}" on this page to place beside.`);
        broken = true;
      }
      if (broken) continue;
      const placed = placeElements(present, adds, parsed.layout);
      if (!placed.ok) {
        refuse(placed.index, "whiteboard_shape", placed.message);
        continue;
      }
      for (const [, entry] of group) {
        const spot = placed.positions.get(entry.index);
        if (!spot) {
          refuse(entry.index, "whiteboard_shape", "There was no free place for this element.", entry.el!.id);
          continue;
        }
        const el = entry.el as unknown as Fields;
        el.x = spot.x;
        el.y = spot.y;
        delete entry.pendingPlace;
        const limit = limitProblem(el);
        if (limit) refuse(entry.index, limit.code, limit.message, entry.el!.id);
      }
    }
    if (refused.length > 0) return { ok: false, refused };
  }

  const arrowProblem = (arrow: WhiteboardElement): string | null => {
    if (arrow.type !== "arrow") return null;
    for (const point of [arrow.from, arrow.to]) {
      if (!hasEnd(point)) continue;
      const target = live(point.id);
      if (!target || target.page !== arrow.page) return `An arrow end names "${point.id}", which is not on the same page.`;
      if (target.type === "arrow" || target.id === arrow.id) return "An arrow cannot end at an arrow.";
    }
    return null;
  };
  for (const entry of work.values()) {
    if (!entry.el) continue;
    const problem = arrowProblem(entry.el);
    if (problem) refuse(entry.index, "whiteboard_arrow_end", problem, entry.el.id);
  }
  if (removedAt.size > 0) {
    const lost = new Set<string>();
    for (const id of removedAt.keys()) {
      const now = live(id);
      const was = board.elements.get(id);
      if (!now || (was && now.page !== was.page)) lost.add(id);
    }
    if (lost.size > 0) {
      const scan = (arrow: WhiteboardElement) => {
        if (arrow.type !== "arrow") return;
        for (const point of [arrow.from, arrow.to]) {
          if (hasEnd(point) && lost.has(point.id)) {
            refuse(removedAt.get(point.id) ?? 0, "whiteboard_arrow_end", `The arrow "${arrow.id}" still ends at "${point.id}". Delete or change the arrow in the same write.`, point.id);
          }
        }
      };
      for (const el of board.elements.values()) if (!work.has(el.id)) scan(el);
    }
  }
  if (refused.length > 0) return { ok: false, refused };

  const upserts: WhiteboardElement[] = [];
  const removed: string[] = [];
  const added: string[] = [];
  const changed: string[] = [];
  const before: PriorElement[] = [];
  const revs: Record<string, number> = {};
  for (const [id, entry] of work) {
    if (!entry.el) {
      if (entry.base) {
        removed.push(id);
        before.push({ id, prior: entry.base });
      }
      continue;
    }
    if (!entry.base) {
      added.push(id);
      upserts.push(entry.el);
      revs[id] = entry.el.rev;
      before.push({ id, prior: null });
      continue;
    }
    const next = { ...entry.el, rev: entry.base.rev + 1, by: actor, updatedAt: now } as WhiteboardElement;
    changed.push(id);
    upserts.push(next);
    revs[id] = next.rev;
    before.push({ id, prior: entry.base });
  }
  return { ok: true, applied: { upserts, removed, added, changed, before, revs, nextE } };
}
