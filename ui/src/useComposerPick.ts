import { type Dispatch, type SetStateAction, useCallback, useMemo } from "react";
import type { ModelPick, TaskLocation } from "./types";
import { useStoredText } from "./useStored";
import { type TaskPick, taskPickOf } from "./agent_pick.ts";

export function legacyPick(key: "model" | "effort"): string {
  const stored = localStorage.getItem(key);
  return stored === null || stored === "auto" ? "" : stored;
}

export type ComposerPick = {
  pick: ModelPick;
  setPick: (next: ModelPick) => void;
  task: TaskPick;
  setTask: (next: TaskPick) => void;
  place: TaskLocation;
  setPlace: Dispatch<SetStateAction<string>>;
};

const legacyModel = (): string => legacyPick("model");
const legacyEffort = (): string => legacyPick("effort");

export function useComposerPick(canCopy: boolean): ComposerPick {
  const [model, setModel] = useStoredText("model-pick", legacyModel);
  const [effort, setEffort] = useStoredText("effort-pick", legacyEffort);
  const [storedMode, setMode] = useStoredText("mode", "one");
  const [storedAgent, setAgent] = useStoredText("agent", "");
  const [storedSquad, setSquad] = useStoredText("squad", "software");
  const task = useMemo<TaskPick>(
    () => taskPickOf({ mode: storedMode, agent: storedAgent, squad: storedSquad }),
    [storedMode, storedAgent, storedSquad],
  );
  const setTask = useCallback(
    (next: TaskPick): void => {
      setMode(next.isSquad ? "team" : "one");
      setAgent(next.agent);
      setSquad(next.squad);
    },
    [setMode, setAgent, setSquad],
  );
  const [storedPlace, setPlace] = useStoredText("place", "copy");
  const place: TaskLocation = canCopy && storedPlace !== "folder" ? "copy" : "folder";
  const pick = useMemo<ModelPick>(() => ({ model, effort }), [model, effort]);
  const setPick = useCallback(
    (next: ModelPick): void => {
      setModel(next.model);
      setEffort(next.effort);
    },
    [setModel, setEffort],
  );
  return useMemo(
    () => ({ pick, setPick, task, setTask, place, setPlace }),
    [pick, setPick, task, setTask, place, setPlace],
  );
}
