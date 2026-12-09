import { Eraser, Frame, Hand, Image, MousePointer2, Pencil, Square, StickyNote, Type, ArrowUpRight, type LucideIcon } from "lucide-react";
import { useId } from "react";

import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import type { ToolId } from "./whiteboard-model";

interface ToolDef {
  id: ToolId;
  key: string;
  icon: LucideIcon;
  label: LocaleKey;
  /** A tool that changes the whiteboard. A person who can only look sees it disabled. */
  edits: boolean;
}

export const TOOLS: readonly ToolDef[] = [
  { id: "select", key: "v", icon: MousePointer2, label: "whiteboard.tool.select", edits: false },
  { id: "hand", key: "h", icon: Hand, label: "whiteboard.tool.hand", edits: false },
  { id: "sticky", key: "s", icon: StickyNote, label: "whiteboard.tool.sticky", edits: true },
  { id: "shape", key: "r", icon: Square, label: "whiteboard.tool.shape", edits: true },
  { id: "arrow", key: "a", icon: ArrowUpRight, label: "whiteboard.tool.arrow", edits: true },
  { id: "text", key: "t", icon: Type, label: "whiteboard.tool.text", edits: true },
  { id: "pen", key: "p", icon: Pencil, label: "whiteboard.tool.pen", edits: true },
  { id: "frame", key: "f", icon: Frame, label: "whiteboard.tool.frame", edits: true },
  { id: "image", key: "i", icon: Image, label: "whiteboard.tool.image", edits: true },
  { id: "eraser", key: "e", icon: Eraser, label: "whiteboard.tool.eraser", edits: true },
] as const;

export function toolForKey(key: string): ToolId | undefined {
  return TOOLS.find((tool) => tool.key === key.toLowerCase())?.id;
}

export function toolUsable(id: ToolId, readOnly: boolean): boolean {
  const tool = TOOLS.find((one) => one.id === id)!;
  return !(tool.edits && readOnly);
}

export function WhiteboardToolbar({ tool, readOnly, onTool }: { tool: ToolId; readOnly: boolean; onTool: (tool: ToolId) => void }) {
  const uid = useId();
  return (
    <div role="toolbar" aria-label={t("whiteboard.tools")} data-wb-ui
      className="absolute left-1/2 top-3 z-[1] flex -translate-x-1/2 items-center gap-0.5 rounded-xl border border-hairline/60 bg-panel p-1">
      <span id={`${uid}-view`} className="sr-only">{t("whiteboard.tool.viewOnly")}</span>
      {TOOLS.map((def) => {
        const usable = toolUsable(def.id, readOnly);
        const name = t(def.label);
        const Icon = def.icon;
        return (
          <button key={def.id} type="button" data-wb-tool={def.id} aria-label={name} aria-pressed={tool === def.id} aria-keyshortcuts={def.key.toUpperCase()}
            {...(usable ? {} : { "aria-disabled": true, "aria-describedby": `${uid}-view` })}
            title={usable ? `${name} (${def.key.toUpperCase()})` : t("whiteboard.tool.viewOnly")}
            onClick={() => { if (usable) onTool(def.id); }}
            className="flex size-8 items-center justify-center rounded-md text-ink-secondary hover:bg-ink/[0.06] focus-visible:outline-2 focus-visible:outline-accent aria-disabled:opacity-50 aria-disabled:hover:bg-transparent aria-pressed:bg-raised aria-pressed:text-ink motion-reduce:transition-none">
            <Icon size={16} aria-hidden />
          </button>
        );
      })}
    </div>
  );
}
