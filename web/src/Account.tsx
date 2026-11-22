import { useState } from "react";
import { linkify, useResource, useRun } from "./shared";
import type { AccountStatus } from "../../src/wire.ts";

/** Who is signed in and how, the quota, and the same `/login`, `/code`, `/logout` lines the chat takes.
 *  The API key lives only in the field's state and is cleared before it is sent. */
export default function Account() {
  const { data, error, load } = useResource<AccountStatus>("/api/account");
  const { busy, reply, run, label } = useRun("/api/account", load);
  const [key, setKey] = useState("");
  const [code, setCode] = useState("");
  const [asked, setAsked] = useState(false); // "Use subscription" was pressed: ask for the code until signed in
  const signInWithKey = () => {
    const k = key.trim();
    if (!k) return;
    setKey("");
    run(`/login api ${k}`, "api");
  };
  const sendCode = () => {
    const c = code.trim();
    if (!c) return;
    setCode("");
    run(`/code ${c}`, "code");
  };
  const rl = data?.rate_limit;
  return (
    <div className="tab">
      {error && <p className="tab-reply">{error}</p>}
      {!data && !error && <p className="tab-reply">Asking who is signed in…</p>}
      {data && (
        <>
          <section className="conn">
            <h3>{data.logged_in ? "Signed in" : "Not signed in"}</h3>
            <dl className="facts">
              {data.method !== "none" && <><dt>With</dt><dd>{data.method}</dd></>}
              {data.email && <><dt>Email</dt><dd>{data.email}</dd></>}
              {rl && <><dt>Quota</dt><dd>{rl.type?.replaceAll("_", " ") ?? "quota"}, {rl.utilization != null ? `${Math.round(rl.utilization * 100)}%` : rl.status}{rl.resets_at ? `, resets ${new Date(rl.resets_at * 1000).toLocaleTimeString()}` : ""}</dd></>}
            </dl>
          </section>
          <section className="conn">
            <h3>Use subscription</h3>
            <p className="conn-reach">Your Claude plan. It signs the API key out.</p>
            <button type="button" disabled={!!busy} onClick={() => { setAsked(true); run("/login subscription", "sub"); }}>{label("sub", "Use subscription")}</button>
            {asked && !data.logged_in && (
              <form onSubmit={(e) => { e.preventDefault(); sendCode(); }}>
                <input autoComplete="off" placeholder="Code from the sign-in link" aria-label="Sign-in code" value={code} onChange={(e) => setCode(e.target.value)} />
                <button type="submit" disabled={!!busy}>{label("code", "Send code")}</button>
              </form>
            )}
          </section>
          <section className="conn">
            <h3>Use API key</h3>
            <p className="conn-reach">Billed per token. It signs the subscription out. The key is checked, never shown or logged.</p>
            <form onSubmit={(e) => { e.preventDefault(); signInWithKey(); }}>
              <input type="password" autoComplete="off" placeholder="sk-ant-…" aria-label="Anthropic API key" value={key} onChange={(e) => setKey(e.target.value)} />
              <button className="primary" type="submit" disabled={!!busy}>{label("api", "Use API key")}</button>
            </form>
          </section>
          {data.logged_in && (
            <section className="conn">
              <button type="button" disabled={!!busy} onClick={() => confirm("Sign out of whichever is in use?") && run("/logout", "out")}>{label("out", "Sign out")}</button>
            </section>
          )}
        </>
      )}
      {reply && <p className="tab-reply">{linkify(reply)}</p>}
    </div>
  );
}
