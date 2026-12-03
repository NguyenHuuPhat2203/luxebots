import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FakeGitHost,
  GitHostError,
  GitHubHost,
  GitLabHost,
  parseRemote,
  scrubToken,
} from "../src/integrations/git_host.ts";

test("test_parseRemote_handles_gitlab_subgroups_github_and_self_hosted_urls", () => {
  assert.deepEqual(parseRemote("git@gitlab.com:team/sub/api.git"), {
    provider: "gitlab",
    baseUrl: "https://gitlab.com",
    projectPath: "team/sub/api",
  });
  assert.deepEqual(parseRemote("https://github.com/acme/web.git"), {
    provider: "github",
    baseUrl: "https://github.com",
    projectPath: "acme/web",
  });
  // Self-hosted GitLab whose domain does not contain "gitlab", with custom port
  assert.deepEqual(
    parseRemote("ssh://git@code.corp.local:2222/platform/core/svc.git", {
      gitlab: "https://code.corp.local",
    }),
    {
      provider: "gitlab",
      baseUrl: "https://code.corp.local",
      projectPath: "platform/core/svc",
    },
  );
  assert.deepEqual(
    parseRemote("https://code.corp.local:8443/platform/core/svc.git", {
      gitlab: "https://code.corp.local:8443",
    }),
    {
      provider: "gitlab",
      baseUrl: "https://code.corp.local:8443",
      projectPath: "platform/core/svc",
    },
  );
  assert.equal(parseRemote("https://unknown.example/foo/bar.git"), null);
});

test("test_gitlab_host_encodes_subgroup_path_creates_and_polls_mr_without_leaking_token", async () => {
  const token = "glpat-super-secret-12345";
  const calls: { url: string; method: string; headers: Record<string, string>; body?: string }[] =
    [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    calls.push({ url, method, headers, body: init?.body ? String(init.body) : undefined });
    if (url.endsWith("/api/v4/user")) {
      return new Response(JSON.stringify({ username: "alice" }), { status: 200 });
    }
    if (url.includes("/merge_requests?state=opened")) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (method === "POST" && url.endsWith("/merge_requests")) {
      return new Response(
        JSON.stringify({
          iid: 17,
          web_url: "https://code.corp.local/team/sub/api/-/merge_requests/17",
          state: "opened",
          source_branch: "luxebots/abcd1234-a1b2",
          target_branch: "main",
        }),
        { status: 201 },
      );
    }
    if (url.endsWith("/merge_requests/17")) {
      return new Response(
        JSON.stringify({
          iid: 17,
          web_url: "https://code.corp.local/team/sub/api/-/merge_requests/17",
          state: "merged",
          source_branch: "luxebots/abcd1234-a1b2",
          target_branch: "main",
          merged_by: { username: "owner" },
          merged_at: "2026-12-03T11:00:00Z",
          merge_commit_sha: "deadbeef1234",
        }),
        { status: 200 },
      );
    }
    return new Response(`bad token ${token}`, { status: 401 });
  };

  const host = new GitLabHost("https://code.corp.local", "team/sub/api", token, fakeFetch);
  assert.deepEqual(await host.verify(), { user: "alice" });
  assert.equal(await host.findOpenPR("luxebots/abcd1234-a1b2", "main"), null);
  const pr = await host.createPR({
    branch: "luxebots/abcd1234-a1b2",
    base: "main",
    title: "Add 2FA",
    body: "Spec summary",
    draft: true,
    labels: ["luxebots", "feature"],
  });
  assert.equal(pr.number, 17);
  assert.equal(pr.state, "open");
  assert.ok(calls[2].url.includes("/projects/team%2Fsub%2Fapi/merge_requests"));
  assert.equal(calls[2].headers["private-token"], token);
  const posted = JSON.parse(calls[2].body as string);
  assert.equal(posted.title, "Draft: Add 2FA");
  assert.equal(posted.labels, "luxebots,feature");
  assert.equal(posted.remove_source_branch, true);

  const merged = await host.getPR(17);
  assert.equal(merged.state, "merged");
  assert.equal(merged.merged_by, "owner");
  assert.equal(merged.merge_commit, "deadbeef1234");

  // Token redaction on error
  await assert.rejects(
    () => host.getPR(999),
    (e: unknown) => {
      assert.ok(e instanceof GitHostError);
      assert.equal(e.status, 401);
      assert.equal(e.transient, false);
      assert.ok(!e.message.includes(token));
      return true;
    },
  );
  assert.ok(!scrubToken(`err ${token} ok`, token).includes(token));
});

test("test_github_host_creates_labels_and_detects_merged_vs_closed_and_5xx_transient", async () => {
  const token = "ghp_secret999";
  const calls: string[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url}`);
    if (url.endsWith("/user"))
      return new Response(JSON.stringify({ login: "bob" }), { status: 200 });
    if (method === "POST" && url.endsWith("/pulls")) {
      return new Response(
        JSON.stringify({
          number: 42,
          html_url: "https://github.com/acme/web/pull/42",
          state: "open",
          merged: false,
          head: { ref: "luxebots/f1-aaaa" },
          base: { ref: "main" },
        }),
        { status: 201 },
      );
    }
    if (method === "POST" && url.endsWith("/issues/42/labels")) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (url.endsWith("/pulls/42")) {
      return new Response(
        JSON.stringify({
          number: 42,
          html_url: "https://github.com/acme/web/pull/42",
          state: "closed",
          merged: false,
          merged_at: null,
          head: { ref: "luxebots/f1-aaaa" },
          base: { ref: "main" },
        }),
        { status: 200 },
      );
    }
    return new Response("upstream timeout", { status: 502 });
  };
  const host = new GitHubHost("https://github.com", "acme/web", token, fakeFetch);
  assert.deepEqual(await host.verify(), { user: "bob" });
  const pr = await host.createPR({
    branch: "luxebots/f1-aaaa",
    base: "main",
    title: "Fix bug",
    body: "Details",
    labels: ["luxebots"],
  });
  assert.equal(pr.number, 42);
  assert.ok(
    calls.some((c) => c.startsWith("POST https://api.github.com/repos/acme/web/issues/42/labels")),
  );
  const closed = await host.getPR(42);
  assert.equal(closed.state, "closed");

  await assert.rejects(
    () => host.getPR(500),
    (e: unknown) => e instanceof GitHostError && e.status === 502 && e.transient === true,
  );
});

test("test_fake_git_host_tracks_open_merged_closed_and_findOpenPR", async () => {
  const fake = new FakeGitHost("gitlab");
  const pr = await fake.createPR({ branch: "b1", base: "main", title: "T", body: "B" });
  assert.equal((await fake.findOpenPR("b1", "main"))?.number, pr.number);
  fake.markMerged(pr.number, "owner", "abc123");
  assert.equal((await fake.getPR(pr.number)).state, "merged");
  assert.equal(await fake.findOpenPR("b1", "main"), null);
});

test("test_git_host_rejects_traversal_paths_port_mismatch_and_non_http_pr_urls", async () => {
  // Path traversal segments rejected
  assert.equal(parseRemote("https://gitlab.com/team/../secret.git"), null);
  // HTTP/HTTPS remote port mismatch must not match a configured self-hosted host on another port
  assert.equal(
    parseRemote("https://code.corp.local:9999/team/repo.git", {
      gitlab: "https://code.corp.local:8443",
    }),
    null,
  );
  // Non-http(s) web_url from API (e.g. javascript:) is sanitized to empty string, and GitHub label error does not fail PR creation
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "POST" && url.endsWith("/pulls")) {
      return new Response(
        JSON.stringify({
          number: 9,
          html_url: "javascript:alert(1)",
          state: "open",
          merged: false,
          head: { ref: "luxebots/f1-aaaa" },
          base: { ref: "main" },
        }),
        { status: 201 },
      );
    }
    return new Response("forbidden", { status: 403 });
  };
  const gh = new GitHubHost("https://github.com", "acme/web", "ghp_tok", fakeFetch);
  const pr = await gh.createPR({
    branch: "luxebots/f1-aaaa",
    base: "main",
    title: "Safe URL",
    body: "Body",
    labels: ["luxebots"],
  });
  assert.equal(pr.number, 9);
  assert.equal(pr.url, "");
});
