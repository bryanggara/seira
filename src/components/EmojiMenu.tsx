import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { ui } from "@/lib/ui-anchor";
import { convertShortcodeAt, emojiChoicesForQuery, emojiQueryAt, emojiUses, recordEmojiUse, typedColonAt, type EmojiChoice } from "@/lib/emoji-shortcodes";
import { ComposerMenuRow } from "./ComposerMenuRow";
import { TEXT_LAYOUT } from "./MentionTextarea";
import { useMenuMotion, type MenuMotion } from "./MenuMotion";

const EDGE = 8;
const GAP = 8;
const TALLEST = 288;

export type EmojiMenuPlace = { left: number; bottom: number; maxHeight: number };

/** The list's spot inside `frame`, its positioned parent: just above the caret's line and starting at the caret (ending
 * there in right-to-left text), kept inside the window's width and below its top. */
export function emojiMenuPlace(caret: { x: number; y: number }, frame: { left: number; bottom: number }, width: number, windowWidth: number, rtl = false): EmojiMenuPlace {
  const left = Math.max(EDGE, Math.min(rtl ? caret.x - width : caret.x, windowWidth - EDGE - width));
  return { left: left - frame.left, bottom: frame.bottom - caret.y + GAP, maxHeight: Math.min(TALLEST, caret.y - GAP - EDGE) };
}

/** The point the list hangs from: the shortcode's colon, or the caret once the shortcode wraps past the colon's line. */
export function emojiMenuAnchor(colon: { x: number; y: number }, caret: { x: number; y: number }): { x: number; y: number } {
  return Math.abs(caret.y - colon.y) < 1 ? colon : caret;
}

/** Enter alone picks; with Shift, Ctrl, ⌘ or Alt it stays the composer's, a new line or a send (send-key.ts). */
export function picksEmoji(event: Pick<globalThis.KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey">): boolean {
  return event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
}

/** Where the character at `index` of a text box starts, in window coordinates, read from a hidden copy laid out like it,
 * in the same writing direction. */
function caretPoint(input: HTMLTextAreaElement, index: number): { x: number; y: number } {
  const style = getComputedStyle(input);
  const copy = document.createElement("div");
  for (const property of [...TEXT_LAYOUT, "direction", "unicode-bidi"]) copy.style.setProperty(property, style.getPropertyValue(property));
  Object.assign(copy.style, { position: "fixed", left: "0", top: "0", visibility: "hidden", width: `${input.clientWidth}px`, whiteSpace: "pre-wrap", overflowWrap: "break-word" });
  copy.textContent = input.value.slice(0, index);
  const mark = copy.appendChild(document.createElement("span"));
  mark.textContent = "\u200b";
  copy.append(input.value.slice(index));
  document.body.append(copy);
  const at = mark.getBoundingClientRect();
  copy.remove();
  const box = input.getBoundingClientRect();
  return { x: box.left + input.clientLeft + at.left - input.scrollLeft, y: box.top + input.clientTop + at.top - input.scrollTop };
}

/** The composer's `:` list of emoji. */
export function EmojiMenu({ listId, listRef, motion, place, choices, highlight, onPick, onHighlight }: {
  listId: string;
  listRef: RefObject<HTMLDivElement | null>;
  motion: MenuMotion;
  place: EmojiMenuPlace | null;
  choices: EmojiChoice[];
  highlight: number;
  onPick: (choice: EmojiChoice) => void;
  onHighlight: (index: number) => void;
}) {
  if (!motion.shown) return null;
  return (
    <div
      ref={listRef}
      id={listId}
      role="listbox"
      data-ui={ui("composer.emoji")}
      aria-label={t("composer.emoji.aria")}
      style={place ?? undefined}
      className={cn("absolute z-20 max-h-72 w-64 max-w-[calc(100vw-1rem)] overflow-x-hidden overflow-y-auto overscroll-contain rounded-xl border border-hairline/40 bg-raised shadow-lg", !place && "bottom-full start-2 mb-2", motion.className)} {...motion.exitProps}
    >
      {choices.map((choice, i) => (
        <ComposerMenuRow
          key={choice.emoji}
          id={`${listId}-${i}`}
          data-emoji-index={i}
          role="option"
          aria-selected={i === highlight}
          onClick={() => onPick(choice)}
          onMouseEnter={() => onHighlight(i)}
          selected={i === highlight}
          icon={<span aria-hidden="true" className="flex size-6 items-center justify-center text-xl leading-none">{choice.emoji}</span>}
          name={`:${choice.code}:`}
          kind=""
        />
      ))}
    </div>
  );
}

/** The `:` list of a message box, and a typed `:shortcode:` turned into its emoji. `blocked` keeps it shut while another list is open. */
export function useEmojiShortcodes({ text, caret, blocked, inputRef, onEdit }: {
  text: string;
  caret: number;
  blocked: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onEdit: (text: string, caret: number) => void;
}) {
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [highlight, setHighlight] = useState(0);
  const [anchor, setAnchor] = useState<EmojiMenuPlace | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const query = useMemo(() => emojiQueryAt(text, caret), [text, caret]);
  const start = query?.start;
  const typed = query?.query;
  const choices = useMemo(
    () => (start === undefined || typed === undefined || blocked || start === dismissedAt ? [] : emojiChoicesForQuery(typed, emojiUses())),
    [start, typed, blocked, dismissedAt],
  );
  const open = choices.length > 0;
  const motion = useMenuMotion(open);
  useEffect(() => setHighlight(0), [start, typed]);
  useLayoutEffect(() => {
    if (!open || start === undefined) return;
    const measure = () => {
      const input = inputRef.current;
      const list = listRef.current;
      const frame = list?.offsetParent;
      if (!input || !list || !frame || !input.getBoundingClientRect().width) return;
      const at = emojiMenuAnchor(caretPoint(input, start), caretPoint(input, caret));
      setAnchor(emojiMenuPlace(at, frame.getBoundingClientRect(), list.offsetWidth, window.innerWidth, getComputedStyle(input).direction === "rtl"));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open, start, caret, text, inputRef]);
  useEffect(() => {
    if (open) listRef.current?.querySelector<HTMLElement>(`[data-emoji-index="${highlight}"]`)?.scrollIntoView({ block: "nearest" });
  }, [highlight, open]);

  const place = (next: { text: string; caret: number }) => {
    onEdit(next.text, next.caret);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(next.caret, next.caret);
    });
  };
  const pick = (choice: EmojiChoice | undefined) => {
    if (start === undefined || !choice) return;
    recordEmojiUse(choice.emoji);
    place({ text: text.slice(0, start) + choice.emoji + text.slice(caret), caret: start + choice.emoji.length });
  };

  return {
    menu: { listId, listRef, motion, place: anchor, choices, highlight, onPick: pick, onHighlight: setHighlight },
    input: {
      "aria-autocomplete": "list" as const,
      "aria-controls": open ? listId : undefined,
      "aria-activedescendant": open && choices[highlight] ? `${listId}-${highlight}` : undefined,
    },
    change(next: string, at: number, inputType?: string) {
      setDismissedAt(null);
      const converted = typedColonAt(text, next, at, inputType) ? convertShortcodeAt(next, at) : null;
      if (!converted) {
        onEdit(next, at);
        return;
      }
      recordEmojiUse(converted.emoji);
      place(converted);
    },
    keyDown(e: KeyboardEvent<HTMLTextAreaElement>): boolean {
      if (!open) return false;
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Tab") {
        e.preventDefault();
        const delta = e.key === "ArrowUp" || (e.key === "Tab" && e.shiftKey) ? -1 : 1;
        setHighlight((current) => (current + delta + choices.length) % choices.length);
        return true;
      }
      if (picksEmoji(e)) {
        e.preventDefault();
        pick(choices[highlight] ?? choices[0]);
        return true;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setDismissedAt(start ?? null);
        return true;
      }
      return false;
    },
  };
}
