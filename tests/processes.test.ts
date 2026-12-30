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

const MEGABYTE: number = 1024 ** 2;

const processOf = (
  [pid, parentPid, megabytes]: readonly [number, number, number],
  cpuMs: number,
  commandLine: string,
): ProcessInfo => ({ pid, parentPid, ramBytes: megabytes * MEGABYTE, cpuMs, commandLine });

test("test_only_what_the_server_started_counts_and_each_command_is_one_row", () => {
  const all = [
    processOf([1, 0, 900], 0, "explorer.exe"),
    processOf([10, 1, 200], 0, "node src/cli.ts"),
    processOf([11, 10, 120], 500, '"C:\\Users\\x y\\claude.exe" --output-format stream-json'),
    processOf([12, 10, 110], 500, "C:/bin/claude.exe --resume 1"),
    processOf([13, 11, 8], 0, 'bash.exe -c "python hog.py"'),
    processOf([14, 13, 1500], 4000, "D:\\Py\\python.exe hog.py"),
    processOf([15, 1, 3000], 9000, "game.exe"),
  ];
  const before = {
    cpuMsByPid: new Map([
      [11, 400],
      [12, 500],
      [14, 2000],
    ]),
    elapsedMs: 1000,
    cores: 4,
  };
  const used = usageOf(all, 10, before);
  assert.deepEqual(used?.rows, [
    { name: "python hog.py", cpu: 50, ramBytes: 1500 * MEGABYTE },
    { name: "Claude Code", cpu: 2.5, ramBytes: 230 * MEGABYTE },
  ]);
  assert.deepEqual([used?.more, used?.cpu, used?.ramBytes], [1, 52.5, 1738 * MEGABYTE]);
  assert.equal(usageOf(all, 10, null)?.cpu, null);
  assert.equal(usageOf(all, 15, before), null);
  assert.equal(
    usageOf([processOf([2, 3, 1], 0, "a"), processOf([3, 2, 1], 0, "b")], 2, null)?.more,
    1,
  );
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
    assert.ok(used && used.ramBytes > 0 && used.totalBytes > used.freeBytes);
  } finally {
    child.kill();
  }
});
