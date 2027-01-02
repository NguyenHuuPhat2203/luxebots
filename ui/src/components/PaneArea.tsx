import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { ALWAYS_MOUNTED_PANE, type PaneContext, tabElementId } from "../pane_dom.ts";
import type { PaneId } from "../pane_layout.ts";
import type { PanesApi } from "../usePanes.ts";
import MountedPaneLayer from "./MountedPaneLayer.tsx";
import PaneTree from "./PaneTree.tsx";
import "../styles/panes.css";

type PaneAreaProps = {
  api: PanesApi;
  body: Record<PaneId, () => ReactNode>;
  waits: PaneId | null;
  children?: ReactNode;
};

export default function PaneArea({ api, body, waits, children }: PaneAreaProps): ReactNode {
  const [draggedPane, setDraggedPane] = useState<PaneId | null>(null);
  const slot = useRef<HTMLDivElement | null>(null);
  const { takeFocus } = api;
  useLayoutEffect(() => {
    const request = takeFocus();
    if (request === null) return;
    const active = document.activeElement;
    const hasFocusElsewhere = active && active !== document.body && !active.closest("[inert]");
    if (request.lost && hasFocusElsewhere) return;
    (document.getElementById(tabElementId(request.id)) ?? slot.current)?.focus();
  });
  const context: PaneContext = { api, body, waits, draggedPane, setDraggedPane, slot };
  return (
    <div className="panes">
      <PaneTree tree={api.view.root} path={[]} context={context} />
      <MountedPaneLayer slot={slot} layout={api.view}>
        {body[ALWAYS_MOUNTED_PANE]()}
      </MountedPaneLayer>
      {children}
    </div>
  );
}
