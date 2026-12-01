import { api } from "@/state/store";
import type { AccessGrant, DepartmentAccessView } from "../../shared/department-access";

export type { AccessGrant, DepartmentAccessView };

export interface DepartmentChoices {
  access: DepartmentAccessView;
  /** The departments' names, General left out. */
  departments: string[];
  /** The departments (General as "") that hold their bots to chosen folders. */
  limited: Set<string>;
}

/** Null where the server keeps no such choice (people are managed elsewhere), or the owner cannot read it. */
export async function loadDepartmentChoices(): Promise<DepartmentChoices | null> {
  try {
    const [access, sections, folders] = await Promise.all([
      api<DepartmentAccessView>("/api/department-access"),
      api<{ sections?: unknown }>("/api/sidebar-sections"),
      api<{ departments?: Record<string, { limited?: boolean }> }>("/api/department-folders").catch((): { departments?: Record<string, { limited?: boolean }> } => ({ departments: {} })),
    ]);
    if (!access?.available) return null;
    const departments = Array.isArray(sections?.sections) ? sections.sections.filter((name): name is string => typeof name === "string") : [];
    const limited = new Set(Object.entries(folders?.departments ?? {}).filter(([, entry]) => entry?.limited === true).map(([name]) => name));
    return { access, departments, limited };
  } catch {
    return null;
  }
}

/** `admitBots` confirms that the entry joins the people of each chosen bot that is not shared with them yet. */
export async function saveDepartmentAccess(entry: string, access: AccessGrant | null, admitBots = false): Promise<void> {
  await api("/api/department-access", { method: "PUT", body: JSON.stringify({ entry, access, ...(admitBots ? { admitBots: true } : {}) }) });
}

/** Adds people to the sign-in lists and gives them `access` (null: the whole team) in one request: the server saves every
 * grant and both lists together or none, and adds to the lists as they are now, not as this window loaded them.
 * `admitBots` confirms that the entries join the people of each chosen bot that is not shared with them yet. */
export async function inviteEntries(entries: readonly string[], role: "admin" | "member", access: AccessGrant | null, admitBots = false): Promise<void> {
  await api("/api/people/invite", { method: "POST", body: JSON.stringify({ entries, role, access, ...(admitBots ? { admitBots: true } : {}) }) });
}

/** The chosen departments whose bots are not held to chosen folders: they can still read files outside them. */
export function openFolderDepartments(chosen: readonly string[], limited: ReadonlySet<string>): string[] {
  return chosen.filter((name) => !limited.has(name));
}

/** What a sign-in entry may reach: its own entry, else its `@domain`'s, as the server decides. */
export function grantFor(people: Readonly<Record<string, AccessGrant>>, entry: string): AccessGrant | undefined {
  return people[entry] ?? (entry.startsWith("@") ? undefined : people[entry.slice(entry.lastIndexOf("@"))]);
}
