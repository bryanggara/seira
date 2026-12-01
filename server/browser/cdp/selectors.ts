import { DriverError, messageOf } from "./errors.ts";
import { callInWorld } from "./evaluate.ts";
import type { FrameTree } from "./frames.ts";
import { parseRef, type NodeHandle, type RefTable } from "./refs.ts";

/**
 * A selector names elements in the main frame, open shadow roots included:
 * CSS (optionally `css=`, optionally ending in `:has-text("Save")`),
 * `role=button[name="Save"]` (accessible role and exact name; `name*=` matches
 * part of it) or `text=Save` (`text="Save"` is exact). Any of them may end in
 * `>> nth=N` to pick one match (negative N counts from the end).
 * Refs from a snapshot reach iframes and closed shadow roots.
 */
export type Selector = (
  | { engine: "css"; css: string; hasText?: string }
  | { engine: "role"; role: string; name?: string; partial: boolean }
  | { engine: "text"; text: string; exact: boolean }
) & { nth?: number };

const ROLE = /^role=([a-zA-Z]+)\s*(?:\[\s*name\s*(\*?)=\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')\s*\])?$/;

const NTH = /\s*>>\s*nth=(-?\d+)\s*$/;
const HAS_TEXT = /:has-text\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')\s*\)\s*$/;

export function parseSelector(input: string): Selector {
  let selector = input.trim();
  const nthMatch = NTH.exec(selector);
  if (nthMatch) selector = selector.slice(0, nthMatch.index).trim();
  const nth = nthMatch ? { nth: Number(nthMatch[1]) } : {};
  return { ...parseEngine(selector), ...nth };
}

function parseEngine(selector: string): Selector {
  if (!selector) throw new DriverError("invalid-selector", "The selector is empty.");
  if (selector.startsWith("role=")) {
    const match = ROLE.exec(selector);
    if (!match) throw new DriverError("invalid-selector", `Cannot read the role selector ${selector}. Write it as role=button[name="Save"].`);
    const raw = match[3] ?? match[4];
    return { engine: "role", role: match[1]!.toLowerCase(), ...(raw === undefined ? {} : { name: raw.replace(/\\(.)/g, "$1") }), partial: match[2] === "*" };
  }
  if (selector.startsWith("text=")) {
    const text = selector.slice(5).trim();
    const quoted = /^"((?:[^"\\]|\\.)*)"$/.exec(text) ?? /^'((?:[^'\\]|\\.)*)'$/.exec(text);
    if (quoted) return { engine: "text", text: quoted[1]!.replace(/\\(.)/g, "$1"), exact: true };
    if (!text) throw new DriverError("invalid-selector", "The text selector is empty.");
    return { engine: "text", text, exact: false };
  }
  const css = (selector.startsWith("css=") ? selector.slice(4) : selector).trim();
  const hasText = HAS_TEXT.exec(css);
  if (!hasText) {
    if (css.includes(":has-text(")) throw new DriverError("invalid-selector", `${selector} is not a valid selector. :has-text("…") works only at the end of a CSS selector.`);
    return { engine: "css", css };
  }
  const before = css.slice(0, hasText.index).trim();
  if (before.includes(":has-text(")) throw new DriverError("invalid-selector", `${selector} is not a valid selector. :has-text("…") works only at the end of a CSS selector.`);
  const text = (hasText[1] ?? hasText[2] ?? "").replace(/\\(.)/g, "$1");
  if (!text.trim()) throw new DriverError("invalid-selector", `${selector} is not a valid selector. :has-text needs some text.`);
  if (!before) return { engine: "text", text, exact: false };
  return { engine: "css", css: before, hasText: text };
}

const PICK = `const pick = (found, nth) => {
    if (nth !== null) return found[nth < 0 ? found.length + nth : nth] ?? 0;
    return found.length === 1 ? found[0] : found.length;
  };`;

const QUERY_CSS = `function (css, hasText, visibleOnly, nth) {
  ${PICK}
  const normal = (value) => value.replace(/[\\s\\u00a0]+/g, " ").trim().toLowerCase();
  const wanted = hasText === null ? null : normal(hasText);
  const keep = (element) =>
    (!visibleOnly || !element.checkVisibility || element.checkVisibility()) &&
    (wanted === null || normal(element.innerText ?? element.textContent ?? "").includes(wanted));
  const found = [];
  const visit = (root) => {
    for (const element of root.querySelectorAll(css)) if (keep(element)) found.push(element);
    for (const element of root.querySelectorAll("*")) if (element.shadowRoot) visit(element.shadowRoot);
  };
  visit(this);
  return pick(found, nth);
}`;

const QUERY_TEXT = `function (text, exact, nth) {
  ${PICK}
  const normal = (value) => value.replace(/\\s+/g, " ").trim();
  const wanted = exact ? normal(text) : normal(text).toLowerCase();
  const matches = (element) => {
    if (element.checkVisibility && !element.checkVisibility()) return false;
    const own = normal(element.innerText ?? element.textContent ?? "");
    return exact ? own === wanted : own.toLowerCase().includes(wanted);
  };
  const found = [];
  const visit = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let element = walker.nextNode(); element; element = walker.nextNode()) {
      if (element.shadowRoot) visit(element.shadowRoot);
      if (["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD"].includes(element.tagName)) continue;
      if (matches(element) && ![...element.children].some(matches)) found.push(element);
    }
  };
  visit(this);
  return pick(found, nth);
}`;

interface AXQueryNode {
  backendDOMNodeId?: number;
  ignored?: boolean;
  name?: { value?: unknown };
}

async function queryRole(frames: FrameTree, selector: Extract<Selector, { engine: "role" }>): Promise<number[]> {
  const session = frames.mainSession;
  const { root } = await session.send<{ root: { backendNodeId: number } }>("DOM.getDocument", { depth: 0 });
  const exactName = selector.name !== undefined && !selector.partial ? { accessibleName: selector.name } : {};
  const { nodes } = await session.send<{ nodes: AXQueryNode[] }>("Accessibility.queryAXTree", { backendNodeId: root.backendNodeId, role: selector.role, ...exactName });
  const wanted = selector.partial && selector.name !== undefined ? selector.name.toLowerCase() : null;
  return nodes
    .filter((node) => !node.ignored && typeof node.backendDOMNodeId === "number")
    .filter((node) => wanted === null || String(node.name?.value ?? "").toLowerCase().includes(wanted))
    .map((node) => node.backendDOMNodeId!);
}

/** Every match (CSS and text return a count instead of nodes when there is more than one). */
async function query(frames: FrameTree, selector: Selector, input: string, visibleOnly: boolean): Promise<{ count: number; backendNodeId?: number }> {
  const nth = selector.nth ?? null;
  if (selector.engine === "role") {
    const ids = [...new Set(await queryRole(frames, selector))];
    const picked = nth === null ? ids : [ids[nth < 0 ? ids.length + nth : nth]].filter((id): id is number => id !== undefined);
    return { count: picked.length, ...(picked.length === 1 ? { backendNodeId: picked[0] } : {}) };
  }
  const fn = selector.engine === "css" ? QUERY_CSS : QUERY_TEXT;
  const args = selector.engine === "css" ? [selector.css, selector.hasText ?? null, visibleOnly, nth] : [selector.text, selector.exact, nth];
  let answer: Awaited<ReturnType<typeof callInWorld>>;
  try {
    answer = await callInWorld(frames, frames.mainFrameId, fn, args);
  } catch (error) {
    if (selector.engine === "css" && /SyntaxError|not a valid selector/i.test(messageOf(error))) throw new DriverError("invalid-selector", invalidSelectorText(input));
    throw error;
  }
  const { session, result } = answer;
  if (result.type === "number") return { count: Number(result.value) };
  if (!result.objectId) return { count: 0 };
  try {
    const { node } = await session.send<{ node: { backendNodeId: number } }>("DOM.describeNode", { objectId: result.objectId });
    return { count: 1, backendNodeId: node.backendNodeId };
  } finally {
    void session.send("Runtime.releaseObject", { objectId: result.objectId }).catch(() => {});
  }
}

const invalidSelectorText = (input: string) =>
  `${input} is not a valid selector. Use a ref from a snapshot (e12), CSS, role=button[name="Save"], text=Save, a CSS selector ending in :has-text("Save"), or add >> nth=0 to pick one match.`;

export async function countSelector(frames: FrameTree, input: string): Promise<number> {
  return (await query(frames, parseSelector(input), input, false)).count;
}

/** Like countSelector, but CSS matches count only while the element is visible. */
export async function countVisibleSelector(frames: FrameTree, input: string): Promise<number> {
  return (await query(frames, parseSelector(input), input, true)).count;
}

/** Exactly one element, or an error: an ambiguous selector never acts on the first match. */
export async function resolveSelector(frames: FrameTree, input: string): Promise<NodeHandle> {
  const { count, backendNodeId } = await query(frames, parseSelector(input), input, false);
  if (count === 0) throw new DriverError("not-found", `No element matches ${input}.`);
  if (count > 1 || backendNodeId === undefined) {
    throw new DriverError("ambiguous", `strict mode violation: ${input} matches ${count} elements. Use a ref from a snapshot, add >> nth=0 to pick one, or use a selector that names one element.`, { count });
  }
  return { frameId: frames.mainFrameId, session: frames.mainSession, backendNodeId };
}

/** A ref, or a selector that reads as one ("aria-ref=e5"), resolves through the tab's refs. */
export async function resolveElement(frames: FrameTree, refs: RefTable, target: { ref?: string; selector?: string }): Promise<NodeHandle & { ref?: string }> {
  if (target.ref !== undefined) return refs.resolve(target.ref);
  if (target.selector === undefined) throw new DriverError("invalid-selector", "Name the element with a ref or a selector.");
  if (parseRef(target.selector)) return refs.resolve(target.selector);
  return resolveSelector(frames, target.selector);
}
