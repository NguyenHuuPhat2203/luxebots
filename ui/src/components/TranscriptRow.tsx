import { memo, type NamedExoticComponent, type ReactNode } from "react";
import BlockView from "../blocks/BlockView.tsx";
import StepsView from "../blocks/Steps.tsx";
import TaskView from "../blocks/TaskBlock.tsx";
import type { TranscriptView, RunGroup } from "../feed.ts";
import { linkify } from "../shared.tsx";
import { slipId } from "../slips.ts";
import { type Marks, steerNote } from "../steer_marks.ts";
import type { TranscriptLine } from "../transcript_rows.ts";
import type { ChannelMessage } from "../../../src/core/wire.ts";
import { FEEDS, type TraceMessage } from "../types.ts";
import { ChallengeButton, ChallengeCard } from "./Challenge.tsx";
import FeatureRun from "./FeatureRun.tsx";
import GateRecord from "./GateRecord.tsx";
import HumanLine, { type Forking } from "./HumanLine.tsx";
import Icon from "./Icon.tsx";
import Markdown from "./Markdown.tsx";
import TraceLine, { Prose } from "./TraceLine.tsx";

const FAILURE_TEXT: RegExp = /\b(error|failed|failure|could not|cannot|denied|unauthori[sz]ed)\b/i;

type Notice = Extract<ChannelMessage, { type: "notify" }>;
type Fork = Extract<ChannelMessage, { type: "fork" }>;
type RunProps = { run: RunGroup; gateTexts: Set<string> };

function isSameRun(before: RunProps, after: RunProps): boolean {
  const { run } = before;
  const next = after.run;
  return (
    run.key === next.key &&
    run.rowId === next.rowId &&
    run.live === next.live &&
    run.done === next.done &&
    run.rows.length === next.rows.length &&
    run.rows.every((row, i) => row === next.rows[i]) &&
    before.gateTexts.size === after.gateTexts.size &&
    Array.from(before.gateTexts).every((text) => after.gateTexts.has(text))
  );
}

const RunRow: NamedExoticComponent<RunProps> = memo(FeatureRun, isSameRun);
const GateRow: NamedExoticComponent<Parameters<typeof GateRecord>[0]> = memo(GateRecord);
const HumanRow: NamedExoticComponent<Parameters<typeof HumanLine>[0]> = memo(HumanLine);

function NoticeView({ notice }: { notice: Notice }): ReactNode {
  if (notice.challenge) return <ChallengeCard notice={notice} />;
  if (notice.aside) {
    return (
      <div className="aside" data-row={notice.id}>
        <div className="aside-tag">side question: not in the conversation</div>
        <Markdown text={notice.text} />
      </div>
    );
  }
  const isBad = FAILURE_TEXT.test(notice.text) || notice.watchdog === "blocker";
  const mail = FEEDS.includes(notice.channel) ? " mail" : "";
  return (
    <div className={`line system${mail}${isBad ? " error" : ""}`} data-row={notice.id}>
      <Icon name={isBad ? "triangle-alert" : "circle-dot"} />
      <span>{linkify(notice.text)}</span>
    </div>
  );
}

const NoticeRow: NamedExoticComponent<{ notice: Notice }> = memo(NoticeView);

function ForkView({ fork }: { fork: Fork }): ReactNode {
  return (
    <div className="line system" data-row={fork.id}>
      <Icon name="git-branch" />
      <span>{fork.title}</span>
    </div>
  );
}

const ForkRow: NamedExoticComponent<{ fork: Fork }> = memo(ForkView);

function TraceRow({ message }: { message: TraceMessage }): ReactNode {
  if (message.kind === "text" || (message.kind === "delta" && !message.tool))
    return <Prose message={message} hasHeader={false} />;
  return <TraceLine message={message} />;
}

export type RowContext = {
  steps: TranscriptView["steps"];
  gateTexts: TranscriptView["gateTexts"];
  openSlipIds: ReadonlySet<string>;
  marks: Marks;
  pendingSteerIds: ReadonlySet<string>;
  forking: Forking | null;
  isLive: boolean;
};

type TranscriptRowProps = { line: TranscriptLine; isLast: boolean; context: RowContext };

export default function TranscriptRow({ line, isLast, context }: TranscriptRowProps): ReactNode {
  if (line.type === "run") return <RunRow run={line} gateTexts={context.gateTexts} />;
  switch (line.type) {
    case "steps":
      return <StepsView steps={line} live={context.isLive && isLast} />;
    case "tasks":
      return (
        <div className="block-wrap" data-row={line.blocks[0].row.id}>
          <TaskView
            id={line.key}
            blocks={line.blocks}
            steps={context.steps}
            live={context.isLive}
          />
        </div>
      );
    case "block":
      return <BlockView block={line} />;
    case "trace":
      return (
        <>
          <TraceRow message={line} />
          <ChallengeButton row={line.id} />
        </>
      );
    case "ask":
      if (context.openSlipIds.has(slipId(line))) return null;
      return (
        <GateRow id={line.id} kind={line.kind} gate={line.gate} text={line.text} data={line.data} />
      );
    case "human":
      return (
        <HumanRow
          message={line}
          note={line.told ? steerNote(line, context.marks, context.pendingSteerIds) : null}
          forking={context.forking}
        />
      );
    case "fork":
      return <ForkRow fork={line} />;
    case "notify":
      return <NoticeRow notice={line} />;
    default:
      return null;
  }
}
