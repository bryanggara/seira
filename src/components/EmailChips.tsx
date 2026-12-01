import { useRef, type ClipboardEvent, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import { t } from "@/lib/i18n";
import { splitAddresses, type InviteChip } from "@/lib/invite-emails";

const SEPARATOR = /[\s,;]/;

function chipClass(state: InviteChip["state"]): string {
  const base = "inline-flex max-w-full min-w-0 items-center gap-1 rounded-full border py-0.5 ps-2.5 pe-1 text-[13px]";
  if (state === "invalid") return `${base} border-danger/60 bg-danger/5 text-danger`;
  if (state === "listed") return `${base} border-hairline/40 bg-control text-ink-secondary`;
  return `${base} border-hairline/40 bg-control text-ink`;
}

export function EmailChips({ chips, draft, onDraft, onChange, disabled, labelId, describedBy, listedText }: {
  chips: InviteChip[];
  draft: string;
  onDraft: (text: string) => void;
  onChange: (raw: string[]) => void;
  disabled?: boolean;
  labelId: string;
  describedBy?: string;
  /** The mark of a listed address, when "Already invited" is not the right one. */
  listedText?: (value: string) => string;
}) {
  const input = useRef<HTMLInputElement | null>(null);
  const values = chips.map((chip) => chip.value);

  const commit = (text: string, rest = "") => {
    const added = splitAddresses(text);
    if (added.length) onChange([...values, ...added]);
    onDraft(rest);
  };

  const onText = (text: string) => {
    if (!SEPARATOR.test(text)) {
      onDraft(text);
      return;
    }
    const tokens = text.split(/[\s,;]+/);
    const rest = SEPARATOR.test(text[text.length - 1]!) ? "" : tokens.pop() ?? "";
    commit(tokens.join(" "), rest);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && draft.trim()) {
      event.preventDefault();
      commit(draft);
    } else if (event.key === "Backspace" && !draft && values.length) {
      onChange(values.slice(0, -1));
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData("text");
    if (!pasted) return;
    event.preventDefault();
    commit(`${draft} ${pasted}`);
  };

  return (
    <div
      onClick={() => input.current?.focus()}
      className="flex min-h-[38px] w-full cursor-text flex-wrap items-center gap-1.5 rounded-lg border border-hairline/40 bg-inset px-2 py-1.5"
    >
      {chips.length > 0 && (
        <ul className="contents">
          {chips.map((chip) => (
            <li key={chip.value} data-invite-chip={chip.state} className={chipClass(chip.state)} title={chip.state === "invalid" ? t("invite.emails.invalid") : undefined}>
              <span dir="auto" className="min-w-0 truncate">{chip.value}</span>
              {chip.state === "invalid" && <span className="sr-only">{t("invite.emails.invalid")}</span>}
              {chip.state === "listed" && <span className="shrink-0 text-[12px]">{listedText ? listedText(chip.value) : t("invite.emails.listed")}</span>}
              <button
                type="button"
                disabled={disabled}
                aria-label={t("invite.emails.remove", { email: chip.value })}
                onClick={(event) => { event.stopPropagation(); onChange(values.filter((value) => value !== chip.value)); input.current?.focus(); }}
                className="flex size-5 shrink-0 items-center justify-center rounded-full text-ink-secondary hover:bg-ink/[0.08] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50"
              >
                <X size={12} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <input
        ref={input}
        autoFocus
        dir="auto"
        value={draft}
        disabled={disabled}
        aria-labelledby={labelId}
        aria-describedby={describedBy}
        placeholder={chips.length ? undefined : t("invite.emails.placeholder")}
        onChange={(event) => onText(event.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onBlur={() => { if (draft.trim()) commit(draft); }}
        className="min-w-[8rem] flex-1 bg-transparent px-1 py-0.5 text-[13px] text-ink placeholder:text-ink-secondary focus:outline-none disabled:opacity-50"
      />
    </div>
  );
}
