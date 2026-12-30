import assert from "node:assert/strict";
import { test } from "node:test";
import type { GitStatus } from "../../src/core/wire.ts";
import { shipsThrough, tokenPage } from "../../ui/src/git_hosts.ts";

const status = (url: string, baseUrl: string, connected = true): GitStatus => ({
  on: true,
  pollIntervalS: 30,
  bot: false,
  remote: { provider: "github", baseUrl, projectPath: "acme/app" },
  hosts: [
    { provider: "gitlab", url: "https://gitlab.com", connected: false, user: "", error: "" },
    { provider: "github", url, connected, user: "ann", error: "" },
  ],
});

test("test_token_pages_and_the_account_a_repo_ships_through", () => {
  {
    const owned = new URL(tokenPage("github", "https://github.com/", "acme"));
    assert.equal(
      owned.origin + owned.pathname,
      "https://github.com/settings/personal-access-tokens/new",
    );
    assert.equal(owned.searchParams.get("target_name"), "acme");
    for (const right of ["contents", "pull_requests", "issues", "workflows"]) {
      assert.equal(owned.searchParams.get(right), "write", right);
    }
    assert.equal(owned.searchParams.get("actions"), "read", "whether its CI passed");
    assert.equal(
      new URL(tokenPage("github", "https://github.com")).searchParams.has("target_name"),
      false,
    );
  }
  {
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
  }
  assert.equal(shipsThrough(status("https://github.com", "https://github.com"))?.user, "ann");
  assert.equal(shipsThrough(status("https://github.com", "https://github.com", false)), null);
  assert.equal(shipsThrough(status("https://ghe.acme.io", "https://github.com")), null);
  assert.equal(
    shipsThrough({ ...status("https://github.com", "https://github.com"), remote: null }),
    null,
  );
  assert.equal(
    tokenPage("gitlab", "https://git.acme.io///"),
    "https://git.acme.io/-/user_settings/personal_access_tokens?name=luxebots&description=luxebots%3A+push+feature+branches%2C+open+requests+to+merge%2C+answer+%40luxebots&scopes=api",
  );
  const own = new URL(tokenPage("github", "https://github.com//", "Công ty & Co"));
  assert.equal(own.searchParams.get("target_name"), "Công ty & Co");
  assert.equal(own.pathname, "/settings/personal-access-tokens/new");
  assert.equal(
    tokenPage("github", "https://ghe.acme.io/", "acme", true),
    "https://ghe.acme.io/settings/tokens/new?scopes=repo,workflow&description=luxebots",
  );
  assert.equal(shipsThrough(status("https://GitHub.com:443/", "https://github.com"))?.user, "ann");
  assert.equal(shipsThrough(status("http://github.com", "https://github.com")), null);
  assert.equal(shipsThrough(status("https://github.com:8443", "https://github.com")), null);
  assert.equal(
    shipsThrough({ ...status("https://github.com", "https://github.com"), hosts: [] }),
    null,
  );
  const gitlabRemote = status("https://github.com", "https://github.com");
  assert.equal(
    shipsThrough({
      ...gitlabRemote,
      remote: { provider: "gitlab", baseUrl: "https://github.com", projectPath: "a/b" },
    }),
    null,
  );
  assert.equal(shipsThrough(status("not a url", "also not a url"))?.user, "ann");
});
