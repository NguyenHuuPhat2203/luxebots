import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_EFFORT, DEFAULT_MODEL } from "../../src/core/domain.ts";
import type { ModelChoice } from "../../src/core/wire.ts";
import {
  DEFAULTS,
  effortsOf,
  nameOfModel,
  settled,
  withEffort,
  withModel,
} from "../../ui/src/model_pick.ts";

const modelChoice = (id: string, alias: string, name: string, efforts: string[]): ModelChoice => ({
  id,
  alias,
  name,
  about: "",
  efforts,
});
const ALL = ["low", "medium", "high", "xhigh", "max"];
const LIST = [
  modelChoice("claude-opus-9", "opus", "Opus 9", ALL),
  modelChoice("claude-sonnet-9", "sonnet", "Sonnet 9", ALL),
  modelChoice("claude-sonnet-8", "", "Sonnet 8", ALL.slice(0, 3)),
  modelChoice("claude-haiku-4", "", "Haiku 4", []),
];

test("test_the_default_follows_the_newest_and_a_picked_version_stays", () => {
  assert.deepEqual(DEFAULTS, { model: DEFAULT_MODEL, effort: DEFAULT_EFFORT });
  const none = { model: "", effort: "" };
  assert.deepEqual(settled(none), { model: "sonnet", effort: "medium" });
  assert.equal(nameOfModel(LIST, settled(none).model), "Sonnet 9");
  assert.equal(nameOfModel([], "sonnet"), "sonnet", "before the list is here");
  assert.deepEqual(withModel(LIST, none, "claude-opus-9"), { model: "claude-opus-9", effort: "" });
  assert.deepEqual(
    withModel(LIST, { model: "claude-opus-9", effort: "high" }, "claude-sonnet-9"),
    {
      model: "",
      effort: "high",
    },
    "the default's own row is no version picked for good",
  );
});

test("test_efforts_are_the_models_own_and_one_it_does_not_take_goes", () => {
  const max = { model: "claude-opus-9", effort: "max" };
  assert.deepEqual(effortsOf(LIST, max), ["auto", ...ALL]);
  assert.deepEqual(withModel(LIST, max, "claude-sonnet-8"), {
    model: "claude-sonnet-8",
    effort: "",
  });
  assert.deepEqual(effortsOf(LIST, { model: "claude-haiku-4", effort: "" }), []);
  const auto = withModel(LIST, max, "auto");
  assert.deepEqual(
    [auto, settled(auto).effort],
    [{ model: "auto", effort: "" }, "auto"],
    "left to the router, the effort is too unless one is picked",
  );
  assert.deepEqual(withEffort(auto, "medium"), { model: "auto", effort: "medium" });
  assert.deepEqual(withEffort({ model: "", effort: "high" }, "medium"), { model: "", effort: "" });
});
