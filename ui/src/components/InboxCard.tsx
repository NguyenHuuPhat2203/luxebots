import type { ReactNode } from "react";
import type { InboxMailbox, InboxStatus, MailboxKind } from "../../../src/core/wire.ts";
import { money } from "../format.ts";
import { type CardAction, TabStatus, useCard, useLock, useRun } from "../shared.tsx";
import { MAILBOX_NAMES } from "../types.ts";
import CommandButton from "./CommandButton.tsx";
import FieldForm from "./FieldForm.tsx";
import { commandLine } from "../command_lines.ts";

type CardSectionProps = { data: InboxStatus; commands: CardAction };

const withForgetWarning = (question: string): string =>
  `${question} Its mail and sign-in are forgotten.`;

const hasMailbox = (data: InboxStatus, kind: MailboxKind): boolean =>
  data.mailboxes.some((mailbox: InboxMailbox): boolean => mailbox.kind === kind);

function mailboxSummary(data: InboxStatus): string {
  if (data.mailboxes.length === 0) return "not set up";
  return data.mailboxes
    .map((mailbox: InboxMailbox): string => MAILBOX_NAMES[mailbox.kind])
    .join(", ");
}

export default function InboxCard({ fetchInbox }: { fetchInbox: () => void }): ReactNode {
  const { props, data, error, gone, loading, load } = useCard<InboxStatus>("/api/inbox");
  const commands = useRun("/api/inbox", load);
  if (gone) return null;
  return (
    <details className="card" {...props}>
      <summary>
        <h3>
          Inbox{" "}
          {data && (
            <small>
              {mailboxSummary(data)}
              {data.mailboxes.length && !data.on ? ", off" : ""}
            </small>
          )}
        </h3>
      </summary>
      {data && (
        <>
          <Mailboxes data={data} commands={commands} />
          <Digest data={data} commands={commands} fetchInbox={fetchInbox} />
          <AddMailboxes data={data} commands={commands} />
          <Skipped data={data} commands={commands} />
        </>
      )}
      <TabStatus error={error} loading={loading} reply={commands.reply} />
    </details>
  );
}

function Mailboxes({ data, commands }: CardSectionProps): ReactNode {
  return (
    <>
      <h4>Mailboxes</h4>
      <ul className="card-list">
        {data.mailboxes.length === 0 && <li className="none">None.</li>}
        {data.mailboxes.map(
          (mailbox: InboxMailbox): ReactNode => (
            <MailboxRow key={mailbox.kind} mailbox={mailbox} commands={commands} />
          ),
        )}
      </ul>
    </>
  );
}

type MailboxRowProps = { mailbox: InboxMailbox; commands: CardAction };

function MailboxRow({ mailbox, commands }: MailboxRowProps): ReactNode {
  const { kind } = mailbox;
  return (
    <li>
      <span>{MAILBOX_NAMES[kind]}</span>
      <small>{kind === "mock" ? "mock mailbox" : mailbox.owner || "not signed in"}</small>
      {mailbox.error && <small>{`error: ${mailbox.error}`}</small>}
      <div>
        {kind !== "mock" && (
          <CommandButton
            action={commands}
            command={commandLine("/inbox", "login", kind)}
            commandKey={`login ${kind}`}
            text="Sign in"
            title="Opens the browser on the machine that runs the server"
          />
        )}
        <CommandButton
          action={commands}
          command={commandLine("/inbox", "remove", kind)}
          commandKey={`remove ${kind}`}
          text="Remove"
          confirmText={
            kind === "mock"
              ? "Remove the mock mailbox? Its mail is forgotten."
              : withForgetWarning(`Remove ${MAILBOX_NAMES[kind]}?`)
          }
        />
      </div>
    </li>
  );
}

function mockWarning(data: InboxStatus): string | undefined {
  const real = data.mailboxes
    .filter((mailbox: InboxMailbox): boolean => mailbox.kind !== "mock")
    .map((mailbox: InboxMailbox): string => MAILBOX_NAMES[mailbox.kind]);
  if (real.length === 0) return undefined;
  return `Use the mock mailbox? ${real.join(" and ")}, their mail and sign-in are forgotten.`;
}

type DigestProps = CardSectionProps & { fetchInbox: () => void };

const SECONDS_PER_MINUTE = 60;

function Digest({ data, commands, fetchInbox }: DigestProps): ReactNode {
  const [isLocked, lock] = useLock();
  const fetchNow = (): void => {
    lock();
    fetchInbox();
  };
  return (
    <>
      <dl className="facts">
        <dt>Digest</dt>
        <dd>
          {data.digestAt}, checked every {Math.round(data.intervalS / SECONDS_PER_MINUTE)} min
        </dd>
        <dt>Keeps mail</dt>
        <dd>{data.keepDays} days</dd>
        <dt>Slack</dt>
        <dd>{data.slack ? "on" : "off"}</dd>
        <dt>Cost</dt>
        <dd>{money(data.costUsd, 3)}</dd>
      </dl>
      <div className="row">
        <CommandButton
          action={commands}
          command="/inbox mock"
          commandKey="mock"
          text="Use mock"
          confirmText={mockWarning(data)}
        />
        <CommandButton
          action={commands}
          command={data.on ? "/inbox off" : "/inbox on"}
          commandKey="on"
          text={data.on ? "Turn off" : "Turn on"}
        />
        <button type="button" className="primary" disabled={isLocked} onClick={fetchNow}>
          Fetch now
        </button>
      </div>
    </>
  );
}

function GmailSteps(): ReactNode {
  return (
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
        Paste both below, then press Sign in on the Gmail row. The browser opens on the machine that
        runs the server; tick both permissions.
      </li>
    </ol>
  );
}

function AddMailboxes({ data, commands }: CardSectionProps): ReactNode {
  const { busy, run, label } = commands;
  const addOutlook = async ([client, tenant]: string[]): Promise<boolean> => {
    const isReplacing = hasMailbox(data, "outlook");
    if (isReplacing && !window.confirm(withForgetWarning("Replace Outlook?"))) return false;
    return run(commandLine("/inbox", "outlook", client, tenant), "outlook");
  };
  const addGmail = async ([client, secret]: string[]): Promise<boolean> => {
    const isReplacing = hasMailbox(data, "gmail");
    if (isReplacing && !window.confirm(withForgetWarning("Replace Gmail?"))) return false;
    return run(commandLine("/inbox", "gmail", client, secret), "gmail");
  };
  return (
    <>
      <FieldForm
        fields={[
          { label: "Microsoft client id", placeholder: "Client id" },
          { label: "Microsoft tenant id", placeholder: "Tenant id" },
        ]}
        submit={label("outlook", hasMailbox(data, "outlook") ? "Replace Outlook" : "Add Outlook")}
        busy={!!busy}
        send={addOutlook}
      />
      <GmailSteps />
      <FieldForm
        fields={[
          { label: "Google client id", placeholder: "Google client id" },
          { label: "Gmail client secret", placeholder: "Client secret", type: "password" },
        ]}
        submit={label("gmail", hasMailbox(data, "gmail") ? "Replace Gmail" : "Add Gmail")}
        busy={!!busy}
        send={addGmail}
      />
    </>
  );
}

function Skipped({ data, commands }: CardSectionProps): ReactNode {
  const { busy, run, label } = commands;
  return (
    <>
      <h4>Skipped senders</h4>
      <ul className="card-list">
        {data.skip.length === 0 && <li className="none">None.</li>}
        {data.skip.map(
          (sender: string): ReactNode => (
            <li key={sender}>
              <span>{sender}</span>
              <div>
                <CommandButton
                  action={commands}
                  command={commandLine("/inbox", "unskip", sender)}
                  commandKey={`unskip ${sender}`}
                  text="Remove"
                />
              </div>
            </li>
          ),
        )}
      </ul>
      <FieldForm
        fields={[{ label: "Sender to skip", placeholder: "Sender to skip" }]}
        submit={label("skip", "Skip")}
        busy={!!busy}
        send={([sender]: string[]): Promise<boolean> =>
          run(commandLine("/inbox", "skip", sender), "skip")
        }
      />
      <FieldForm
        fields={[{ label: "Days to keep mail", placeholder: "Days to keep mail", type: "number" }]}
        submit={label("keep", "Keep")}
        busy={!!busy}
        send={([days]: string[]): Promise<boolean> =>
          run(commandLine("/inbox", "keep", days), "keep")
        }
      />
      <FieldForm
        fields={[
          { label: "Inbox Slack webhook", placeholder: "Slack webhook URL", type: "password" },
        ]}
        submit={label("slack", "Set Slack")}
        busy={!!busy}
        send={([webhook]: string[]): Promise<boolean> =>
          run(commandLine("/inbox", "slack", webhook), "slack")
        }
      >
        {data.slack && (
          <button
            type="button"
            disabled={!!busy}
            onClick={(): void => void run("/inbox slack off", "slack")}
          >
            Off
          </button>
        )}
      </FieldForm>
    </>
  );
}
