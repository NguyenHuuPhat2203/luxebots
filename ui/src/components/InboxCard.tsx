// The Inbox card of the Connections tab: the owner's mailboxes, how the digest runs, the senders to skip.
import type { InboxStatus, MailboxKind } from "../../../src/core/wire.ts";
import { money } from "../format.ts";
import { type CardAction, TabStatus, useCard, useLock, useRun } from "../shared.tsx";
import { MAILBOX_NAMES as NAMES } from "../types.ts";
import FieldForm from "./FieldForm.tsx";

type Section = { data: InboxStatus; ctl: CardAction };

const forget = (q: string) => `${q} Its mail and sign-in are forgotten.`;
const has = (data: InboxStatus, k: MailboxKind) => data.mailboxes.some((m) => m.kind === k);

/** The inbox's mailboxes and settings (never a secret or the Slack URL) and the `/inbox …` lines the chat takes, through POST /api/inbox.
 *  Asked again only while the card is open. */
export default function InboxCard(p: { fetchInbox: () => void }) {
  const { props, data, error, gone, loading, load } = useCard<InboxStatus>("/api/inbox");
  const ctl = useRun("/api/inbox", load);
  if (gone) return null;
  const source = !data
    ? ""
    : data.mailboxes.length
      ? data.mailboxes.map((m) => NAMES[m.kind]).join(", ")
      : "not set up";
  return (
    <details className="card" {...props}>
      <summary>
        <h3>
          Inbox{" "}
          {data && (
            <small>
              {source}
              {data.mailboxes.length && !data.on ? ", off" : ""}
            </small>
          )}
        </h3>
      </summary>
      {data && (
        <>
          <Mailboxes data={data} ctl={ctl} />
          <Digest data={data} ctl={ctl} fetchInbox={p.fetchInbox} />
          <AddMailboxes data={data} ctl={ctl} />
          <Skipped data={data} ctl={ctl} />
        </>
      )}
      <TabStatus error={error} loading={loading} reply={ctl.reply} />
    </details>
  );
}

function Mailboxes({ data, ctl }: Section) {
  const { busy, run, label } = ctl;
  return (
    <>
      <h4>Mailboxes</h4>
      <ul className="card-list">
        {data.mailboxes.length === 0 && <li className="none">None.</li>}
        {data.mailboxes.map((m) => (
          <li key={m.kind}>
            <span>{NAMES[m.kind]}</span>
            <small>{m.kind === "mock" ? "mock mailbox" : m.owner || "not signed in"}</small>
            {m.error && <small>{`error: ${m.error}`}</small>}
            <div>
              {m.kind !== "mock" && (
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => run(`/inbox login ${m.kind}`, `login ${m.kind}`)}
                  title="Opens the browser on the machine that runs the server"
                >
                  {label(`login ${m.kind}`, "Sign in")}
                </button>
              )}
              <button
                type="button"
                disabled={!!busy}
                onClick={() =>
                  confirm(
                    m.kind === "mock"
                      ? "Remove the mock mailbox? Its mail is forgotten."
                      : forget(`Remove ${NAMES[m.kind]}?`),
                  ) && run(`/inbox remove ${m.kind}`, `remove ${m.kind}`)
                }
              >
                {label(`remove ${m.kind}`, "Remove")}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

/** How the digest runs, and the switches: the mock mailbox, on or off, fetch now. */
function Digest({ data, ctl, fetchInbox }: Section & { fetchInbox: () => void }) {
  const { busy, run, label } = ctl;
  const [locked, lock] = useLock();
  return (
    <>
      <dl className="facts">
        <dt>Digest</dt>
        <dd>
          {data.digestAt}, checked every {Math.round(data.intervalS / 60)} min
        </dd>
        <dt>Keeps mail</dt>
        <dd>{data.keepDays} days</dd>
        <dt>Slack</dt>
        <dd>{data.slack ? "on" : "off"}</dd>
        <dt>Cost</dt>
        <dd>{money(data.costUsd, 3)}</dd>
      </dl>
      <div className="row">
        <button
          type="button"
          disabled={!!busy}
          onClick={() => {
            const real = data.mailboxes.filter((m) => m.kind !== "mock").map((m) => NAMES[m.kind]);
            if (
              real.length &&
              !confirm(
                `Use the mock mailbox? ${real.join(" and ")}, their mail and sign-in are forgotten.`,
              )
            )
              return;
            run("/inbox mock", "mock");
          }}
        >
          {label("mock", "Use mock")}
        </button>
        <button
          type="button"
          disabled={!!busy}
          onClick={() => run(data.on ? "/inbox off" : "/inbox on", "on")}
        >
          {label("on", data.on ? "Turn off" : "Turn on")}
        </button>
        <button
          type="button"
          className="primary"
          disabled={locked}
          onClick={() => {
            lock();
            fetchInbox();
          }}
        >
          Fetch now
        </button>
      </div>
    </>
  );
}

/** The two forms that add a mailbox: Outlook by its ids, Gmail by its client (with the steps to get one). */
function AddMailboxes({ data, ctl }: Section) {
  const { busy, run, label } = ctl;
  return (
    <>
      <FieldForm
        fields={[
          { label: "Microsoft client id", placeholder: "Client id" },
          { label: "Microsoft tenant id", placeholder: "Tenant id" },
        ]}
        submit={label("outlook", has(data, "outlook") ? "Replace Outlook" : "Add Outlook")}
        busy={!!busy}
        send={async ([client, tenant]) =>
          (!has(data, "outlook") || confirm(forget("Replace Outlook?"))) &&
          (await run(`/inbox outlook ${client} ${tenant}`, "outlook"))
        }
      />
      <ol className="steps">
        <li>
          Open{" "}
          <a
            href="https://console.cloud.google.com/auth/overview/personal"
            target="_blank"
            rel="noreferrer"
          >
            Google Cloud personal setup
          </a>
          , choose Desktop app, copy the Client ID and Client secret (the secret shows once).
        </li>
        <li>
          Enable the{" "}
          <a
            href="https://console.cloud.google.com/apis/library/gmail.googleapis.com"
            target="_blank"
            rel="noreferrer"
          >
            Gmail API
          </a>{" "}
          and the{" "}
          <a
            href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com"
            target="_blank"
            rel="noreferrer"
          >
            Google Calendar API
          </a>{" "}
          for that project.
        </li>
        <li>
          Paste both below, then press Sign in on the Gmail row. The browser opens on the machine
          that runs the server; tick both permissions.
        </li>
      </ol>
      <FieldForm
        fields={[
          { label: "Google client id", placeholder: "Google client id" },
          { label: "Gmail client secret", placeholder: "Client secret", type: "password" },
        ]}
        submit={label("gmail", has(data, "gmail") ? "Replace Gmail" : "Add Gmail")}
        busy={!!busy}
        send={async ([id, secret]) =>
          (!has(data, "gmail") || confirm(forget("Replace Gmail?"))) &&
          (await run(`/inbox gmail ${id} ${secret}`, "gmail"))
        }
      />
    </>
  );
}

/** The senders the digest skips, the days mail is kept and the Slack webhook. */
function Skipped({ data, ctl }: Section) {
  const { busy, run, label } = ctl;
  return (
    <>
      <h4>Skipped senders</h4>
      <ul className="card-list">
        {data.skip.length === 0 && <li className="none">None.</li>}
        {data.skip.map((x) => (
          <li key={x}>
            <span>{x}</span>
            <div>
              <button
                type="button"
                disabled={!!busy}
                onClick={() => run(`/inbox unskip ${x}`, `unskip ${x}`)}
              >
                {label(`unskip ${x}`, "Remove")}
              </button>
            </div>
          </li>
        ))}
      </ul>
      <FieldForm
        fields={[{ label: "Sender to skip", placeholder: "Sender to skip" }]}
        submit={label("skip", "Skip")}
        busy={!!busy}
        send={([x]) => run(`/inbox skip ${x}`, "skip")}
      />
      <FieldForm
        fields={[{ label: "Days to keep mail", placeholder: "Days to keep mail", type: "number" }]}
        submit={label("keep", "Keep")}
        busy={!!busy}
        send={([n]) => run(`/inbox keep ${n}`, "keep")}
      />
      <FieldForm
        fields={[
          { label: "Inbox Slack webhook", placeholder: "Slack webhook URL", type: "password" },
        ]}
        submit={label("slack", "Set Slack")}
        busy={!!busy}
        send={([u]) => run(`/inbox slack ${u}`, "slack")}
      >
        {data.slack && (
          <button type="button" disabled={!!busy} onClick={() => run("/inbox slack off", "slack")}>
            Off
          </button>
        )}
      </FieldForm>
    </>
  );
}
