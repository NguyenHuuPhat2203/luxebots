import { memo, type ReactNode, useMemo, useState } from "react";
import { formatDuration, targetOf } from "../blocks.ts";
import { Nested } from "../blocks/TaskBlock.tsx";
import { Glyph } from "../blocks/Frame.tsx";
import { useRel } from "../blocks/openers.ts";
import { openStepOf, type RunGroup, resultInput } from "../feed.ts";
import { count, money } from "../format.ts";
import type { TraceMessage } from "../types.ts";
import { Elapsed } from "./Elapsed.tsx";
import Icon from "./Icon.tsx";
import Markdown from "./Markdown.tsx";
import type { RunState } from "../../../src/core/wire.ts";

const RUN_STATE_LABEL: Record<RunState, string> = {
  running: "Working",
  done: "Finished",
  failed: "Failed",
  stopped: "Stopped",
};

function runStateOf(run: RunGroup, result: TraceMessage | undefined): RunState {
  if (result) return resultInput(result).isError ? "failed" : "done";
  if (run.live) return "running";
  return run.done ? "done" : "stopped";
}

type RunFacts = {
  own: TraceMessage[];
  state: RunState;
  durationMs: number | undefined;
  startedMs: number | undefined;
  stats: string;
  latest: TraceMessage | undefined;
  said: string | undefined;
};

function runFactsOf(run: RunGroup): RunFacts {
  const own = run.rows.filter((row: TraceMessage) => !row.parent);
  const result = own.findLast((row: TraceMessage) => row.kind === "result");
  const facts = resultInput(result);
  const state = runStateOf(run, result);
  const toolCount = own.filter((row: TraceMessage) => row.kind === "tool_use").length;
  const stats = [count(toolCount, "tool")];
  if (facts.costUsd != null) stats.push(money(facts.costUsd, 2));
  return {
    own,
    state,
    durationMs: facts.durationMs,
    startedMs: own[0]?.at ? own[0].at * 1000 : undefined,
    stats: stats.join(", "),
    latest: state === "running" ? openStepOf(own) : undefined,
    said: own.findLast((row: TraceMessage) => row.kind === "text" && !row.input?.thinking)?.text,
  };
}

function RunTime({ facts }: { facts: RunFacts }): ReactNode {
  if (facts.durationMs !== undefined) return `, ${formatDuration(facts.durationMs)}`;
  if (facts.state !== "running" || !facts.startedMs) return null;
  return (
    <>
      , <Elapsed sinceMs={facts.startedMs} />
    </>
  );
}

function useDoing(latest: TraceMessage | undefined): string | undefined {
  const rel = useRel();
  if (!latest) return undefined;
  const input = (latest.input ?? {}) as Record<string, unknown>;
  const what = targetOf(latest.tool ?? "", input) || latest.text.split("\n")[0];
  return `${latest.tool}${what ? `: ${rel(what)}` : ""}`;
}

type FeatureRunProps = { run: RunGroup; gateTexts: Set<string> };

function FeatureRun({ run, gateTexts }: FeatureRunProps): ReactNode {
  const [open, setOpen] = useState(false);
  const facts = useMemo((): RunFacts => runFactsOf(run), [run]);
  const openRows = useMemo(
    (): TraceMessage[] =>
      facts.own.filter((row: TraceMessage) => !(row.kind === "result" && gateTexts.has(row.text))),
    [facts, gateTexts],
  );
  const doing = useDoing(facts.latest);
  return (
    <div className="steps-line run" data-row={run.at}>
      <button type="button" aria-expanded={open} title={run.fid} onClick={() => setOpen(!open)}>
        <Glyph state={facts.state} />
        <span className="run-doing">{doing ?? RUN_STATE_LABEL[facts.state]}</span>
        <small>
          {facts.stats}
          <RunTime facts={facts} />
        </small>
        <Icon name="chevron-right" />
      </button>
      {facts.said && !open && <Markdown text={facts.said} />}
      {open && (
        <div className="steps-detail">
          <Nested rows={openRows} live={run.live} />
        </div>
      )}
    </div>
  );
}
export default memo(FeatureRun);
