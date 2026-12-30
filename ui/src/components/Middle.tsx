import {
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { CHAT, names, type Tab } from "../middle_tabs.ts";
import { useDismiss, useMenuKeys, useTablist } from "../shared.tsx";
import { unsaved } from "../unsaved_text.ts";
import type { Tabs } from "../useTabs.ts";
import Icon, { type IconName } from "./Icon.tsx";
import "../styles/middle.css";

const TAB_ICONS: Record<Exclude<Tab["kind"], "view">, IconName> = {
  file: "file",
  web: "globe",
  figure: "chart-line",
};

function iconOf(tab: Tab): IconName {
  if (tab.kind !== "view") return TAB_ICONS[tab.kind];
  return tab.id === "graph" ? "git-graph" : "building-2";
}

const tabDomId = (id: string): string => `mtab-${id}`;

function titleOf(tab: Tab | null): string | undefined {
  if (tab?.kind === "file") return tab.file;
  return tab?.kind === "web" ? tab.url : undefined;
}

type MiddleTabProps = {
  id: string;
  active: string;
  tab: Tab | null;
  name: string;
  onShow: (id: string) => void;
  onKeep: (id: string) => void;
  onClose: (tab: Tab, name: string) => void;
  children: ReactNode;
};

function MiddleTab(props: MiddleTabProps): ReactNode {
  const { id, active, tab, name, onShow, onKeep, onClose, children } = props;
  const closeThis = (): void => {
    if (tab) onClose(tab, name);
  };
  return (
    <div className="ptab" role="presentation" data-active={id === active || undefined}>
      <div
        role="tab"
        id={tabDomId(id)}
        aria-selected={id === active}
        aria-controls={`mpanel-${id}`}
        tabIndex={id === active ? 0 : -1}
        title={titleOf(tab)}
        data-loose={(tab?.kind === "file" && tab.loose) || undefined}
        onClick={(): void => onShow(id)}
        onDoubleClick={(): void => onKeep(id)}
        onAuxClick={(event: ReactMouseEvent): void => {
          if (event.button === 1) closeThis();
        }}
        onKeyDown={(event: ReactKeyboardEvent): void => {
          if (event.key === "Delete") closeThis();
        }}
      >
        {children}
      </div>
      {tab && (
        <button
          type="button"
          id={`mclose-${tab.id}`}
          className="mclose"
          tabIndex={-1}
          title={`Close ${name}`}
          aria-label={`Close ${name}`}
          onClick={closeThis}
        >
          <Icon name="x" />
        </button>
      )}
    </div>
  );
}

function useShownTabInView(
  strip: RefObject<HTMLDivElement | null>,
  active: string,
  tabs: readonly Tab[],
): void {
  useEffect((): void => {
    const position = tabs.findIndex((tab: Tab): boolean => tab.id === active) + 1;
    strip.current?.children[position]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [strip, active, tabs]);
}

type MiddleProps = {
  tabs: Tabs;
  dot: "waits" | "works" | null;
  onFind: (() => void) | null;
  onPage: () => void;
  chat: ReactNode;
  view: (tab: Tab) => ReactNode;
};

export default function Middle({
  tabs: middle,
  dot,
  onFind,
  onPage,
  chat,
  view,
}: MiddleProps): ReactNode {
  const { tabs, active, show } = middle;
  const ids = [CHAT, ...tabs.map((tab: Tab): string => tab.id)];
  const list = useTablist(ids, active, show, tabDomId);
  useShownTabInView(list.ref, active, tabs);
  return (
    <div className="middle">
      <div className="mstrip">
        <div className="ptablist" role="tablist" aria-label="Chat, files and pages" {...list}>
          <TabStrip middle={middle} dot={dot} />
        </div>
        <AddTabMenu onFind={onFind} onPage={onPage} />
      </div>
      <div className="mbody">
        <Panel id={CHAT} isShown={active === CHAT}>
          {chat}
        </Panel>
        {tabs.map(
          (tab: Tab): ReactNode =>
            (tab.kind === "web" || tab.id === active) && (
              <Panel key={tab.id} id={tab.id} isShown={tab.id === active}>
                {view(tab)}
              </Panel>
            ),
        )}
      </div>
    </div>
  );
}

function TabStrip({ middle, dot }: { middle: Tabs; dot: MiddleProps["dot"] }): ReactNode {
  const { tabs, active, show, close, keep, buffer } = middle;
  const unsavedIds = useSyncExternalStore(unsaved.subscribe, unsaved.ids);
  const tabNames = names(tabs);
  const hasUnsaved = (tab: Tab): boolean => tab.kind === "file" && unsavedIds.has(buffer(tab.file));
  const closeTab = (tab: Tab, name: string): void => {
    const warning = `Close ${name} and lose what you typed? It is not saved.`;
    if (hasUnsaved(tab) && !window.confirm(warning)) return;
    close(tab.id);
  };
  const shared = { active, onShow: show, onKeep: keep, onClose: closeTab };
  return (
    <>
      <MiddleTab {...shared} id={CHAT} tab={null} name="Chat">
        Chat
        {active !== CHAT && dot && (
          <span
            className={`mdot ${dot}`}
            role="img"
            aria-label={dot === "waits" ? "waits for you" : "an agent works"}
          />
        )}
      </MiddleTab>
      {tabs.map((tab: Tab, index: number): ReactNode => {
        const { name, folder } = tabNames[index];
        return (
          <MiddleTab {...shared} key={tab.id} id={tab.id} tab={tab} name={name}>
            <Icon name={iconOf(tab)} />
            <span className="mname">{name}</span>
            {folder && <small>{folder}</small>}
            {hasUnsaved(tab) && <span className="mdot typed" role="img" aria-label="not saved" />}
          </MiddleTab>
        );
      })}
    </>
  );
}

function Panel({
  id,
  isShown,
  children,
}: {
  id: string;
  isShown: boolean;
  children: ReactNode;
}): ReactNode {
  return (
    <div
      className="mpanel"
      role="tabpanel"
      id={`mpanel-${id}`}
      aria-labelledby={tabDomId(id)}
      inert={!isShown}
      data-away={!isShown || undefined}
    >
      {children}
    </div>
  );
}

type AddTabMenuProps = { onFind: (() => void) | null; onPage: () => void };

function AddTabMenu({ onFind, onPage }: AddTabMenuProps): ReactNode {
  const [isOpen, setIsOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const closeMenu = (): void => {
    setIsOpen(false);
    button.current?.focus();
  };
  useDismiss(isOpen, box, closeMenu);
  const keys = useMenuKeys(isOpen, closeMenu);
  const pick = (action: () => void) => (): void => {
    setIsOpen(false);
    action();
  };
  const name = onFind ? "Open a file or a web page" : "Open a web page";
  return (
    <div className="pop madd" ref={box}>
      <button
        type="button"
        ref={button}
        className="ib"
        title={name}
        aria-label={name}
        aria-haspopup={onFind ? "menu" : undefined}
        aria-expanded={onFind ? isOpen : undefined}
        onClick={(): void => (onFind ? setIsOpen(!isOpen) : onPage())}
      >
        <Icon name="plus" />
      </button>
      {isOpen && onFind && (
        <div className="pop-panel menu" role="menu" aria-label={name} {...keys}>
          <button type="button" role="menuitem" onClick={pick(onFind)}>
            <span>File</span>
            <small>Ctrl+P</small>
          </button>
          <button type="button" role="menuitem" onClick={pick(onPage)}>
            <span>Web page</span>
          </button>
        </div>
      )}
    </div>
  );
}
