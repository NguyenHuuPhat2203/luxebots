import type { ModelChoice } from "../../src/core/wire.ts";
import { EFFORT_PICKS, type ModelPick } from "./types.ts";

export const AUTO: string = "auto";
export const DEFAULTS: { readonly model: "sonnet"; readonly effort: "medium" } = {
  model: "sonnet",
  effort: "medium",
};
const HIGHEST_ROUTER_EFFORT = "high";

export const modelNamed = (models: readonly ModelChoice[], id: string): ModelChoice | undefined =>
  models.find((model) => model.id === id) ??
  models.find((model) => model.alias !== "" && model.alias === id);

export const nameOfModel = (models: readonly ModelChoice[], id: string): string =>
  id === AUTO ? "Auto" : (modelNamed(models, id)?.name ?? id);

export function settled(pick: ModelPick): ModelPick {
  const model = pick.model || DEFAULTS.model;
  return { model, effort: pick.effort || (model === AUTO ? AUTO : DEFAULTS.effort) };
}

export function effortsOf(models: readonly ModelChoice[], pick: ModelPick): string[] {
  const chosen = modelNamed(models, settled(pick).model);
  if (chosen?.efforts.length === 0) return [];
  if (chosen) return [AUTO, ...chosen.efforts];
  return EFFORT_PICKS.slice(0, EFFORT_PICKS.indexOf(HIGHEST_ROUTER_EFFORT) + 1);
}

export function withModel(models: readonly ModelChoice[], pick: ModelPick, id: string): ModelPick {
  const model = modelNamed(models, id)?.alias === DEFAULTS.model ? "" : id;
  const changed = { ...pick, model };
  return effortsOf(models, changed).includes(changed.effort) ? changed : { ...changed, effort: "" };
}

export function withEffort(pick: ModelPick, effort: string): ModelPick {
  return { ...pick, effort: effort === settled({ ...pick, effort: "" }).effort ? "" : effort };
}
