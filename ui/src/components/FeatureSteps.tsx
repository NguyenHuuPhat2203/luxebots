import type { FeatureSummary } from "../../../src/core/wire.ts";
import { stageOf, WAY } from "../feature_stage.ts";

/** The way of the chat's feature, step by step: what is behind it, and where it is (green while agents work, gold while it
 *  waits for the human). Nothing for a feature whose state does not say where it stood (it stopped, or was ended). */
export default function Way(p: { feature: FeatureSummary }) {
  const { at, works } = stageOf(p.feature);
  if (at === null) return null;
  return (
    <ol className="way" aria-label="Steps of the work">
      {WAY.map((step, i) => (
        <li
          key={step}
          className={i < at ? "past" : i > at ? "" : works ? "works" : "waits"}
          aria-current={i === at ? "step" : undefined}
        >
          {step}
        </li>
      ))}
    </ol>
  );
}
