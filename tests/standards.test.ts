import assert from "node:assert/strict";
import { test } from "node:test";
import { type Violation, violationsIn } from "./support/standards.ts";

const shown = (violation: Violation): string =>
  `${violation.file}:${violation.line} ${violation.rule} ${violation.text}`;

test("test_no_file_holds_a_comment_and_no_declared_name_is_one_or_two_letters", () => {
  const found: string[] = violationsIn().map(shown);
  assert.deepEqual(found, [], "say it with a name, a type, an assertion or docs/architecture");
});
