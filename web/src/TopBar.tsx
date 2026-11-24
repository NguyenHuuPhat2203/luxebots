import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { call, post } from "./api";
import Icon from "./Icon";
import type { PanesApi } from "./PaneArea";
import { IDS, PANES } from "./panes";
import { useDismiss, useMenuKeys } from "./shared";
import ThemeToggle from "./ThemeToggle";
import type { Me } from "./types";

/** The picker's last option on a personal install: type a folder's path instead. */
const OPEN = "\u0000open";

/** The bar over the panes: the wordmark, who is signed in (a company server), the workspace picker, then the
 *  `children` (what App puts there: search, the agents' memory, the chat apps, the settings, the bell), the theme switch
 *  and the Panes menu. On a personal install the picker's "Open a folder…" turns it into a box for any folder's full
 *  path, with the known ones offered as it is typed.
 *  The quota is in the status line under the composer. */
export default function TopBar(p: { me: Me | null; panes: PanesApi; children: ReactNode }) {
  const [refused, setRefused] = useState(""); // why the server kept the repo (an unknown workspace, no such folder)
  const [typing, setTyping] = useState(false); // the picker is a box for a folder's path
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (typing) box.current?.focus();
  }, [typing]);
  /** Whether the server took it; it then sends the page to that folder, which reloads it. */
  const switchRepo = async (repo: string): Promise<boolean> => {
    const r = await post("/api/project", { repo });
    setRefused(r.ok ? "" : r.error);
    return r.ok;
  };
  const leave = () => {
    setTyping(false);
    setRefused("");
  };
  const open = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const typed = box.current?.value.trim() ?? "";
    if (typed !== "" && (await switchRepo(typed))) leave(); // the folder already shown: no reload
  };
  const signOut = () => call("/api/session", { method: "DELETE" }).then(() => location.reload());
  const personal = p.me?.user === "";
  return (
    <header className="topbar">
      <h1>luxebots</h1>
      {p.me?.user && (
        <div className="who">
          <span>{p.me.user}</span>
          <button type="button" onClick={signOut}>
            Sign out
          </button>
        </div>
      )}
      {p.me && typing && (
        <form className="repo" onSubmit={open}>
          <input
            ref={box}
            aria-label="Folder path"
            list="known-repos"
            placeholder="Full path of a folder, then Enter"
            spellCheck={false}
            autoComplete="off"
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.preventDefault(); // not the Settings sheet's Escape too
              leave();
            }}
            onBlur={(e) => {
              if (e.currentTarget.value.trim() === "") leave();
            }}
          />
          <datalist id="known-repos">
            {p.me.repos.map((r) => (
              <option key={r} value={r} />
            ))}
          </datalist>
        </form>
      )}
      {p.me && !typing && (p.me.repo || p.me.repos.length > 0 || personal) && (
        <label className="repo" title={p.me.repo}>
          <select
            aria-label="Workspace"
            value={p.me.repo}
            onChange={(e) =>
              e.target.value === OPEN ? setTyping(true) : switchRepo(e.target.value)
            }
          >
            {!p.me.repo && <option value="">Pick a workspace</option>}
            {p.me.repos.map((r) => (
              <option key={r} value={r}>
                {r.replace(/^.*[\\/]/, "")}
              </option>
            ))}
            {personal && <option value={OPEN}>Open a folder…</option>}
          </select>
        </label>
      )}
      {refused && (
        <p className="note refused" role="alert">
          {refused}
        </p>
      )}
      <span className="topbar-gap" />
      {p.children}
      <ThemeToggle />
      <PanesMenu panes={p.panes} />
    </header>
  );
}

/** The Panes menu: each pane is a checkbox that opens or closes it (Chat stays), and "Reset layout" puts the panes back
 *  where a fresh install has them. */
function PanesMenu(p: { panes: PanesApi }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const shut = () => {
    setOpen(false);
    button.current?.focus();
  };
  useDismiss(open, box, shut);
  const keys = useMenuKeys(open, () => setOpen(false));
  return (
    <div className="pop panes-menu" ref={box}>
      <button
        type="button"
        ref={button}
        title="Panes"
        aria-label="Panes"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="layout-panel-left" />
      </button>
      {open && (
        <div className="pop-panel menu" role="menu" aria-label="Panes" {...keys}>
          {IDS.map((id) => {
            const on = p.panes.isOpen(id);
            return (
              <button
                type="button"
                role="menuitemcheckbox"
                key={id}
                aria-checked={on}
                aria-disabled={id === "chat" || undefined}
                onClick={() => id !== "chat" && p.panes.setOpen(id, !on)}
              >
                <span>{PANES[id].title}</span>
                {on && <Icon name="check" />}
              </button>
            );
          })}
          <button
            type="button"
            role="menuitem"
            className="reset"
            onClick={() => {
              p.panes.reset();
              shut();
            }}
          >
            Reset layout
          </button>
        </div>
      )}
    </div>
  );
}
