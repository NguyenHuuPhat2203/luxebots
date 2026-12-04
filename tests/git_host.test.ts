import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import {
  FakeGitHost,
  GitHostError,
  GitHubHost,
  GitLabHost,
  HostDown,
  parseRemote,
  prLabel,
  prRef,
  realHosts,
  scrubToken,
} from "../src/integrations/git_host.ts";

test("test_parseRemote_reads_a_gitlab_project_with_subgroups", () => {
  assert.deepEqual(parseRemote("git@gitlab.com:team/sub/api.git"), {
    provider: "gitlab",
    baseUrl: "https://gitlab.com",
    projectPath: "team/sub/api",
  });
});

test("test_parseRemote_reads_a_github_https_remote", () => {
  assert.deepEqual(parseRemote("https://github.com/acme/web.git"), {
    provider: "github",
    baseUrl: "https://github.com",
    projectPath: "acme/web",
  });
});

test("test_parseRemote_reads_a_self_hosted_gitlab_by_its_name_alone", () => {
  assert.deepEqual(parseRemote("git@gitlab.corp.local:team/api.git"), {
    provider: "gitlab",
    baseUrl: "https://gitlab.corp.local",
    projectPath: "team/api",
  });
  assert.deepEqual(parseRemote("https://gitlab.corp.local:8443/team/api.git"), {
    provider: "gitlab",
    baseUrl: "https://gitlab.corp.local:8443",
    projectPath: "team/api",
  });
});

test("test_parseRemote_reads_a_ssh_remote_of_a_configured_host_whose_name_says_nothing", () => {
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
});

test("test_parseRemote_reads_an_https_remote_of_a_configured_host_on_its_port", () => {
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
});

test("test_parseRemote_reads_a_configured_github_enterprise_by_its_address", () => {
  assert.deepEqual(
    parseRemote("git@ghe.corp.local:team/app.git", { github: "https://ghe.corp.local" }),
    { provider: "github", baseUrl: "https://ghe.corp.local", projectPath: "team/app" },
  );
});

test("test_parseRemote_knows_no_host_it_was_not_told_of", () => {
  assert.equal(parseRemote("https://unknown.example/foo/bar.git"), null);
});

test("test_prRef_writes_a_number_the_way_each_host_does", () => {
  assert.equal(prRef("gitlab", 12), "!12");
  assert.equal(prRef("github", 12), "#12");
});

test("test_prLabel_adds_what_each_host_calls_its_request", () => {
  assert.equal(prLabel("gitlab", 12), "MR !12");
  assert.equal(prLabel("github", 12), "PR #12");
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

test("test_the_account_behind_a_gitlab_token_is_the_user_its_api_names", async () => {
  const { fetchFn, calls } = gitlab(GITLAB_TOKEN);
  const user = await realHosts(fetchFn).account("gitlab", "https://code.corp.local", GITLAB_TOKEN);
  assert.equal(user, "alice");
  assert.equal(calls[0].url, "https://code.corp.local/api/v4/user");
  assert.equal(calls[0].headers["private-token"], GITLAB_TOKEN);
});

test("test_a_refused_token_is_named_by_the_hosts_own_message_not_its_json", async () => {
  const fetchFn: typeof fetch = async () =>
    new Response(JSON.stringify({ message: "Bad credentials", status: "401" }), { status: 401 });
  await assert.rejects(
    realHosts(fetchFn).account("github", "https://github.com", "ghp_wrong"),
    (e: Error) => e.message === "GitHub HTTP 401: Bad credentials",
  );
});

test("test_gitlab_host_finds_no_open_mr_for_a_branch_without_one", async () => {
  const { host } = gitlab(GITLAB_TOKEN);
  assert.equal(await host.findOpenPR("luxebots/abcd1234-a1b2", "main"), null);
});

test("test_gitlab_host_creates_an_open_mr_with_a_draft_title_and_its_labels", async () => {
  const { host, calls } = gitlab(GITLAB_TOKEN);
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
});

test("test_gitlab_host_encodes_the_subgroup_path_and_signs_with_the_private_token", async () => {
  const { host, calls } = gitlab(GITLAB_TOKEN);
  await host.createPR({ branch: "luxebots/abcd1234-a1b2", base: "main", title: "T", body: "B" });
  const post = calls.find((c) => c.method === "POST");
  assert.ok(post);
  assert.ok(post.url.includes("/projects/team%2Fsub%2Fapi/merge_requests"));
  assert.equal(post.headers["private-token"], GITLAB_TOKEN);
});

test("test_gitlab_host_reads_who_merged_an_mr_and_the_merge_commit", async () => {
  const { host } = gitlab(GITLAB_TOKEN);
  const merged = await host.getPR(17);
  assert.equal(merged.state, "merged");
  assert.equal(merged.merged_by, "owner");
  assert.equal(merged.merge_commit, "deadbeef1234");
});

test("test_a_refused_gitlab_call_is_a_permanent_error_that_holds_no_token", async () => {
  const { host } = gitlab(GITLAB_TOKEN);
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
});

test("test_scrubToken_removes_the_token_from_a_text", () => {
  assert.ok(!scrubToken(`err ${GITLAB_TOKEN} ok`, GITLAB_TOKEN).includes(GITLAB_TOKEN));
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

test("test_the_account_behind_a_github_token_is_the_login_its_api_names", async () => {
  const { fetchFn } = github();
  assert.equal(await realHosts(fetchFn).account("github", "https://github.com", "ghp_s"), "bob");
});

test("test_github_host_creates_a_pr_and_puts_its_labels_on_it", async () => {
  const { host, calls } = github();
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
});

test("test_github_host_tells_a_pr_closed_without_a_merge_from_a_merged_one", async () => {
  const { host } = github();
  const closed = await host.getPR(42);
  assert.equal(closed.state, "closed");
  assert.equal(closed.merged_by, null);
});

test("test_a_github_5xx_is_a_transient_error", async () => {
  const { host } = github();
  await assert.rejects(
    () => host.getPR(500),
    (e: unknown) => e instanceof GitHostError && e.status === 502 && e.transient === true,
  );
});

test("test_a_host_that_gives_no_answer_is_a_transient_error", async () => {
  const down: typeof fetch = async () => {
    throw new Error("connect ECONNREFUSED");
  };
  const host = new GitHubHost("https://github.com", "acme/web", "ghp_tok", down);
  await assert.rejects(
    () => host.getPR(1),
    (e: unknown) => e instanceof HostDown && e.transient === true,
  );
});

test("test_a_redirect_from_the_api_is_not_followed_and_is_no_transient_error", async () => {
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
        !(e instanceof HostDown) &&
        !e.transient &&
        e.message.includes("answered with a redirect: the project moved, update the repo's remote"),
    );
    assert.equal(seen, 1);
  } finally {
    srv.close();
  }
});

test("test_fake_git_host_finds_an_open_request_by_its_branch", async () => {
  const fake = new FakeGitHost("gitlab");
  const pr = await fake.createPR({ branch: "b1", base: "main", title: "T", body: "B" });
  assert.equal((await fake.findOpenPR("b1", "main"))?.number, pr.number);
});

test("test_fake_git_host_no_longer_finds_a_merged_request_open", async () => {
  const fake = new FakeGitHost("gitlab");
  const pr = await fake.createPR({ branch: "b1", base: "main", title: "T", body: "B" });
  fake.markMerged(pr.number, "owner", "abc123");
  assert.equal((await fake.getPR(pr.number)).state, "merged");
  assert.equal(await fake.findOpenPR("b1", "main"), null);
});

test("test_fake_git_host_no_longer_finds_a_closed_request_open", async () => {
  const fake = new FakeGitHost("gitlab");
  const pr = await fake.createPR({ branch: "b1", base: "main", title: "T", body: "B" });
  fake.markClosed(pr.number);
  assert.equal((await fake.getPR(pr.number)).state, "closed");
  assert.equal(await fake.findOpenPR("b1", "main"), null);
});

test("test_parseRemote_rejects_a_path_that_climbs_out_of_its_project", () => {
  assert.equal(parseRemote("https://gitlab.com/team/../secret.git"), null);
});

test("test_parseRemote_does_not_match_a_configured_host_on_another_port", () => {
  // A token never crosses to another origin of the same name.
  assert.equal(
    parseRemote("https://code.corp.local:9999/team/repo.git", {
      gitlab: "https://code.corp.local:8443",
    }),
    null,
  );
});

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
const SAFE_URL = {
  branch: "luxebots/f1-aaaa",
  base: "main",
  title: "Safe URL",
  body: "Body",
  labels: ["luxebots"],
};

test("test_a_pr_page_that_is_not_http_is_dropped_to_an_empty_url", async () => {
  const pr = await withHostileUrl().createPR(SAFE_URL);
  assert.equal(pr.url, "");
});

test("test_a_github_label_error_does_not_fail_the_creation_of_the_pr", async () => {
  const pr = await withHostileUrl().createPR(SAFE_URL);
  assert.equal(pr.number, 9);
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

test("test_github_comments_reads_issue_comments_review_comments_and_reviews_oldest_first", async () => {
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
          created_at: "2026-12-04T10:01:00Z",
        },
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
  assert.equal(found[0].author_id, 1);
  assert.equal(found[0].association, "OWNER");
  assert.equal(found[3].body, "");
  assert.deepEqual(
    calls.map((c) => c.url),
    [
      `https://api.github.com/repos/acme/web/issues/comments?since=${encodeURIComponent(SINCE)}&sort=created&direction=asc&per_page=100`,
      `https://api.github.com/repos/acme/web/pulls/comments?since=${encodeURIComponent(SINCE)}&sort=created&direction=asc&per_page=100`,
      "https://api.github.com/repos/acme/web/pulls/5/reviews?per_page=100",
    ],
  );
});

const commentBy = (author: string, association: string | null) => ({
  id: "ic:1",
  number: 5,
  on: "issue" as const,
  author,
  author_id: 1,
  association,
  body: "@luxebots",
  created_at: SINCE,
  review: null,
  url: "",
});

test("test_github_canWrite_needs_a_member_association_and_a_write_permission", async () => {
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
});

test("test_github_canWrite_passes_on_an_error_that_is_not_a_missing_user", async () => {
  const host = new GitHubHost(
    "https://github.com",
    "acme/web",
    "ghp_tok",
    async () => new Response("boom", { status: 502 }),
  );
  await assert.rejects(host.canWrite(commentBy("writer", "OWNER")), GitHostError);
});

test("test_github_reads_an_issue_and_replies_on_the_issues_conversation_for_a_pr_too", async () => {
  const { fetchFn, calls } = routed([
    [
      /\/issues\/7$/,
      200,
      { title: "Add login", body: null, html_url: "https://github.com/acme/web/issues/7" },
    ],
    [/\/issues\/\d+\/comments$/, 201, {}],
  ]);
  const host = new GitHubHost("https://github.com", "acme/web", "ghp_tok", fetchFn);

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

test("test_gitlab_comments_reads_the_notes_of_issues_and_merge_requests_since_the_day_before", async () => {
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
        note(2, "MergeRequest", 9, "2026-12-04T10:06:00.000Z"),
        note(3, "Issue", 4, "2026-12-04T09:00:00.000Z"), // before `since`: the day filter let it through
        note(4, "Issue", 4, "2026-12-04T10:07:00.000Z", { system: true }),
        note(5, "Commit", 0, "2026-12-04T10:08:00.000Z"),
      ],
    ],
  ]);
  const host = new GitLabHost("https://code.corp.local", "team/sub/api", "glpat", fetchFn);
  const found = await host.comments(SINCE, []);

  assert.deepEqual(
    found.map((c) => [c.id, c.on, c.number, c.author, c.author_id, c.association, c.review]),
    [
      ["note:1", "issue", 4, "carol", 7, null, null],
      ["note:2", "pr", 9, "carol", 7, null, null],
    ],
  );
  assert.equal(found[1].url, "https://code.corp.local/team/sub/api/-/merge_requests/9#note_2");
  assert.equal(
    calls[0].url,
    "https://code.corp.local/api/v4/projects/team%2Fsub%2Fapi/events?action=commented&after=2026-12-03&sort=asc&per_page=100",
  );
});

test("test_gitlab_canWrite_needs_developer_access_and_a_missing_member_is_no_writer", async () => {
  const levels: Record<string, number> = { "7": 30, "8": 20 };
  const fetchFn: typeof fetch = async (input) => {
    const id = /members\/all\/(\d+)$/.exec(String(input))?.[1] ?? "";
    return id in levels
      ? new Response(JSON.stringify({ access_level: levels[id] }), { status: 200 })
      : new Response("{}", { status: 404 });
  };
  const host = new GitLabHost("https://code.corp.local", "team/api", "glpat", fetchFn);
  const by = (author_id: number | null) => ({ ...commentBy("carol", null), author_id });

  assert.equal(await host.canWrite(by(7)), true);
  assert.equal(await host.canWrite(by(8)), false);
  assert.equal(await host.canWrite(by(9)), false);
  assert.equal(await host.canWrite(by(null)), false);
});

test("test_gitlab_reads_an_issue_description_and_posts_notes_on_issues_and_merge_requests", async () => {
  const { fetchFn, calls } = routed([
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
  const host = new GitLabHost("https://code.corp.local", "team/api", "glpat", fetchFn);

  assert.deepEqual(await host.issue(4), {
    title: "Fix it",
    body: "Details",
    url: "https://code.corp.local/team/api/-/issues/4",
  });
  await host.comment(4, "issue", "on the issue");
  await host.comment(9, "pr", "on the mr");

  assert.deepEqual(
    calls.slice(1).map((c) => [c.method, c.url]),
    [
      ["POST", "https://code.corp.local/api/v4/projects/team%2Fapi/issues/4/notes"],
      ["POST", "https://code.corp.local/api/v4/projects/team%2Fapi/merge_requests/9/notes"],
    ],
  );
});
