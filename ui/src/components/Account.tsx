import type { ReactNode } from "react";
import type { AccountStatus, RateLimit } from "../../../src/core/wire.ts";
import { quotaText, TabStatus, useResource, useRun, type CardAction } from "../shared.tsx";
import FieldForm from "./FieldForm.tsx";

const MS_PER_SECOND = 1000;

export default function Account(): ReactNode {
  const { data, error, loading, load } = useResource<AccountStatus>("/api/account");
  const command = useRun("/api/account", load);
  return (
    <div className="tab">
      {data && (
        <>
          <SignInFacts account={data} />
          <Versions account={data} command={command} />
          <Subscription command={command} />
          <ApiKey command={command} />
          {data.loggedIn && <SignOut command={command} />}
        </>
      )}
      <TabStatus error={error} loading={loading} reply={command.reply} />
    </div>
  );
}

type CommandProps = { command: CardAction };

function quotaLine(rateLimit: RateLimit): string {
  const kind = rateLimit.type?.replaceAll("_", " ") ?? "quota";
  const resets = rateLimit.resetsAt
    ? `, resets ${new Date(rateLimit.resetsAt * MS_PER_SECOND).toLocaleTimeString()}`
    : "";
  return `${kind}, ${quotaText(rateLimit)}${resets}`;
}

function SignInFacts({ account }: { account: AccountStatus }): ReactNode {
  const { loggedIn, method, email, rateLimit } = account;
  return (
    <section className="card">
      <h3>{loggedIn ? "Signed in" : "Not signed in"}</h3>
      <dl className="facts">
        {method !== "none" && (
          <>
            <dt>With</dt>
            <dd>{method}</dd>
          </>
        )}
        {email && (
          <>
            <dt>Email</dt>
            <dd>{email}</dd>
          </>
        )}
        {rateLimit && (
          <>
            <dt>Quota</dt>
            <dd>{quotaLine(rateLimit)}</dd>
          </>
        )}
      </dl>
    </section>
  );
}

type VersionsProps = CommandProps & { account: AccountStatus };

function Versions({ account, command }: VersionsProps): ReactNode {
  const { claudeCode, luxebots } = account;
  if (!claudeCode || !luxebots) return null;
  const { busy, run, label } = command;
  return (
    <section className="card">
      <h3>Versions</h3>
      <dl className="facts">
        <dt>Claude Code</dt>
        <dd title={claudeCode.path}>
          {claudeCode.version ?? (claudeCode.path ? "version unknown" : "not installed")}
        </dd>
        <dt>luxebots</dt>
        <dd>{luxebots.version}</dd>
      </dl>
      {claudeCode.problem && (
        <p className="note" role="alert">
          {claudeCode.problem}
        </p>
      )}
      {claudeCode.path && (claudeCode.newer || claudeCode.problem) && (
        <>
          <p className="note">
            {claudeCode.newer && `Claude Code ${claudeCode.newer} is out. `}The button runs its own{" "}
            <code>claude update</code> on this machine; luxebots never updates it by itself.
          </p>
          <button type="button" disabled={!!busy} onClick={() => run("/update", "update")}>
            {label("update", "Update Claude Code")}
          </button>
        </>
      )}
      {luxebots.newer && (
        <p className="note">
          luxebots {luxebots.newer} is out:{" "}
          <a href={luxebots.url} target="_blank" rel="noreferrer">
            see the releases
          </a>
        </p>
      )}
    </section>
  );
}

function Subscription({ command }: CommandProps): ReactNode {
  const { busy, run, label } = command;
  return (
    <section className="card">
      <h3>Use subscription</h3>
      <p className="note">
        Your Claude plan. Claude Code opens a window of its own and you sign in there; luxebots does
        not see the sign-in. It signs the API key out.
      </p>
      {busy === "sub" && (
        <p className="note" role="status">
          Finish the sign-in in Claude Code's window and the browser it opened. To cancel, close
          that window.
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
  );
}

function ApiKey({ command }: CommandProps): ReactNode {
  const { busy, run, label } = command;
  return (
    <section className="card">
      <h3>Use API key</h3>
      <p className="note">
        Billed per token. It signs the subscription out. The key is checked, never shown or logged.
      </p>
      <FieldForm
        fields={[{ label: "Anthropic API key", placeholder: "sk-ant-…", type: "password" }]}
        submit={label("api", "Use API key")}
        primary
        busy={!!busy}
        send={([key]: string[]): Promise<boolean> => run(`/login anthropic api-key ${key}`, "api")}
      />
    </section>
  );
}

function SignOut({ command }: CommandProps): ReactNode {
  const { busy, run, label } = command;
  return (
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
  );
}
