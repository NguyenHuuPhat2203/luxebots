import { type DragEvent as ReactDragEvent, type ReactNode, useEffect, useState } from "react";
import {
  ALWAYS_MOUNTED_PANE,
  focusIntoMountedPane,
  MOUNTED_PANE_ELEMENT_ID,
  type PaneContext,
  panelElementId,
  tabElementId,
} from "../pane_dom.ts";
import { type Group, type PaneId, PANES, type Zone, zoneAt } from "../pane_layout.ts";
import { useTablist } from "../shared.tsx";
import PaneTab from "./PaneTab.tsx";
import PaneTabMenu, { type TabMenuAt } from "./PaneTabMenu.tsx";

type PaneGroupProps = { group: Group; context: PaneContext };
type DropHandlers = {
  onDragOver?: (event: ReactDragEvent<HTMLElement>) => void;
  onDragLeave?: (event: ReactDragEvent) => void;
  onDrop?: (event: ReactDragEvent<HTMLElement>) => void;
};

function dropTargetOf(group: Group, draggedPane: PaneId | null): PaneId | null {
  if (draggedPane === null) return null;
  if (group.ids.length === 1 && group.ids[0] === draggedPane) return null;
  return group.ids.find((pane) => pane !== draggedPane) ?? null;
}

const zoneUnder = (event: ReactDragEvent<HTMLElement>): Zone => {
  const box = event.currentTarget.getBoundingClientRect();
  return zoneAt((event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height);
};

type DropZone = {
  zone: Zone | null;
  isTarget: boolean;
  handlers: (zoneOf: (event: ReactDragEvent<HTMLElement>) => Zone) => DropHandlers;
};

function useDropZone(group: Group, context: PaneContext): DropZone {
  const [zone, setZone] = useState<Zone | null>(null);
  const target = dropTargetOf(group, context.draggedPane);
  const dropAt = (landing: Zone): void => {
    const pane = context.draggedPane;
    setZone(null);
    context.setDraggedPane(null);
    if (pane === null || target === null) return;
    context.api.moveTab(pane, target, landing);
  };
  const handlers = (zoneOf: (event: ReactDragEvent<HTMLElement>) => Zone): DropHandlers => ({
    onDragOver: (event: ReactDragEvent<HTMLElement>): void => {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setZone(zoneOf(event));
    },
    onDragLeave: (event: ReactDragEvent): void => {
      const entered = event.relatedTarget as Node | null;
      if (!event.currentTarget.contains(entered)) setZone(null);
    },
    onDrop: (event: ReactDragEvent<HTMLElement>): void => {
      event.preventDefault();
      dropAt(zoneOf(event));
    },
  });
  return { zone, isTarget: target !== null, handlers };
}

function PaneBody({ group, context }: PaneGroupProps): ReactNode {
  return (
    <div
      className="pane-body"
      key={group.active}
      role="tabpanel"
      id={panelElementId(group.active)}
      aria-labelledby={tabElementId(group.active)}
    >
      {group.active === ALWAYS_MOUNTED_PANE ? (
        <div
          className="pane-slot"
          ref={context.slot}
          tabIndex={0}
          onFocus={focusIntoMountedPane}
          aria-owns={MOUNTED_PANE_ELEMENT_ID}
        />
      ) : (
        context.body[group.active]()
      )}
    </div>
  );
}

export default function PaneGroup({ group, context }: PaneGroupProps): ReactNode {
  const tabs = useTablist(group.ids, group.active, context.api.show, tabElementId);
  const strip = tabs.ref;
  useEffect(() => {
    const tab = strip.current?.querySelector(`[id="${tabElementId(group.active)}"]`);
    tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [strip, group.active]);
  const [menu, setMenu] = useState<TabMenuAt | null>(null);
  const drop = useDropZone(group, context);
  const strips = drop.isTarget ? drop.handlers((): Zone => "center") : null;
  const layer = drop.handlers(zoneUnder);
  const isChatAlone = group.ids.length === 1 && group.ids[0] === ALWAYS_MOUNTED_PANE;
  return (
    <section className="pane-group" aria-label={`${PANES[group.active].title} group`}>
      <div
        className="pane-tabs"
        hidden={isChatAlone}
        onDragOver={strips?.onDragOver}
        onDragLeave={strips?.onDragLeave}
        onDrop={strips?.onDrop}
      >
        <div className="pane-tab-list" role="tablist" aria-label="Panes" {...tabs}>
          {group.ids.map((pane) => (
            <PaneTab key={pane} pane={pane} group={group} context={context} onMenu={setMenu} />
          ))}
        </div>
        <PaneTabMenu group={group} context={context} menu={menu} setMenu={setMenu} />
      </div>
      <PaneBody group={group} context={context} />
      {drop.isTarget && (
        <div
          className="pane-drop"
          onDragOver={layer.onDragOver}
          onDragLeave={layer.onDragLeave}
          onDrop={layer.onDrop}
        >
          {drop.zone !== null && <div className="pane-zone" data-zone={drop.zone} />}
        </div>
      )}
    </section>
  );
}
