import type { ReactNode } from "react";
import type { SecretRow, SecretsStatus } from "../../../src/core/wire.ts";
import { request } from "../api.ts";
import { type CardAction, TabStatus, useCard, useRun } from "../shared.tsx";
import { useCopyFeedback } from "../useCopyFeedback.ts";
import FieldForm from "./FieldForm.tsx";
import { commandLine } from "../command_lines.ts";

const ACCESS_KEY = "local.access_key";

function dayText(iso: string | null): string {
  return iso ? new Date(iso).toLocaleDateString() : "never";
}

function secretStateText(row: SecretRow): string {
  if (row.needsReset) return "needs to be set again";
  if (!row.set) return "not set";
  return `set ${dayText(row.updatedAt)} · checked ${dayText(row.verifiedAt)}`;
}

export default function SecretsCard(): ReactNode {
  const { props, data, error, gone, loading, load } = useCard<SecretsStatus>("/api/secrets");
  const action = useRun("/api/secrets", load);
  if (gone) return null;
  return (
    <details className="card" {...props}>
      <summary>
        <h3>Keys &amp; tokens</h3>
      </summary>
      {data && <SecretList status={data} action={action} />}
      <TabStatus error={error} loading={loading} reply={action.reply} />
    </details>
  );
}

type SecretListProps = { status: SecretsStatus; action: CardAction };

function SecretList({ status, action }: SecretListProps): ReactNode {
  const { busy, run, label } = action;
  return (
    <>
      <p className="note">
        In <code>secrets.json</code> in luxebots' home (encrypted, and opened only by your account
        on this computer), or from the shell: <code>luxebots secret list|set|drop</code>.
      </p>
      <ul className="card-list">
        <li>
          <span>Claude subscription</span>
          <small>
            {status.subscription ? "signed in" : "not signed in"} · kept by Claude Code itself
            (/login)
          </small>
        </li>
        {status.secrets.map(
          (row): ReactNode =>
            row.name === ACCESS_KEY ? (
              row.set && <AccessKeyItem key={row.name} row={row} action={action} />
            ) : (
              <SecretItem key={row.name} row={row} action={action} />
            ),
        )}
      </ul>
      {status.secrets
        .filter((row) => row.where === null)
        .map(
          (row): ReactNode => (
            <FieldForm
              key={row.name}
              fields={[{ label: row.label, placeholder: "Value", type: "password" }]}
              submit={label(`set ${row.name}`, row.set ? "Replace" : "Keep")}
              busy={!!busy}
              send={([value]: string[]): Promise<boolean> =>
                run(commandLine("/secret", "set", row.name, value), `set ${row.name}`)
              }
            />
          ),
        )}
    </>
  );
}

type SecretItemProps = { row: SecretRow; action: CardAction };

function AccessKeyItem({ row, action }: SecretItemProps): ReactNode {
  const { busy, run, label } = action;
  const { isCopied, copy } = useCopyFeedback();
  const copyKey = async (): Promise<void> => {
    const reply = await request<{ key: string }>("/api/local-key");
    if (reply.ok) copy(reply.body.key);
  };
  const drop = (): void => {
    if (confirm("Drop this computer's key? luxebots makes a new one at its next start."))
      void run(commandLine("/secret", "drop", row.name), `drop ${row.name}`);
  };
  return (
    <li>
      <span>{row.label}</span>
      <small>
        Other programs on this computer send it to reach luxebots: VS Code needs it as its apiKey.
        The terminal chat reads it by itself.
      </small>
      <div>
        <button type="button" onClick={(): void => void copyKey()}>
          {isCopied ? "Copied" : "Copy for VS Code"}
        </button>
        <button type="button" disabled={!!busy} onClick={drop}>
          {label(`drop ${row.name}`, "Drop")}
        </button>
      </div>
    </li>
  );
}

function SecretItem({ row, action }: SecretItemProps): ReactNode {
  const { busy, run, label } = action;
  const drop = (): void => {
    if (confirm(`Drop ${row.label}?`))
      void run(commandLine("/secret", "drop", row.name), `drop ${row.name}`);
  };
  return (
    <li>
      <span>{row.label}</span>
      <small>
        <code>{row.name}</code> · {secretStateText(row)}
      </small>
      {row.where !== null && <small>set with {row.where}</small>}
      {row.set && (
        <div>
          <button type="button" disabled={!!busy} onClick={drop}>
            {label(`drop ${row.name}`, "Drop")}
          </button>
        </div>
      )}
    </li>
  );
}
