import type {
  DragEvent as ReactDragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
} from "react";
import { type PaneContext, panelElementId, tabElementId } from "../pane_dom.ts";
import { type Group, type PaneId, PANES } from "../pane_layout.ts";
import { preloadPane } from "./deferred_views.ts";
import Icon, { type IconName } from "./Icon.tsx";
import { type TabMenuAt, tabMenuAt } from "./PaneTabMenu.tsx";

const TAB_ICONS: Record<Exclude<PaneId, "chat">, IconName> = {
  work: "users-round",
  files: "files",
  canvas: "chart-line",
  git: "git-branch",
  changes: "file-pen",
};
const PANE_DRAG_MIME: string = "application/x-luxebots-pane";

type PaneTabProps = {
  pane: PaneId;
  group: Group;
  context: PaneContext;
  onMenu: (menu: TabMenuAt) => void;
};

const afterDragStarted = (action: () => void): void => {
  setTimeout(action, 0);
};

export default function PaneTab({ pane, group, context, onMenu }: PaneTabProps): ReactNode {
  const { api } = context;
  const isActive = pane === group.active;
  const choose = (): void => api.show(pane);
  const { title } = PANES[pane];
  const isWaiting = context.waits === pane;
  return (
    <div className="pane-tab" role="presentation" data-active={isActive || undefined}>
      <div
        role="tab"
        id={tabElementId(pane)}
        title={pane === "chat" ? undefined : title}
        aria-label={isWaiting ? `${title}, waits for you` : title}
        aria-selected={isActive}
        aria-controls={isActive ? panelElementId(pane) : undefined}
        tabIndex={isActive ? 0 : -1}
        draggable={!api.narrow}
        onClick={choose}
        onPointerEnter={(): void => preloadPane(pane)}
        onFocus={(): void => preloadPane(pane)}
        onKeyDown={(event: ReactKeyboardEvent): void => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            choose();
          }
        }}
        onContextMenu={(event: ReactMouseEvent<HTMLDivElement>): void => {
          event.preventDefault();
          onMenu(tabMenuAt(pane, event.currentTarget));
        }}
        onDragStart={(event: ReactDragEvent): void => {
          event.dataTransfer.setData(PANE_DRAG_MIME, pane);
          event.dataTransfer.effectAllowed = "move";
          afterDragStarted((): void => context.setDraggedPane(pane));
        }}
        onDragEnd={(): void => context.setDraggedPane(null)}
      >
        {pane === "chat" ? title : <Icon name={TAB_ICONS[pane]} />}
        {isWaiting && <span className="tab-dot waits" />}
      </div>
    </div>
  );
}
