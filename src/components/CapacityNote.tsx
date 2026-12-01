import { t } from "@/lib/i18n";
import { capacityNote } from "@/lib/machine-capacity-note";
import type { MachineCapacityStatus } from "../../shared/machine-capacity-status";

/** One quiet line when the team passes what this computer runs at once. It blocks nothing. */
export function CapacityNote({ capacity, botsAfter, className }: { capacity: MachineCapacityStatus | undefined; botsAfter: number; className?: string }) {
  const facts = capacityNote(capacity, botsAfter);
  if (!facts) return null;
  return <p data-capacity-note="" dir="auto" className={className ?? "text-[13px] leading-[18px] text-ink-secondary"}>
    {t(facts.atOnce === 1 ? "capacity.note.one" : "capacity.note.many", { atOnce: facts.atOnce, count: facts.count })}
  </p>;
}
