import type { RefObject } from "react";
import type { RateLimit } from "../../../src/core/wire.ts";
import { request } from "../api.ts";
import { quotaLeft } from "../format.ts";
import Icon from "./Icon.tsx";

/** The human's corner, under the projects and the tasks: who they are, what is left of the quota, the chat apps and the
 *  settings. `small`: only the settings, while the task list is away. `channel`: the page is a chat channel, which has no
 *  settings and says where they are. */
export default function Me(p: {
  name: string;
  user: string; // a company server's user, who can sign out; "" on a personal install
  rate: RateLimit | null;
  small: boolean;
  channel: boolean;
  apps: { waiting: number; open: boolean; onOpen: () => void } | null; // null: this server has none
  gear: RefObject<HTMLButtonElement | null>;
  updates: boolean;
  sheet: boolean;
  onSettings: () => void;
}) {
  const settings = p.updates ? "Settings: an update is out" : "Settings";
  const quota = quotaLeft(p.rate);
  if (p.small && p.channel) return null;
  return (
    <div className={p.small ? "me small" : "me"}>
      {!p.small && (
        <>
          <span className="who" aria-hidden>
            {[...(p.name || "You")][0].toUpperCase()}
          </span>
          <span className="me-name">
            <b>{p.name || "You"}</b>
            {quota && <small>{quota}</small>}
            {p.channel && <small>Settings are in the luxebots app</small>}
          </span>
          {p.user && (
            <button
              type="button"
              className="ib"
              title="Sign out"
              aria-label="Sign out"
              onClick={() =>
                request("/api/session", { method: "DELETE" }).then(() => location.reload())
              }
            >
              <Icon name="log-out" />
            </button>
          )}
          {p.apps && (
            <button
              type="button"
              className="ib"
              title="Connect the chat apps and the inbox"
              aria-label={p.apps.waiting ? `Connections, ${p.apps.waiting} waiting` : "Connections"}
              aria-expanded={p.apps.open}
              onClick={p.apps.onOpen}
            >
              <Icon name="plug" />
              {p.apps.waiting > 0 && (
                <b className="badge">{p.apps.waiting > 9 ? "9+" : p.apps.waiting}</b>
              )}
            </button>
          )}
        </>
      )}
      {!p.channel && (
        <button
          type="button"
          className="ib"
          ref={p.gear}
          title={settings}
          aria-label={settings}
          aria-expanded={p.sheet}
          onClick={p.onSettings}
        >
          <Icon name="settings" />
          {p.updates && <b className="badge">1</b>}
        </button>
      )}
    </div>
  );
}
