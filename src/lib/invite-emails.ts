import { normalizeAccessEntry } from "@/components/SignInAccessCard";

export type InviteChipState = "new" | "invalid" | "listed";
export interface InviteChip { value: string; state: InviteChipState }

export function splitAddresses(text: string): string[] {
  return text.split(/[\s,;]+/).filter(Boolean);
}

export function inviteChips(raw: string[], known: { listed: string[] }): InviteChip[] {
  const listed = new Set(known.listed.map((entry) => entry.trim().toLowerCase()));
  const seen = new Set<string>();
  const chips: InviteChip[] = [];
  for (const item of raw) {
    const entry = normalizeAccessEntry(item);
    const value = entry ?? item.trim();
    const key = value.toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    chips.push({ value, state: !entry ? "invalid" : listed.has(entry) ? "listed" : "new" });
  }
  return chips;
}
