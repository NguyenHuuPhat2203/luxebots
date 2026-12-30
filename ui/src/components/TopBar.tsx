import { type ReactNode, useRef, useState } from "react";
import Icon from "./Icon";
import type { PanesApi } from "../usePanes";
import { PANES } from "../pane_layout";
import { setTheme, useDismiss, useMenuKeys } from "../shared";

/** Something the bar shows and puts away. */
type Toggle = { on: boolean; toggle: () => void };

/** The bar over everything, which is also the desktop app's title bar (it drags the window; the system draws its buttons at
 *  one end): the task list's button, Back and Forward through the chats, the `search` box in the middle, then the
 *  `office` (null: this page has none), the `children` (what App puts there: the agents' memory, the bell), the View menu
 *  and, at the edge it folds to, the button of the `tools` at the right (null: there is nothing to show now). */
export default function TopBar(p: {
  panes: PanesApi;
  side: boolean;
  onSide: () => void;
  back: (() => void) | null;
  forward: (() => void) | null;
  search: ReactNode;
  office: Toggle | null;
  tools: Toggle | null;
  children: ReactNode;
}) {
  return (
    <header className="topbar">
      <div className="bar-left">
        <button
          type="button"
          className="ib"
          title={p.side ? "Hide the task list (Ctrl+B)" : "Show the task list (Ctrl+B)"}
          aria-label="Task list"
          aria-pressed={p.side}
          onClick={p.onSide}
        >
          <Icon name="panel-left" />
        </button>
        {(["back", "forward"] as const).map((way) => (
          <button
            key={way}
            type="button"
            className="ib"
            title={way === "back" ? "Back" : "Forward"}
            aria-label={way === "back" ? "Back" : "Forward"}
            disabled={p[way] === null}
            onClick={p[way] ?? undefined}
          >
            <Icon name={way === "back" ? "chevron-left" : "chevron-right"} />
          </button>
        ))}
      </div>
      {p.search}
      <div className="bar-right">
        {p.office && (
          <button
            type="button"
            className="ib named office-button"
            title="Office: the agents at their desks"
            aria-label="Office"
            aria-pressed={p.office.on}
            onClick={p.office.toggle}
          >
            <Icon name="building-2" />
            <span>Office</span>
          </button>
        )}
        {p.children}
        <ViewMenu panes={p.panes} />
        <button
          type="button"
          className="ib"
          title={p.tools?.on ? "Hide the tools (Ctrl+\\)" : "Show the tools (Ctrl+\\)"}
          aria-label="Tools at the right"
          aria-pressed={p.tools?.on ?? false}
          disabled={p.tools === null}
          onClick={p.tools?.toggle}
        >
          <Icon name="panel-right" />
        </button>
      </div>
    </header>
  );
}

/** The View menu: each tool beside the chat is a checkbox that opens or closes it, the theme, and "Reset layout", which
 *  puts everything back where a fresh install has it. */
function ViewMenu(p: { panes: PanesApi }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const shut = () => {
    setOpen(false);
    button.current?.focus();
  };
  useDismiss(open, box, shut);
  const keys = useMenuKeys(open, shut);
  const light = document.documentElement.dataset.theme === "light";
  return (
    <div className="pop view-menu" ref={box}>
      <button
        type="button"
        className="ib named"
        ref={button}
        title="View"
        aria-label="View"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="sliders-horizontal" />
        <span>View</span>
      </button>
      {open && (
        <div className="pop-panel menu" role="menu" aria-label="View" {...keys}>
          {p.panes.offered
            .filter((id) => id !== "chat")
            .map((id) => {
              const on = p.panes.isOpen(id);
              return (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  key={id}
                  aria-checked={on}
                  onClick={() => p.panes.setOpen(id, !on)}
                >
                  <span>{PANES[id].title}</span>
                  {on && <Icon name="check" />}
                </button>
              );
            })}
          <hr />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setTheme(light ? "dark" : "light");
              shut();
            }}
          >
            <span>{light ? "Dark theme" : "Light theme"}</span>
            <Icon name={light ? "moon" : "sun"} />
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              p.panes.reset();
              shut();
            }}
          >
            <span>Reset layout</span>
            <Icon name="rotate-ccw" />
          </button>
        </div>
      )}
    </div>
  );
}
