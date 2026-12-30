// The panel of the Git hosting card that connects a host, or gives it a new token.
import { useState } from "react";
import { post } from "../api.ts";
import { HOSTS, tokenPage } from "../git_hosts.ts";
import type { AreaReply, GitHostStatus, GitRemoteView, GitStatus } from "../../../src/core/wire.ts";

/** Connect a host, or give it a new token: the page that makes one with what luxebots needs filled in, then the token
 *  field. The token goes only into the `/git <host>` line of POST /api/git; it stays in the field when the host refused
 *  it, and `done` runs once the host took it. `cancel` null: the panel is the card's main step and stays. */
export default function GitConnect(p: {
  host: GitHostStatus;
  remote: GitRemoteView | null;
  busy: boolean;
  done: () => void;
  cancel: (() => void) | null;
}) {
  const { name, server } = HOSTS[p.host.provider];
  const [token, setToken] = useState("");
  const [url, setUrl] = useState("");
  const [sending, setSending] = useState(false);
  const [refused, setRefused] = useState("");
  const typed = url.trim().replace(/\/+$/, "");
  const base = /^https:\/\/[^/\s]+/i.test(typed) ? typed : p.host.url;
  const mine =
    p.remote?.provider === p.host.provider && p.remote.base_url === base ? p.remote : null;
  const owner = mine ? mine.project_path.split("/")[0] : "";
  const go = async () => {
    const t = token.trim();
    if (!t || sending) return;
    setSending(true);
    const r = await post<AreaReply<GitStatus | null>>("/api/git", {
      command: `/git ${p.host.provider} ${t}${typed ? ` ${typed}` : ""}`,
    });
    setSending(false);
    // `ok` says the host took the token; the reply is why it did not
    if (r.ok && r.body.ok) {
      setToken("");
      setRefused("");
      p.done();
      return;
    }
    setRefused(r.ok ? r.body.reply : r.error);
  };
  const link = (href: string, text: string) => (
    <a href={href} target="_blank" rel="noreferrer">
      {text}
    </a>
  );
  return (
    <div className="git-connect">
      <h4>{p.host.connected ? `A new token for ${name}` : `Connect ${name}`}</h4>
      <ol>
        {p.host.provider === "github" ? (
          <li>
            {link(tokenPage("github", base, owner), "Make a token on GitHub")}: its name and the
            rights luxebots needs (contents, pull requests, issues and workflows, to write) are
            filled in. Under Repository access choose Only select repositories and pick{" "}
            {mine ? <code>{mine.project_path}</code> : "the repos luxebots works on"}, then Generate
            token. A repo where you are an outside collaborator takes a{" "}
            {link(tokenPage("github", base, "", true), "classic token")} instead.
          </li>
        ) : (
          <li>
            {link(tokenPage("gitlab", base), "Make a token on GitLab")}: its name and the api scope
            are filled in. Pick an expiry date, then Create token.
          </li>
        )}
        <li>
          Paste it here. luxebots asks {name} whose it is, then keeps it in{" "}
          <code>secrets.json</code> and never shows it again.
        </li>
      </ol>
      <details>
        <summary>On {server}?</summary>
        <input
          type="url"
          autoComplete="off"
          placeholder={`https://${p.host.provider}.example.com`}
          aria-label={`${server} address`}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
      </details>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void go();
        }}
      >
        <input
          type="password"
          autoComplete="off"
          placeholder={`${name} token`}
          aria-label={`${name} token`}
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
        <button className="primary" type="submit" disabled={p.busy || sending}>
          {sending ? "checking…" : `Connect ${name}`}
        </button>
        {p.cancel && (
          <button type="button" onClick={p.cancel}>
            Cancel
          </button>
        )}
      </form>
      {refused && (
        <p className="tab-reply" role="alert">
          {refused}
        </p>
      )}
    </div>
  );
}
