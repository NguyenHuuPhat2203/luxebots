import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useDismiss, useMenuKeys, useTablist } from "../shared.tsx";
import { CHAT, names, type Tab } from "../tabs.ts";
import { unsaved } from "../unsaved.ts";
import type { Tabs } from "../useTabs.ts";
import Icon from "./Icon.tsx";
import "../styles/middle.css";

const domId = (id: string) => `mtab-${id}`;

/** The middle column: a strip of tabs, the chat's own first, then the files and the web pages opened beside it, and under it the
 *  one that is shown. The chat and the pages stay built while another tab is shown, so neither loses its place; a file's
 *  text lives in `buffers.ts`. `dot`: what goes on in the chat while another tab hides it. */
export default function Middle(p: {
  tabs: Tabs;
  dot: "waits" | "works" | null;
  /** to the tree of the files; null: this page has none */
  onFind: (() => void) | null;
  onPage: () => void;
  /** the tools beside this column, and whether they are on screen; null: nothing to show or put away now */
  tools: { on: boolean; toggle: () => void } | null;
  chat: ReactNode;
  view: (tab: Tab) => ReactNode;
}) {
  const { tabs, active, show, close, keep, buffer } = p.tabs;
  const ids = [CHAT, ...tabs.map((t) => t.id)];
  const list = useTablist(ids, active, show, domId);
  const strip = list.ref;
  // more tabs than there is room for: the shown one is in sight, also when the tree or a link picked it
  // biome-ignore lint/correctness/useExhaustiveDependencies: a tab that is renamed or opened moves the others
  useEffect(() => {
    strip.current
      ?.querySelector(`[id="${domId(active)}"]`)
      ?.closest(".ptab")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [strip, active, tabs]);
  const typed = useSyncExternalStore(unsaved.subscribe, unsaved.ids);
  const called = names(tabs);
  const shut = (t: Tab, name: string) => {
    if (
      t.kind === "file" &&
      typed.has(buffer(t.file)) &&
      !confirm(`Close ${name} and lose what you typed? It is not saved.`)
    )
      return;
    close(t.id);
  };
  const tab = (id: string, inner: ReactNode, t: Tab | null, name: string) => (
    <div key={id} className="ptab" role="presentation" data-active={id === active || undefined}>
      <div
        role="tab"
        id={domId(id)}
        aria-selected={id === active}
        aria-controls={`mpanel-${id}`}
        tabIndex={id === active ? 0 : -1}
        title={t?.kind === "file" ? t.file : t?.kind === "web" ? t.url : undefined}
        data-loose={(t?.kind === "file" && t.loose) || undefined}
        onClick={() => show(id)}
        onDoubleClick={() => keep(id)}
        onAuxClick={(e) => {
          if (e.button === 1 && t) shut(t, name);
        }}
        onKeyDown={(e) => {
          if (e.key === "Delete" && t) shut(t, name);
        }}
      >
        {inner}
      </div>
      {t && (
        <button
          type="button"
          id={`mclose-${t.id}`} // Ctrl+W is this button's click (App)
          className="mclose"
          tabIndex={-1} // Delete on the tab does it
          title={`Close ${name}`}
          aria-label={`Close ${name}`}
          onClick={() => shut(t, name)}
        >
          <Icon name="x" />
        </button>
      )}
    </div>
  );
  return (
    <div className="middle">
      <div className="mstrip">
        <div className="ptablist" role="tablist" aria-label="Chat, files and pages" {...list}>
          {tab(
            CHAT,
            <>
              Chat
              {active !== CHAT && p.dot && (
                <span
                  className={`mdot ${p.dot}`}
                  role="img"
                  aria-label={p.dot === "waits" ? "waits for you" : "an agent works"}
                />
              )}
            </>,
            null,
            "Chat",
          )}
          {tabs.map((t, i) => {
            const { name, folder } = called[i];
            const more = t.kind === "file" && typed.has(buffer(t.file));
            return tab(
              t.id,
              <>
                <Icon name={t.kind === "file" ? "file" : "globe"} />
                <span className="mname">{name}</span>
                {folder && <small>{folder}</small>}
                {more && <span className="mdot typed" role="img" aria-label="not saved" />}
              </>,
              t,
              name,
            );
          })}
        </div>
        <Add onFind={p.onFind} onPage={p.onPage} />
        {p.tools && (
          <button
            type="button"
            className="ib named mtools"
            title={"The tools at the right (Ctrl+\\)"}
            aria-label="Tools at the right"
            aria-pressed={p.tools.on}
            onClick={p.tools.toggle}
          >
            <Icon name="panel-right" />
            <span>Tools</span>
          </button>
        )}
      </div>
      <div className="mbody">
        <Panel id={CHAT} on={active === CHAT}>
          {p.chat}
        </Panel>
        {tabs.map(
          (t) =>
            (t.kind === "web" || t.id === active) && (
              <Panel key={t.id} id={t.id} on={t.id === active}>
                {p.view(t)}
              </Panel>
            ),
        )}
      </div>
    </div>
  );
}

function Panel(p: { id: string; on: boolean; children: ReactNode }) {
  return (
    <div
      className="mpanel"
      role="tabpanel"
      id={`mpanel-${p.id}`}
      aria-labelledby={domId(p.id)}
      inert={!p.on}
      data-away={!p.on || undefined}
    >
      {p.children}
    </div>
  );
}

/** The plus after the tabs: a file or a web page; only a page where the files are not here. */
function Add(p: { onFind: (() => void) | null; onPage: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const shut = () => {
    setOpen(false);
    button.current?.focus();
  };
  useDismiss(open, box, shut);
  const keys = useMenuKeys(open, shut);
  const pick = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  const name = p.onFind ? "Open a file or a web page" : "Open a web page";
  return (
    <div className="pop madd" ref={box}>
      <button
        type="button"
        ref={button}
        className="ib"
        title={name}
        aria-label={name}
        aria-haspopup={p.onFind ? "menu" : undefined}
        aria-expanded={p.onFind ? open : undefined}
        onClick={() => (p.onFind ? setOpen(!open) : p.onPage())}
      >
        <Icon name="plus" />
      </button>
      {open && p.onFind && (
        <div className="pop-panel menu" role="menu" aria-label={name} {...keys}>
          <button type="button" role="menuitem" onClick={pick(p.onFind)}>
            <span>File</span>
            <small>Ctrl+P</small>
          </button>
          <button type="button" role="menuitem" onClick={pick(p.onPage)}>
            <span>Web page</span>
          </button>
        </div>
      )}
    </div>
  );
}
