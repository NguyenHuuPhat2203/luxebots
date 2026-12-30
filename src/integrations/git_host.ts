import type { GitProvider } from "../core/wire.ts";
import {
  type ConnectedHosts,
  type GitHost,
  PROVIDER_FACTS,
  PROVIDER_NAMES,
  type ProviderFacts,
  type RemoteRef,
  stripTrailingSlash,
} from "./git_contract.ts";
import { GitHubHost, githubAccount } from "./github_host.ts";
import { GitLabHost, gitlabAccount } from "./gitlab_host.ts";

export { FakeGitHost } from "./fake_git_host.ts";
export {
  type ConnectedHosts,
  type FailedRun,
  type GitHost,
  GitHostError,
  type HostComment,
  HostDownError,
  type HostIssue,
  isProvider,
  type MergeRequestHealth,
  type NewMergeRequest,
  PROVIDER_NAMES,
  type PushAuth,
  prLabel,
  prRef,
  type RemoteRef,
  scrubToken,
} from "./git_contract.ts";
export { GitHubHost } from "./github_host.ts";
export { GitLabHost } from "./gitlab_host.ts";

interface Provider extends ProviderFacts {
  account(baseUrl: string, token: string, fetchFn: typeof fetch): Promise<string>;
  host(remote: RemoteRef, token: string, fetchFn: typeof fetch): GitHost;
}

export const PROVIDERS: Record<GitProvider, Provider> = {
  gitlab: {
    ...PROVIDER_FACTS.gitlab,
    account: gitlabAccount,
    host: ({ baseUrl, projectPath }: RemoteRef, token: string, fetchFn: typeof fetch): GitHost =>
      new GitLabHost({ baseUrl, projectPath, token, fetchFn }),
  },
  github: {
    ...PROVIDER_FACTS.github,
    account: githubAccount,
    host: ({ baseUrl, projectPath }: RemoteRef, token: string, fetchFn: typeof fetch): GitHost =>
      new GitHubHost({ baseUrl, projectPath, token, fetchFn }),
  },
};

export const realHosts = (fetchFn: typeof fetch = fetch): ConnectedHosts => ({
  account: (provider: GitProvider, baseUrl: string, token: string): Promise<string> =>
    PROVIDERS[provider].account(baseUrl, token, fetchFn),
  host: (remote: RemoteRef, token: string): GitHost =>
    PROVIDERS[remote.provider].host(remote, token, fetchFn),
  gitUrl: (remote: RemoteRef): string =>
    `${stripTrailingSlash(remote.baseUrl)}/${remote.projectPath}.git`,
});

function cleanProjectPath(rawPath: string): string | null {
  const cleaned: string = rawPath
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "");
  const parts: string[] = cleaned.split("/").filter((part) => part !== "");
  if (parts.length < 2 || parts.some((part) => part === "." || part === "..")) return null;
  return parts.join("/");
}

interface ParsedRemote {
  readonly hostname: string;
  readonly port: string;
  readonly origin: string | null;
  readonly projectPath: string;
}

function splitRemoteUrl(remoteUrl: string): ParsedRemote | null {
  const trimmed: string = remoteUrl.trim();
  if (!trimmed) return null;
  const scpLike: RegExpExecArray | null = /^(?:[^@\s/]+@)?([^:/\s]+):(.+)$/.exec(trimmed);
  if (scpLike && !trimmed.includes("://")) {
    const projectPath: string | null = cleanProjectPath(scpLike[2]);
    if (!projectPath) return null;
    return { hostname: scpLike[1].toLowerCase(), port: "", origin: null, projectPath };
  }
  return splitStandardUrl(trimmed);
}

function urlOrNull(text: string): URL | null {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

function splitStandardUrl(text: string): ParsedRemote | null {
  const url: URL | null = urlOrNull(text);
  if (!url?.hostname) return null;
  const projectPath: string | null = cleanProjectPath(url.pathname);
  if (!projectPath) return null;
  const isHttp: boolean = url.protocol === "http:" || url.protocol === "https:";
  const origin: string | null = isHttp ? `${url.protocol}//${url.host.toLowerCase()}` : null;
  return {
    hostname: url.hostname.toLowerCase(),
    port: isHttp ? url.port : "",
    origin,
    projectPath,
  };
}

function isAtAddress(remote: ParsedRemote, address: string): boolean {
  const url: URL | null = urlOrNull(address);
  if (url?.hostname.toLowerCase() !== remote.hostname) return false;
  return remote.origin === null || url.port === remote.port;
}

function connectedMatch(
  remote: ParsedRemote,
  configured: Partial<Record<GitProvider, string>>,
): RemoteRef | null {
  for (const provider of PROVIDER_NAMES) {
    const address: string | undefined = configured[provider];
    if (!address || !isAtAddress(remote, address)) continue;
    return { provider, baseUrl: stripTrailingSlash(address), projectPath: remote.projectPath };
  }
  return null;
}

function publicMatch({ hostname, projectPath }: ParsedRemote): RemoteRef | null {
  for (const provider of PROVIDER_NAMES) {
    const { url } = PROVIDER_FACTS[provider];
    if (hostname === new URL(url).hostname) return { provider, baseUrl: url, projectPath };
  }
  return null;
}

function selfHostedGitLabMatch({ hostname, origin, projectPath }: ParsedRemote): RemoteRef | null {
  if (!hostname.includes("gitlab")) return null;
  return { provider: "gitlab", baseUrl: origin ?? `https://${hostname}`, projectPath };
}

export function parseRemote(
  remoteUrl: string,
  configured: Partial<Record<GitProvider, string>> = {},
): RemoteRef | null {
  const remote: ParsedRemote | null = splitRemoteUrl(remoteUrl);
  if (!remote) return null;
  return connectedMatch(remote, configured) ?? publicMatch(remote) ?? selfHostedGitLabMatch(remote);
}
