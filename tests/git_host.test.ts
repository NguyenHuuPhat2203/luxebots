import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import {
  FakeGitHost,
  GitHostError,
  GitHubHost,
  GitLabHost,
  HostDownError,
  parseRemote,
  prLabel,
  prRef,
  realHosts,
  scrubToken,
} from "../src/integrations/git_host.ts";

const GL = (baseUrl: string, projectPath: string) => ({ provider: "gitlab", baseUrl, projectPath });
const GH = (projectPath: string) => ({
  provider: "github",
  baseUrl: "https://github.com",
  projectPath,
});

test("test_parseRemote_reads_a_remote_of_each_host_by_its_name_or_by_the_address_it_was_told_of", () => {
  const CASES: [string, Record<string, string> | undefined, unknown][] = [
    ["git@gitlab.com:team/sub/api.git", undefined, GL("https://gitlab.com", "team/sub/api")],
    ["https://github.com/acme/web.git", undefined, GH("acme/web")],
    // self-hosted GitLab by its name alone, ssh and https with a port
    ["git@gitlab.corp.local:team/api.git", undefined, GL("https://gitlab.corp.local", "team/api")],
    [
      "https://gitlab.corp.local:8443/team/api.git",
      undefined,
      GL("https://gitlab.corp.local:8443", "team/api"),
    ],
    // a configured host whose name says nothing, ssh with a custom port, and https on its port
    [
      "ssh://git@code.corp.local:2222/platform/core/svc.git",
      { gitlab: "https://code.corp.local" },
      GL("https://code.corp.local", "platform/core/svc"),
    ],
    [
      "https://code.corp.local:8443/platform/core/svc.git",
      { gitlab: "https://code.corp.local:8443" },
      GL("https://code.corp.local:8443", "platform/core/svc"),
    ],
    [
      "git@ghe.corp.local:team/app.git",
      { github: "https://ghe.corp.local" },
      { provider: "github", baseUrl: "https://ghe.corp.local", projectPath: "team/app" },
    ],
    // spellings of one project
    ["https://github.com/acme/web", undefined, GH("acme/web")],
    ["https://github.com/acme/web/", undefined, GH("acme/web")],
    ["git@github.com:acme/web.git", undefined, GH("acme/web")],
    ["ssh://git@github.com/acme/web.git", undefined, GH("acme/web")],
    ["https://user:pw@github.com/acme/web.git", undefined, GH("acme/web")],
    ["https://GitHub.com/acme/web.git", undefined, GH("acme/web")],
    ["https://github.com/acme/web.git?x=1", undefined, GH("acme/web")],
    ["https://gitlab.com/a/b/c/d.git", undefined, GL("https://gitlab.com", "a/b/c/d")],
    ["https://github.com/acme/ü.git", undefined, GH("acme/%C3%BC")], // unicode: percent-encoded
    // no host it was not told of, nothing that climbs out of its project, nothing that is no project
    ["https://unknown.example/foo/bar.git", undefined, null],
    ["https://gitlab.com/team/../secret.git", undefined, null],
    ["git@gitlab.com:team/./x.git", undefined, null],
    ["https://gitlab.com//x.git", undefined, null],
    // a token never crosses to another origin of the same name
    [
      "https://code.corp.local:9999/team/repo.git",
      { gitlab: "https://code.corp.local:8443" },
      null,
    ],
    // a configured host of another name does not take a public host's remote
    ["https://github.com/acme/web.git", { gitlab: "https://code.corp.local" }, GH("acme/web")],
    // a configured address that is no url is skipped
    ["https://code.corp.local/team/repo.git", { gitlab: "not a url" }, null],
    // an ssh remote has no port to compare: the configured address keeps its own
    [
      "git@code.corp.local:team/repo.git",
      { gitlab: "https://code.corp.local:8443" },
      GL("https://code.corp.local:8443", "team/repo"),
    ],
    // two providers at one address: the first of the list answers
    [
      "https://code.corp.local/team/repo.git",
      { gitlab: "https://code.corp.local", github: "https://code.corp.local" },
      GL("https://code.corp.local", "team/repo"),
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

  // a number is written the way each host does
  assert.equal(prRef("gitlab", 12), "!12");
  assert.equal(prRef("github", 12), "#12");
  assert.equal(prLabel("gitlab", 12), "MR !12");
  assert.equal(prLabel("github", 12), "PR #12");
  assert.equal(prRef("gitlab", 0), "!0");
  assert.equal(prLabel("github", 0), "PR #0");
});

/** A GitLab that answers like the real one for project `team/sub/api` of `code.corp.local`. */
function gitlab(token: string) {
  const calls: { url: string; method: string; headers: Record<string, string>; body?: string }[] =
    [];
  const fetchFn: typeof fetch = async (input, init) => {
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
  const host = new GitLabHost("https://code.corp.local", "team/sub/api", token, fetchFn);
  return { host, calls, fetchFn };
}

const GITLAB_TOKEN = "glpat-super-secret-12345";

test("test_a_gitlab_host_names_the_account_finds_creates_and_reads_merge_requests_and_never_holds_the_token_in_an_error", async () => {
  const { host, calls, fetchFn } = gitlab(GITLAB_TOKEN);
  const user = await realHosts(fetchFn).account("gitlab", "https://code.corp.local", GITLAB_TOKEN);
  assert.equal(user, "alice");
  assert.equal(calls[0].url, "https://code.corp.local/api/v4/user");
  assert.equal(calls[0].headers["private-token"], GITLAB_TOKEN);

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
  assert.equal(pr.ref, "!17");
  assert.equal(pr.state, "open");
  const post = calls.find((c) => c.method === "POST");
  assert.ok(post);
  const posted = JSON.parse(post.body as string);
  assert.equal(posted.title, "Draft: Add 2FA");
  assert.equal(posted.labels, "luxebots,feature");
  assert.equal(posted.remove_source_branch, true);
  // the subgroup path is encoded and the call is signed with the private token
  assert.ok(post.url.includes("/projects/team%2Fsub%2Fapi/merge_requests"));
  assert.equal(post.headers["private-token"], GITLAB_TOKEN);

  // not a draft, no labels: the title stays and no labels are sent
  await host.createPR({ branch: "luxebots/abcd1234-a1b2", base: "main", title: "T", body: "B" });
  const plain = JSON.parse(calls.filter((c) => c.method === "POST").at(-1)?.body as string);
  assert.equal(plain.title, "T");
  assert.ok(!plain.labels);

  const merged = await host.getPR(17);
  assert.equal(merged.state, "merged");
  assert.equal(merged.mergedBy, "owner");
  assert.equal(merged.mergeCommit, "deadbeef1234");

  // a refused call is a permanent error that holds no token
  await assert.rejects(
    () => host.getPR(999),
    (e: unknown) => {
      assert.ok(e instanceof GitHostError);
      assert.equal(e.status, 401);
      assert.equal(e.transient, false);
      assert.ok(!e.message.includes(GITLAB_TOKEN));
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

/** A GitHub that answers like the real one for `acme/web`: PR 42 was closed without a merge. */
function github() {
  const calls: string[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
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
  const host = new GitHubHost("https://github.com", "acme/web", "ghp_secret999", fetchFn);
  return { host, calls, fetchFn };
}

/** A GitHub that opens PR 9 with a `javascript:` page and refuses everything else (its labels too). */
const withHostileUrl = () => {
  const fetchFn: typeof fetch = async (input, init) => {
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
  return new GitHubHost("https://github.com", "acme/web", "ghp_tok", fetchFn);
};

test("test_a_github_host_names_the_account_labels_a_new_pr_tells_closed_from_merged_and_survives_a_hostile_page_or_a_label_error", async () => {
  const { host, calls, fetchFn } = github();
  assert.equal(await realHosts(fetchFn).account("github", "https://github.com", "ghp_s"), "bob");

  const pr = await host.createPR({
    branch: "luxebots/f1-aaaa",
    base: "main",
    title: "Fix bug",
    body: "Details",
    labels: ["luxebots"],
  });
  assert.equal(pr.number, 42);
  assert.equal(pr.ref, "#42");
  assert.ok(
    calls.some((c) => c.startsWith("POST https://api.github.com/repos/acme/web/issues/42/labels")),
  );

  const closed = await host.getPR(42);
  assert.equal(closed.state, "closed");
  assert.equal(closed.mergedBy, null);

  // a 5xx is a transient error
  await assert.rejects(
    () => host.getPR(500),
    (e: unknown) => e instanceof GitHostError && e.status === 502 && e.transient === true,
  );

  // a refused token is named by the host's own message, not its json
  const refused: typeof fetch = async () =>
    new Response(JSON.stringify({ message: "Bad credentials", status: "401" }), { status: 401 });
  await assert.rejects(
    realHosts(refused).account("github", "https://github.com", "ghp_wrong"),
    (e: Error) => e.message === "GitHub HTTP 401: Bad credentials",
  );

  // a page that is not http is dropped to an empty url, and a label error does not fail the creation
  const HOSTILE = { branch: "luxebots/f1-aaaa", base: "main", title: "Safe URL", body: "Body" };
  const hostile = await withHostileUrl().createPR({ ...HOSTILE, labels: ["luxebots"] });
  assert.equal(hostile.url, "");
  assert.equal(hostile.number, 9);
  assert.equal((await withHostileUrl().createPR({ ...HOSTILE, labels: ["a", "b"] })).number, 9);
});

test("test_a_host_that_gives_no_answer_is_a_transient_error_and_a_redirect_is_not_followed", async () => {
  const down: typeof fetch = async () => {
    throw new Error("connect ECONNREFUSED");
  };
  await assert.rejects(
    () => new GitHubHost("https://github.com", "acme/web", "ghp_tok", down).getPR(1),
    (e: unknown) => e instanceof HostDownError && e.transient === true,
  );

  let seen = 0;
  const srv = createServer((_req, res) => {
    seen++;
    res.writeHead(302, { location: "http://127.0.0.1:1/elsewhere" });
    res.end();
  });
  await new Promise<void>((done) => srv.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    const host = new GitLabHost(base, "team/api", "glpat-tok", fetch);
    await assert.rejects(
      () => host.getPR(1),
      (e: unknown) =>
        e instanceof GitHostError &&
        !(e instanceof HostDownError) &&
        !e.transient &&
        e.message.includes("answered with a redirect: the project moved, update the repo's remote"),
    );
    assert.equal(seen, 1);
  } finally {
    srv.close();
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
  const ghe = await own.createPR({ branch: "b1", base: "main", title: "T", body: "B" });
  assert.equal(ghe.url, "https://ghe.corp.local/acme/web/pull/1"); // its address without the trailing slash
  assert.equal(ghe.ref, "#1");
  const pr = await fake.createPR({ branch: "b1", base: "main", title: "T", body: "B" });
  assert.equal((await fake.findOpenPR("b1", "main"))?.number, pr.number);
  assert.equal(await fake.findOpenPR("other", "main"), null);

  fake.markMerged(pr.number, "owner", "abc123");
  assert.equal((await fake.getPR(pr.number)).state, "merged");
  assert.equal(await fake.findOpenPR("b1", "main"), null);

  const second = await fake.createPR({ branch: "b2", base: "main", title: "T", body: "B" });
  fake.markClosed(second.number);
  assert.equal((await fake.getPR(second.number)).state, "closed");
  assert.equal(await fake.findOpenPR("b2", "main"), null);
});

// --- The repo bot's reading and writing ---------------------------------------

/** A host that answers each request with the first route whose pattern its URL matches; every call is kept. */
function routed(routes: [RegExp, number, unknown][]) {
  const calls: { url: string; method: string; body?: string }[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({
      url,
      method: init?.method ?? "GET",
      body: init?.body ? String(init.body) : undefined,
    });
    const hit = routes.find(([re]) => re.test(url));
    if (!hit) return new Response("no route", { status: 500 });
    return new Response(JSON.stringify(hit[2]), { status: hit[1] });
  };
  return { fetchFn, calls };
}

const SINCE = "2026-12-04T10:00:00Z";
const alice = { login: "alice", id: 1 };

const commentBy = (author: string, association: string | null) => ({
  id: "ic:1",
  number: 5,
  on: "issue" as const,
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
          original_line: 12, // the line is gone since
          pull_request_review_id: 32,
          created_at: "2026-12-04T10:01:00Z",
        },
        {
          id: 22, // told with its review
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
  const host = new GitHubHost("https://github.com", "acme/web", "ghp_tok", fetchFn);
  const found = await host.comments(SINCE, [5]);

  assert.deepEqual(
    found.map((c) => [c.id, c.on, c.number, c.review]),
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
  // where a line comment was written, and a review that asks for changes with all of its own
  assert.equal(found[1].body, "`src/a.ts:12`: a line comment");
  assert.equal(found[3].body, "`src/a.ts:3`: rename this\n`đường dẫn/b.ts`: why?");
  assert.deepEqual(
    calls.map((c) => c.url),
    [
      `https://api.github.com/repos/acme/web/issues/comments?since=${encodeURIComponent(SINCE)}&sort=created&direction=asc&per_page=100`,
      `https://api.github.com/repos/acme/web/pulls/comments?since=${encodeURIComponent(SINCE)}&sort=created&direction=asc&per_page=100`,
      "https://api.github.com/repos/acme/web/pulls/5/reviews?per_page=100",
      "https://api.github.com/repos/acme/web/pulls/5/reviews/31/comments?per_page=100",
    ],
  );

  // an issue is read, and a reply goes to the issues' conversation for a PR too
  calls.length = 0;
  assert.deepEqual(await host.issue(7), {
    title: "Add login",
    body: "",
    url: "https://github.com/acme/web/issues/7",
  });
  await host.comment(7, "issue", "hello");
  await host.comment(5, "pr", "on the pr");
  assert.deepEqual(
    calls.slice(1).map((c) => [c.method, c.url, c.body]),
    [
      ["POST", "https://api.github.com/repos/acme/web/issues/7/comments", '{"body":"hello"}'],
      ["POST", "https://api.github.com/repos/acme/web/issues/5/comments", '{"body":"on the pr"}'],
    ],
  );
});

test("test_github_canWrite_needs_a_member_association_and_a_write_permission_and_passes_on_an_error_that_is_not_a_missing_user", async () => {
  const perms: Record<string, unknown> = {
    writer: { permission: "write" },
    maintainer: { permission: "read", role_name: "maintain" },
    reader: { permission: "read", role_name: "read" },
  };
  const calls: string[] = [];
  const fetchFn: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    const login = /collaborators\/([^/]+)\/permission/.exec(url)?.[1] ?? "";
    const body = perms[login];
    return body
      ? new Response(JSON.stringify(body), { status: 200 })
      : new Response("{}", { status: 404 });
  };
  const host = new GitHubHost("https://github.com", "acme/web", "ghp_tok", fetchFn);

  assert.equal(await host.canWrite(commentBy("writer", "COLLABORATOR")), true);
  assert.equal(await host.canWrite(commentBy("maintainer", "MEMBER")), true);
  assert.equal(await host.canWrite(commentBy("reader", "COLLABORATOR")), false);
  assert.equal(await host.canWrite(commentBy("gone", "OWNER")), false); // 404
  assert.equal(calls.length, 4);
  assert.equal(await host.canWrite(commentBy("writer", "NONE")), false);
  assert.equal(await host.canWrite(commentBy("writer", null)), false);
  assert.equal(calls.length, 4); // the association alone refused those: no call
  assert.ok(calls[0].endsWith("/repos/acme/web/collaborators/writer/permission"));

  const broken = new GitHubHost(
    "https://github.com",
    "acme/web",
    "ghp_tok",
    async () => new Response("boom", { status: 502 }),
  );
  await assert.rejects(broken.canWrite(commentBy("writer", "OWNER")), GitHostError);
});

test("test_gitlab_reads_the_notes_since_the_day_before_checks_developer_access_and_reads_and_posts_on_issues_and_merge_requests", async () => {
  const note = (id: number, type: string, iid: number, at: string, extra: object = {}) => ({
    action_name: "commented on",
    note: {
      id,
      body: `@luxebots ${id}`,
      created_at: at,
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
        note(3, "Issue", 4, "2026-12-04T09:00:00.000Z"), // before `since`: the day filter let it through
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
  const host = new GitLabHost("https://code.corp.local", "team/sub/api", "glpat", fetchFn);
  const found = await host.comments(SINCE, []);

  assert.deepEqual(
    found.map((c) => [c.id, c.on, c.number, c.author, c.authorId, c.association, c.review]),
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

  // an issue description is read and notes are posted on issues and on merge requests
  const own = new GitLabHost("https://code.corp.local", "team/api", "glpat", fetchFn);
  calls.length = 0;
  assert.deepEqual(await own.issue(4), {
    title: "Fix it",
    body: "Details",
    url: "https://code.corp.local/team/api/-/issues/4",
  });
  await own.comment(4, "issue", "on the issue");
  await own.comment(9, "pr", "on the mr");
  assert.deepEqual(
    calls.slice(1).map((c) => [c.method, c.url]),
    [
      ["POST", "https://code.corp.local/api/v4/projects/team%2Fapi/issues/4/notes"],
      ["POST", "https://code.corp.local/api/v4/projects/team%2Fapi/merge_requests/9/notes"],
    ],
  );

  // only developer access (30 and up) may write; a missing member is no writer
  const levels: Record<string, number> = { "7": 30, "8": 20, "10": 50 };
  const access: typeof fetch = async (input) => {
    const id = /members\/all\/(\d+)$/.exec(String(input))?.[1] ?? "";
    return id in levels
      ? new Response(JSON.stringify({ access_level: levels[id] }), { status: 200 })
      : new Response("{}", { status: 404 });
  };
  const members = new GitLabHost("https://code.corp.local", "team/api", "glpat", access);
  const by = (authorId: number | null) => ({ ...commentBy("carol", null), authorId: authorId });
  assert.equal(await members.canWrite(by(7)), true);
  assert.equal(await members.canWrite(by(10)), true);
  assert.equal(await members.canWrite(by(8)), false);
  assert.equal(await members.canWrite(by(9)), false);
  assert.equal(await members.canWrite(by(null)), false);
});

test("test_a_request_s_description_is_read_and_replaced_on_both_hosts", async () => {
  const GH = "https://api.github.com/repos/acme/web/pulls/5";
  const GL = "https://gitlab.com/api/v4/projects/acme%2Fweb/merge_requests/5";
  const hosts = [
    [GitHubHost, "https://github.com", GH, "body", "PATCH"],
    [GitLabHost, "https://gitlab.com", GL, "description", "PUT"],
  ] as const;
  for (const [Host, base, url, field, method] of hosts) {
    const { fetchFn, calls } = routed([[/\/5$/, 200, { [field]: "old" }]]);
    const host = new Host(base, "acme/web", "t", fetchFn);
    assert.equal(await host.description(5), "old");
    await host.setDescription(5, "new");
    assert.deepEqual(calls.at(-1), { url, method, body: JSON.stringify({ [field]: "new" }) });
    const none = routed([[/\/5$/, 200, { [field]: null }]]);
    assert.equal(await new Host(base, "acme/web", "t", none.fetchFn).description(5), "");
  }
});

test("test_github_says_how_a_pull_request_stands_and_what_failed_in_its_actions_with_the_end_of_each_log", async () => {
  const run = (id: number, status: string, conclusion: string | null) => ({
    id,
    name: `wf${id}`,
    status,
    conclusion,
    html_url: `https://github.com/acme/web/actions/runs/${id}`,
  });
  const ok = run(1, "completed", "success");
  const bad = run(2, "completed", "failure");
  const stands = async (pr: object, runs: unknown, status = 200) => {
    const { fetchFn, calls } = routed([
      [/\/actions\/runs\?/, status, status === 200 ? { workflow_runs: runs } : { message: "no" }],
      [/\/pulls\/5$/, 200, { head: { sha: "abc123" }, mergeable: true, ...pr }],
    ]);
    const h = await new GitHubHost("https://github.com", "acme/web", "t", fetchFn).health(5);
    return { h, calls };
  };
  const CI: [string, unknown[], "passed" | "failed" | null, string[]][] = [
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
  for (const [name, runs, checks, failed] of CI) {
    const { h } = await stands({}, runs);
    assert.equal(h.checks, checks, name);
    assert.deepEqual(
      h.failed.map((r) => r.name),
      failed,
      name,
    );
  }
  const { h, calls } = await stands({}, [ok]);
  assert.equal(h.head, "abc123");
  assert.equal(
    calls.at(-1)?.url,
    "https://api.github.com/repos/acme/web/actions/runs?head_sha=abc123&per_page=100",
  );

  // a conflict: yes, no, or GitHub still works it out
  const MERGE: [object, boolean | null][] = [
    [{ mergeable: false, mergeable_state: "dirty" }, true],
    [{ mergeable: true, mergeable_state: "blocked" }, false],
    [{ mergeable: null, mergeable_state: "unknown" }, null],
  ];
  for (const [pr, want] of MERGE) assert.equal((await stands(pr, [])).h.conflict, want);

  // a token that may not read Actions is no error: the conflict is still told, and why the CI is not
  for (const status of [403, 404]) {
    const no = (await stands({ mergeable: false, mergeable_state: "dirty" }, [], status)).h;
    assert.equal(no.checks, null);
    assert.equal(no.conflict, true);
    assert.match(no.unread, /give it Actions: read\): GitHub HTTP 40[34]: no$/);
  }
  await assert.rejects(stands({}, [], 502), (e: GitHostError) => e.transient);

  // the failed jobs: the log is at a signed address elsewhere, which never gets the token
  const seen: [string, string | null][] = [];
  const job = (id: number, conclusion: string) => ({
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
  const fetchFn: typeof fetch = async (input, init) => {
    const url = String(input);
    seen.push([url, new Headers(init?.headers).get("authorization")]);
    if (url.includes("/actions/runs/2/jobs")) {
      const jobs = [
        job(7, "failure"),
        job(8, "success"),
        ...[9, 10, 11].map((n) => job(n, "failure")),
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
  const host = new GitHubHost("https://github.com", "acme/web", "ghp_tok", fetchFn);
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
  assert.ok(second.endsWith("(https://github.com/j/9); its log could not be read")); // not over plain http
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
  const pipeline = (status: string, more: object = {}) => ({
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
  const at = (routes: Parameters<typeof routed>[0]) =>
    new GitLabHost("https://gitlab.com", "a/b", "glpat", routed(routes).fetchFn);
  for (const [name, mr, checks, conflict] of CASES) {
    const h = await at([[/merge_requests\/9$/, 200, { sha: "abc", ...mr }]]).health(9);
    assert.equal(h.head, "abc", name);
    assert.equal(h.checks, checks, name);
    assert.equal(h.conflict, conflict, name);
    assert.deepEqual(
      h.failed,
      checks === "failed" ? [{ id: 40, name: "pipeline 40", url: "https://gitlab.com/p/40" }] : [],
      name,
    );
  }

  // the failed jobs that count, each with its log, without GitLab's own marks
  const fetchFn: typeof fetch = async (input) => {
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
  const host = new GitLabHost("https://gitlab.com", "a/b", "glpat", fetchFn);
  assert.equal(
    await host.failedJobs([{ id: 40, name: "pipeline 40", url: "" }]),
    'Job "lint" failed (https://gitlab.com/j/1). The end of its log:\nunused variable x\nERROR: Job failed: exit code 1',
  );
});
