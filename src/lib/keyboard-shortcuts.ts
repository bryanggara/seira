import type { SendKey } from "./send-key";
import { t } from "@/lib/i18n";
import { en, type LocaleKey } from "@/locales";

export interface ShortcutItem {
  id: string;
  description: string;
  macKeys: string[];
  winKeys: string[];
  /** The browser or the desktop menu owns this key, so only the desktop app answers it. */
  desktopOnly?: boolean;
}

export interface ShortcutGroup {
  category: string;
  items: ShortcutItem[];
}

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    category: "Navigation",
    items: [
      {
        id: "command-palette",
        description: "Open command palette (switcher & transcript search)",
        macKeys: ["⌘", "K"],
        winKeys: ["Ctrl", "K"],
      },
      {
        id: "new-bot",
        description: "Create a new bot",
        macKeys: ["⌘", "N"],
        winKeys: ["Ctrl", "N"],
        desktopOnly: true,
      },
      {
        id: "new-thread",
        description: "Start a new thread with the selected bot",
        macKeys: ["⌘", "⇧", "N"],
        winKeys: ["Ctrl", "Shift", "N"],
        desktopOnly: true,
      },
      {
        id: "jump-bot",
        description: "Jump to bot 1–9 in the roster",
        macKeys: ["⌘", "1–9"],
        winKeys: ["Ctrl", "1–9"],
      },
      {
        id: "toggle-sidebar",
        description: "Collapse or expand the sidebar",
        macKeys: ["⌘", "\\"],
        winKeys: ["Ctrl", "\\"],
      },
      {
        id: "open-settings",
        description: "Open Settings",
        macKeys: ["⌘", ","],
        winKeys: ["Ctrl", ","],
        desktopOnly: true,
      },
      {
        id: "switch-bot",
        description: "Switch to previous / next bot",
        macKeys: ["⌘", "⇧", "[ / ]"],
        winKeys: ["Ctrl", "Shift", "[ / ]"],
      },
      {
        id: "find-conversation",
        description: "Find in conversation",
        macKeys: ["⌘", "F"],
        winKeys: ["Ctrl", "F"],
      },
      {
        id: "zoom-in",
        description: "Make text and controls larger (desktop app)",
        macKeys: ["⌘", "+"],
        winKeys: ["Ctrl", "+"],
      },
      {
        id: "zoom-out",
        description: "Make text and controls smaller (desktop app)",
        macKeys: ["⌘", "−"],
        winKeys: ["Ctrl", "−"],
      },
      {
        id: "actual-size",
        description: "Back to the normal text size (desktop app)",
        macKeys: ["⌘", "0"],
        winKeys: ["Ctrl", "0"],
      },
      {
        id: "board-new-todo",
        description: "Add a todo (on the Board)",
        macKeys: ["N"],
        winKeys: ["N"],
      },
    ],
  },
  {
    category: "Chat & Composer",
    items: [
      {
        id: "send-message",
        description: "Send message",
        macKeys: ["Return"],
        winKeys: ["Enter"],
      },
      {
        id: "new-line",
        description: "Insert new line without sending",
        macKeys: ["⇧", "Return"],
        winKeys: ["Shift", "Enter"],
      },
      {
        id: "send-follow-up",
        description: "While a bot works: queue instead of steering, or the other way round",
        macKeys: ["⌘", "Return"],
        winKeys: ["Ctrl", "Enter"],
      },
      {
        id: "format-bold",
        description: "Make the selected text bold",
        macKeys: ["⌘", "B"],
        winKeys: ["Ctrl", "B"],
      },
      {
        id: "format-italic",
        description: "Make the selected text italic",
        macKeys: ["⌘", "I"],
        winKeys: ["Ctrl", "I"],
      },
      {
        id: "format-code",
        description: "Mark the selected text as code",
        macKeys: ["⌘", "E"],
        winKeys: ["Ctrl", "E"],
      },
      {
        id: "edit-last-message",
        description: "Edit last message (when composer is empty)",
        macKeys: ["↑"],
        winKeys: ["↑"],
      },
      {
        id: "close-panel",
        description: "Close active drawer, modal, or find bar",
        macKeys: ["Esc"],
        winKeys: ["Esc"],
      },
      {
        id: "shortcuts-cheat-sheet",
        description: "Show keyboard shortcuts cheat sheet",
        macKeys: ["⌘", "/"],
        winKeys: ["Ctrl", "/"],
      },
    ],
  },
  {
    category: "Calls",
    items: [
      {
        id: "live-call-mute",
        description: "Mute or unmute a Live call",
        macKeys: ["⌘", "⇧", "M"],
        winKeys: ["Ctrl", "Shift", "M"],
      },
      {
        id: "live-call-hang-up",
        description: "Hang up a Live call",
        macKeys: ["⌘", "⇧", "H"],
        winKeys: ["Ctrl", "Shift", "H"],
      },
    ],
  },
  {
    category: "Management & Groups",
    items: [
      {
        id: "save-bulletin",
        description: "Save group instruction changes",
        macKeys: ["⌘", "Return"],
        winKeys: ["Ctrl", "Enter"],
      },
      {
        id: "reorder-section",
        description: "Reorder sidebar sections (focus a section heading)",
        macKeys: ["⌥", "↑ / ↓"],
        winKeys: ["Alt", "↑ / ↓"],
      },
    ],
  },
];

const CATEGORY_KEY: Record<string, LocaleKey> = {
  Navigation: "shortcuts.category.navigation",
  "Chat & Composer": "shortcuts.category.chat",
  Calls: "shortcuts.category.calls",
  "Management & Groups": "shortcuts.category.groups",
};

export const shortcutDescription = (item: ShortcutItem): string => {
  const key = `shortcuts.${item.id}`;
  return Object.hasOwn(en, key) ? t(key as LocaleKey) : item.description;
};
export const shortcutCategory = (group: ShortcutGroup): string => {
  const key = CATEGORY_KEY[group.category];
  return key ? t(key) : group.category;
};

type Keys = Pick<ShortcutItem, "macKeys" | "winKeys">;
const ENTER: Keys = { macKeys: ["Return"], winKeys: ["Enter"] };
const SHIFT_ENTER: Keys = { macKeys: ["⇧", "Return"], winKeys: ["Shift", "Enter"] };
const MOD_ENTER: Keys = { macKeys: ["⌘", "Return"], winKeys: ["Ctrl", "Enter"] };
const SEND_ROWS: Record<Exclude<SendKey, "enter">, [Keys, Keys, Keys]> = {
  "shift-enter": [SHIFT_ENTER, ENTER, MOD_ENTER],
  "mod-enter": [MOD_ENTER, ENTER, { macKeys: ["⌘", "⇧", "Return"], winKeys: ["Ctrl", "Shift", "Enter"] }],
};

export function shortcutGroupsFor(sendKey: SendKey): readonly ShortcutGroup[] {
  if (sendKey === "enter") return SHORTCUT_GROUPS;
  const [send, newLine, followUp] = SEND_ROWS[sendKey];
  return SHORTCUT_GROUPS.map((group) => ({
    ...group,
    items: group.items.map((item) =>
      item.id === "send-message" ? { ...item, ...send }
        : item.id === "new-line" ? { ...item, ...newLine }
          : item.id === "send-follow-up" ? { ...item, ...followUp }
            : item),
  }));
}

type ShortcutKeyEvent = { key: string; code?: string; altKey?: boolean; getModifierState?(key: string): boolean };

/** On Windows and Linux layouts AltGr arrives as Ctrl+Alt, and the typed key is a character the person meant to write. */
function typesText(event: ShortcutKeyEvent): boolean {
  return Boolean(event.altKey) || event.getModifierState?.("AltGraph") === true;
}

/** `KeyboardEvent.key` reports the local letter on a non-Latin layout (Ctrl+K types "л" on Russian), so the physical key is the fallback, except while Alt or AltGr is down. */
export function shortcutLetter(event: ShortcutKeyEvent): string {
  const key = event.key.toLowerCase();
  if (/^[a-z]$/.test(key) || typesText(event)) return key;
  const physical = /^Key([A-Z])$/.exec(event.code ?? "");
  return physical ? physical[1]!.toLowerCase() : key;
}

/** `KeyboardEvent.key` reports a symbol on the number row of AZERTY ("&" on Digit1), so the physical key is the fallback, except while Alt or AltGr is down ("#" on AltGr+3). */
export function shortcutDigit(event: ShortcutKeyEvent): number | null {
  if (/^[1-9]$/.test(event.key)) return Number(event.key);
  if (typesText(event)) return null;
  const physical = /^Digit([1-9])$/.exec(event.code ?? "");
  return physical ? Number(physical[1]) : null;
}

export function isSidebarToggle(event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "defaultPrevented">): boolean {
  return !event.defaultPrevented && event.key === "\\" && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey;
}

/**
 * The step of ⌘⇧] / ⌘⇧[ (Ctrl+Shift outside macOS) through the bots: 1, -1, or null for any other key. Outside
 * macOS, Shift turns the key into "}" / "{", so those count too. The physical key (`code`) is not used: on many
 * layouts BracketRight types another character.
 */
export function botCycleStep(event: Pick<KeyboardEvent, "key">): 1 | -1 | null {
  if (event.key === "]" || event.key === "}") return 1;
  if (event.key === "[" || event.key === "{") return -1;
  return null;
}

export function shouldOpenKeyboardShortcuts(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.altKey) return false;
  const helpKey = event.key === "?" && !event.metaKey && !event.ctrlKey;
  const helpChord = event.key === "/" && (event.metaKey || event.ctrlKey) && !event.shiftKey;
  if (!helpKey && !helpChord) return false;
  const target = event.target;
  return !(target instanceof HTMLElement && (
    target.isContentEditable || target.closest("input, textarea, select, dialog, [role=dialog]")
  ));
}

export function isMacPlatform(): boolean {
  if (typeof window !== "undefined" && window.ogb?.platform) {
    return window.ogb.platform === "darwin";
  }
  if (typeof navigator !== "undefined" && navigator.userAgent) {
    return navigator.userAgent.includes("Mac");
  }
  return true;
}

export function shortcutKeysForPlatform(
  item: ShortcutItem,
  isMac: boolean = isMacPlatform(),
): string[] {
  return isMac ? item.macKeys : item.winKeys;
}

export function filterShortcutGroups(
  groups: readonly ShortcutGroup[],
  query: string,
  isMac: boolean = isMacPlatform(),
): ShortcutGroup[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [...groups];

  return groups
    .map((group) => {
      const filteredItems = group.items.filter((item) => {
        const keys = shortcutKeysForPlatform(item, isMac).join(" ").toLowerCase();
        return (
          shortcutDescription(item).toLowerCase().includes(normalized) ||
          shortcutCategory(group).toLowerCase().includes(normalized) ||
          keys.includes(normalized)
        );
      });
      return { ...group, items: filteredItems };
    })
    .filter((group) => group.items.length > 0);
}
