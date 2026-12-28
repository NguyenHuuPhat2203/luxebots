import FieldForm from "./FieldForm.tsx";
import { quotaText, TabStatus, useResource, useRun } from "../shared.tsx";
import type { AccountStatus } from "../../../src/core/wire.ts";

/** Who is signed in and how, the quota, which Claude Code runs (with its update, when there is one), and the same
 *  `/login`, `/logout`, `/update` lines the chat takes.
 *  The API key lives only in the field's state, and the field clears once the server answered (it keeps the key only
 *  when the request failed); a refusal such as "not an Anthropic API key" shows under the form. */
export default function Account() {
  const { data, error, loading, load } = useResource<AccountStatus>("/api/account");
  const { busy, reply, run, label } = useRun("/api/account", load);
  const rl = data?.rate_limit;
  const claude = data?.claude_code;
  const own = data?.luxebots;
  return (
    <div className="tab">
      {data && (
        <>
          <section className="card">
            <h3>{data.logged_in ? "Signed in" : "Not signed in"}</h3>
            <dl className="facts">
              {data.method !== "none" && (
                <>
                  <dt>With</dt>
                  <dd>{data.method}</dd>
                </>
              )}
              {data.email && (
                <>
                  <dt>Email</dt>
                  <dd>{data.email}</dd>
                </>
              )}
              {rl && (
                <>
                  <dt>Quota</dt>
                  <dd>
                    {rl.type?.replaceAll("_", " ") ?? "quota"}, {quotaText(rl)}
                    {rl.resets_at
                      ? `, resets ${new Date(rl.resets_at * 1000).toLocaleTimeString()}`
                      : ""}
                  </dd>
                </>
              )}
            </dl>
          </section>
          {claude && own && (
            <section className="card">
              <h3>Versions</h3>
              <dl className="facts">
                <dt>Claude Code</dt>
                <dd title={claude.path}>
                  {claude.version ?? (claude.path ? "version unknown" : "not installed")}
                </dd>
                <dt>luxebots</dt>
                <dd>{own.version}</dd>
              </dl>
              {claude.problem && (
                <p className="note" role="alert">
                  {claude.problem}
                </p>
              )}
              {claude.path && (claude.newer || claude.problem) && (
                <>
                  <p className="note">
                    {claude.newer && `Claude Code ${claude.newer} is out. `}The button runs its own{" "}
                    <code>claude update</code> on this machine; luxebots never updates it by itself.
                  </p>
                  <button type="button" disabled={!!busy} onClick={() => run("/update", "update")}>
                    {label("update", "Update Claude Code")}
                  </button>
                </>
              )}
              {own.newer && (
                <p className="note">
                  luxebots {own.newer} is out:{" "}
                  <a href={own.url} target="_blank" rel="noreferrer">
                    see the releases
                  </a>
                </p>
              )}
            </section>
          )}
          <section className="card">
            <h3>Use subscription</h3>
            <p className="note">
              Your Claude plan. Claude Code opens a window of its own and you sign in there;
              luxebots does not see the sign-in. It signs the API key out.
            </p>
            {busy === "sub" && (
              <p className="note" role="status">
                Finish the sign-in in Claude Code's window and the browser it opened. To cancel,
                close that window.
              </p>
            )}
            <button
              type="button"
              disabled={!!busy}
              onClick={() => run("/login anthropic subscription", "sub")}
            >
              {label("sub", "Use subscription")}
            </button>
          </section>
          <section className="card">
            <h3>Use API key</h3>
            <p className="note">
              Billed per token. It signs the subscription out. The key is checked, never shown or
              logged.
            </p>
            <FieldForm
              fields={[{ label: "Anthropic API key", placeholder: "sk-ant-…", type: "password" }]}
              submit={label("api", "Use API key")}
              primary
              busy={!!busy}
              send={([key]) => run(`/login anthropic api-key ${key}`, "api")}
            />
          </section>
          {data.logged_in && (
            <section className="card">
              <button
                type="button"
                disabled={!!busy}
                onClick={() =>
                  confirm("Sign out of whichever is in use?") && run("/logout anthropic", "out")
                }
              >
                {label("out", "Sign out")}
              </button>
            </section>
          )}
        </>
      )}
      <TabStatus error={error} loading={loading} reply={reply} />
    </div>
  );
}
