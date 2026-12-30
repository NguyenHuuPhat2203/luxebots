import assert from "node:assert/strict";
import { test } from "node:test";
import { address, startAddress, storeKey } from "../../ui/src/preview_address.ts";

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

test("test_an_address_loads_only_on_this_machine_and_a_scheme_left_out_is_added", () => {
  assert.equal(url("http://localhost:5173"), "http://localhost:5173/");
  assert.equal(url("http://127.0.0.1:3000/app?x=1#top"), "http://127.0.0.1:3000/app?x=1#top");
  assert.equal(url("http://[::1]:8080/a/b"), "http://[::1]:8080/a/b");
  assert.equal(url("https://localhost:5443/"), "https://localhost:5443/");
  assert.equal(url("http://LOCALHOST"), "http://localhost/"); // the host is case-blind
  assert.equal(url("  http://localhost:5173  "), "http://localhost:5173/"); // the field's spaces are not part of it
  assert.equal(url("localhost:5173"), "http://localhost:5173/");
  assert.equal(url("localhost:5173/docs"), "http://localhost:5173/docs");
  assert.equal(url("127.0.0.1:8000"), "http://127.0.0.1:8000/");
  assert.equal(url("[::1]:8000"), "http://[::1]:8000/");
  assert.equal(url("localhost"), "http://localhost/");
  // edges: the browser's own readings of an address are what loads: another way to write loopback, a upper-case scheme,
  // a Vietnamese path, a query with no path, a very long path, a protocol-relative address
  assert.equal(url("HTTP://LOCALHOST:5173/Đường"), "http://localhost:5173/%C4%90%C6%B0%E1%BB%9Dng");
  assert.equal(url("http://[0:0:0:0:0:0:0:1]:80"), "http://[::1]/");
  assert.equal(url("http://127.1"), "http://127.0.0.1/");
  assert.equal(url("http://2130706433"), "http://127.0.0.1/");
  assert.equal(url("http://localhost:08080"), "http://localhost:8080/");
  assert.equal(url("localhost:5173?x=1"), "http://localhost:5173/?x=1");
  assert.equal(url("localhost/#x"), "http://localhost/#x");
  assert.equal(url("//localhost:3000"), "http://localhost:3000/");
  assert.equal(
    url(`http://localhost:3000/${"a".repeat(5000)}`).length,
    "http://localhost:3000/".length + 5000,
  );
});

test("test_an_address_anywhere_else_or_not_an_address_is_refused_with_a_reason", () => {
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
  // edges: a trailing dot is another name, a port out of range, a scheme with no slashes, a port that is no number
  for (const input of ["localhost.", "http://localhost.:3000"])
    assert.match(why(input), /Only an app on this machine/, input);
  for (const input of ["http://localhost:65536", "ws:localhost", "localhost:abc", "http://[::1"])
    assert.match(why(input), /not an address/, input);
});

test("test_in_the_desktop_app_any_site_loads_but_not_luxebots_itself", () => {
  const own = "http://127.0.0.1:8765";
  for (const [typed, loads] of [
    ["example.com", "https://example.com/"],
    ["example.com/a?b#c", "https://example.com/a?b#c"],
    ["http://example.com", "http://example.com/"],
    ["localhost:5173", "http://localhost:5173/"],
    ["localhost", "http://localhost/"],
    ["192.168.1.20:3000", "http://192.168.1.20:3000/"],
  ])
    assert.deepEqual(address(typed, own, true), { ok: true, url: loads }, typed);
  for (const typed of [
    "127.0.0.1:8765",
    "localhost:8765/x",
    "http://[::1]:8765",
    "file:///c:/x",
    "a b",
    "u:p@a.com",
    "",
  ])
    assert.ok(!address(typed, own, true).ok, typed);
  assert.equal(startAddress("https://example.com", null, own, true), "https://example.com/");
});

test("test_the_page_itself_is_not_framed_and_the_first_address_and_the_key_belong_to_the_repo", () => {
  assert.match(why("localhost:8765", "http://localhost:8765"), /this page itself/);
  assert.equal(url("localhost:8766", "http://localhost:8765"), "http://localhost:8766/"); // another port is another app
  assert.equal(url("localhost:8765", ""), "http://localhost:8765/");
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
  assert.notEqual(storeKey("D:/work/a"), storeKey("D:/work/b"));
  assert.equal(storeKey("D:/work/a"), storeKey("D:/work/a"));
  // edges: the page's own address written another way is still the page, and each repo keeps its key apart
  assert.match(why("http://LOCALHOST:8765/x", "http://localhost:8765"), /this page itself/);
  assert.match(why("127.0.0.1:8765", "http://127.0.0.1:8765"), /this page itself/);
  assert.equal(url("127.0.0.1:8765", "http://localhost:8765"), "http://127.0.0.1:8765/"); // another name is another origin
  assert.equal(
    startAddress("localhost:8765", "http://localhost:5173", "http://localhost:8765"),
    "http://localhost:5173/",
  );
  assert.notEqual(storeKey(""), storeKey("D:/a"));
  assert.notEqual(storeKey("D:\\a"), storeKey("D:/a")); // the key is the path as given
  assert.notEqual(storeKey("Đường"), storeKey("Duong"));
});
