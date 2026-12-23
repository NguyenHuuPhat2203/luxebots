// What the Git hosting card knows of GitHub and GitLab, pure so node's tests check it.

import type { GitHostStatus, GitProvider, GitStatus } from "../../src/core/wire.ts";

/** A host's name, what it calls a request to merge, and the field of an address of its own server. */
export const HOSTS: Record<GitProvider, { name: string; request: string; server: string }> = {
  github: { name: "GitHub", request: "pull request", server: "GitHub Enterprise" },
  gitlab: { name: "GitLab", request: "merge request", server: "self-managed GitLab" },
};

const NOTE = "luxebots: push feature branches, open requests to merge, answer @luxebots";

const origin = (url: string): string => {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
};

/** The connected host this repo's remote is on: features ship only through it (null: none). */
export function shipsThrough(s: GitStatus): GitHostStatus | null {
  const r = s.remote;
  if (r === null) return null;
  return (
    s.hosts.find(
      (h) => h.provider === r.provider && h.connected && origin(h.url) === origin(r.base_url),
    ) ?? null
  );
}

/** The page of the host at `url` that makes a token for luxebots, its name and the rights it needs filled in. GitHub's
 *  is a fine-grained token owned by `owner` when given; `classic` is its older kind, the one a repo where its human is
 *  an outside collaborator takes. */
export function tokenPage(provider: GitProvider, url: string, owner = "", classic = false): string {
  const base = url.replace(/\/+$/, "");
  if (provider === "gitlab") {
    const q = new URLSearchParams({ name: "luxebots", description: NOTE, scopes: "api" });
    return `${base}/-/user_settings/personal_access_tokens?${q}`;
  }
  if (classic) return `${base}/settings/tokens/new?scopes=repo,workflow&description=luxebots`;
  const q = new URLSearchParams({ name: "luxebots", description: NOTE });
  if (owner) q.set("target_name", owner);
  for (const right of ["contents", "pull_requests", "issues", "workflows"]) q.set(right, "write");
  q.set("actions", "read"); // whether the CI of a pull request passed
  return `${base}/settings/personal-access-tokens/new?${q}`;
}
