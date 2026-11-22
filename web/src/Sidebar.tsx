import { type ReactNode, useState } from "react";
import { call, post } from "./api";
import { quotaText } from "./shared";
import ThemeToggle from "./ThemeToggle";
import type { RateLimit } from "../../src/wire.ts";
import type { Me } from "./types";

/** Head of the chat panel: the wordmark, the `children` (the popovers and buttons App puts in the top row: search, the
 *  agents' memory, the chat apps, the settings, the bell), the theme switch, who is signed in, the repo picker and the quota. */
export default function Sidebar(p: { me: Me | null; rate: RateLimit | null; children: ReactNode }) {
  const [refused, setRefused] = useState(""); // why the server kept the repo (an unknown workspace)
  const switchRepo = async (repo: string) => {
    const r = await post("/api/project", { repo });
    setRefused(r.ok ? "" : r.error);
  };
  const signOut = () => call("/api/session", { method: "DELETE" }).then(() => location.reload());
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
      {p.me && (p.me.repo || p.me.repos.length > 0) && (
        <label className="channel repo" title={p.me.repo}>
          <select
            aria-label="Workspace"
            value={p.me.repo}
            onChange={(e) => switchRepo(e.target.value)}
          >
            {!p.me.repo && <option value="">Pick a workspace</option>}
            {p.me.repos.map((r) => (
              <option key={r} value={r}>
                {r.replace(/^.*[\\/]/, "")}
              </option>
            ))}
          </select>
        </label>
      )}
      {refused && (
        <p className="note" role="alert">
          {refused}
        </p>
      )}
      {p.rate && (
        <div
          className={`quota q-${p.rate.status}`}
          title={
            p.rate.resets_at
              ? `Resets ${new Date(p.rate.resets_at * 1000).toLocaleTimeString()}`
              : ""
          }
        >
          <span>Quota, {p.rate.type?.replaceAll("_", " ")}</span>
          <span>{quotaText(p.rate)}</span>
          <div className="bar">
            <div
              style={{
                width: `${Math.round((p.rate.utilization ?? (p.rate.status === "rejected" ? 1 : 0)) * 100)}%`,
              }}
            />
          </div>
        </div>
      )}
    </header>
  );
}
