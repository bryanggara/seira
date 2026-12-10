import { Download, FileImage, FileCode, Copy } from "lucide-react";
import { useSyncExternalStore } from "react";

import type { WhiteboardBrand, WhiteboardElement } from "../../../shared/whiteboard";
import { t } from "@/lib/i18n";
import { SKIN_MODE, readSkin, subscribeSkin } from "@/lib/skins";
import { SidebarPopoverMenu, type SidebarMenuItem } from "../SidebarPopoverMenu";
import { copyElements, copyImage, localSvg, savePng, saveSvg } from "./whiteboard-export";

/** Save the open page as PNG or SVG, or copy the selection (the page when nothing is selected) as an image. */
export function WhiteboardExportMenu({ boardId, page, title, elements, selected, brand, onFailed }: {
  boardId: string;
  page: string;
  title: string;
  elements: ReadonlyMap<string, WhiteboardElement>;
  selected: readonly string[];
  brand?: WhiteboardBrand;
  onFailed: () => void;
}) {
  const theme = useSyncExternalStore(subscribeSkin, () => SKIN_MODE[readSkin()], () => "dark" as const);
  const run = (job: () => Promise<void>) => () => { job().catch(onFailed); };
  const items: SidebarMenuItem[] = [
    { key: "png", label: t("whiteboard.export.png"), icon: <FileImage size={16} />, onSelect: run(() => savePng(boardId, page, theme, title)) },
    { key: "svg", label: t("whiteboard.export.svg"), icon: <FileCode size={16} />, onSelect: run(() => saveSvg(boardId, page, theme, title)) },
    {
      key: "copy",
      label: t("whiteboard.export.copy"),
      subtitle: selected.length > 0 ? t("whiteboard.export.copySelection") : t("whiteboard.export.copyPage"),
      icon: <Copy size={16} />,
      onSelect: run(() => copyImage(localSvg(copyElements(elements, selected), theme, brand))),
    },
  ];
  return (
    <SidebarPopoverMenu
      items={items}
      ariaLabel={t("whiteboard.export")}
      placement="below"
      align="end"
      triggerClassName="flex shrink-0"
      triggerTitle={t("whiteboard.export")}
      renderTrigger={() => (
        <span className="ui-button ui-button-sm"><Download size={16} aria-hidden />{t("whiteboard.export")}</span>
      )}
    />
  );
}
