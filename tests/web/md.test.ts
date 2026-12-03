import assert from "node:assert/strict";
import { test } from "node:test";
import { type Inline, inline, linkHost } from "../../web/src/md.ts";

/** The host a link shows after it, for the markdown of one link. */
const shown = (md: string): string | null => {
  const link = inline(md).find((n): n is Extract<Inline, { t: "link" }> => n.t === "link");
  assert.ok(link, md);
  return linkHost(link.href, link.c);
};

test("test_a_link_whose_label_names_another_site_shows_the_host_it_goes_to", () => {
  assert.equal(
    shown("[https://github.com/acme/app/pull/42](https://evil.example/login)"),
    "evil.example",
  );
  assert.equal(shown("[the pull request](https://github.com/acme/app/pull/42)"), "github.com");
  assert.equal(shown("[github.com](https://github.com@evil.example/x)"), "evil.example"); // userinfo is no host
  assert.equal(shown("[**bold** words](http://EVIL.example:8080/x)"), "evil.example");
});

test("test_a_label_that_names_the_host_or_an_autolink_shows_nothing", () => {
  assert.equal(shown("[github.com/acme](https://github.com/acme)"), null);
  assert.equal(shown("[`GitHub.com`](https://github.com/acme)"), null);
  assert.equal(shown("[the repo on docs.github.com](https://docs.github.com/x)"), null);
  assert.equal(shown("see https://github.com/acme/app now"), null);
  assert.equal(shown("<https://github.com/acme/app>"), null);
});

test("test_a_label_only_names_a_host_as_a_whole_name", () => {
  assert.equal(shown("[notgithub.com](https://github.com/x)"), "github.com");
  assert.equal(shown("[github.com.evil.example](https://github.com/x)"), "github.com");
  assert.equal(shown("[github.com-login](https://github.com/x)"), "github.com");
  assert.equal(linkHost("mailto:a@b.c", [{ t: "text", v: "mail me" }]), null);
});
