import { type FormEvent, type ReactNode, useState, type ChangeEvent } from "react";
import type { AreaReply, GitHostStatus, GitRemoteView, GitStatus } from "../../../src/core/wire.ts";
import { post } from "../api.ts";
import { HOSTS, tokenPage } from "../git_hosts.ts";
import { commandLine } from "../command_lines.ts";

type GitConnectProps = {
  host: GitHostStatus;
  remote: GitRemoteView | null;
  busy: boolean;
  done: () => void;
  cancel: (() => void) | null;
};

const SERVER_URL = /^https:\/\/[^/\s]+/i;

type TokenSender = {
  token: string;
  setToken: (token: string) => void;
  isSending: boolean;
  refusal: string;
  connect: () => Promise<void>;
};

function useTokenSender(
  provider: GitHostStatus["provider"],
  serverUrl: string,
  done: () => void,
): TokenSender {
  const [token, setToken] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [refusal, setRefusal] = useState("");
  const connect = async (): Promise<void> => {
    const trimmedToken = token.trim();
    if (!trimmedToken || isSending) return;
    setIsSending(true);
    const reply = await post<AreaReply<GitStatus | null>>("/api/git", {
      command: commandLine("/git", provider, trimmedToken, serverUrl),
    });
    setIsSending(false);
    if (reply.ok && reply.body.ok) {
      setToken("");
      setRefusal("");
      done();
      return;
    }
    setRefusal(reply.ok ? reply.body.reply : reply.error);
  };
  return { token, setToken, isSending, refusal, connect };
}

export default function GitConnect({
  host,
  remote,
  busy,
  done,
  cancel,
}: GitConnectProps): ReactNode {
  const { name, server } = HOSTS[host.provider];
  const [url, setUrl] = useState("");
  const serverUrl = url.trim().replace(/\/+$/, "");
  const base = SERVER_URL.test(serverUrl) ? serverUrl : host.url;
  const sender = useTokenSender(host.provider, serverUrl, done);
  const matchingRemote =
    remote?.provider === host.provider && remote.baseUrl === base ? remote : null;
  return (
    <div className="git-connect">
      <h4>{host.connected ? `A new token for ${name}` : `Connect ${name}`}</h4>
      <TokenSteps provider={host.provider} base={base} remote={matchingRemote} />
      <details>
        <summary>On {server}?</summary>
        <input
          type="url"
          autoComplete="off"
          placeholder={`https://${host.provider}.example.com`}
          aria-label={`${server} address`}
          value={url}
          onChange={(event: ChangeEvent<HTMLInputElement>): void => setUrl(event.target.value)}
        />
      </details>
      <TokenForm name={name} busy={busy} sender={sender} cancel={cancel} />
      {sender.refusal && (
        <p className="tab-reply" role="alert">
          {sender.refusal}
        </p>
      )}
    </div>
  );
}

type TokenFormProps = {
  name: string;
  busy: boolean;
  sender: TokenSender;
  cancel: (() => void) | null;
};

function TokenForm({ name, busy, sender, cancel }: TokenFormProps): ReactNode {
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void sender.connect();
  };
  return (
    <form onSubmit={submit}>
      <input
        type="password"
        autoComplete="off"
        placeholder={`${name} token`}
        aria-label={`${name} token`}
        value={sender.token}
        onChange={(event: ChangeEvent<HTMLInputElement>): void =>
          sender.setToken(event.target.value)
        }
      />
      <button className="primary" type="submit" disabled={busy || sender.isSending}>
        {sender.isSending ? "checking…" : `Connect ${name}`}
      </button>
      {cancel && (
        <button type="button" onClick={cancel}>
          Cancel
        </button>
      )}
    </form>
  );
}

function PageLink({ href, text }: { href: string; text: string }): ReactNode {
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {text}
    </a>
  );
}

type TokenStepsProps = {
  provider: GitHostStatus["provider"];
  base: string;
  remote: GitRemoteView | null;
};

function GithubTokenStep({ base, remote }: Omit<TokenStepsProps, "provider">): ReactNode {
  const owner = remote ? remote.projectPath.split("/")[0] : "";
  return (
    <li>
      <PageLink href={tokenPage("github", base, owner)} text="Make a token on GitHub" />: its name
      and the rights luxebots needs (contents, pull requests, issues and workflows, to write) are
      filled in. Under Repository access choose Only select repositories and pick{" "}
      {remote ? <code>{remote.projectPath}</code> : "the repos luxebots works on"}, then Generate
      token. A repo where you are an outside collaborator takes a{" "}
      <PageLink href={tokenPage("github", base, "", true)} text="classic token" /> instead.
    </li>
  );
}

function TokenSteps({ provider, base, remote }: TokenStepsProps): ReactNode {
  return (
    <ol>
      {provider === "github" ? (
        <GithubTokenStep base={base} remote={remote} />
      ) : (
        <li>
          <PageLink href={tokenPage("gitlab", base)} text="Make a token on GitLab" />: its name and
          the api scope are filled in. Pick an expiry date, then Create token.
        </li>
      )}
      <li>
        Paste it here. luxebots asks {HOSTS[provider].name} whose it is, then keeps it in{" "}
        <code>secrets.json</code> and never shows it again.
      </li>
    </ol>
  );
}
