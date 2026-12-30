// The models a person picks from, and what a pick means: pure, no React and no DOM, so node checks it (tests/ui/model_pick.test.ts).
import type { ModelChoice } from "../../src/core/wire.ts";
import { EFFORT_PICKS, type ModelPick } from "./types.ts";

/** The pick that leaves the choice to the router. */
export const AUTO = "auto";
/** What runs when nothing is picked (= DEFAULT_MODEL and DEFAULT_EFFORT of src/core/domain.ts): the newest Sonnet. */
export const DEFAULTS = { model: "sonnet", effort: "medium" } as const;

/** The model `id` names: by its id, or by the short name whose newest it is. */
export const modelNamed = (models: readonly ModelChoice[], id: string): ModelChoice | undefined =>
  models.find((m) => m.id === id) ?? models.find((m) => m.alias !== "" && m.alias === id);

/** What a person calls the model `id`; before the list is here, or for one it does not have, the id itself. */
export const nameOfModel = (models: readonly ModelChoice[], id: string): string =>
  id === AUTO ? "Auto" : (modelNamed(models, id)?.name ?? id);

/** A pick with nothing left open: "" is the default, which with the model left to the router is the router's effort too. */
export function settled(pick: ModelPick): ModelPick {
  const model = pick.model || DEFAULTS.model;
  return { model, effort: pick.effort || (model === AUTO ? AUTO : DEFAULTS.effort) };
}

/** The efforts to pick from with `pick`'s model; none: it takes no such setting. */
export function effortsOf(models: readonly ModelChoice[], pick: ModelPick): string[] {
  const { model } = settled(pick);
  const one = modelNamed(models, model);
  if (one?.efforts.length === 0) return [];
  // the router never spends more than high
  return one ? [AUTO, ...one.efforts] : EFFORT_PICKS.slice(0, 4);
}

/**
 * `pick` with another model. The default one is kept as "", so it stays the newest of its name; any other stays the
 * version that was picked. An effort the new model does not take goes.
 */
export function withModel(models: readonly ModelChoice[], pick: ModelPick, id: string): ModelPick {
  const next = modelNamed(models, id)?.alias === DEFAULTS.model ? "" : id;
  const to = { ...pick, model: next };
  return effortsOf(models, to).includes(to.effort) ? to : { ...to, effort: "" };
}

/** `pick` with another effort, the default one kept as "". */
export function withEffort(pick: ModelPick, effort: string): ModelPick {
  return { ...pick, effort: effort === settled({ ...pick, effort: "" }).effort ? "" : effort };
}
