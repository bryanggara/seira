import { useEffect } from "react";
import { isSidebarToggle } from "@/lib/keyboard-shortcuts";
import { usePageRequest } from "@/lib/page-requests";
import { setSidebarDensity, type SidebarDensity } from "@/lib/sidebar-preferences";

export function useSidebarToggle(density: SidebarDensity, enabled: boolean): () => void {
  const toggle = () => setSidebarDensity(density === "icons" ? "comfortable" : "icons");
  usePageRequest("toggle-sidebar", toggle, enabled);
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => { if (isSidebarToggle(event)) { event.preventDefault(); toggle(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled, density]);
  return toggle;
}
