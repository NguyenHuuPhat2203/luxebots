import assert from "node:assert/strict";
import { test } from "node:test";
import { describe } from "../src/domain.ts";

test("test_describe_renders_nested_output_as_plain_text", () => {
  const plan = {
    tasks: [
      {
        id: "se-fix",
        role: "software-engineer",
        instruction: "fix add()",
        depends_on: [],
      },
    ],
    note: null,
  };
  assert.equal(
    describe(plan),
    "tasks:\n  - id: se-fix\n    role: software-engineer\n    instruction: fix add()\n" +
      "    depends_on: -\nnote: ",
  );
  assert.equal(describe({ passed: true, bugs: [] }), "passed: True\nbugs: -");
});
