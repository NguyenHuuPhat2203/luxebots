import { type MouseEvent as ReactMouseEvent, type ReactNode, useCallback, useRef } from "react";
import type { PaneContext } from "../pane_dom.ts";
import { type Group, groups, type PaneId, PANES, type Side } from "../pane_layout.ts";
import { useDismiss, useMenuKeys } from "../shared.tsx";
import Icon from "./Icon.tsx";

const SIDE_NAMES: Record<Side, string> = {
  left: "left",
  right: "right",
  top: "up",
  bottom: "down",
};
const SIDES: readonly Side[] = ["left", "right", "top", "bottom"];
const TAB_MENU_WIDTH_PX: number = 208;
const TAB_MENU_GAP_PX: number = 4;

export type TabMenuAt = { id: PaneId; x: number; y: number };

export const tabMenuAt = (pane: PaneId, anchor: HTMLElement): TabMenuAt => {
  const box = anchor.getBoundingClientRect();
  const x = Math.min(box.left, window.innerWidth - TAB_MENU_WIDTH_PX);
  return { id: pane, x, y: box.bottom + TAB_MENU_GAP_PX };
};

type PaneTabMenuProps = {
  group: Group;
  context: PaneContext;
  menu: TabMenuAt | null;
  setMenu: (menu: TabMenuAt | null) => void;
};

type MenuItem = { label: string; run: () => void };
type MenuItemsOptions = {
  pane: PaneId;
  group: Group;
  context: PaneContext;
  act: (action: () => void) => () => void;
};

function menuItems({ pane, group, context, act }: MenuItemsOptions): MenuItem[] {
  const { api } = context;
  const items: MenuItem[] = [];
  if (!api.narrow) {
    for (const side of SIDES)
      items.push({
        label: `Move ${SIDE_NAMES[side]}`,
        run: act((): void => api.moveToEdge(pane, side)),
      });
    for (const other of groups(api.view.root).filter((candidate) => candidate !== group)) {
      const titles = other.ids.map((joined) => PANES[joined].title).join(" / ");
      items.push({
        label: `Join ${titles}`,
        run: act((): void => api.moveTab(pane, other.active, "center")),
      });
    }
  }
  if (pane !== "chat") items.push({ label: "Close", run: act((): void => api.closeTab(pane)) });
  return items;
}

export default function PaneTabMenu({
  group,
  context,
  menu,
  setMenu,
}: PaneTabMenuProps): ReactNode {
  const pane = menu?.id ?? group.active;
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const shut = useCallback((): void => {
    setMenu(null);
    button.current?.focus();
  }, [setMenu]);
  useDismiss(menu !== null, box, shut);
  const keys = useMenuKeys(menu !== null, shut);
  if (context.api.narrow && pane === "chat") return null;
  const act =
    (action: () => void): (() => void) =>
    (): void => {
      setMenu(null);
      action();
    };
  const label = `${PANES[group.active].title} pane menu`;
  return (
    <div className="pane-tab-tools" ref={box}>
      <button
        type="button"
        ref={button}
        className="pane-tab-menu"
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        onClick={(event: ReactMouseEvent<HTMLButtonElement>): void =>
          menu ? shut() : setMenu(tabMenuAt(group.active, event.currentTarget))
        }
      >
        <Icon name="ellipsis" />
      </button>
      {menu && (
        <div
          className="pane-menu"
          role="menu"
          aria-label={`${PANES[pane].title} pane`}
          style={{ left: menu.x, top: menu.y }}
          {...keys}
        >
          {menuItems({ pane, group, context, act }).map((item) => (
            <button type="button" role="menuitem" key={item.label} onClick={item.run}>
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
