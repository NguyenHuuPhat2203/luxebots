import assert from "node:assert/strict";
import { test } from "node:test";
import type { GitStatus } from "../../src/core/wire.ts";
import { shipsThrough, tokenPage } from "../../web/src/git.ts";

const status = (url: string, base_url: string, connected = true): GitStatus => ({
  on: true,
  poll_interval_s: 30,
  bot: false,
  remote: { provider: "github", base_url, project_path: "acme/app" },
  hosts: [
    { provider: "gitlab", url: "https://gitlab.com", connected: false, user: "", error: "" },
    { provider: "github", url, connected, user: "ann", error: "" },
  ],
});

test("test_github_token_page_asks_for_the_rights_luxebots_writes_with_for_the_remote_owner", () => {
  const u = new URL(tokenPage("github", "https://github.com/", "acme"));
  assert.equal(u.origin + u.pathname, "https://github.com/settings/personal-access-tokens/new");
  assert.equal(u.searchParams.get("target_name"), "acme");
  for (const right of ["contents", "pull_requests", "issues", "workflows"]) {
    assert.equal(u.searchParams.get(right), "write", right);
  }
  assert.equal(
    new URL(tokenPage("github", "https://github.com")).searchParams.has("target_name"),
    false,
  );
});

test("test_classic_and_gitlab_token_pages_carry_their_scopes_on_the_host_given", () => {
  const classic = new URL(tokenPage("github", "https://ghe.acme.io", "", true));
  assert.equal(classic.origin + classic.pathname, "https://ghe.acme.io/settings/tokens/new");
  assert.equal(classic.searchParams.get("scopes"), "repo,workflow");
  const lab = new URL(tokenPage("gitlab", "https://git.acme.io"));
  assert.equal(
    lab.origin + lab.pathname,
    "https://git.acme.io/-/user_settings/personal_access_tokens",
  );
  assert.equal(lab.searchParams.get("scopes"), "api");
  assert.equal(lab.searchParams.get("name"), "luxebots");
});

test("test_a_repo_ships_only_through_its_hosts_connected_account_on_the_same_server", () => {
  assert.equal(shipsThrough(status("https://github.com", "https://github.com"))?.user, "ann");
  assert.equal(shipsThrough(status("https://github.com", "https://github.com", false)), null);
  assert.equal(shipsThrough(status("https://ghe.acme.io", "https://github.com")), null);
  assert.equal(
    shipsThrough({ ...status("https://github.com", "https://github.com"), remote: null }),
    null,
  );
});
