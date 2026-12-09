import { WHITEBOARD_LIMITS } from "./whiteboard.ts";

export type SanitizedSvg = { ok: true; svg: string } | { ok: false; reason: string };

const ELEMENTS = new Set([
  "svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "defs", "linearGradient", "radialGradient",
  "stop", "clipPath", "mask", "use", "symbol", "title", "desc",
]);
const TEXT_ELEMENTS = new Set(["title", "desc"]);
const ATTRIBUTES = new Set([
  "id", "d", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "width", "height", "viewBox", "points", "fill",
  "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-dasharray", "stroke-opacity", "fill-opacity",
  "fill-rule", "opacity", "transform", "offset", "stop-color", "stop-opacity", "gradientUnits", "gradientTransform",
  "clip-path", "mask", "preserveAspectRatio", "xmlns", "version",
]);
const URL_ATTRIBUTES = new Set(["fill", "stroke", "clip-path", "mask"]);
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const MAX_DEPTH = 32;
const MAX_ELEMENTS = 5_000;
const MAX_EXPANDED = 20_000;
const NAME = /^[A-Za-z][A-Za-z0-9:_.-]*$/;
const SAFE_VALUE = /^[A-Za-z0-9\s.,#%()+\-_:]*$/;
const SAFE_ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const LOCAL_REFERENCE = /^#[A-Za-z0-9_.:-]{1,64}$/;
const URL_REFERENCE = /^url\(\s*#[A-Za-z0-9_.:-]{1,64}\s*\)$/;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

class Refusal extends Error {}

interface Node { name: string; attrs: Array<[string, string]>; children: Array<Node | string> }

function refuse(reason: string): never {
  throw new Refusal(reason);
}

function hasControl(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) return true;
  }
  return false;
}

function label(name: string): string {
  return name.slice(0, 40).replace(/[^A-Za-z0-9:_.-]/g, "?");
}

function decode(raw: string): string {
  return raw.replace(/&([^;&\s]*);?/g, (whole, name: string) => {
    if (!whole.endsWith(";") || !(name in ENTITIES)) refuse("entity references other than the five basic ones are not allowed");
    return ENTITIES[name]!;
  });
}

function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeValue(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function checkValue(name: string, value: string): void {
  if (hasControl(value)) refuse("control characters are not allowed");
  if (value.replace(/\s/g, "").toLowerCase().includes("javascript:")) refuse("javascript: is not allowed");
  if (name === "xmlns") {
    if (value !== SVG_NAMESPACE) refuse("xmlns must be the SVG namespace");
    return;
  }
  if (!SAFE_VALUE.test(value)) refuse(`attribute ${label(name)} has characters that are not allowed`);
  if (name === "id" && !SAFE_ID.test(value)) refuse("id is not valid");
  if (/url\s*\(/i.test(value) && !(URL_ATTRIBUTES.has(name) && URL_REFERENCE.test(value.trim()))) {
    refuse("url() may only point to an id in the same drawing");
  }
}

function checkAttribute(element: string, name: string, value: string): [string, string] {
  if (/^on/i.test(name)) refuse("event attributes are not allowed");
  if (name === "href" || name === "xlink:href") {
    if (element !== "use") refuse(`${name} is only allowed on use`);
    if (value.replace(/\s/g, "").toLowerCase().includes("javascript:")) refuse("javascript: is not allowed");
    if (!LOCAL_REFERENCE.test(value)) refuse("a link may only point to an id in the same drawing");
    return ["href", value];
  }
  if (!ATTRIBUTES.has(name)) refuse(`attribute ${label(name)} is not allowed`);
  checkValue(name, value);
  return [name, value];
}

function parse(source: string): Node {
  let pos = 0;
  let count = 0;
  let root: Node | null = null;
  const stack: Node[] = [];

  if (source.charCodeAt(0) === 0xfeff) pos = 1;
  while (pos < source.length && /\s/.test(source[pos]!)) pos += 1;
  if (source.startsWith("<?xml", pos) && /^<\?xml\s/.test(source.slice(pos, pos + 7))) {
    const end = source.indexOf("?>", pos);
    if (end < 0) refuse("the XML prolog is not closed");
    pos = end + 2;
  }

  while (pos < source.length) {
    if (source[pos] !== "<") {
      const next = source.indexOf("<", pos);
      const raw = source.slice(pos, next < 0 ? source.length : next);
      pos = next < 0 ? source.length : next;
      const top = stack[stack.length - 1];
      if (top && TEXT_ELEMENTS.has(top.name)) {
        const text = decode(raw);
        if (hasControl(text)) refuse("control characters are not allowed");
        top.children.push(text);
      } else if (raw.trim() !== "") {
        refuse("text outside title and desc is not allowed");
      }
      continue;
    }
    if (source.startsWith("<!--", pos)) {
      const end = source.indexOf("-->", pos + 4);
      if (end < 0) refuse("a comment is not closed");
      pos = end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", pos)) refuse("CDATA is not allowed");
    if (source.startsWith("<!", pos)) refuse("DOCTYPE and ENTITY declarations are not allowed");
    if (source.startsWith("<?", pos)) refuse("processing instructions are not allowed");
    if (source.startsWith("</", pos)) {
      const end = source.indexOf(">", pos);
      if (end < 0) refuse("a tag is not closed");
      const name = source.slice(pos + 2, end).trim();
      const open = stack.pop();
      if (!open || open.name !== name) refuse("tags do not match");
      pos = end + 1;
      continue;
    }

    pos += 1;
    const nameMatch = /^[^\s/>]+/.exec(source.slice(pos, pos + 80));
    const name = nameMatch?.[0] ?? "";
    if (!NAME.test(name)) refuse("a tag has no valid name");
    pos += name.length;
    if (!ELEMENTS.has(name)) refuse(`element ${label(name)} is not allowed`);
    if (stack.length === 0 && (root || name !== "svg")) refuse(root ? "only one root element is allowed" : "the root element must be svg");
    count += 1;
    if (count > MAX_ELEMENTS) refuse("too many elements");
    if (stack.length >= MAX_DEPTH) refuse("elements are nested too deep");

    const node: Node = { name, attrs: [], children: [] };
    const seen = new Set<string>();
    let selfClosing = false;
    for (;;) {
      const gap = /^\s*/.exec(source.slice(pos, pos + 64))![0].length;
      const hadGap = gap > 0;
      pos += gap;
      if (pos >= source.length) refuse("a tag is not closed");
      if (source[pos] === ">") { pos += 1; break; }
      if (source[pos] === "/" && source[pos + 1] === ">") { pos += 2; selfClosing = true; break; }
      if (!hadGap) refuse("attributes need a space between them");
      const attrMatch = /^([A-Za-z_:][A-Za-z0-9:_.-]*)\s*=\s*("([^"]*)"|'([^']*)')/.exec(source.slice(pos));
      if (!attrMatch) refuse("an attribute is not valid");
      const attrName = attrMatch[1]!;
      const [canonicalName, value] = checkAttribute(name, attrName, decode(attrMatch[3] ?? attrMatch[4] ?? ""));
      if (seen.has(canonicalName)) refuse(`attribute ${label(canonicalName)} appears twice`);
      seen.add(canonicalName);
      node.attrs.push([canonicalName, value]);
      pos += attrMatch[0].length;
    }

    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(node);
    else root = node;
    if (!selfClosing) stack.push(node);
  }

  if (stack.length > 0) refuse("a tag is not closed");
  if (!root) refuse("the drawing has no svg element");
  return root;
}

const REFERENCE_ATTRIBUTES = ["fill", "stroke", "clip-path", "mask"];

function referencesOf(node: Node): string[] {
  const out: string[] = [];
  for (const [name, value] of node.attrs) {
    if (!REFERENCE_ATTRIBUTES.includes(name)) continue;
    const match = /^url\(\s*#([^)\s]+)\s*\)$/.exec(value.trim());
    if (match) out.push(match[1]!);
  }
  if (node.name === "use") {
    const href = node.attrs.find(([name]) => name === "href")?.[1];
    if (href) out.push(href.slice(1));
  }
  return out;
}

/** A `use`, and a `url(#id)` in fill, stroke, clip-path or mask, pull in the content of their target, so a chain of them
 * can grow without bound. Refuse a loop, a repeated id, a missing target, and a drawing that would draw more than
 * 20,000 nodes once every reference is expanded. */
function checkExpansion(root: Node): void {
  const ids = new Map<string, Node>();
  const walk = (node: Node): void => {
    const id = node.attrs.find(([name]) => name === "id")?.[1];
    if (id !== undefined) {
      if (ids.has(id)) refuse("an id appears twice");
      ids.set(id, node);
    }
    for (const child of node.children) if (typeof child !== "string") walk(child);
  };
  walk(root);

  const sizes = new Map<Node, number>();
  const active = new Set<Node>();
  const size = (node: Node): number => {
    const known = sizes.get(node);
    if (known !== undefined) return known;
    if (active.has(node)) refuse("a use element refers to itself");
    active.add(node);
    let total = 1;
    for (const child of node.children) {
      if (typeof child !== "string") total += size(child);
      if (total > MAX_EXPANDED) refuse("the drawing expands to too many nodes");
    }
    for (const id of referencesOf(node)) {
      const target = ids.get(id);
      if (!target) {
        if (node.name === "use") continue;
        refuse("a reference points to an id that does not exist");
      }
      total += size(target);
      if (total > MAX_EXPANDED) refuse("the drawing expands to too many nodes");
    }
    active.delete(node);
    if (total > MAX_EXPANDED) refuse("the drawing expands to too many nodes");
    sizes.set(node, total);
    return total;
  };
  size(root);
}

function serialize(node: Node, isRoot: boolean): string {
  const attrs = node.attrs.filter(([name]) => !(isRoot && name === "xmlns"));
  const parts = isRoot ? [`xmlns="${SVG_NAMESPACE}"`] : [];
  for (const [name, value] of attrs) parts.push(`${name}="${escapeValue(value)}"`);
  const open = `<${node.name}${parts.length > 0 ? ` ${parts.join(" ")}` : ""}`;
  if (node.children.length === 0) return `${open}/>`;
  const inner = node.children.map((child) => (typeof child === "string" ? escapeText(child) : serialize(child, false))).join("");
  return `${open}>${inner}</${node.name}>`;
}

function checked(root: Node): Node {
  checkExpansion(root);
  return root;
}

/** Refuses, and never repairs, a doodle that could run code or load anything from outside. The output is a canonical
 * rebuild from the tokens: the input string is never returned. */
export function sanitizeBoardSvg(svg: string): SanitizedSvg {
  if (typeof svg !== "string") return { ok: false, reason: "the drawing is not text" };
  if (new TextEncoder().encode(svg).length > WHITEBOARD_LIMITS.svgBytes) return { ok: false, reason: "the drawing is too large" };
  if (/javascript:/i.test(svg)) return { ok: false, reason: "javascript: is not allowed" };
  try {
    return { ok: true, svg: serialize(checked(parse(svg)), true) };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, reason: error.message };
    throw error;
  }
}
