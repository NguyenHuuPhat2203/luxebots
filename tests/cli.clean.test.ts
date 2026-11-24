import assert from "node:assert/strict";
import path from "node:path";
import { mock, test } from "node:test";
import { editorToolsOf, main } from "../src/cli.ts";
import { home } from "../src/home.ts";
import { Users } from "../src/users.ts";
import { withEnv } from "./helpers.ts";

/** What `main` printed (stdout, stderr) and the exit code it answered, with the console held. */
async function run(...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const log = mock.method(console, "log", (...a: unknown[]) => void out.push(a.join(" ")));
  const error = mock.method(console, "error", (...a: unknown[]) => void err.push(a.join(" ")));
  try {
    const code = await main(argv);
    return { code, out: out.join("\n"), err: err.join("\n") };
  } finally {
    log.mock.restore();
    error.mock.restore();
  }
}

test("test_user_add_shows_the_key_once_and_list_and_remove_follow_it", async () => {
  const added = await run("user", "add", "alice", "--admin");
  assert.equal(added.code, 0);
  assert.match(added.out, /^alice: hc_\S+\nShown once\./);
  const key = /alice: (hc_\S+)/.exec(added.out)?.[1] ?? "";
  assert.ok(new Users(path.join(home(), "users.json")).who(key)?.admin);

  await run("user", "add", "bob");
  assert.equal((await run("user", "list")).out, "alice (admin)\nbob");
  assert.equal((await run("user", "remove", "bob")).out, "removed");
  assert.equal((await run("user", "remove", "bob")).out, "no user bob");
  assert.equal((await run("user", "list")).out, "alice (admin)");
});

test("test_wrong_arguments_print_the_usage_and_exit_2", async () => {
  const cases: [string[], RegExp][] = [
    [["user", "add"], /user add needs a name/],
    [["user", "add", "Bad Name"], /name: lowercase letters/],
    [["user", "frobnicate"], /argument action: invalid choice: 'frobnicate'/],
    [["user"], /argument action: invalid choice: ''/],
    [["--port", "eighty"], /argument --port: invalid int value: 'eighty'/],
    [["launch"], /argument cmd: invalid choice: 'launch'/],
    [["--nope"], /nope/],
    [["serve"], /no users yet: luxebots user add <name> --admin/],
    [["import"], /argument cmd: invalid choice: 'import' \(choose from 'serve', 'user'\)/],
  ];
  for (const [argv, message] of cases) {
    const r = await run(...argv);
    assert.equal(r.code, 2, argv.join(" "));
    assert.match(r.err, /^usage: luxebots/, argv.join(" "));
    assert.match(r.err, message, argv.join(" "));
    assert.equal(r.out, "", argv.join(" "));
  }
});

test("test_help_prints_the_usage_and_exits_0", async () => {
  const r = await run("--help");
  assert.equal(r.code, 0);
  assert.match(r.out, /^usage: luxebots/);
});

test("test_an_editor_tools_mode_that_is_none_of_the_three_is_a_usage_error_naming_them", async () => {
  await run("user", "add", "alice", "--admin");
  for (const bad of ["warp", "MCP"]) {
    const r = await withEnv({ LUXEBOTS_EDITOR_TOOLS: bad }, () => run("serve", "--port", "0"));
    assert.equal(r.code, 2, JSON.stringify(bad));
    assert.match(r.err, /^usage: luxebots/);
    assert.match(
      r.err,
      new RegExp(
        `LUXEBOTS_EDITOR_TOOLS: invalid choice: '${bad}' \\(choose from 'mcp', 'wrap', 'native'\\)`,
      ),
    );
    assert.equal(r.out, "");
  }
});

test("test_an_empty_editor_tools_variable_counts_as_unset", () => {
  assert.equal(editorToolsOf(""), undefined);
  assert.equal(editorToolsOf("wrap"), "wrap");
});
