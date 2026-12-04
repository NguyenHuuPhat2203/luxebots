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
