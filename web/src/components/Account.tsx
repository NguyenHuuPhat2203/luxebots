import { useState } from "react";
import FieldForm from "./FieldForm.tsx";
import { quotaText, TabStatus, useResource, useRun } from "../shared.tsx";
import type { AccountStatus } from "../../../src/core/wire.ts";

/** Who is signed in and how, the quota, and the same `/login`, `/code`, `/logout` lines the chat takes.
 *  The API key lives only in the field's state, and the field clears once the server answered (it keeps the key only
 *  when the request failed); a refusal such as "not an Anthropic API key" shows under the form. */
export default function Account() {
  const { data, error, loading, load } = useResource<AccountStatus>("/api/account");
  const { busy, reply, run, label } = useRun("/api/account", load);
  const [asked, setAsked] = useState(false); // "Use subscription" was pressed: ask for the code until signed in
  const rl = data?.rate_limit;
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
          <section className="card">
            <h3>Use subscription</h3>
            <p className="note">Your Claude plan. It signs the API key out.</p>
            <button
              type="button"
              disabled={!!busy}
              onClick={() => {
                setAsked(true);
                run("/login anthropic subscription", "sub");
              }}
            >
              {label("sub", "Use subscription")}
            </button>
            {asked && !data.logged_in && (
              <FieldForm
                fields={[{ label: "Sign-in code", placeholder: "Code from the sign-in link" }]}
                submit={label("code", "Send code")}
                busy={!!busy}
                send={([code]) => run(`/code ${code}`, "code")}
              />
            )}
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
