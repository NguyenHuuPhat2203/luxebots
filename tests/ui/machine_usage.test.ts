import assert from "node:assert/strict";
import test from "node:test";
import { memory, memoryHog, percent } from "../../ui/src/machine_usage.ts";

const GIGABYTE = 1024 ** 3;

test("test_memory_and_shares_read_as_a_person_says_them", () => {
  assert.deepEqual([memory(1.94 * GIGABYTE), memory(410 * 1024 ** 2)], ["1.9 GB", "410 MB"]);
  assert.deepEqual([0, 0.4, 1.6].map(percent), ["0%", "<1%", "2%"]);
});

test("test_only_a_large_command_of_the_agents_on_a_full_machine_is_warned_of", () => {
  const row = (name: string, ram: number): { name: string; cpu: number; ramBytes: number } => ({
    name,
    cpu: 0,
    ramBytes: ram * GIGABYTE,
  });
  const warned = (free: number, ...rows: ReturnType<typeof row>[]): string | undefined =>
    memoryHog({
      rows,
      more: 0,
      cpu: 0,
      ramBytes: 0,
      totalBytes: 16 * GIGABYTE,
      freeBytes: free * GIGABYTE,
    })?.name;
  assert.equal(warned(1, row("Claude Code", 2), row("python a.py", 1.5)), "python a.py");
  assert.equal(warned(2, row("python a.py", 9)), undefined, "there is room left");
  assert.equal(
    warned(1, row("Claude Code", 2), row("python a.py", 0.5)),
    undefined,
    "others fill it",
  );
});
