import assert from "node:assert/strict";
import { test } from "node:test";
import type { GitStatus } from "../../src/core/wire.ts";
import { shipsThrough, tokenPage } from "../../ui/src/git_hosts.ts";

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

test("test_token_pages_and_the_account_a_repo_ships_through", () => {
  // github token page asks for the rights luxebots writes with for the remote owner
  {
    const u = new URL(tokenPage("github", "https://github.com/", "acme"));
    assert.equal(u.origin + u.pathname, "https://github.com/settings/personal-access-tokens/new");
    assert.equal(u.searchParams.get("target_name"), "acme");
    for (const right of ["contents", "pull_requests", "issues", "workflows"]) {
      assert.equal(u.searchParams.get(right), "write", right);
    }
    assert.equal(u.searchParams.get("actions"), "read"); // whether its CI passed
    assert.equal(
      new URL(tokenPage("github", "https://github.com")).searchParams.has("target_name"),
      false,
    );
  }
  // classic and gitlab token pages carry their scopes on the host given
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
  // edges: slashes on the address, an owner with spaces or Vietnamese letters, the classic token takes no owner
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
  // the same server written another way is the same server; another port or scheme is not; no host connected, no hosts at all
  assert.equal(shipsThrough(status("https://GitHub.com:443/", "https://github.com"))?.user, "ann");
  assert.equal(shipsThrough(status("http://github.com", "https://github.com")), null);
  assert.equal(shipsThrough(status("https://github.com:8443", "https://github.com")), null);
  assert.equal(
    shipsThrough({ ...status("https://github.com", "https://github.com"), hosts: [] }),
    null,
  );
  // a remote of the other provider is not served by a connected host of this one
  const gl = status("https://github.com", "https://github.com");
  assert.equal(
    shipsThrough({
      ...gl,
      remote: { provider: "gitlab", base_url: "https://github.com", project_path: "a/b" },
    }),
    null,
  );
  // BUG?: two addresses that are no URL at all both read as origin "" and count as the same server
  assert.equal(shipsThrough(status("not a url", "also not a url"))?.user, "ann");
});
