import { type ReactNode, useState } from "react";
import type { TaskSummary } from "../../../src/core/wire.ts";
import PlanGraph, { type GraphTask } from "./PlanGraph.tsx";
import PlanTaskForm from "./PlanTaskForm.tsx";

export type PlanRunProps = { tasks: readonly TaskSummary[] };

const NO_PROBLEMS: readonly never[] = [];

export default function PlanRun({ tasks }: PlanRunProps): ReactNode {
  const [selected, setSelected] = useState<string | null>(null);
  const picked = tasks.find((task) => task.id === selected);
  return (
    <>
      <PlanGraph
        tasks={tasks.map(
          ({ id, role, instruction, dependsOn, status }): GraphTask => ({
            id,
            role,
            text: instruction,
            dependsOn,
            status,
          }),
        )}
        selected={selected}
        onSelect={setSelected}
      />
      {picked && (
        <PlanTaskForm
          task={picked}
          others={tasks.filter((task) => task !== picked).map((task) => task.id)}
          problems={NO_PROBLEMS}
        />
      )}
    </>
  );
}
