import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { FakeGitHost } from "../src/integrations/fake_git_host.ts";
import {
  GitHostError,
  type HostComment,
  HostDownError,
  type MergeRequestHealth,
  prLabel,
  prRef,
  type RemoteRef,
  scrubToken,
} from "../src/integrations/git_contract.ts";
import { parseRemote, realHosts } from "../src/integrations/git_host.ts";
import { GitHubHost } from "../src/integrations/github_host.ts";
import { GitLabHost } from "../src/integrations/gitlab_host.ts";

const gitlabRemote = (baseUrl: string, projectPath: string): RemoteRef => ({
  provider: "gitlab",
  baseUrl,
  projectPath,
});
const githubRemote = (projectPath: string): RemoteRef => ({
  provider: "github",
  baseUrl: "https://github.com",
  projectPath,
});

test("test_parseRemote_reads_a_remote_of_each_host_by_its_name_or_by_the_address_it_was_told_of", () => {
  const CASES: [string, Record<string, string> | undefined, unknown][] = [
    [
      "git@gitlab.com:team/sub/api.git",
      undefined,
      gitlabRemote("https://gitlab.com", "team/sub/api"),
    ],
    ["https://github.com/acme/web.git", undefined, githubRemote("acme/web")],

    [
      "git@gitlab.corp.local:team/api.git",
      undefined,
      gitlabRemote("https://gitlab.corp.local", "team/api"),
    ],
    [
      "https://gitlab.corp.local:8443/team/api.git",
      undefined,
      gitlabRemote("https://gitlab.corp.local:8443", "team/api"),
    ],

    [
      "ssh://git@code.corp.local:2222/platform/core/svc.git",
      { gitlab: "https://code.corp.local" },
      gitlabRemote("https://code.corp.local", "platform/core/svc"),
    ],
    [
      "https://code.corp.local:8443/platform/core/svc.git",
      { gitlab: "https://code.corp.local:8443" },
      gitlabRemote("https://code.corp.local:8443", "platform/core/svc"),
    ],
    [
      "git@ghe.corp.local:team/app.git",
      { github: "https://ghe.corp.local" },
      { provider: "github", baseUrl: "https://ghe.corp.local", projectPath: "team/app" },
    ],

    ["https://github.com/acme/web", undefined, githubRemote("acme/web")],
    ["https://github.com/acme/web/", undefined, githubRemote("acme/web")],
    ["git@github.com:acme/web.git", undefined, githubRemote("acme/web")],
    ["ssh://git@github.com/acme/web.git", undefined, githubRemote("acme/web")],
    ["https://user:pw@github.com/acme/web.git", undefined, githubRemote("acme/web")],
    ["https://GitHub.com/acme/web.git", undefined, githubRemote("acme/web")],
    ["https://github.com/acme/web.git?x=1", undefined, githubRemote("acme/web")],
    ["https://gitlab.com/a/b/c/d.git", undefined, gitlabRemote("https://gitlab.com", "a/b/c/d")],
    ["https://github.com/acme/ü.git", undefined, githubRemote("acme/%C3%BC")],

    ["https://unknown.example/foo/bar.git", undefined, null],
    ["https://gitlab.com/team/../secret.git", undefined, null],
    ["git@gitlab.com:team/./x.git", undefined, null],
    ["https://gitlab.com//x.git", undefined, null],

    [
      "https://code.corp.local:9999/team/repo.git",
      { gitlab: "https://code.corp.local:8443" },
      null,
    ],

    [
      "https://github.com/acme/web.git",
      { gitlab: "https://code.corp.local" },
      githubRemote("acme/web"),
    ],

    ["https://code.corp.local/team/repo.git", { gitlab: "not a url" }, null],

    [
      "git@code.corp.local:team/repo.git",
      { gitlab: "https://code.corp.local:8443" },
      gitlabRemote("https://code.corp.local:8443", "team/repo"),
    ],

    [
      "https://code.corp.local/team/repo.git",
      { gitlab: "https://code.corp.local", github: "https://code.corp.local" },
      gitlabRemote("https://code.corp.local", "team/repo"),
    ],
    [
      "https://code.corp.local/team/repo.git",
      { github: "https://code.corp.local/" },
      { provider: "github", baseUrl: "https://code.corp.local", projectPath: "team/repo" },
    ],
    ["", undefined, null],
    ["not a url", undefined, null],
    ["https://github.com/acme", undefined, null],
    ["file:///tmp/x.git", undefined, null],
    ["/tmp/x.git", undefined, null],
  ];
  for (const [remote, configured, want] of CASES) {
    assert.deepEqual(parseRemote(remote, configured), want, JSON.stringify([remote, configured]));
  }

  assert.equal(prRef("gitlab", 12), "!12");
  assert.equal(prRef("github", 12), "#12");
  assert.equal(prLabel("gitlab", 12), "MR !12");
  assert.equal(prLabel("github", 12), "PR #12");
  assert.equal(prRef("gitlab", 0), "!0");
  assert.equal(prLabel("github", 0), "PR #0");
});

interface FakeGitLab {
  readonly host: GitLabHost;
  readonly calls: { url: string; method: string; headers: Record<string, string>; body?: string }[];
  readonly fetchFn: typeof fetch;
}

function gitlab(token: string): FakeGitLab {
  const calls: { url: string; method: string; headers: Record<string, string>; body?: string }[] =
    [];
  const fetchFn: typeof fetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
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
  const host = new GitLabHost({
    baseUrl: "https://code.corp.local",
    projectPath: "team/sub/api",
    token,
    fetchFn,
  });
  return { host, calls, fetchFn };
}

const GITLAB_TOKEN = "glpat-super-secret-12345";

test("test_a_gitlab_host_names_the_account_finds_creates_and_reads_merge_requests_and_never_holds_the_token_in_an_error", async () => {
  const { host, calls, fetchFn } = gitlab(GITLAB_TOKEN);
  const user = await realHosts(fetchFn).account("gitlab", "https://code.corp.local", GITLAB_TOKEN);
  assert.equal(user, "alice");
  assert.equal(calls[0].url, "https://code.corp.local/api/v4/user");
  assert.equal(calls[0].headers["private-token"], GITLAB_TOKEN);

  assert.equal(await host.findOpenMergeRequest("luxebots/abcd1234-a1b2", "main"), null);

  const request = await host.openMergeRequest({
    branch: "luxebots/abcd1234-a1b2",
    base: "main",
    title: "Add 2FA",
    body: "Spec summary",
    draft: true,
    labels: ["luxebots", "feature"],
  });
  assert.equal(request.number, 17);
  assert.equal(request.ref, "!17");
  assert.equal(request.state, "open");
  const post = calls.find((call) => call.method === "POST");
  assert.ok(post);
  const posted = JSON.parse(post.body as string);
  assert.equal(posted.title, "Draft: Add 2FA");
  assert.equal(posted.labels, "luxebots,feature");
  assert.equal(posted.remove_source_branch, true);

  assert.ok(post.url.includes("/projects/team%2Fsub%2Fapi/merge_requests"));
  assert.equal(post.headers["private-token"], GITLAB_TOKEN);

  await host.openMergeRequest({
    branch: "luxebots/abcd1234-a1b2",
    base: "main",
    title: "T",
    body: "B",
  });
  const plain = JSON.parse(calls.filter((call) => call.method === "POST").at(-1)?.body as string);
  assert.equal(plain.title, "T");
  assert.ok(!plain.labels);

  const merged = await host.mergeRequest(17);
  assert.equal(merged.state, "merged");
  assert.equal(merged.mergedBy, "owner");
  assert.equal(merged.mergeCommit, "deadbeef1234");

  await assert.rejects(
    () => host.mergeRequest(999),
    (error: unknown) => {
      assert.ok(error instanceof GitHostError);
      assert.equal(error.status, 401);
      assert.equal(error.transient, false);
      assert.ok(!error.message.includes(GITLAB_TOKEN));
      return true;
    },
  );

  assert.ok(!scrubToken(`err ${GITLAB_TOKEN} ok`, GITLAB_TOKEN).includes(GITLAB_TOKEN));
  assert.equal(scrubToken("", GITLAB_TOKEN), "");
  assert.equal(
    scrubToken(`${GITLAB_TOKEN} and ${GITLAB_TOKEN}`, GITLAB_TOKEN),
    "[redacted] and [redacted]",
  );
  assert.equal(scrubToken("abc", ""), "abc");
});

interface FakeGitHub {
  readonly host: GitHubHost;
  readonly calls: string[];
  readonly fetchFn: typeof fetch;
}

function github(): FakeGitHub {
  const calls: string[] = [];
  const fetchFn: typeof fetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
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
  const host = new GitHubHost({
    baseUrl: "https://github.com",
    projectPath: "acme/web",
    token: "ghp_secret999",
    fetchFn,
  });
  return { host, calls, fetchFn };
}

const withHostileUrl = (): GitHubHost => {
  const fetchFn: typeof fetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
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
  return new GitHubHost({
    baseUrl: "https://github.com",
    projectPath: "acme/web",
    token: "ghp_tok",
    fetchFn,
  });
};

test("test_a_github_host_names_the_account_labels_a_new_pr_tells_closed_from_merged_and_survives_a_hostile_page_or_a_label_error", async () => {
  const { host, calls, fetchFn } = github();
  assert.equal(await realHosts(fetchFn).account("github", "https://github.com", "ghp_s"), "bob");

  const request = await host.openMergeRequest({
    branch: "luxebots/f1-aaaa",
    base: "main",
    title: "Fix bug",
    body: "Details",
    labels: ["luxebots"],
  });
  assert.equal(request.number, 42);
  assert.equal(request.ref, "#42");
  assert.ok(
    calls.some((call) =>
      call.startsWith("POST https://api.github.com/repos/acme/web/issues/42/labels"),
    ),
  );

  const closed = await host.mergeRequest(42);
  assert.equal(closed.state, "closed");
  assert.equal(closed.mergedBy, null);

  await assert.rejects(
    () => host.mergeRequest(500),
    (error: unknown) =>
      error instanceof GitHostError && error.status === 502 && error.transient === true,
  );

  const refused: typeof fetch = async () =>
    new Response(JSON.stringify({ message: "Bad credentials", status: "401" }), { status: 401 });
  await assert.rejects(
    realHosts(refused).account("github", "https://github.com", "ghp_wrong"),
    (error: Error) => error.message === "GitHub HTTP 401: Bad credentials",
  );

  const HOSTILE = { branch: "luxebots/f1-aaaa", base: "main", title: "Safe URL", body: "Body" };
  const hostile = await withHostileUrl().openMergeRequest({ ...HOSTILE, labels: ["luxebots"] });
  assert.equal(hostile.url, "");
  assert.equal(hostile.number, 9);
  assert.equal(
    (await withHostileUrl().openMergeRequest({ ...HOSTILE, labels: ["a", "b"] })).number,
    9,
  );
});

test("test_a_host_that_gives_no_answer_is_a_transient_error_and_a_redirect_is_not_followed", async () => {
  const down: typeof fetch = async () => {
    throw new Error("connect ECONNREFUSED");
  };
  await assert.rejects(
    () =>
      new GitHubHost({
        baseUrl: "https://github.com",
        projectPath: "acme/web",
        token: "ghp_tok",
        fetchFn: down,
      }).mergeRequest(1),
    (error: unknown) => error instanceof HostDownError && error.transient === true,
  );

  let seen = 0;
  const server = createServer((_request, response) => {
    seen++;
    response.writeHead(302, { location: "http://127.0.0.1:1/elsewhere" });
    response.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const host = new GitLabHost({
      baseUrl: base,
      projectPath: "team/api",
      token: "glpat-tok",
      fetchFn: fetch,
    });
    await assert.rejects(
      () => host.mergeRequest(1),
      (error: unknown) =>
        error instanceof GitHostError &&
        !(error instanceof HostDownError) &&
        !error.transient &&
        error.message.includes(
          "answered with a redirect: the project moved, update the repo's remote",
        ),
    );
    assert.equal(seen, 1);
  } finally {
    server.close();
  }
});

test("test_the_fake_git_host_finds_an_open_request_by_its_branch_and_no_longer_once_it_is_merged_or_closed", async () => {
  const fake = new FakeGitHost("gitlab");
  assert.equal(await fake.hosts().account("gitlab", "https://x", "t"), "tester");
  const own = new FakeGitHost("github", {
    baseUrl: "https://ghe.corp.local/",
    projectPath: "acme/web",
    user: "bob",
  });
  assert.equal(await own.hosts().account("github", "https://x", "t"), "bob");
  const ghe = await own.openMergeRequest({ branch: "b1", base: "main", title: "T", body: "B" });
  assert.equal(ghe.url, "https://ghe.corp.local/acme/web/pull/1");
  assert.equal(ghe.ref, "#1");
  const request = await fake.openMergeRequest({
    branch: "b1",
    base: "main",
    title: "T",
    body: "B",
  });
  assert.equal((await fake.findOpenMergeRequest("b1", "main"))?.number, request.number);
  assert.equal(await fake.findOpenMergeRequest("other", "main"), null);

  fake.markMerged(request.number, { mergedBy: "owner", mergeCommit: "abc123" });
  assert.equal((await fake.mergeRequest(request.number)).state, "merged");
  assert.equal(await fake.findOpenMergeRequest("b1", "main"), null);

  const second = await fake.openMergeRequest({ branch: "b2", base: "main", title: "T", body: "B" });
  fake.markClosed(second.number);
  assert.equal((await fake.mergeRequest(second.number)).state, "closed");
  assert.equal(await fake.findOpenMergeRequest("b2", "main"), null);
});

type Route = [pattern: RegExp, status: number, body: unknown];

interface Routed {
  readonly fetchFn: typeof fetch;
  readonly calls: { url: string; method: string; body?: string }[];
}

function routed(routes: Route[]): Routed {
  const calls: { url: string; method: string; body?: string }[] = [];
  const fetchFn: typeof fetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = String(input);
    calls.push({
      url,
      method: init?.method ?? "GET",
      body: init?.body ? String(init.body) : undefined,
    });
    const hit = routes.find(([pattern]) => pattern.test(url));
    if (!hit) return new Response("no route", { status: 500 });
    return new Response(JSON.stringify(hit[2]), { status: hit[1] });
  };
  return { fetchFn, calls };
}

const SINCE = "2026-12-04T10:00:00Z";
const alice = { login: "alice", id: 1 };

const commentBy = (author: string, association: string | null): HostComment => ({
  id: "ic:1",
  number: 5,
  target: "issue",
  author,
  authorId: 1,
  association,
  body: "@luxebots",
  createdAt: SINCE,
  review: null,
  url: "",
});

test("test_github_reads_comments_oldest_first_checks_who_may_write_and_reads_an_issue_and_replies_on_the_issues_conversation_for_a_pr_too", async () => {
  const { fetchFn, calls } = routed([
    [
      /issues\/comments\?/,
      200,
      [
        {
          id: 11,
          html_url: "https://github.com/acme/web/pull/5#issuecomment-11",
          issue_url: "https://api.github.com/repos/acme/web/issues/5",
          user: alice,
          author_association: "OWNER",
          body: "@luxebots on the PR",
          created_at: "2026-12-04T10:00:30Z",
        },
        {
          id: 12,
          html_url: "https://github.com/acme/web/issues/3#issuecomment-12",
          issue_url: "https://api.github.com/repos/acme/web/issues/3",
          user: { login: "bob", id: 2 },
          author_association: "NONE",
          body: "@luxebots on an issue",
          created_at: "2026-12-04T10:02:00Z",
        },
      ],
    ],
    [
      /pulls\/comments\?/,
      200,
      [
        {
          id: 21,
          html_url: "https://github.com/acme/web/pull/5#discussion_r21",
          pull_request_url: "https://api.github.com/repos/acme/web/pulls/5",
          user: alice,
          author_association: "OWNER",
          body: "a line comment",
          path: "src/a.ts",
          line: null,
          original_line: 12,
          pull_request_review_id: 32,
          created_at: "2026-12-04T10:01:00Z",
        },
        {
          id: 22,
          pull_request_url: "https://api.github.com/repos/acme/web/pulls/5",
          user: alice,
          body: "rename this",
          pull_request_review_id: 31,
          created_at: "2026-12-04T10:02:30Z",
        },
      ],
    ],
    [
      /pulls\/5\/reviews\/31\/comments/,
      200,
      [
        { path: "src/a.ts", line: 3, body: "rename this" },
        { path: "đường dẫn/b.ts", line: null, body: "why?" },
      ],
    ],
    [
      /pulls\/5\/reviews/,
      200,
      [
        {
          id: 31,
          html_url: "https://github.com/acme/web/pull/5#pullrequestreview-31",
          user: alice,
          author_association: "OWNER",
          body: null,
          state: "CHANGES_REQUESTED",
          submitted_at: "2026-12-04T10:03:00Z",
        },
        {
          id: 32,
          user: alice,
          author_association: "OWNER",
          body: "old",
          state: "APPROVED",
          submitted_at: "2026-12-04T09:00:00Z",
        },
      ],
    ],
    [
      /\/issues\/7$/,
      200,
      { title: "Add login", body: null, html_url: "https://github.com/acme/web/issues/7" },
    ],
    [/\/issues\/\d+\/comments$/, 201, {}],
  ]);
  const host = new GitHubHost({
    baseUrl: "https://github.com",
    projectPath: "acme/web",
    token: "ghp_tok",
    fetchFn,
  });
  const found = await host.comments(SINCE, [5]);

  assert.deepEqual(
    found.map((call) => [call.id, call.target, call.number, call.review]),
    [
      ["ic:11", "pr", 5, null],
      ["rc:21", "pr", 5, null],
      ["ic:12", "issue", 3, null],
      ["rv:31", "pr", 5, "changes_requested"],
    ],
  );
  assert.equal(found[0].author, "alice");
  assert.equal(found[0].authorId, 1);
  assert.equal(found[0].association, "OWNER");

  assert.equal(found[1].body, "`src/a.ts:12`: a line comment");
  assert.equal(found[3].body, "`src/a.ts:3`: rename this\n`đường dẫn/b.ts`: why?");
  assert.deepEqual(
    calls.map((call) => call.url),
    [
      `https://api.github.com/repos/acme/web/issues/comments?since=${encodeURIComponent(SINCE)}&sort=created&direction=asc&per_page=100`,
      `https://api.github.com/repos/acme/web/pulls/comments?since=${encodeURIComponent(SINCE)}&sort=created&direction=asc&per_page=100`,
      "https://api.github.com/repos/acme/web/pulls/5/reviews?per_page=100",
      "https://api.github.com/repos/acme/web/pulls/5/reviews/31/comments?per_page=100",
    ],
  );

  calls.length = 0;
  assert.deepEqual(await host.issue(7), {
    title: "Add login",
    body: "",
    url: "https://github.com/acme/web/issues/7",
  });
  await host.comment(7, "issue", "hello");
  await host.comment(5, "pr", "on the pr");
  assert.deepEqual(
    calls.slice(1).map((call) => [call.method, call.url, call.body]),
    [
      ["POST", "https://api.github.com/repos/acme/web/issues/7/comments", '{"body":"hello"}'],
      ["POST", "https://api.github.com/repos/acme/web/issues/5/comments", '{"body":"on the pr"}'],
    ],
  );
});

test("test_github_canWrite_needs_a_member_association_and_a_write_permission_and_passes_on_an_error_that_is_not_a_missing_user", async () => {
  const permissions: Record<string, unknown> = {
    writer: { permission: "write" },
    maintainer: { permission: "read", role_name: "maintain" },
    reader: { permission: "read", role_name: "read" },
  };
  const calls: string[] = [];
  const fetchFn: typeof fetch = async (input: string | URL | Request): Promise<Response> => {
    const url = String(input);
    calls.push(url);
    const login = /collaborators\/([^/]+)\/permission/.exec(url)?.[1] ?? "";
    const body = permissions[login];
    return body
      ? new Response(JSON.stringify(body), { status: 200 })
      : new Response("{}", { status: 404 });
  };
  const host = new GitHubHost({
    baseUrl: "https://github.com",
    projectPath: "acme/web",
    token: "ghp_tok",
    fetchFn,
  });

  assert.equal(await host.canWrite(commentBy("writer", "COLLABORATOR")), true);
  assert.equal(await host.canWrite(commentBy("maintainer", "MEMBER")), true);
  assert.equal(await host.canWrite(commentBy("reader", "COLLABORATOR")), false);
  assert.equal(await host.canWrite(commentBy("gone", "OWNER")), false);
  assert.equal(calls.length, 4);
  assert.equal(await host.canWrite(commentBy("writer", "NONE")), false);
  assert.equal(await host.canWrite(commentBy("writer", null)), false);
  assert.equal(calls.length, 4);
  assert.ok(calls[0].endsWith("/repos/acme/web/collaborators/writer/permission"));

  const broken = new GitHubHost({
    baseUrl: "https://github.com",
    projectPath: "acme/web",
    token: "ghp_tok",
    fetchFn: async () => new Response("boom", { status: 502 }),
  });
  await assert.rejects(broken.canWrite(commentBy("writer", "OWNER")), GitHostError);
});

test("test_gitlab_reads_the_notes_since_the_day_before_checks_developer_access_and_reads_and_posts_on_issues_and_merge_requests", async () => {
  const note = (
    id: number,
    type: string,
    iid: number,
    createdAt: string,
    extra: object = {},
  ): object => ({
    action_name: "commented on",
    note: {
      id,
      body: `@luxebots ${id}`,
      created_at: createdAt,
      noteable_type: type,
      noteable_iid: iid,
      author: { id: 7, username: "carol" },
      ...extra,
    },
  });
  const { fetchFn, calls } = routed([
    [
      /\/events\?/,
      200,
      [
        note(1, "Issue", 4, "2026-12-04T10:05:00.000Z"),
        note(2, "MergeRequest", 9, "2026-12-04T10:06:00.000Z", {
          position: { new_path: "a.go", new_line: 7 },
        }),
        note(3, "Issue", 4, "2026-12-04T09:00:00.000Z"),
        note(4, "Issue", 4, "2026-12-04T10:07:00.000Z", { system: true }),
        note(5, "Commit", 0, "2026-12-04T10:08:00.000Z"),
      ],
    ],
    [
      /\/issues\/4$/,
      200,
      {
        title: "Fix it",
        description: "Details",
        web_url: "https://code.corp.local/team/api/-/issues/4",
      },
    ],
    [/\/notes$/, 201, {}],
  ]);
  const host = new GitLabHost({
    baseUrl: "https://code.corp.local",
    projectPath: "team/sub/api",
    token: "glpat",
    fetchFn,
  });
  const found = await host.comments(SINCE, []);

  assert.deepEqual(
    found.map((call) => [
      call.id,
      call.target,
      call.number,
      call.author,
      call.authorId,
      call.association,
      call.review,
    ]),
    [
      ["note:1", "issue", 4, "carol", 7, null, null],
      ["note:2", "pr", 9, "carol", 7, null, null],
    ],
  );
  assert.equal(found[1].url, "https://code.corp.local/team/sub/api/-/merge_requests/9#note_2");
  assert.deepEqual([found[0].body, found[1].body], ["@luxebots 1", "`a.go:7`: @luxebots 2"]);
  assert.equal(
    calls[0].url,
    "https://code.corp.local/api/v4/projects/team%2Fsub%2Fapi/events?action=commented&after=2026-12-03&sort=asc&per_page=100",
  );

  const own = new GitLabHost({
    baseUrl: "https://code.corp.local",
    projectPath: "team/api",
    token: "glpat",
    fetchFn,
  });
  calls.length = 0;
  assert.deepEqual(await own.issue(4), {
    title: "Fix it",
    body: "Details",
    url: "https://code.corp.local/team/api/-/issues/4",
  });
  await own.comment(4, "issue", "on the issue");
  await own.comment(9, "pr", "on the mr");
  assert.deepEqual(
    calls.slice(1).map((call) => [call.method, call.url]),
    [
      ["POST", "https://code.corp.local/api/v4/projects/team%2Fapi/issues/4/notes"],
      ["POST", "https://code.corp.local/api/v4/projects/team%2Fapi/merge_requests/9/notes"],
    ],
  );

  const levels: Record<string, number> = { "7": 30, "8": 20, "10": 50 };
  const access: typeof fetch = async (input: string | URL | Request): Promise<Response> => {
    const id = /members\/all\/(\d+)$/.exec(String(input))?.[1] ?? "";
    return id in levels
      ? new Response(JSON.stringify({ access_level: levels[id] }), { status: 200 })
      : new Response("{}", { status: 404 });
  };
  const members = new GitLabHost({
    baseUrl: "https://code.corp.local",
    projectPath: "team/api",
    token: "glpat",
    fetchFn: access,
  });
  const commentFrom = (authorId: number | null): HostComment => ({
    ...commentBy("carol", null),
    authorId: authorId,
  });
  assert.equal(await members.canWrite(commentFrom(7)), true);
  assert.equal(await members.canWrite(commentFrom(10)), true);
  assert.equal(await members.canWrite(commentFrom(8)), false);
  assert.equal(await members.canWrite(commentFrom(9)), false);
  assert.equal(await members.canWrite(commentFrom(null)), false);
});

test("test_a_request_s_description_is_read_and_replaced_on_both_hosts", async () => {
  const githubRemote = "https://api.github.com/repos/acme/web/pulls/5";
  const gitlabRemote = "https://gitlab.com/api/v4/projects/acme%2Fweb/merge_requests/5";
  const hosts = [
    [GitHubHost, "https://github.com", githubRemote, "body", "PATCH"],
    [GitLabHost, "https://gitlab.com", gitlabRemote, "description", "PUT"],
  ] as const;
  for (const [Host, base, url, field, method] of hosts) {
    const { fetchFn, calls } = routed([[/\/5$/, 200, { [field]: "old" }]]);
    const host = new Host({ baseUrl: base, projectPath: "acme/web", token: "t", fetchFn });
    assert.equal(await host.description(5), "old");
    await host.setDescription(5, "new");
    assert.deepEqual(calls.at(-1), { url, method, body: JSON.stringify({ [field]: "new" }) });
    const none = routed([[/\/5$/, 200, { [field]: null }]]);
    assert.equal(
      await new Host({
        baseUrl: base,
        projectPath: "acme/web",
        token: "t",
        fetchFn: none.fetchFn,
      }).description(5),
      "",
    );
  }
});

test("test_github_says_how_a_pull_request_stands_and_what_failed_in_its_actions_with_the_end_of_each_log", async () => {
  const run = (id: number, status: string, conclusion: string | null): object => ({
    id,
    name: `wf${id}`,
    status,
    conclusion,
    html_url: `https://github.com/acme/web/actions/runs/${id}`,
  });
  const ok = run(1, "completed", "success");
  const bad = run(2, "completed", "failure");
  const stands = async (
    request: object,
    runs: unknown,
    status: number = 200,
  ): Promise<{ health: MergeRequestHealth; calls: Routed["calls"] }> => {
    const { fetchFn, calls } = routed([
      [/\/actions\/runs\?/, status, status === 200 ? { workflow_runs: runs } : { message: "no" }],
      [/\/pulls\/5$/, 200, { head: { sha: "abc123" }, mergeable: true, ...request }],
    ]);
    const health = await new GitHubHost({
      baseUrl: "https://github.com",
      projectPath: "acme/web",
      token: "t",
      fetchFn,
    }).health(5);
    return { health, calls };
  };
  const RUN_CASES: [string, unknown[], "passed" | "failed" | null, string[]][] = [
    ["no workflow", [], null, []],
    ["all green", [ok, run(3, "completed", "skipped")], "passed", []],
    ["one red", [ok, bad], "failed", ["wf2"]],
    [
      "red for the push and for the request: told once",
      [
        { ...bad, id: 9, workflow_id: 1 },
        { ...bad, workflow_id: 1 },
      ],
      "failed",
      ["wf2"],
    ],
    [
      "two workflows of one name",
      [
        { ...bad, id: 9, workflow_id: 1 },
        { ...bad, workflow_id: 2 },
      ],
      "failed",
      ["wf2", "wf2"],
    ],
    ["timed out", [run(4, "completed", "timed_out")], "failed", ["wf4"]],
    ["one red, one still running: not over", [bad, run(5, "in_progress", null)], null, []],
    ["queued", [run(5, "queued", null)], null, []],
    ["only skipped or cancelled says nothing", [run(6, "completed", "cancelled")], null, []],
  ];
  for (const [name, runs, checks, failed] of RUN_CASES) {
    const { health } = await stands({}, runs);
    assert.equal(health.checks, checks, name);
    assert.deepEqual(
      health.failed.map((r) => r.name),
      failed,
      name,
    );
  }
  const { health, calls } = await stands({}, [ok]);
  assert.equal(health.head, "abc123");
  assert.equal(
    calls.at(-1)?.url,
    "https://api.github.com/repos/acme/web/actions/runs?head_sha=abc123&per_page=100",
  );

  const MERGE: [object, boolean | null][] = [
    [{ mergeable: false, mergeable_state: "dirty" }, true],
    [{ mergeable: true, mergeable_state: "blocked" }, false],
    [{ mergeable: null, mergeable_state: "unknown" }, null],
  ];
  for (const [request, want] of MERGE)
    assert.equal((await stands(request, [])).health.conflict, want);

  for (const status of [403, 404]) {
    const unreadable = (await stands({ mergeable: false, mergeable_state: "dirty" }, [], status))
      .health;
    assert.equal(unreadable.checks, null);
    assert.equal(unreadable.conflict, true);
    assert.match(unreadable.unread, /give it Actions: read\): GitHub HTTP 40[34]: no$/);
  }
  await assert.rejects(stands({}, [], 502), (error: GitHostError) => error.transient);

  const seen: [string, string | null][] = [];
  const job = (id: number, conclusion: string): object => ({
    id,
    name: `job ${id}`,
    conclusion,
    html_url: `https://github.com/j/${id}`,
    steps: [
      { name: "Set up", conclusion: "success" },
      { name: "Run tests", conclusion },
    ],
  });
  const log = [
    "2026-12-06T13:11:00.1234567Z \u001b[31m✖ đăng nhập fails\u001b[0m",
    "2026-12-06T13:11:01.0000000Z token ghp_tok seen",
    "2026-12-06T13:11:02.0000000Z ##[error]Process completed with exit code 1.",
    "2026-12-06T13:11:03.0000000Z Post job cleanup.",
  ].join("\r\n");
  const fetchFn: typeof fetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = String(input);
    seen.push([url, new Headers(init?.headers).get("authorization")]);
    if (url.includes("/actions/runs/2/jobs")) {
      const jobs = [
        job(7, "failure"),
        job(8, "success"),
        ...[9, 10, 11].map((number) => job(number, "failure")),
      ];
      return Response.json({ jobs });
    }
    if (url.endsWith("/jobs/7/logs")) {
      return new Response(null, {
        status: 302,
        headers: { Location: "https://blob.example/7?sig=x" },
      });
    }
    if (url.startsWith("https://blob.example/7"))
      return new Response(`${"old line\n".repeat(20000)}${log}`);
    if (url.endsWith("/jobs/9/logs")) {
      return new Response(null, { status: 302, headers: { Location: "http://plain.example/9" } });
    }
    return new Response("gone", { status: 410 });
  };
  const host = new GitHubHost({
    baseUrl: "https://github.com",
    projectPath: "acme/web",
    token: "ghp_tok",
    fetchFn,
  });
  const told = await host.failedJobs([{ id: 2, name: "CI", url: "" }]);
  const [first, second, third, rest] = told.split("\n\n");
  assert.ok(
    first.startsWith(
      'Job "job 7" failed at "Run tests" (https://github.com/j/7). The end of its log:\n',
    ),
  );
  const lines = first.split("\n").slice(1);
  assert.equal(lines.length, 60);
  assert.deepEqual(lines.slice(-4), [
    "old line",
    "✖ đăng nhập fails",
    "token [redacted] seen",
    "##[error]Process completed with exit code 1.",
  ]);
  assert.ok(second.endsWith("(https://github.com/j/9); its log could not be read"));
  assert.ok(third.includes("job 10"));
  assert.equal(rest, "Also failed: job 11");
  assert.ok(!seen.some(([url]) => url.startsWith("http://")));
  assert.deepEqual(
    seen.filter(([url]) => url.includes("blob.example")),
    [["https://blob.example/7?sig=x", null]],
  );
  assert.equal(await host.failedJobs([]), "");
});

test("test_gitlab_says_how_a_merge_request_stands_and_what_failed_in_its_pipeline", async () => {
  const pipeline = (status: string, more: object = {}): object => ({
    id: 40,
    status,
    sha: "abc",
    ref: "luxebots/x",
    web_url: "https://gitlab.com/p/40",
    ...more,
  });
  const CASES: [string, object, "passed" | "failed" | null, boolean | null][] = [
    ["none", { head_pipeline: null }, null, false],
    ["green", { head_pipeline: pipeline("success") }, "passed", false],
    [
      "red and in conflict",
      { head_pipeline: pipeline("failed"), has_conflicts: true },
      "failed",
      true,
    ],
    ["running", { head_pipeline: pipeline("running") }, null, false],
    ["skipped", { head_pipeline: pipeline("skipped") }, null, false],
    ["of the commit before", { head_pipeline: pipeline("failed", { sha: "old" }) }, null, false],
    [
      "of the merged result",
      { head_pipeline: pipeline("failed", { sha: "m", ref: "refs/merge-requests/9/merge" }) },
      "failed",
      false,
    ],
    ["still worked out", { has_conflicts: false, detailed_merge_status: "checking" }, null, null],
  ];
  const gitlabAnswering = (routes: Route[]): GitLabHost =>
    new GitLabHost({
      baseUrl: "https://gitlab.com",
      projectPath: "a/b",
      token: "glpat",
      fetchFn: routed(routes).fetchFn,
    });
  for (const [name, answer, checks, conflict] of CASES) {
    const health = await gitlabAnswering([
      [/merge_requests\/9$/, 200, { sha: "abc", ...answer }],
    ]).health(9);
    assert.equal(health.head, "abc", name);
    assert.equal(health.checks, checks, name);
    assert.equal(health.conflict, conflict, name);
    assert.deepEqual(
      health.failed,
      checks === "failed" ? [{ id: 40, name: "pipeline 40", url: "https://gitlab.com/p/40" }] : [],
      name,
    );
  }

  const fetchFn: typeof fetch = async (input: string | URL | Request): Promise<Response> => {
    const url = String(input);
    if (url.includes("/pipelines/40/jobs?scope[]=failed")) {
      return Response.json([
        { id: 1, name: "lint", web_url: "https://gitlab.com/j/1" },
        { id: 2, name: "flaky", allow_failure: true },
      ]);
    }
    assert.ok(url.endsWith("/jobs/1/trace"), url);
    return new Response(
      "section_start:1700000000:step\r\u001b[0Kunused variable x\nsection_end:1700000001:step\r\u001b[0K\nERROR: Job failed: exit code 1\n",
    );
  };
  const host = new GitLabHost({
    baseUrl: "https://gitlab.com",
    projectPath: "a/b",
    token: "glpat",
    fetchFn,
  });
  assert.equal(
    await host.failedJobs([{ id: 40, name: "pipeline 40", url: "" }]),
    'Job "lint" failed (https://gitlab.com/j/1). The end of its log:\nunused variable x\nERROR: Job failed: exit code 1',
  );
});

test("test_a_request_just_read_is_not_fetched_again_to_say_how_it_stands", async () => {
  const hosts = [
    [GitHubHost, "https://github.com", /\/pulls\/5$/],
    [GitLabHost, "https://gitlab.com", /\/merge_requests\/5$/],
  ] as const;
  for (const [Host, baseUrl, requestPath] of hosts) {
    const { fetchFn, calls } = routed([
      [requestPath, 200, { number: 5, iid: 5, state: "open" }],
      [/\/actions\/runs\?/, 200, { workflow_runs: [] }],
    ]);
    const host = new Host({ baseUrl, projectPath: "acme/web", token: "t", fetchFn });
    const reads = (): number => calls.filter((call) => requestPath.test(call.url)).length;
    await host.mergeRequest(5);
    await host.health(5);
    assert.equal(reads(), 1, `${host.provider}: the poll reads the request once`);
    await host.health(5);
    assert.equal(reads(), 2, `${host.provider}: a later look reads it anew`);
  }
});
