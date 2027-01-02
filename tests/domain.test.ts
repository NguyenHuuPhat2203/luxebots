import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ALIASES,
  asAlias,
  asCacheTtl,
  asImageType,
  describeForHumans,
  isOwnerMcp,
  needsApproval,
  newPlanTask,
  Plan,
  type PlanTask,
  parsePlan,
  planToJson,
  tierOf,
} from "../src/core/domain.ts";
import { filesDisjoint } from "../src/core/plan_rules.ts";
import { InvalidValueError } from "../src/std/errors.ts";

const TASK = { id: "a", role: "software-engineer", instruction: "do it" };

const refused = (d: Record<string, unknown>, message: RegExp, why: string): void =>
  assert.throws(
    () => parsePlan(d),
    (e) => e instanceof InvalidValueError && message.test(e.message),
    why,
  );

test("test_a_plan_is_checked_not_trusted_and_a_valid_one_reads_back_the_same_tasks", () => {
  const BAD: [Record<string, unknown>, RegExp, string][] = [
    [
      { tasks: [{ ...TASK, files: "a.ts" }] },
      /files must be a list of strings/,
      "files is a string",
    ],
    [
      { tasks: [{ ...TASK, files: ["a.ts", 2] }] },
      /files must be a list of strings/,
      "a number among the files",
    ],
    [
      { tasks: [{ ...TASK, dependsOn: [1] }] },
      /dependsOn must be a list of strings/,
      "dependsOn holds a number",
    ],
    [
      { tasks: [{ ...TASK, dependsOn: "a" }] },
      /dependsOn must be a list of strings/,
      "dependsOn is a string",
    ],
    [{ tasks: [{ ...TASK, id: 1 }] }, /id must be a string/, "id is a number"],
    [{ tasks: [{ ...TASK, id: null }] }, /id must be a string/, "id is null"],
    [
      { tasks: [{ ...TASK, instruction: null }] },
      /instruction must be a string/,
      "instruction is null",
    ],
    [{ tasks: [{ id: "a", role: "software-engineer" }] }, /missing instruction/, "no instruction"],
    [{ tasks: [{ role: "software-engineer", instruction: "x" }] }, /missing id/, "no id"],
    [{ tasks: [{ id: "a", instruction: "x" }] }, /missing role/, "no role"],
    [{}, /missing tasks/, "no tasks"],
    [{ tasks: null }, /tasks must be a list/, "tasks is null"],
    [{ tasks: "a" }, /tasks must be a list/, "tasks is a string"],
    [{ tasks: { a: 1 } }, /tasks must be a list/, "tasks is an object"],
    [{ tasks: [null] }, /each task must be an object/, "a null task"],
    [{ tasks: [["a"]] }, /each task must be an object/, "an array as a task"],
    [{ tasks: ["a"] }, /each task must be an object/, "a string as a task"],
    [{ tasks: [{ ...TASK, role: "janitor" }] }, /janitor/, "an unknown role"],
    [{ tasks: [TASK, { ...TASK, instruction: "again" }] }, /duplicate task id/, "a duplicate id"],
    [{ tasks: [{ ...TASK, dependsOn: ["a"] }] }, /cycle/, "a task that depends on itself"],
    [
      {
        tasks: [
          { ...TASK, dependsOn: ["b"] },
          { id: "b", role: "ui-engineer", instruction: "", dependsOn: ["a"] },
        ],
      },
      /cycle/,
      "two tasks that wait for each other",
    ],
    [
      {
        tasks: [
          TASK,
          { id: "b", role: "ui-engineer", instruction: "", dependsOn: ["c"] },
          { id: "c", role: "ui-engineer", instruction: "", dependsOn: ["b"] },
        ],
      },
      /cycle/,
      "a cycle beside a free task",
    ],
    [
      { tasks: [{ ...TASK, dependsOn: ["zz"] }] },
      /a: unknown dependency \["zz"\]/,
      "an unknown dependency",
    ],
    [
      { tasks: [{ ...TASK, dependsOn: ["zz", "yy", "zz"] }] },
      /unknown dependency \["yy", "zz"\]/,
      "unknown ones sorted and listed once",
    ],
    [
      { tasks: [{ ...TASK, role: "quality-assurance" }] },
      /a: role quality-assurance is not a coder role/,
      "a role that is no coder",
    ],
  ];
  refused(
    { tasks: [{ ...TASK, model: "gpt" }] },
    /model must be one of default, sonnet, opus, haiku/,
    "a model that is none of ours",
  );
  refused({ tasks: [] }, /a plan needs at least one task/, "no task: nothing would ever end it");
  for (const [plan, message, why] of BAD) refused(plan, message, why);

  const bare = parsePlan({ tasks: [{ ...TASK, dependsOn: null }] });
  assert.deepEqual(bare.tasks[0]?.files, []);
  assert.deepEqual(bare.tasks[0]?.dependsOn, []);

  const tasks = [
    {
      id: "a",
      role: "software-engineer",
      instruction: "build it",
      dependsOn: [],
      files: ["src/a.ts", "src/b.ts"],
    },
    {
      id: "b",
      role: "ui-engineer",
      model: "haiku",
      instruction: "show it",
      dependsOn: ["a"],
      files: [],
    },
    { id: "c", role: "ai-engineer", instruction: "tiếng Việt", dependsOn: ["a", "b"], files: [] },
  ];
  const plan = parsePlan({
    tasks: [
      { ...tasks[0], dependsOn: undefined, model: "default" },
      { id: "b", role: "ui-engineer", model: "haiku", instruction: "show it", dependsOn: ["a"] },
      tasks[2],
    ],
  });
  assert.deepEqual(plan.tasks, tasks);
  assert.deepEqual(Object.keys(plan.tasks[0] ?? {}), [
    "id",
    "role",
    "instruction",
    "dependsOn",
    "files",
  ]);
  assert.deepEqual(planToJson(plan), { tasks }, "the machine form reads back as itself");
  assert.deepEqual(parsePlan(planToJson(plan)).tasks, tasks);

  assert.deepEqual(
    plan.ready(new Set()).map((t) => t.id),
    ["a"],
    "what runs next: tasks whose dependencies are done, in plan order",
  );
  assert.deepEqual(
    plan.ready(new Set(["a"])).map((t) => t.id),
    ["b"],
  );
  assert.deepEqual(
    plan.ready(new Set(["a", "b"])).map((t) => t.id),
    ["c"],
  );
  assert.deepEqual(plan.ready(new Set(["a", "b", "c"])), []);
  assert.throws(
    () =>
      new Plan([
        newPlanTask({ id: "x", role: "ui-engineer", instruction: "" }),
        newPlanTask({ id: "x", role: "ui-engineer", instruction: "" }),
      ]),
    /duplicate task id/,
  );
});

test("test_two_tasks_run_side_by_side_only_when_both_name_files_and_share_none", () => {
  const task = (files: string[]): PlanTask =>
    newPlanTask({ id: "t", role: "software-engineer", instruction: "", files });
  const CASES: [string[], string[], boolean][] = [
    [["a.ts"], ["b.ts"], true],
    [["src/a.ts"], ["src/b.ts"], true],
    [["a.ts"], ["a.ts"], false],
    [["src/a.ts"], ["A.TS"], false],
    [["src"], ["src/a.ts"], false],
    [["src/a.ts"], ["src"], false],
    [["src/"], ["src/a.ts"], false],
    [["./src/a.ts"], ["src/a.ts"], false],
    [["C:\\repo\\src\\a.ts"], ["src\\a.ts"], false],
    [["/repo/src/a.ts"], ["src/a.ts"], false],
    [["src/a.ts"], ["SRC/A.ts"], false],
    [["src"], ["srcx/a.ts"], true],
    [[], ["a.ts"], false],
    [["a.ts"], [], false],
    [[], [], false],
    [["a.ts", "b.ts"], ["c.ts", "b.ts"], false],
    [["a.ts", "b.ts"], ["c.ts", "d.ts"], true],
  ];
  for (const [first, second, want] of CASES) {
    assert.equal(
      filesDisjoint(task(first), task(second)),
      want,
      `${JSON.stringify(first)} ${JSON.stringify(second)}`,
    );
    assert.equal(
      filesDisjoint(task(second), task(first)),
      want,
      `${JSON.stringify(second)} ${JSON.stringify(first)}`,
    );
  }
});

test("test_tools_have_a_tier_and_a_mode_asks_a_human_by_it", () => {
  const TIERS: [string, string][] = [
    ["Bash", "exec"],
    ["PowerShell", "exec"],
    ["Task", "exec"],
    ["Agent", "exec"],
    ["Edit", "write"],
    ["Write", "write"],
    ["MultiEdit", "write"],
    ["NotebookEdit", "write"],
    ["Read", "read"],
    ["Grep", "read"],
    ["mcp__wiki__search", "exec"],
    ["mcp__luxebots__recall", "read"],
    ["mcp__luxebots", "exec"],
    ["mcp_wiki", "read"],
    ["", "read"],
    ["bash", "read"],
  ];
  for (const [tool, want] of TIERS) assert.equal(tierOf(tool), want, tool);
  assert.equal(isOwnerMcp("mcp__a__b"), true);
  assert.equal(isOwnerMcp("mcp__luxebots__x"), false);
  assert.equal(isOwnerMcp("Bash"), false);

  const ASK: [string, string, boolean][] = [
    ["yolo", "exec", false],
    ["yolo", "write", false],
    ["yolo", "read", false],
    ["exec", "exec", true],
    ["exec", "write", false],
    ["exec", "read", false],
    ["always-ask", "exec", true],
    ["always-ask", "write", true],
    ["always-ask", "read", false],
  ];
  for (const [mode, tier, want] of ASK) {
    assert.equal(needsApproval(mode as "yolo", "x", tier as "exec"), want, `${mode} ${tier}`);
  }
  assert.equal(needsApproval("exec", "Bash"), true, "the tier from its name");
  assert.equal(needsApproval("always-ask", "Edit"), true);
  assert.equal(needsApproval("exec", "Edit"), false);
});

test("test_aliases_ttls_and_image_types_are_what_they_name_and_nothing_else", () => {
  for (const alias of ALIASES) assert.equal(asAlias(alias), alias);
  for (const not of ["claude-haiku-5-5", "toString", "constructor", "__proto__", "Haiku", ""]) {
    assert.equal(asAlias(not), undefined, not);
  }
  assert.equal(asCacheTtl("5m"), "5m");
  assert.equal(asCacheTtl("1h"), "1h");
  for (const not of ["1H", "2h", "", null, undefined, 5, {}])
    assert.equal(asCacheTtl(not), null, String(not));
  for (const ok of ["image/jpeg", "image/png", "image/gif", "image/webp"])
    assert.equal(asImageType(ok), ok);
  for (const not of ["image/svg+xml", "image/PNG", "png", "", null, undefined, 1]) {
    assert.equal(asImageType(not), null, String(not));
  }
});

test("test_describe_renders_nested_output_as_plain_text", () => {
  const plan = {
    tasks: [{ id: "se-fix", role: "software-engineer", instruction: "fix add()", dependsOn: [] }],
    note: null,
  };
  assert.equal(
    describeForHumans(plan),
    "tasks:\n  - id: se-fix\n    role: software-engineer\n    instruction: fix add()\n" +
      "    dependsOn: -\nnote: ",
  );
  const CASES: [unknown, string][] = [
    [{ passed: true, bugs: [] }, "passed: yes\nbugs: -"],
    [{ ok: false }, "ok: no"],
    [{ n: 3, f: 1.5, s: "x" }, "n: 3\nf: 1.5\ns: x"],
    [{}, ""],
    [[], "-"],
    [["a", "b"], "- a\n- b"],
    [[true, null, 2], "- yes\n- \n- 2"],
    [[["a", "b"], "c"], "- - a\n  - b\n- c"],
    [{ a: { b: { c: 1 } } }, "a:\n  b:\n    c: 1"],
    [{ a: {} }, "a: "],
    [{ list: ["tiếng Việt", "é"] }, "list:\n  - tiếng Việt\n  - é"],
    [null, ""],
    [undefined, ""],
    ["plain", "plain"],
    [7, "7"],
  ];
  for (const [value, want] of CASES)
    assert.equal(describeForHumans(value), want, JSON.stringify(value));
});
