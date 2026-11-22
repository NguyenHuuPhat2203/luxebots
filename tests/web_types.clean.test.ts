import assert from "node:assert/strict";
import { test } from "node:test";
import { hiddenTabs } from "../web/src/types.ts";

test("test_an_admin_loses_no_tab_the_status_body_decides", () => {
  assert.deepEqual(hiddenTabs(true, true), []);
});

test("test_a_non_admin_has_no_account_or_models_tab", () => {
  assert.deepEqual(hiddenTabs(false, true), ["account", "models"]);
});

test("test_a_server_without_routines_hides_the_routines_tab", () => {
  assert.deepEqual(hiddenTabs(true, false), ["routines"]);
  assert.deepEqual(hiddenTabs(false, false), ["account", "models", "routines"]);
});
