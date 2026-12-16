import { t } from "@/lib/i18n";
import { PALETTE_PREFIXES, type PalettePrefix } from "@/lib/palette-model";
import type { LocaleKey } from "@/locales";

const LABELS: Record<PalettePrefix, LocaleKey> = {
  ">": "palette.prefix.actions",
  "@": "palette.prefix.people",
  "#": "palette.prefix.threads",
  "/": "palette.prefix.skills",
  "?": "palette.prefix.places",
};

const KEY = "inline-grid h-5 min-w-5 place-items-center rounded-[5px] px-1 font-mono text-[11px] shadow-[inset_0_0_0_1px_var(--color-hairline)]";

const shownPrefixes = (skills: boolean) => PALETTE_PREFIXES.filter((prefix) => prefix !== "/" || skills);

/** The prefixes that narrow the palette, as footer hints on a wide window. `/` shows only with a bot open, because it lists
 * that bot's skills. */
export function PalettePrefixHints({ skills }: { skills: boolean }) {
  return (
    <span data-palette-prefixes="" className="ms-auto flex flex-wrap items-center gap-x-3 gap-y-1">
      {shownPrefixes(skills).map((prefix) => (
        <span key={prefix} className="flex items-center gap-1.5">
          <kbd className={KEY}>{prefix}</kbd>
          {t(LABELS[prefix])}
        </span>
      ))}
    </span>
  );
}

/** The same prefixes as tappable chips, in place of the footer on a phone. */
export function PalettePrefixChips({ skills, active, onPick }: { skills: boolean; active: PalettePrefix | null; onPick: (prefix: PalettePrefix) => void }) {
  return (
    <div
      role="group"
      aria-label={t("palette.prefix.label")}
      data-palette-chips=""
      className="flex shrink-0 flex-wrap gap-1.5 border-t border-hairline/40 px-3 py-2 md:hidden"
    >
      {shownPrefixes(skills).map((prefix) => (
        <button
          key={prefix}
          type="button"
          tabIndex={-1}
          aria-pressed={active === prefix}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(prefix)}
          className="flex min-h-9 items-center gap-1.5 rounded-full px-3 text-[13px] text-ink-secondary shadow-[inset_0_0_0_1px_var(--color-hairline)] aria-pressed:bg-ink/[0.06] aria-pressed:text-ink"
        >
          <span className="font-mono text-ink">{prefix}</span>
          {t(LABELS[prefix])}
        </button>
      ))}
    </div>
  );
}
