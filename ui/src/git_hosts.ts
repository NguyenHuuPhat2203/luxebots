import type { GitHostStatus, GitProvider, GitStatus } from "../../src/core/wire.ts";

export const HOSTS: Record<GitProvider, { name: string; request: string; server: string }> = {
  github: { name: "GitHub", request: "pull request", server: "GitHub Enterprise" },
  gitlab: { name: "GitLab", request: "merge request", server: "self-managed GitLab" },
};

const TOKEN_NAME: string = "luxebots";
const TOKEN_NOTE: string =
  "luxebots: push feature branches, open requests to merge, answer @luxebots";
const WRITE_RIGHTS: readonly string[] = ["contents", "pull_requests", "issues", "workflows"];
const CI_READ_RIGHT: string = "actions";

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

export function shipsThrough(status: GitStatus): GitHostStatus | null {
  const { remote } = status;
  if (remote === null) return null;
  return (
    status.hosts.find(
      (host: GitHostStatus): boolean =>
        host.provider === remote.provider &&
        host.connected &&
        originOf(host.url) === originOf(remote.baseUrl),
    ) ?? null
  );
}

function gitlabTokenPage(base: string): string {
  const query: URLSearchParams = new URLSearchParams({
    name: TOKEN_NAME,
    description: TOKEN_NOTE,
    scopes: "api",
  });
  return `${base}/-/user_settings/personal_access_tokens?${query}`;
}

function fineGrainedTokenPage(base: string, owner: string): string {
  const query: URLSearchParams = new URLSearchParams({ name: TOKEN_NAME, description: TOKEN_NOTE });
  if (owner) query.set("target_name", owner);
  for (const right of WRITE_RIGHTS) query.set(right, "write");
  query.set(CI_READ_RIGHT, "read");
  return `${base}/settings/personal-access-tokens/new?${query}`;
}

export function tokenPage(provider: GitProvider, url: string, owner = "", classic = false): string {
  const base: string = url.replace(/\/+$/, "");
  if (provider === "gitlab") return gitlabTokenPage(base);
  if (classic) return `${base}/settings/tokens/new?scopes=repo,workflow&description=${TOKEN_NAME}`;
  return fineGrainedTokenPage(base, owner);
}
