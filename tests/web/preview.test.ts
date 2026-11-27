import assert from "node:assert/strict";
import { test } from "node:test";
import { address, startAddress, storeKey } from "../../web/src/preview.ts";

const url = (input: string, own = "") => {
  const a = address(input, own);
  assert.ok(a.ok, `${input} should load: ${a.ok ? "" : a.why}`);
  return a.ok ? a.url : "";
};
const why = (input: string, own = "") => {
  const a = address(input, own);
  assert.ok(!a.ok, `${input} should be refused`);
  return a.ok ? "" : a.why;
};

test("test_an_address_on_this_machine_loads_with_its_port_and_path", () => {
  assert.equal(url("http://localhost:5173"), "http://localhost:5173/");
  assert.equal(url("http://127.0.0.1:3000/app?x=1#top"), "http://127.0.0.1:3000/app?x=1#top");
  assert.equal(url("http://[::1]:8080/a/b"), "http://[::1]:8080/a/b");
  assert.equal(url("https://localhost:5443/"), "https://localhost:5443/");
  assert.equal(url("http://LOCALHOST"), "http://localhost/"); // the host is case-blind
  assert.equal(url("  http://localhost:5173  "), "http://localhost:5173/"); // the field's spaces are not part of it
});

test("test_a_scheme_left_out_is_added_so_localhost_5173_is_an_address", () => {
  assert.equal(url("localhost:5173"), "http://localhost:5173/");
  assert.equal(url("localhost:5173/docs"), "http://localhost:5173/docs");
  assert.equal(url("127.0.0.1:8000"), "http://127.0.0.1:8000/");
  assert.equal(url("[::1]:8000"), "http://[::1]:8000/");
  assert.equal(url("localhost"), "http://localhost/");
});

test("test_an_address_anywhere_else_is_refused_with_a_reason", () => {
  for (const other of [
    "https://example.com",
    "example.com:80",
    "http://192.168.1.20:3000",
    "http://10.0.0.5",
    "http://0.0.0.0:3000",
    "http://localhost.evil.com",
    "http://evil.com/localhost",
    "http://127.0.0.1.nip.io",
    "http://app.localhost:3000", // loopback in a browser, but not one of the three names
    "http://[::2]",
    "http://localhost@evil.com", // the host is what follows the @
    "http://localhost:80@evil.com",
    "http://user:pw@localhost:3000", // no credentials in a framed address
  ]) {
    assert.match(why(other), /Only an app on this machine loads here/, other);
  }
});

test("test_only_http_and_https_load_and_what_is_not_an_address_is_refused", () => {
  for (const other of [
    "file:///etc/passwd",
    "ftp://localhost/x",
    "ws://localhost:3000",
    "javascript:alert(1)",
    "data:text/html,<p>x</p>",
    "about:blank",
  ]) {
    assert.ok(!address(other).ok, other);
  }
  assert.match(why("file:///etc/passwd"), /Only http and https/);
  assert.match(why("http://local host"), /not an address/);
  assert.match(why("http://"), /not an address/);
  assert.match(why(""), /Type the address/);
  assert.match(why("   "), /Type the address/);
});

test("test_the_page_itself_is_not_framed", () => {
  assert.match(why("localhost:8765", "http://localhost:8765"), /this page itself/);
  assert.equal(url("localhost:8766", "http://localhost:8765"), "http://localhost:8766/"); // another port is another app
  assert.equal(url("localhost:8765", ""), "http://localhost:8765/");
});

test("test_the_first_address_is_the_repos_own_until_one_is_remembered", () => {
  assert.equal(startAddress(null, "http://localhost:5173"), "http://localhost:5173/");
  assert.equal(startAddress("localhost:3000", "http://localhost:5173"), "http://localhost:3000/");
  // a remembered or declared address that this build would refuse is not loaded: the next one is tried
  assert.equal(
    startAddress("https://example.com", "http://localhost:5173"),
    "http://localhost:5173/",
  );
  assert.equal(startAddress(null, "https://example.com"), "");
  assert.equal(startAddress("", null), "");
  assert.equal(startAddress(null, null), "");
});

test("test_each_repo_remembers_its_own_address", () => {
  assert.notEqual(storeKey("D:/work/a"), storeKey("D:/work/b"));
  assert.equal(storeKey("D:/work/a"), storeKey("D:/work/a"));
});
