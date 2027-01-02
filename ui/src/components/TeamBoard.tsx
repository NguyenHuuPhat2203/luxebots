import { type ReactNode, useMemo } from "react";
import type { FeatureSummary } from "../../../src/core/wire.ts";
import type { Todo } from "../blocks.ts";
import type { WaitingSlip } from "../chat_list.ts";
import { stageOf } from "../feature_stage.ts";
import { agentsOf, type JobRow } from "../job_rows.ts";
import { TEAM } from "../types.ts";
import Agents, { type OnAct, Person } from "./Agents.tsx";
import { PlanRun } from "./deferred_views.ts";
import Icon from "./Icon.tsx";
import Jobs from "./Jobs.tsx";
import Later from "./Later.tsx";
import TodoPanel from "./TodoPanel.tsx";

const WEB_URL: RegExp = /^https?:\/\//i;

function shipStatusText(feature: FeatureSummary): string {
  const request = feature.mergeRequest;
  if (feature.state !== "waiting_merge")
    return request?.state === "closed" ? "Closed" : stageOf(feature).say;
  const problems = [
    request?.checks === "failed" && "checks failed",
    request?.conflict && "conflicts",
  ].filter(Boolean);
  const passed = request?.checks === "passed" ? "checks passed" : "";
  const detail = problems.join(", ") || passed;
  return detail ? `Waiting for the merge: ${detail}` : "Waiting for the merge";
}

type FeatureAction = (featureId: string) => void;

type RetryActionsProps = {
  feature: FeatureSummary;
  onRetry: FeatureAction;
  onCancel: FeatureAction;
};

function RetryActions({ feature, onRetry, onCancel }: RetryActionsProps): ReactNode {
  const cancel = (): void => {
    if (confirm(`Cancel "${feature.title}"? What you have not approved yet is put back.`))
      onCancel(feature.id);
  };
  return (
    <>
      <button type="button" className="primary" onClick={(): void => onRetry(feature.id)}>
        Retry
      </button>
      <button type="button" onClick={cancel}>
        Cancel
      </button>
    </>
  );
}

function FeaturePlan({ feature, open }: { feature: FeatureSummary; open?: boolean }): ReactNode {
  if (feature.tasks.length === 0) return null;
  const done = feature.tasks.filter((task) => task.status === "done").length;
  return (
    <details className="plan-run" open={open}>
      <summary>
        Plan: {done} of {feature.tasks.length} done
      </summary>
      <Later isSilent>
        <PlanRun tasks={feature.tasks} />
      </Later>
    </details>
  );
}

type FeatureSectionProps = {
  id: string;
  title: string;
  features: readonly FeatureSummary[];
  children: (feature: FeatureSummary) => ReactNode;
};

function FeatureSection({ id, title, features, children }: FeatureSectionProps): ReactNode {
  if (features.length === 0) return null;
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>
        {title}
        <small>{features.length}</small>
      </h2>
      <ul className="card-list">
        {features.map(
          (feature): ReactNode => (
            <li key={feature.id}>{children(feature)}</li>
          ),
        )}
      </ul>
    </section>
  );
}

type ShippedFeatureProps = {
  feature: FeatureSummary;
  onRetry: FeatureAction;
  onFix: FeatureAction;
  onCancel: FeatureAction;
};

function ShippedFeature({ feature, onRetry, onFix, onCancel }: ShippedFeatureProps): ReactNode {
  const request = feature.mergeRequest;
  const needsFix = request?.checks === "failed" || request?.conflict;
  return (
    <>
      <span>{feature.title}</span>
      <small>{shipStatusText(feature)}</small>
      {feature.state === "ship_failed" && feature.stopReason && <small>{feature.stopReason}</small>}
      <FeaturePlan feature={feature} />
      <div>
        {request && WEB_URL.test(request.url) && (
          <a href={request.url} target="_blank" rel="noreferrer">
            {request.ref}
          </a>
        )}
        {feature.state === "ship_failed" && (
          <RetryActions feature={feature} onRetry={onRetry} onCancel={onCancel} />
        )}
        {feature.state === "waiting_merge" && needsFix && (
          <button type="button" className="primary" onClick={(): void => onFix(feature.id)}>
            Fix
          </button>
        )}
      </div>
    </>
  );
}

type WaitingSectionProps = {
  waiting: readonly WaitingSlip[];
  onOpen: (slip: WaitingSlip) => void;
};

function WaitingSection({ waiting, onOpen }: WaitingSectionProps): ReactNode {
  if (waiting.length === 0) return null;
  return (
    <section aria-labelledby="work-waiting">
      <h2 id="work-waiting">Waiting for you</h2>
      <ul className="crew">
        {waiting.map(
          (slip): ReactNode => (
            <li key={slip.id}>
              <Person
                name={slip.who}
                state="need"
                head={slip.head}
                says={slip.sub}
                onPick={(): void => onOpen(slip)}
              />
            </li>
          ),
        )}
      </ul>
    </section>
  );
}

function RestingSection({ names }: { names: readonly string[] }): ReactNode {
  return (
    <section aria-labelledby="work-rest">
      <h2 id="work-rest">Resting</h2>
      <ul className="crew rest">
        {names.map(
          (name): ReactNode => (
            <li key={name}>
              <Person name={name} state="off" says="Ready" />
            </li>
          ),
        )}
      </ul>
    </section>
  );
}

type FeatureSectionsProps = {
  halted: readonly FeatureSummary[];
  working: readonly FeatureSummary[];
  shipping: readonly FeatureSummary[];
  onRetry: FeatureAction;
  onFix: FeatureAction;
  onCancel: FeatureAction;
  onUrgent: (featureId: string, urgent: boolean) => void;
};

function FeatureSections({
  halted,
  working,
  shipping,
  onRetry,
  onFix,
  onCancel,
  onUrgent,
}: FeatureSectionsProps): ReactNode {
  return (
    <>
      <FeatureSection id="work-halted" title="Stopped" features={halted}>
        {(feature: FeatureSummary): ReactNode => (
          <>
            <span>{feature.title}</span>
            <small>{feature.stopReason}</small>
            <FeaturePlan feature={feature} />
            <div>
              <RetryActions feature={feature} onRetry={onRetry} onCancel={onCancel} />
            </div>
          </>
        )}
      </FeatureSection>
      <FeatureSection id="work-features" title="Features" features={working}>
        {(feature: FeatureSummary): ReactNode => (
          <>
            <span>{feature.title}</span>
            <small>{stageOf(feature).say}</small>
            <FeaturePlan feature={feature} open />
            <div>
              <button
                type="button"
                aria-pressed={feature.urgent}
                title="An urgent feature's agents go first when there is a line for a place"
                onClick={(): void => onUrgent(feature.id, !feature.urgent)}
              >
                {feature.urgent ? "Urgent" : "Make urgent"}{" "}
                {feature.urgent && <Icon name="check" />}
              </button>
            </div>
          </>
        )}
      </FeatureSection>
      <FeatureSection id="work-prs" title="Merge / Pull Requests" features={shipping}>
        {(feature: FeatureSummary): ReactNode => (
          <ShippedFeature feature={feature} onRetry={onRetry} onFix={onFix} onCancel={onCancel} />
        )}
      </FeatureSection>
    </>
  );
}

type TeamBoardProps = FeatureSectionsProps &
  WaitingSectionProps & {
    todos: readonly Todo[] | null;
    rows: readonly JobRow[];
    onJump: (row: number) => void;
    onAct?: OnAct;
    children: ReactNode;
  };

export default function TeamBoard({
  waiting,
  onOpen,
  todos,
  rows,
  onJump,
  onAct,
  children,
  ...features
}: TeamBoardProps): ReactNode {
  const agents = useMemo(() => agentsOf(rows), [rows]);
  const shellJobs = useMemo(
    () => rows.filter((row) => row.kind === "bash" || row.kind === "check"),
    [rows],
  );
  const running = agents.filter((agent) => agent.status === "running");
  const finished = agents.filter((agent) => agent.status !== "running");
  const resting = TEAM.filter(
    (name) =>
      !agents.some((agent) => agent.name === name) && !waiting.some((slip) => slip.who === name),
  );
  return (
    <div className="work">
      <WaitingSection waiting={waiting} onOpen={onOpen} />
      {running.length > 0 && (
        <section aria-labelledby="work-at">
          <h2 id="work-at">Working</h2>
          <Agents rows={running} onPick={onJump} onAct={onAct} />
        </section>
      )}
      {todos && <TodoPanel todos={todos} startOpen />}
      <Jobs rows={shellJobs} onJump={onJump} />
      <FeatureSections {...features} />
      {finished.length > 0 && (
        <section aria-labelledby="work-over">
          <h2 id="work-over">Worked here</h2>
          <Agents rows={finished} onPick={onJump} onAct={onAct} />
        </section>
      )}
      {children}
      <RestingSection names={resting} />
    </div>
  );
}
