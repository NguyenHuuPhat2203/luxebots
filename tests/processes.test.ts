/** What the agents use of the machine, from a list of its processes. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import {
  displayNameOf,
  MachineUsage,
  type ProcessInfo,
  psTimeToMs,
  usageOf,
} from "../src/std/processes.ts";

const MB = 1024 ** 2;
const proc = (pid: number, parent: number, ram: number, ms: number, line: string): ProcessInfo => ({
  pid,
  parent,
  ram: ram * MB,
  ms,
  line,
});

test("test_only_what_the_server_started_counts_and_each_command_is_one_row", () => {
  const all = [
    proc(1, 0, 900, 0, "explorer.exe"),
    proc(10, 1, 200, 0, "node src/cli.ts"),
    proc(11, 10, 120, 500, '"C:\\Users\\x y\\claude.exe" --output-format stream-json'),
    proc(12, 10, 110, 500, "C:/bin/claude.exe --resume 1"),
    proc(13, 11, 8, 0, 'bash.exe -c "python hog.py"'),
    proc(14, 13, 1500, 4000, "D:\\Py\\python.exe hog.py"),
    proc(15, 1, 3000, 9000, "game.exe"),
  ];
  const before = {
    ms: new Map([
      [11, 400],
      [12, 500],
      [14, 2000],
    ]),
    elapsed: 1000,
    cores: 4,
  };
  const used = usageOf(all, 10, before);
  assert.deepEqual(used?.rows, [
    { name: "python hog.py", cpu: 50, ram: 1500 * MB },
    { name: "Claude Code", cpu: 2.5, ram: 230 * MB },
  ]);
  assert.deepEqual([used?.more, used?.cpu, used?.ram], [1, 52.5, 1738 * MB]);
  assert.equal(usageOf(all, 10, null)?.cpu, null); // the first look tells no share
  assert.equal(usageOf(all, 15, before), null);
  // a pid that was given out again can make a circle
  assert.equal(usageOf([proc(2, 3, 1, 0, "a"), proc(3, 2, 1, 0, "b")], 2, null)?.more, 1);
});

test("test_a_command_line_is_named_by_its_program_and_ps_times_are_read", () => {
  assert.equal(
    displayNameOf('"C:\\Program Files\\nodejs\\node.exe" "a b.js" --x'),
    'node "a b.js" --x',
  );
  assert.equal(displayNameOf("/usr/bin/python3 train.py"), "python3 train.py");
  assert.equal(displayNameOf("Registry"), "Registry");
  assert.deepEqual(
    ["00:01.50", "01:02:03", "2-00:00:01"].map(psTimeToMs),
    [1500, 3723000, 172801000],
  );
});

test("test_a_child_of_this_process_is_seen_on_this_machine", async () => {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)", "seen-by-usage"], {
    stdio: "ignore",
  });
  try {
    const used = await new MachineUsage().view();
    assert.ok(used && used.ram > 0 && used.total > used.free);
  } finally {
    child.kill();
  }
});
