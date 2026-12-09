import { createPortal } from "react-dom";

import { closeWhiteboard, useOpenWhiteboard } from "@/lib/whiteboard-open";
import { WhiteboardPaneScreen } from "../lazy-screens";

/** Shows the whiteboard open in this chat inside the page pane. Without one it renders nothing and listens to nothing. */
export function WhiteboardPaneHost({ threadId, pane, canWrite }: { threadId: string | undefined; pane: HTMLElement | null; canWrite: boolean }) {
  const open = useOpenWhiteboard(threadId);
  if (!open || !pane || !threadId) return null;
  return createPortal(
    <WhiteboardPaneScreen key={open.boardId} threadId={threadId} boardId={open.boardId} {...(open.page === undefined ? {} : { page: open.page })}
      canWrite={canWrite} onClose={() => closeWhiteboard(threadId, open.boardId)} />,
    pane,
  );
}
