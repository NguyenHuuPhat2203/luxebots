import { type ReactNode, useRef, useState } from "react";
import { PANES } from "../pane_layout.ts";
import { setTheme, useDismiss, useMenuKeys } from "../shared.tsx";
import type { PanesApi } from "../usePanes.ts";
import Icon, { type IconName } from "./Icon.tsx";

type ShownToggle = { isOn: boolean; toggle: () => void };

type HistoryButtonProps = { title: string; icon: IconName; onGo: (() => void) | null };

function HistoryButton({ title, icon, onGo }: HistoryButtonProps): ReactNode {
  return (
    <button
      type="button"
      className="icon-button"
      title={title}
      aria-label={title}
      disabled={onGo === null}
      onClick={onGo ?? undefined}
    >
      <Icon name={icon} />
    </button>
  );
}

type TopBarProps = {
  panes: PanesApi;
  side: boolean;
  onSide: () => void;
  back: (() => void) | null;
  forward: (() => void) | null;
  search: ReactNode;
  office: ShownToggle | null;
  tools: ShownToggle | null;
  children: ReactNode;
};

export default function TopBar({
  panes,
  side: isTaskListShown,
  onSide: onToggleTaskList,
  back,
  forward,
  search,
  office,
  tools,
  children,
}: TopBarProps): ReactNode {
  return (
    <header className="topbar">
      <div className="bar-left">
        <button
          type="button"
          className="icon-button"
          title={isTaskListShown ? "Hide the task list (Ctrl+B)" : "Show the task list (Ctrl+B)"}
          aria-label="Task list"
          aria-pressed={isTaskListShown}
          onClick={onToggleTaskList}
        >
          <Icon name="panel-left" />
        </button>
        <HistoryButton title="Back" icon="chevron-left" onGo={back} />
        <HistoryButton title="Forward" icon="chevron-right" onGo={forward} />
      </div>
      {search}
      <div className="bar-right">
        {office && (
          <button
            type="button"
            className="icon-button named office-button"
            title="Office: the agents at their desks"
            aria-label="Office"
            aria-pressed={office.isOn}
            onClick={office.toggle}
          >
            <Icon name="building-2" />
            <span>Office</span>
          </button>
        )}
        {children}
        <ViewMenu panes={panes} />
        <button
          type="button"
          className="icon-button"
          title={tools?.isOn ? "Hide the tools (Ctrl+\\)" : "Show the tools (Ctrl+\\)"}
          aria-label="Tools at the right"
          aria-pressed={tools?.isOn ?? false}
          disabled={tools === null}
          onClick={tools?.toggle}
        >
          <Icon name="panel-right" />
        </button>
      </div>
    </header>
  );
}

function ViewMenu({ panes }: { panes: PanesApi }): ReactNode {
  const [isOpen, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const shut = (): void => {
    setOpen(false);
    button.current?.focus();
  };
  useDismiss(isOpen, box, shut);
  const menuKeys = useMenuKeys(isOpen, shut);
  return (
    <div className="popover view-menu" ref={box}>
      <button
        type="button"
        className="icon-button named"
        ref={button}
        title="View"
        aria-label="View"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={(): void => setOpen(!isOpen)}
      >
        <Icon name="sliders-horizontal" />
        <span>View</span>
      </button>
      {isOpen && (
        <div className="popover-panel menu" role="menu" aria-label="View" {...menuKeys}>
          <ViewMenuItems panes={panes} onDone={shut} />
        </div>
      )}
    </div>
  );
}

type ViewMenuItemsProps = { panes: PanesApi; onDone: () => void };

function ViewMenuItems({ panes, onDone }: ViewMenuItemsProps): ReactNode {
  const isLight = document.documentElement.dataset.theme === "light";
  return (
    <>
      {panes.offered
        .filter((id) => id !== "chat")
        .map((id): ReactNode => {
          const isPaneOpen = panes.isOpen(id);
          return (
            <button
              type="button"
              role="menuitemcheckbox"
              key={id}
              aria-checked={isPaneOpen}
              onClick={(): void => panes.setOpen(id, !isPaneOpen)}
            >
              <span>{PANES[id].title}</span>
              {isPaneOpen && <Icon name="check" />}
            </button>
          );
        })}
      <hr />
      <button
        type="button"
        role="menuitem"
        onClick={(): void => {
          setTheme(isLight ? "dark" : "light");
          onDone();
        }}
      >
        <span>{isLight ? "Dark theme" : "Light theme"}</span>
        <Icon name={isLight ? "moon" : "sun"} />
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={(): void => {
          panes.reset();
          onDone();
        }}
      >
        <span>Reset layout</span>
        <Icon name="rotate-ccw" />
      </button>
    </>
  );
}
