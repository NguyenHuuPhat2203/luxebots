// The Keys & tokens card of the Connections tab: every secret luxebots keeps, by name and state.
import type { SecretRow, SecretsStatus } from "../../../src/core/wire.ts";
import { TabStatus, useCard, useRun } from "../shared.tsx";
import FieldForm from "./FieldForm.tsx";

/** What a row of the card says of when a secret was kept and when its provider last took it. */
function secretStateText(r: SecretRow): string {
  if (r.needsReset) return "needs to be set again";
  if (!r.set) return "not set";
  const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : "never");
  return `set ${day(r.updatedAt)} · checked ${day(r.verifiedAt)}`;
}

/** Every key and token luxebots keeps (Settings › Connections): names and state only, a value goes in once through POST /api/secrets and is never shown again. The ones with a flow of their own say where to set them. Asked every 2 s only while the card is open. */
export default function SecretsCard() {
  const { props, data, error, gone, loading, load } = useCard<SecretsStatus>("/api/secrets");
  const { busy, reply, run, label } = useRun("/api/secrets", load);
  if (gone) return null;
  return (
    <details className="card" {...props}>
      <summary>
        <h3>Keys &amp; tokens</h3>
      </summary>
      {data && (
        <>
          <p className="note">
            In <code>secrets.json</code> in luxebots' home (plain text, closed to other accounts),
            or from the shell: <code>luxebots secret list|set|drop</code>.
          </p>
          <ul className="card-list">
            <li>
              <span>Claude subscription</span>
              <small>
                {data.subscription ? "signed in" : "not signed in"} · kept by Claude Code itself
                (/login)
              </small>
            </li>
            {data.secrets.map((r) => (
              <li key={r.name}>
                <span>{r.label}</span>
                <small>
                  <code>{r.name}</code> · {secretStateText(r)}
                </small>
                {r.where !== null && <small>set with {r.where}</small>}
                {r.set && (
                  <div>
                    <button
                      type="button"
                      disabled={!!busy}
                      onClick={() =>
                        confirm(`Drop ${r.label}?`) &&
                        run(`/secret drop ${r.name}`, `drop ${r.name}`)
                      }
                    >
                      {label(`drop ${r.name}`, "Drop")}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
          {data.secrets
            .filter((r) => r.where === null)
            .map((r) => (
              <FieldForm
                key={r.name}
                fields={[{ label: r.label, placeholder: "Value", type: "password" }]}
                submit={label(`set ${r.name}`, r.set ? "Replace" : "Keep")}
                busy={!!busy}
                send={([value]) => run(`/secret set ${r.name} ${value}`, `set ${r.name}`)}
              />
            ))}
        </>
      )}
      <TabStatus error={error} loading={loading} reply={reply} />
    </details>
  );
}
