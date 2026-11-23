import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { call, post } from "./api";
import ThemeToggle from "./ThemeToggle";
import type { Me } from "./types";

/** The picker's last option on a personal install: type a folder's path instead. */
const OPEN = "\u0000open";

/** Head of the chat panel: the wordmark, the `children` (what App puts in the top row: the view switch, then the
 *  popovers and buttons: search, the agents' memory, the chat apps, the settings, the bell), the theme switch, who is
 *  signed in and the repo picker. On a personal install the picker's "Open a folder…" turns it into a box for any
 *  folder's full path, with the known ones offered as it is typed.
 *  The quota is in the status line under the composer. */
export default function Sidebar(p: { me: Me | null; children: ReactNode }) {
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
    <header className="panel-head">
      <div className="panel-top">
        <h1>luxebots</h1>
        {p.children}
        <ThemeToggle />
      </div>
      {p.me?.user && (
        <div className="who">
          <span>{p.me.user}</span>
          <button type="button" onClick={signOut}>
            Sign out
          </button>
        </div>
      )}
      {p.me && typing && (
        <form className="channel repo" onSubmit={open}>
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
        <label className="channel repo" title={p.me.repo}>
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
        <p className="note" role="alert">
          {refused}
        </p>
      )}
    </header>
  );
}
