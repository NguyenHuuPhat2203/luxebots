import {
  Fragment,
  type ReactNode,
  type UIEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  ChangeDiffBody,
  FeatureSummary,
  QueuedMessage,
  SlipMessage,
} from "../../../src/core/wire.ts";
import type { CallResult } from "../../../ui/src/api.ts";
import {
  argsOfBlock,
  type Entry,
  editStat,
  entriesOf,
  type FoldedCalls,
  foldSteps,
  formatDuration,
  rangeLabel,
  readRange,
  relPath,
  resultFacts,
  stepsText,
  subagentRow,
  type ToolBlock,
  targetOf,
} from "../../../ui/src/blocks.ts";
import { chatName, sourceLabel } from "../../../ui/src/chat_list.ts";
import { joinDrafts, queuedOf } from "../../../ui/src/dock.ts";
import { stageOf, stepState, WAY } from "../../../ui/src/feature_stage.ts";
import {
  ownedFeatures,
  type RunGroup,
  readTranscriptView,
  resultInput,
  type TranscriptView,
  turnRunning,
} from "../../../ui/src/feed.ts";
import { checkText, count, money, roleName } from "../../../ui/src/format.ts";
import { agentsOf, type JobRow, jobRows } from "../../../ui/src/job_rows.ts";
import {
  linkHost,
  type MarkdownBlock,
  type Inline as MdInline,
  parseMarkdown,
} from "../../../ui/src/markdown.ts";
import {
  changeOf,
  dockedSlips,
  frontOf,
  oneLine,
  slipBrief,
  slipId,
  slipTitle,
  toolOf,
} from "../../../ui/src/slips.ts";
import { steerNote } from "../../../ui/src/steer_marks.ts";
import type { TraceMessage } from "../../../ui/src/types.ts";
import type { Machine } from "../machines.ts";
import type { FeatureAction, ProjectSession, SessionState, SlipAnswerInput } from "../session.ts";
import Composer, { type ComposerDraft, type RestoredDraft } from "./Composer.tsx";
import Face from "./Face.tsx";
import Icon, { type IconName } from "./Icon.tsx";
import SlipSheet from "./SlipSheet.tsx";
import VerticalDiff from "./VerticalDiff.tsx";

const FAILURE_NOTE = /\b(error|failed|failure|could not|cannot|denied|unauthori[sz]ed)\b/i;

export interface ChatViewProps {
  readonly machine: Machine;
  readonly session: ProjectSession;
  readonly state: SessionState;
  readonly chatId: string;
  readonly onBack: () => void;
}

function formatClock(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}

function checkIconName(passed: boolean | null): IconName {
  if (passed === true) return "circle-check";
  return passed === false ? "circle-x" : "circle";
}

function MdInlines(props: { readonly nodes: readonly MdInline[] }): ReactNode {
  let seq = 0;
  return props.nodes.map((node): ReactNode => {
    const nodeKey = `in-${++seq}`;
    switch (node.type) {
      case "text":
      case "source":
      case "page":
        return <Fragment key={nodeKey}>{node.text}</Fragment>;
      case "code":
        return <code key={nodeKey}>{node.text}</code>;
      case "image":
        return <Fragment key={nodeKey}>{node.alt}</Fragment>;
      case "link": {
        const host = linkHost(node.href, node.children);
        return (
          <Fragment key={nodeKey}>
            <a href={node.href} target="_blank" rel="noreferrer">
              <MdInlines nodes={node.children} />
            </a>
            {host && <span className="m-md-host"> ({host})</span>}
          </Fragment>
        );
      }
      case "strong":
        return (
          <strong key={nodeKey}>
            <MdInlines nodes={node.children} />
          </strong>
        );
      case "em":
        return (
          <em key={nodeKey}>
            <MdInlines nodes={node.children} />
          </em>
        );
      case "del":
        return (
          <del key={nodeKey}>
            <MdInlines nodes={node.children} />
          </del>
        );
      default:
        return null;
    }
  });
}

function MdCodeBlock(props: { readonly lang: string; readonly value: string }): ReactNode {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number>(0);

  useEffect(() => (): void => window.clearTimeout(timerRef.current), []);

  const copy = (): void => {
    void navigator.clipboard
      ?.writeText(props.value)
      .then((): void => {
        setCopied(true);
        window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout((): void => setCopied(false), 1500);
      })
      .catch((): undefined => undefined);
  };

  return (
    <div className="m-md-code">
      <div className="m-md-code-bar">
        <span>{props.lang || "code"}</span>
        <button type="button" onClick={copy}>
          <Icon name={copied ? "check" : "copy"} />
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre>
        <code>{props.value}</code>
      </pre>
    </div>
  );
}

function MdTable(props: { readonly block: Extract<MarkdownBlock, { type: "table" }> }): ReactNode {
  const { block } = props;
  let headCol = 0;
  let rowNum = 0;
  return (
    <div className="m-md-table">
      <table>
        <thead>
          <tr>
            {block.head.map((cell): ReactNode => {
              const col = headCol++;
              return (
                <th key={`h-${col}`} style={{ textAlign: block.align[col] ?? undefined }}>
                  <MdInlines nodes={cell} />
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row): ReactNode => {
            const currentRow = rowNum++;
            let colNum = 0;
            return (
              <tr key={`r-${currentRow}`}>
                {row.map((cell): ReactNode => {
                  const col = colNum++;
                  return (
                    <td
                      key={`c-${currentRow}-${col}`}
                      style={{ textAlign: block.align[col] ?? undefined }}
                    >
                      <MdInlines nodes={cell} />
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function MdBlocks(props: { readonly blocks: readonly MarkdownBlock[] }): ReactNode {
  let seq = 0;
  return props.blocks.map((block): ReactNode => {
    const blockKey = `blk-${++seq}`;
    switch (block.type) {
      case "heading": {
        const level = Math.min(6, Math.max(1, block.level));
        const Tag = `h${level}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
        return (
          <Tag key={blockKey}>
            <MdInlines nodes={block.children} />
          </Tag>
        );
      }
      case "p":
        return (
          <p key={blockKey}>
            <MdInlines nodes={block.children} />
          </p>
        );
      case "hr":
        return <hr key={blockKey} />;
      case "code":
        return <MdCodeBlock key={blockKey} lang={block.lang} value={block.text} />;
      case "quote":
        return (
          <blockquote key={blockKey}>
            <MdBlocks blocks={block.blocks} />
          </blockquote>
        );
      case "list": {
        const Tag = block.ordered ? "ol" : "ul";
        let itemSeq = 0;
        return (
          <Tag key={blockKey} start={block.ordered && block.start !== 1 ? block.start : undefined}>
            {block.items.map(
              (item): ReactNode => (
                <li key={`li-${++itemSeq}`} className={item.check === null ? undefined : "task"}>
                  {item.check !== null && (
                    <input
                      type="checkbox"
                      checked={item.check}
                      disabled
                      aria-label={item.check ? "done" : "to do"}
                    />
                  )}
                  <MdInlines nodes={item.children} />
                  {item.blocks.length > 0 && <MdBlocks blocks={item.blocks} />}
                </li>
              ),
            )}
          </Tag>
        );
      }
      case "table":
        return <MdTable key={blockKey} block={block} />;
      default:
        return null;
    }
  });
}

function MobileMarkdown(props: { readonly text: string; readonly streaming?: boolean }): ReactNode {
  const blocks = useMemo((): MarkdownBlock[] => parseMarkdown(props.text), [props.text]);
  return (
    <div className="m-md">
      <MdBlocks blocks={blocks} />
      {props.streaming && <span className="m-cursor" aria-hidden />}
    </div>
  );
}

function stepSnippetOf(block: ToolBlock, args: Record<string, unknown>): string {
  if (block.state === "failed" && block.result?.text) return oneLine(block.result.text, 140).line;
  if (block.tool === "Bash" && typeof args.command === "string") {
    return oneLine(args.command, 140).line;
  }
  return "";
}

function StepBlockRow(props: { readonly block: ToolBlock; readonly repo: string }): ReactNode {
  const { block, repo } = props;
  const args = argsOfBlock(block);
  const rawTarget = targetOf(block.tool, args);
  const labelTarget = rawTarget ? relPath(rawTarget, repo) : "";
  const stat = block.result?.kind === "diff" ? editStat(block) : null;
  const dur = resultFacts(block.result).durationMs;

  const metaParts: string[] = [];
  if (stat) metaParts.push(`+${stat.add} -${stat.del}`);
  if (block.tool === "Read") {
    const range = rangeLabel(readRange(args, resultFacts(block.result)));
    if (range) metaParts.push(range);
  }
  if (
    block.state === "running" ||
    block.state === "failed" ||
    block.state === "stopped" ||
    block.state === "warning"
  ) {
    metaParts.push(block.state);
  }
  if (dur != null) metaParts.push(formatDuration(dur));
  const snippet = stepSnippetOf(block, args);

  return (
    <div className={block.state === "failed" ? "m-step-item failed" : "m-step-item"}>
      <div className="m-step-head">
        <span>
          {block.tool}
          {labelTarget ? `: ${labelTarget}` : ""}
        </span>
        {metaParts.length > 0 && <span className="m-step-meta">{metaParts.join(" ")}</span>}
      </div>
      {snippet && <p className="m-step-sub">{snippet}</p>}
    </div>
  );
}

function CollapsibleSteps(props: {
  readonly steps: FoldedCalls;
  readonly repo: string;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const total = props.steps.members.reduce(
    (sum, item) => sum + (item.type === "reads" ? item.blocks.length : 1),
    0,
  );

  return (
    <div className="m-steps">
      <button
        type="button"
        className="m-steps-toggle"
        aria-expanded={open}
        onClick={(): void => setOpen((value) => !value)}
      >
        <Icon name="chevron-right" className="m-steps-chev" />
        <span>{stepsText(props.steps)}</span>
        <span className="m-step-meta">{count(total, "step")}</span>
      </button>

      {open && (
        <div className="m-steps-list">
          {props.steps.members.map((entry): ReactNode => {
            if (entry.type === "thought") {
              return (
                <div key={entry.key} className="m-step-item">
                  <div className="m-step-head">
                    <span>Thinking</span>
                    {entry.durationMs != null && (
                      <span className="m-step-meta">{formatDuration(entry.durationMs)}</span>
                    )}
                  </div>
                  {!entry.redacted && entry.text && (
                    <p className="m-step-sub">{oneLine(entry.text, 180).line}</p>
                  )}
                </div>
              );
            }
            if (entry.type === "reads") {
              return entry.blocks.map(
                (block): ReactNode => (
                  <StepBlockRow key={block.key} block={block} repo={props.repo} />
                ),
              );
            }
            return <StepBlockRow key={entry.key} block={entry} repo={props.repo} />;
          })}
        </div>
      )}
    </div>
  );
}

function runStateLabel(
  run: RunGroup,
  result: TraceMessage | undefined,
  isError: boolean,
): "running" | "failed" | "done" | "stopped" {
  if (result) return isError ? "failed" : "done";
  if (run.live) return "running";
  return run.done ? "done" : "stopped";
}

function runHeadingText(
  state: "running" | "failed" | "done" | "stopped",
  activeTool: TraceMessage | undefined,
  repo: string,
): string {
  if (activeTool) {
    const activeTarget = targetOf(
      activeTool.tool ?? "",
      (activeTool.input ?? {}) as Record<string, unknown>,
    );
    return `${activeTool.tool}${activeTarget ? `: ${relPath(activeTarget, repo)}` : ""}`;
  }
  if (state === "running") return "Working";
  if (state === "failed") return "Failed";
  return state === "stopped" ? "Stopped" : "Finished";
}

function TurnEndLine(props: { readonly trace: TraceMessage }): ReactNode {
  const info = resultInput(props.trace);
  const meta = [
    info.costUsd != null ? money(info.costUsd, 3) : "",
    info.durationMs != null ? formatDuration(info.durationMs) : "",
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <div className={info.isError ? "m-turn-end err" : "m-turn-end"}>
      {info.isError ? props.trace.text || "Turn failed" : meta || props.trace.text}
    </div>
  );
}

function NestedRunEntryRow(props: { readonly entry: Entry; readonly repo: string }): ReactNode {
  const { entry, repo } = props;
  if ("rows" in entry) return null;
  if (entry.type === "block") return <StepBlockRow block={entry} repo={repo} />;
  if (entry.type === "reads") {
    return (
      <>
        {entry.blocks.map(
          (block): ReactNode => (
            <StepBlockRow key={block.key} block={block} repo={repo} />
          ),
        )}
      </>
    );
  }
  if (entry.type === "trace" && entry.kind === "text") {
    return (
      <div className="m-step-item">
        <MobileMarkdown text={entry.text} />
      </div>
    );
  }
  if (entry.type === "trace" && entry.kind === "result") {
    return <TurnEndLine trace={entry} />;
  }
  return null;
}

function NestedRunEntries(props: {
  readonly entries: readonly Entry[];
  readonly repo: string;
}): ReactNode {
  let seq = 0;
  return (
    <div className="m-steps-list">
      {props.entries.map((entry): ReactNode => {
        const keyNum = ++seq;
        const entryKey = "key" in entry ? entry.key : `ne-${keyNum}`;
        return <NestedRunEntryRow key={entryKey} entry={entry} repo={props.repo} />;
      })}
    </div>
  );
}

function FeatureRunCard(props: {
  readonly run: RunGroup;
  readonly repo: string;
  readonly gateTexts: ReadonlySet<string>;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const own = props.run.rows.filter((row) => !row.parent);
  const result = own.findLast((row) => row.kind === "result");
  const info = resultInput(result);
  const state = runStateLabel(props.run, result, Boolean(info.isError));
  const tools = own.filter((row) => row.kind === "tool_use").length;
  const activeTool =
    state === "running" ? own.findLast((row) => row.kind === "tool_use") : undefined;
  const heading = runHeadingText(state, activeTool, props.repo);

  const metaParts = [count(tools, "step")];
  if (info.costUsd != null) metaParts.push(money(info.costUsd, 2));
  if (info.durationMs != null) metaParts.push(formatDuration(info.durationMs));

  const lastSaid = own.findLast((row) => row.kind === "text" && !row.input?.thinking)?.text;
  const nestedEntries = useMemo((): Entry[] => {
    if (!open) return [];
    const filtered = own.filter((row) => !(row.kind === "result" && props.gateTexts.has(row.text)));
    return entriesOf(filtered, props.run.live);
  }, [open, own, props.gateTexts, props.run.live]);

  return (
    <div className="m-steps">
      <button
        type="button"
        className="m-steps-toggle"
        aria-expanded={open}
        onClick={(): void => setOpen((value) => !value)}
      >
        <Icon name="chevron-right" className="m-steps-chev" />
        <span>{heading}</span>
        <span className="m-step-meta">{metaParts.join(" ")}</span>
      </button>
      {lastSaid && !open && <MobileMarkdown text={lastSaid} />}
      {open && <NestedRunEntries entries={nestedEntries} repo={props.repo} />}
    </div>
  );
}

function SlipReceipt(props: { readonly slip: SlipMessage }): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <div className="m-receipt">
      <button
        type="button"
        className="m-steps-toggle"
        aria-expanded={open}
        onClick={(): void => setOpen((value) => !value)}
      >
        <Icon name="file-pen" />
        <span>{slipBrief(props.slip)}</span>
        <Icon name="chevron-right" className="m-steps-chev" />
      </button>
      {open && <pre className="m-receipt-pre">{props.slip.text}</pre>}
    </div>
  );
}

function FeatureWayBar(props: { readonly feature: FeatureSummary }): ReactNode {
  const stage = stageOf(props.feature);
  if (stage.step === null) return null;

  return (
    <ol className="m-way" aria-label="Feature stages">
      {WAY.map((step, i): ReactNode => {
        const status = stepState(i, stage);
        const className = status === "ahead" ? "" : status;
        return (
          <li key={step} className={className} aria-current={i === stage.step ? "step" : undefined}>
            {step}
          </li>
        );
      })}
    </ol>
  );
}

function DiffModalSheet(props: {
  readonly change: NonNullable<SessionState["change"]>;
  readonly loadDiff: (file: string) => Promise<CallResult<ChangeDiffBody>>;
  readonly hasWaitingChangeSlip: boolean;
  readonly onOpenSlip: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const titleId = useId();
  const { onClose } = props;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return (): void => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div className="m-sheet-backdrop" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <button
        type="button"
        className="m-sheet-scrim"
        aria-label="Close diff"
        tabIndex={-1}
        onClick={onClose}
      />

      <div className="m-sheet">
        <div className="m-sheet-head">
          <h2 id={titleId}>Changed files ({props.change.files.length})</h2>
          <button type="button" className="btn-icon" aria-label="Close" onClick={onClose}>
            <Icon name="x" />
          </button>
        </div>

        <div className="m-sheet-body">
          {props.change.checks.length > 0 && (
            <div className="slip-checks">
              {props.change.checks.map(
                (check): ReactNode => (
                  <span
                    key={check.name}
                    className={check.ok === false ? "m-banner err" : "m-banner ok"}
                  >
                    <Icon name={checkIconName(check.ok)} />
                    <span>{checkText(check)}</span>
                  </span>
                ),
              )}
            </div>
          )}
          {props.change.held.length > 0 && (
            <div className="m-banner warn">
              <Icon name="hand" />
              <span>{props.change.held.join("; ")}</span>
            </div>
          )}
          <VerticalDiff files={props.change.files} loadDiff={props.loadDiff} />
        </div>

        {props.hasWaitingChangeSlip && (
          <div className="m-sheet-foot">
            <button
              type="button"
              className="btn-accent grow"
              onClick={(): void => {
                onClose();
                props.onOpenSlip();
              }}
            >
              Review and approve
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function slipDockSubtitle(slip: SlipMessage, extraCount: number): string {
  const extra = extraCount > 0 ? ` (+${extraCount} more)` : "";
  if (slip.kind === "change") {
    const data = changeOf(slip);
    if (!data) return `Tap to inspect and approve${extra}`;
    const failed = data.checks.some((check) => check.ok === false);
    return `${count(data.files.length, "file")}${failed ? ", checks failed" : ""}${extra}`;
  }
  if (slip.kind === "tool") {
    const tool = toolOf(slip);
    if (!tool) return `Tap to allow or deny${extra}`;
    return `${tool.tool}: ${oneLine(tool.detail, 56).line}${extra}`;
  }
  return `${slipBrief(slip)}${extra}`;
}

function chatSubtitleOf(
  feature: FeatureSummary | null,
  copyBranch: string | undefined,
  source: string,
): string {
  if (feature) return feature.branch ? `Whole team, ${feature.branch}` : "Whole team";
  if (copyBranch) return `One agent, ${copyBranch}`;
  return ["One agent", source && `from ${source}`].filter(Boolean).join(", ");
}

function recoveryMessageOf(feature: FeatureSummary | null): string {
  if (!feature) return "";
  if (feature.state === "halted") return feature.stopReason || "This feature stopped on an error.";
  if (feature.state === "ship_failed") {
    return feature.stopReason || "Could not open or update the pull request.";
  }
  return [
    feature.mergeRequest?.checks === "failed" && "Pull request checks failed",
    feature.mergeRequest?.conflict && "Pull request has merge conflicts",
  ]
    .filter(Boolean)
    .join(" and ");
}

function RunningAgentsStrip(props: {
  readonly agents: readonly JobRow[];
  readonly stoppingAgentKey: string | null;
  readonly onStopAgent: (key: string, channel: string, id: string) => Promise<void>;
}): ReactNode {
  if (props.agents.length === 0) return null;
  return (
    <section className="m-agents-strip" aria-label="Running agents">
      {props.agents.map(
        (agent): ReactNode => (
          <div key={agent.key} className="m-agent-chip">
            <Face name={agent.name} size={26} state="run" />
            <div className="m-agent-chip-text">
              <strong>{roleName(agent.name)}</strong>
              {agent.tool?.name && <span>{agent.tool.name}</span>}
            </div>
            {agent.act && (
              <button
                type="button"
                className="btn-danger m-agent-stop"
                aria-label={`Stop ${roleName(agent.name)}`}
                disabled={props.stoppingAgentKey === agent.key}
                onClick={(): void => {
                  if (agent.act) void props.onStopAgent(agent.key, agent.act.channel, agent.act.id);
                }}
              >
                <Icon name="square" />
              </button>
            )}
          </div>
        ),
      )}
    </section>
  );
}

function FeatureRecoveryBar(props: {
  readonly feature: FeatureSummary;
  readonly needsRetry: boolean;
  readonly needsFix: boolean;
  readonly confirmCancel: boolean;
  readonly actingFeature: FeatureAction | null;
  readonly onAction: (fid: string, action: FeatureAction) => Promise<void>;
  readonly onToggleConfirmCancel: (confirm: boolean) => void;
}): ReactNode {
  const { feature, needsRetry, needsFix, confirmCancel, actingFeature } = props;
  return (
    <section className="m-recovery" aria-label="Feature recovery">
      <p>{recoveryMessageOf(feature)}</p>

      {needsRetry && !confirmCancel && (
        <>
          <button
            type="button"
            className="btn-accent"
            disabled={actingFeature !== null}
            onClick={(): void => void props.onAction(feature.id, "retry")}
          >
            <Icon name="rotate-ccw" />
            {actingFeature === "retry" ? "Retrying…" : "Retry"}
          </button>
          <button
            type="button"
            className="btn-danger"
            disabled={actingFeature !== null}
            onClick={(): void => props.onToggleConfirmCancel(true)}
          >
            <Icon name="x" />
            Cancel
          </button>
        </>
      )}

      {needsRetry && confirmCancel && (
        <>
          <button
            type="button"
            disabled={actingFeature !== null}
            onClick={(): void => props.onToggleConfirmCancel(false)}
          >
            Keep
          </button>
          <button
            type="button"
            className="btn-danger"
            disabled={actingFeature !== null}
            onClick={(): void => void props.onAction(feature.id, "cancel")}
          >
            {actingFeature === "cancel" ? "Cancelling…" : "Confirm cancel"}
          </button>
        </>
      )}

      {needsFix && (
        <button
          type="button"
          className="btn-accent"
          disabled={actingFeature !== null}
          onClick={(): void => void props.onAction(feature.id, "fix")}
        >
          <Icon name="wrench" />
          {actingFeature === "fix" ? "Fixing…" : "Fix"}
        </button>
      )}

      {feature.mergeRequest && /^https?:\/\//i.test(feature.mergeRequest.url) && (
        <a className="m-head-chip" href={feature.mergeRequest.url} target="_blank" rel="noreferrer">
          <Icon name="git-branch" />
          <span>{feature.mergeRequest.ref}</span>
        </a>
      )}
    </section>
  );
}

function subagentSubtitleOf(row: ReturnType<typeof subagentRow>, repo: string): string {
  if (row.tool) {
    return `${row.tool.name}${row.tool.target ? `: ${relPath(row.tool.target, repo)}` : ""}`;
  }
  return row.description || oneLine(row.text, 100).line;
}

function SubagentTaskRow(props: {
  readonly block: ToolBlock;
  readonly steps: readonly TraceMessage[];
  readonly repo: string;
  readonly chatId: string;
  readonly nowMs: number;
  readonly live: boolean;
  readonly stoppingAgentKey: string | null;
  readonly onStopAgent: (key: string, channel: string, id: string) => Promise<void>;
}): ReactNode {
  const { block, repo } = props;
  const row = subagentRow(block, props.steps, props.nowMs, props.live);
  const taskId = resultFacts(block.task).taskId;
  const meta = [
    count(row.tools, "tool"),
    row.durationMs !== undefined ? formatDuration(row.durationMs) : "",
    row.state !== "running" ? row.state : "",
  ]
    .filter(Boolean)
    .join(", ");
  const sub = subagentSubtitleOf(row, repo);

  return (
    <div className="m-task-card-row">
      <Face name={row.name} size={32} state={row.state === "running" ? "run" : "off"} />
      <div className="m-task-card-body">
        <div className="m-task-card-head">
          <span>{roleName(row.name)}</span>
          <span className="m-step-meta">{meta}</span>
        </div>
        {sub && <span className="m-task-card-sub">{sub}</span>}
      </div>
      {row.state === "running" && taskId && (
        <button
          type="button"
          className="btn-danger m-agent-stop"
          aria-label={`Stop ${roleName(row.name)}`}
          disabled={props.stoppingAgentKey === block.call}
          onClick={(): void => void props.onStopAgent(block.call, props.chatId, taskId)}
        >
          <Icon name="square" />
        </button>
      )}
    </div>
  );
}

function SubagentTaskCard(props: {
  readonly blocks: readonly ToolBlock[];
  readonly steps: TranscriptView["steps"];
  readonly repo: string;
  readonly chatId: string;
  readonly nowMs: number;
  readonly live: boolean;
  readonly stoppingAgentKey: string | null;
  readonly onStopAgent: (key: string, channel: string, id: string) => Promise<void>;
}): ReactNode {
  return (
    <div className="m-task-card">
      {props.blocks.map(
        (block): ReactNode => (
          <SubagentTaskRow
            key={block.key}
            block={block}
            steps={props.steps.get(block.call) ?? []}
            repo={props.repo}
            chatId={props.chatId}
            nowMs={props.nowMs}
            live={props.live}
            stoppingAgentKey={props.stoppingAgentKey}
            onStopAgent={props.onStopAgent}
          />
        ),
      )}
    </div>
  );
}

function SpeakerHeader(props: { readonly role: string; readonly at?: number }): ReactNode {
  return (
    <div className="m-agent-head">
      <Face name={props.role} size={32} />
      <b>{roleName(props.role)}</b>
      {props.at !== undefined && <time>{formatClock(props.at)}</time>}
    </div>
  );
}

function entrySpeakerOf(
  entry: Entry | FoldedCalls,
): { readonly role: string; readonly at?: number } | null {
  if ("rows" in entry) return { role: entry.role, at: entry.rows[0]?.at };
  if (entry.type === "steps") return { role: entry.role, at: entry.startedAt };
  if (entry.type === "tasks") {
    return { role: entry.blocks[0].row.role, at: entry.blocks[0].startedAt };
  }
  if (entry.type === "block") return { role: entry.row.role, at: entry.startedAt };
  if (
    entry.type === "trace" &&
    (entry.kind === "text" || (entry.kind === "delta" && !entry.tool))
  ) {
    return { role: entry.role, at: entry.at };
  }
  return null;
}

function resetsSpeaker(entry: Entry | FoldedCalls): boolean {
  if ("rows" in entry) return false;
  return (
    entry.type === "ask" ||
    entry.type === "human" ||
    entry.type === "fork" ||
    entry.type === "notify"
  );
}

function TranscriptHumanOrSystem(props: {
  readonly entry: Extract<Entry, { type: "ask" | "human" | "fork" | "notify" }>;
  readonly state: SessionState;
  readonly activeSlipIds: ReadonlySet<string>;
  readonly activeWaitingSteers: ReadonlySet<string>;
}): ReactNode {
  const { entry } = props;
  if (entry.type === "ask") {
    return props.activeSlipIds.has(slipId(entry)) ? null : <SlipReceipt slip={entry} />;
  }
  if (entry.type === "human") {
    const note = entry.told ? steerNote(entry, props.state.marks, props.activeWaitingSteers) : null;
    const pics = entry.images ? count(entry.images, "image") : "";
    const meta = [pics, note].filter(Boolean).join(", ");
    return (
      <div className="m-human">
        <div className="m-human-bubble">{entry.text || "(images)"}</div>
        {meta && <span className="m-human-meta">{meta}</span>}
      </div>
    );
  }
  if (entry.type === "fork") {
    return (
      <div className="m-sys">
        <Icon name="git-branch" />
        <span>{entry.title}</span>
      </div>
    );
  }
  const bad = FAILURE_NOTE.test(entry.text) || entry.watchdog === "blocker";
  return (
    <div className={bad ? "m-sys err" : "m-sys"}>
      <Icon name={bad ? "triangle-alert" : "circle-dot"} />
      <span>{entry.text}</span>
    </div>
  );
}

function TranscriptEntryBody(props: {
  readonly entry: Entry | FoldedCalls;
  readonly view: TranscriptView;
  readonly state: SessionState;
  readonly chatId: string;
  readonly live: boolean;
  readonly nowMs: number;
  readonly activeSlipIds: ReadonlySet<string>;
  readonly activeWaitingSteers: ReadonlySet<string>;
  readonly stoppingAgentKey: string | null;
  readonly onStopAgent: (key: string, channel: string, id: string) => Promise<void>;
}): ReactNode {
  const { entry } = props;
  if ("rows" in entry) {
    return <FeatureRunCard run={entry} repo={props.state.repo} gateTexts={props.view.gateTexts} />;
  }
  if (entry.type === "steps") return <CollapsibleSteps steps={entry} repo={props.state.repo} />;
  if (entry.type === "tasks") {
    return (
      <SubagentTaskCard
        blocks={entry.blocks}
        steps={props.view.steps}
        repo={props.state.repo}
        chatId={props.chatId}
        nowMs={props.nowMs}
        live={props.live}
        stoppingAgentKey={props.stoppingAgentKey}
        onStopAgent={props.onStopAgent}
      />
    );
  }
  if (entry.type === "block") return <StepBlockRow block={entry} repo={props.state.repo} />;
  if (entry.type === "trace") return <TranscriptTraceBody trace={entry} />;
  if (
    entry.type === "ask" ||
    entry.type === "human" ||
    entry.type === "fork" ||
    entry.type === "notify"
  ) {
    return (
      <TranscriptHumanOrSystem
        entry={entry}
        state={props.state}
        activeSlipIds={props.activeSlipIds}
        activeWaitingSteers={props.activeWaitingSteers}
      />
    );
  }
  return null;
}

function TranscriptTraceBody(props: { readonly trace: TraceMessage }): ReactNode {
  const { trace } = props;
  if (trace.kind === "text" || (trace.kind === "delta" && !trace.tool)) {
    return <MobileMarkdown text={trace.text} streaming={trace.kind === "delta"} />;
  }
  return trace.kind === "result" ? <TurnEndLine trace={trace} /> : null;
}

function transcriptEntryKey(entry: Entry | FoldedCalls, seq: number): string {
  if ("key" in entry && entry.type !== "ask" && entry.type !== "decision") return entry.key;
  if ("id" in entry && entry.id !== undefined) return `id-${entry.id}`;
  return `line-${seq}`;
}

function TranscriptStream(props: {
  readonly lines: readonly (Entry | FoldedCalls)[];
  readonly view: TranscriptView;
  readonly state: SessionState;
  readonly chatId: string;
  readonly live: boolean;
  readonly nowMs: number;
  readonly activeSlipIds: ReadonlySet<string>;
  readonly activeWaitingSteers: ReadonlySet<string>;
  readonly stoppingAgentKey: string | null;
  readonly onStopAgent: (key: string, channel: string, id: string) => Promise<void>;
}): ReactNode {
  let speaker = "";
  let lineSeq = 0;

  const rendered = props.lines.map((entry): ReactNode => {
    const seq = ++lineSeq;
    const headInfo = entrySpeakerOf(entry);
    let showHead = false;
    if (headInfo && speaker !== headInfo.role) {
      speaker = headInfo.role;
      showHead = true;
    } else if (resetsSpeaker(entry)) {
      speaker = "";
    }
    return (
      <Fragment key={transcriptEntryKey(entry, seq)}>
        {showHead && headInfo && <SpeakerHeader role={headInfo.role} at={headInfo.at} />}
        <TranscriptEntryBody
          entry={entry}
          view={props.view}
          state={props.state}
          chatId={props.chatId}
          live={props.live}
          nowMs={props.nowMs}
          activeSlipIds={props.activeSlipIds}
          activeWaitingSteers={props.activeWaitingSteers}
          stoppingAgentKey={props.stoppingAgentKey}
          onStopAgent={props.onStopAgent}
        />
      </Fragment>
    );
  });

  return (
    <>
      {rendered}
      {props.live && speaker && (
        <p className="m-typing" role="status">
          <i className="m-run-dot" aria-hidden />
          <span>{roleName(speaker)} is working…</span>
        </p>
      )}
    </>
  );
}

function ChatHeader(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly machineName: string;
  readonly reconnecting: boolean;
  readonly changeFileCount: number;
  readonly turnRuns: boolean;
  readonly onBack: () => void;
  readonly onReconnect: () => void;
  readonly onOpenDiff: () => void;
  readonly onStop: () => Promise<void>;
}): ReactNode {
  return (
    <header className="m-head with-back">
      <button type="button" className="btn-icon" aria-label="Back to tasks" onClick={props.onBack}>
        <Icon name="chevron-left" />
      </button>
      <div className="m-head-title">
        <h1>{props.title}</h1>
        <span className="m-head-sub">{props.subtitle}</span>
      </div>
      <div className="m-head-acts">
        {props.reconnecting && (
          <button
            type="button"
            className="m-conn-pill"
            aria-label={`Reconnecting to ${props.machineName}. Tap to retry now.`}
            onClick={props.onReconnect}
          >
            <Icon name="loader-circle" className="icon-spin" />
            <span>Reconnecting</span>
          </button>
        )}
        {props.changeFileCount > 0 && (
          <button
            type="button"
            className="m-head-chip"
            aria-label={`View diff (${props.changeFileCount} files)`}
            onClick={props.onOpenDiff}
          >
            <Icon name="file-pen" />
            <span>Diff</span>
          </button>
        )}
        {props.turnRuns && (
          <button
            type="button"
            className="m-head-chip btn-danger"
            aria-label="Stop running turn"
            onClick={(): void => void props.onStop()}
          >
            <Icon name="square" />
            <span>Stop</span>
          </button>
        )}
      </div>
    </header>
  );
}

function useChatTranscriptData(
  state: SessionState,
  chatId: string,
): {
  readonly feature: FeatureSummary | null;
  readonly title: string;
  readonly subtitle: string;
  readonly turnRuns: boolean;
  readonly view: TranscriptView;
  readonly live: boolean;
  readonly lines: readonly (Entry | FoldedCalls)[];
  readonly runningAgents: readonly JobRow[];
  readonly chatSlips: readonly SlipMessage[];
  readonly activeSlipIds: ReadonlySet<string>;
} {
  const chat = useMemo(() => state.chats.find((item) => item.id === chatId), [state.chats, chatId]);
  const feature = useMemo(
    () => state.features.findLast((item) => item.chat === chatId) ?? null,
    [state.features, chatId],
  );
  const turnRuns = state.running.has(chatId);

  const view = useMemo((): TranscriptView => {
    const owned = new Set(ownedFeatures(state.features, chatId));
    const shown = state.log.filter((line) => line.channel === chatId);
    const featureLines = state.log.filter((line) => owned.has(line.channel));
    return readTranscriptView({ shown, featureLines, features: state.features });
  }, [state.log, state.features, chatId]);

  const live = turnRuns && turnRunning(view.items);
  const lines = useMemo(
    () => foldSteps(entriesOf(view.items, live, { tasks: view.tasks, results: view.results })),
    [view.items, live, view.tasks, view.results],
  );

  const runningAgents = useMemo((): JobRow[] => {
    const rows = jobRows({
      view: {
        items: view.items,
        steps: view.steps,
        tasks: view.tasks,
        results: view.results,
        turnResult: view.turnResult,
      },
      features: state.features,
      checks: state.jobs,
      chat: chatId,
      turnRuns,
    });
    return agentsOf(rows).filter((row) => row.kind !== "lead" && row.status === "running");
  }, [view, state.features, state.jobs, chatId, turnRuns]);

  const chatSlips = useMemo(
    (): SlipMessage[] => dockedSlips(state.slips, chatId, state.features),
    [state.slips, chatId, state.features],
  );
  const activeSlipIds = useMemo(
    (): ReadonlySet<string> => new Set(state.slips.map((slip) => slipId(slip))),
    [state.slips],
  );

  return {
    feature,
    title: chatName(chat ?? { id: chatId, title: "New task" }),
    subtitle: chatSubtitleOf(feature, chat?.copy?.branch, sourceLabel(chat?.source ?? null)),
    turnRuns,
    view,
    live,
    lines,
    runningAgents,
    chatSlips,
    activeSlipIds,
  };
}

function useQueueActions(
  session: ProjectSession,
  chatId: string,
  mountedRef: { readonly current: boolean },
  setActionError: (value: string | null) => void,
): {
  readonly handleTakeQueue: (id: string) => Promise<QueuedMessage | null>;
  readonly handleCancelQueue: (id: string) => Promise<void>;
  readonly handleResumeQueue: () => Promise<void>;
} {
  const handleTakeQueue = useCallback(
    async (id: string): Promise<QueuedMessage | null> => {
      setActionError(null);
      const res = await session.takeQueueItem(chatId, id);
      if (!res.ok) {
        if (mountedRef.current) setActionError(res.error);
        return null;
      }
      return res.body.item;
    },
    [session, chatId, mountedRef, setActionError],
  );

  const handleCancelQueue = useCallback(
    async (id: string): Promise<void> => {
      setActionError(null);
      const res = await session.takeQueueItem(chatId, id);
      if (!res.ok && mountedRef.current) setActionError(res.error);
    },
    [session, chatId, mountedRef, setActionError],
  );

  const handleResumeQueue = useCallback(async (): Promise<void> => {
    setActionError(null);
    const res = await session.resumeQueue(chatId);
    if (!res.ok && mountedRef.current) setActionError(res.error);
  }, [session, chatId, mountedRef, setActionError]);

  return { handleTakeQueue, handleCancelQueue, handleResumeQueue };
}

function useChatActions(
  session: ProjectSession,
  chatId: string,
  mountedRef: { readonly current: boolean },
  stickRef: { current: boolean },
  setActionError: (value: string | null) => void,
  setRestored: (value: RestoredDraft | null) => void,
  setWaitingSteers: (updater: (cur: ReadonlySet<string>) => ReadonlySet<string>) => void,
  setConfirmCancelKey: (value: string | null) => void,
): {
  readonly actingFeature: FeatureAction | null;
  readonly stoppingAgentKey: string | null;
  readonly loadDiff: (file: string) => Promise<CallResult<ChangeDiffBody>>;
  readonly loadShot: (fid: string, name: string, signal?: AbortSignal) => Promise<CallResult<Blob>>;
  readonly handleSend: (draft: ComposerDraft) => Promise<CallResult<{ ok: true }>>;
  readonly handleStop: () => Promise<void>;
  readonly handleStopAgent: (key: string, channel: string, id: string) => Promise<void>;
  readonly handleTakeQueue: (id: string) => Promise<QueuedMessage | null>;
  readonly handleCancelQueue: (id: string) => Promise<void>;
  readonly handleResumeQueue: () => Promise<void>;
  readonly handleFeatureAction: (fid: string, action: FeatureAction) => Promise<void>;
  readonly handleAnswerSlip: (
    slip: SlipMessage,
  ) => (answer: SlipAnswerInput) => Promise<CallResult<{ note: string }>>;
} {
  const restoreCounterRef = useRef(0);
  const [actingFeature, setActingFeature] = useState<FeatureAction | null>(null);
  const [stoppingAgentKey, setStoppingAgentKey] = useState<string | null>(null);
  const queueActions = useQueueActions(session, chatId, mountedRef, setActionError);

  const loadDiff = useCallback(
    (file: string): Promise<CallResult<ChangeDiffBody>> => session.loadDiff(chatId, file),
    [session, chatId],
  );
  const loadShot = useCallback(
    (fid: string, name: string, signal?: AbortSignal): Promise<CallResult<Blob>> =>
      session.loadShot(fid, name, signal),
    [session],
  );

  const handleSend = useCallback(
    async (draft: ComposerDraft): Promise<CallResult<{ ok: true }>> => {
      stickRef.current = true;
      setActionError(null);
      if (draft.kind === "steer" && draft.id) {
        const steerId = draft.id;
        setWaitingSteers((cur) => new Set(cur).add(steerId));
      }
      const res = await session.send({
        chat: chatId,
        text: draft.text,
        images: draft.images,
        ...(draft.kind ? { kind: draft.kind } : {}),
        ...(draft.id ? { id: draft.id } : {}),
      });
      if (!res.ok && draft.kind === "steer" && draft.id && mountedRef.current) {
        const steerId = draft.id;
        setWaitingSteers((cur) => {
          if (!cur.has(steerId)) return cur;
          const next = new Set(cur);
          next.delete(steerId);
          return next;
        });
      }
      return res;
    },
    [session, chatId, mountedRef, stickRef, setActionError, setWaitingSteers],
  );

  const handleStop = useCallback(async (): Promise<void> => {
    setActionError(null);
    const res = await session.stop(chatId);
    if (!mountedRef.current) return;
    if (!res.ok) {
      setActionError(res.error);
      return;
    }
    const drained = [...res.body.back, ...res.body.followUps].map(queuedOf);
    if (drained.length > 0) {
      const combined = joinDrafts(drained);
      setRestored({
        n: ++restoreCounterRef.current,
        text: combined.text,
        images: combined.images,
      });
    }
  }, [session, chatId, mountedRef, setActionError, setRestored]);

  const handleStopAgent = async (key: string, channel: string, id: string): Promise<void> => {
    if (stoppingAgentKey) return;
    setStoppingAgentKey(key);
    setActionError(null);
    try {
      const res = await session.stopAgent(channel, id);
      if (mountedRef.current && !res.ok) setActionError(res.error);
    } finally {
      if (mountedRef.current) setStoppingAgentKey(null);
    }
  };

  const handleFeatureAction = async (fid: string, action: FeatureAction): Promise<void> => {
    if (actingFeature) return;
    setActingFeature(action);
    setActionError(null);
    try {
      const res = await session.actFeature(fid, action);
      if (!mountedRef.current) return;
      if (!res.ok) setActionError(res.error);
      else setConfirmCancelKey(null);
    } finally {
      if (mountedRef.current) setActingFeature(null);
    }
  };

  const handleAnswerSlip = useCallback(
    (slip: SlipMessage) =>
      (answer: SlipAnswerInput): Promise<CallResult<{ note: string }>> =>
        session.answerSlip(slip, answer),
    [session],
  );

  return {
    actingFeature,
    stoppingAgentKey,
    loadDiff,
    loadShot,
    handleSend,
    handleStop,
    handleStopAgent,
    ...queueActions,
    handleFeatureAction,
    handleAnswerSlip,
  };
}

function useChatScrollFollow(
  logRef: { readonly current: HTMLDivElement | null },
  stickRef: { current: boolean },
  items: TranscriptView["items"],
): (event: UIEvent<HTMLElement>) => void {
  const lastScrollTopRef = useRef(0);
  const lastItem = items.at(-1);
  const itemCount = items.length;
  useLayoutEffect(() => {
    void itemCount;
    if (lastItem && !("rows" in lastItem) && lastItem.type === "human") stickRef.current = true;
    const el = logRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [itemCount, lastItem, logRef, stickRef]);

  return (event: UIEvent<HTMLElement>): void => {
    const el = event.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) stickRef.current = true;
    else if (el.scrollTop < lastScrollTopRef.current) stickRef.current = false;
    lastScrollTopRef.current = el.scrollTop;
  };
}

function ChatOverlays(props: {
  readonly dockSlip: SlipMessage | null;
  readonly extraSlipCount: number;
  readonly openSlip: SlipMessage | null;
  readonly openSlipFeature: FeatureSummary | null;
  readonly diffOpen: boolean;
  readonly openChange: SessionState["change"];
  readonly waitingChangeSlip: SlipMessage | null;
  readonly loadDiff: (file: string) => Promise<CallResult<ChangeDiffBody>>;
  readonly loadShot: (fid: string, name: string, signal?: AbortSignal) => Promise<CallResult<Blob>>;
  readonly onAnswerSlip: (
    slip: SlipMessage,
  ) => (answer: SlipAnswerInput) => Promise<CallResult<{ note: string }>>;
  readonly onOpenSlipKey: (key: string | null) => void;
  readonly onCloseDiff: () => void;
}): ReactNode {
  const { dockSlip, openSlip, diffOpen, openChange, waitingChangeSlip } = props;
  return (
    <>
      {dockSlip && (
        <div className="m-slip-dock">
          <button
            type="button"
            className="slip-paper urgent-strip"
            onClick={(): void => props.onOpenSlipKey(slipId(dockSlip))}
          >
            <span className="urgent-copy">
              <strong>{slipTitle(dockSlip)}</strong>
              <span>{slipDockSubtitle(dockSlip, props.extraSlipCount)}</span>
            </span>
            <Icon name="chevron-right" />
          </button>
        </div>
      )}

      {diffOpen && openChange && (
        <DiffModalSheet
          change={openChange}
          loadDiff={props.loadDiff}
          hasWaitingChangeSlip={waitingChangeSlip !== null}
          onOpenSlip={(): void => {
            if (waitingChangeSlip) props.onOpenSlipKey(slipId(waitingChangeSlip));
          }}
          onClose={props.onCloseDiff}
        />
      )}

      {openSlip && (
        <SlipSheet
          key={slipId(openSlip)}
          slip={openSlip}
          feature={props.openSlipFeature}
          loadDiff={openSlip.kind === "change" ? props.loadDiff : undefined}
          loadShot={openSlip.kind === "gate" ? props.loadShot : undefined}
          onAnswer={props.onAnswerSlip(openSlip)}
          onClose={(): void => props.onOpenSlipKey(null)}
        />
      )}
    </>
  );
}

function featureRecoveryFlags(feature: FeatureSummary | null): {
  readonly needsRetry: boolean;
  readonly needsFix: boolean;
  readonly cancelKey: string;
} {
  if (!feature) return { needsRetry: false, needsFix: false, cancelKey: "" };
  const needsRetry = feature.state === "halted" || feature.state === "ship_failed";
  const needsFix =
    feature.state === "waiting_merge" &&
    (feature.mergeRequest?.checks === "failed" || Boolean(feature.mergeRequest?.conflict));
  return { needsRetry, needsFix, cancelKey: `${feature.id}:${feature.state}` };
}

function useLiveClockMs(active: boolean): number {
  const [nowMs, setNowMs] = useState((): number => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval((): void => setNowMs(Date.now()), 1000);
    return (): void => window.clearInterval(id);
  }, [active]);
  return nowMs;
}

function useChatSlipSelection(
  chatSlips: readonly SlipMessage[],
  features: readonly FeatureSummary[],
  fallbackFeature: FeatureSummary | null,
): {
  readonly openSlipKey: string | null;
  readonly setOpenSlipKey: (key: string | null) => void;
  readonly dockSlip: SlipMessage | null;
  readonly openSlip: SlipMessage | null;
  readonly openSlipFeature: FeatureSummary | null;
  readonly waitingChangeSlip: SlipMessage | null;
} {
  const [openSlipKey, setOpenSlipKey] = useState<string | null>(null);
  const dockSlip = useMemo(
    (): SlipMessage | null => frontOf(chatSlips, openSlipKey ?? "", openSlipKey ?? "") ?? null,
    [chatSlips, openSlipKey],
  );
  const openSlip = useMemo(
    (): SlipMessage | null =>
      openSlipKey ? (chatSlips.find((slip) => slipId(slip) === openSlipKey) ?? null) : null,
    [chatSlips, openSlipKey],
  );

  useEffect(() => {
    if (openSlipKey !== null && openSlip === null) setOpenSlipKey(null);
  }, [openSlipKey, openSlip]);

  const openSlipFeature = openSlip
    ? (features.find((item) => item.id === openSlip.channel) ?? fallbackFeature)
    : null;
  const waitingChangeSlip = chatSlips.find((slip) => slip.kind === "change") ?? null;

  return {
    openSlipKey,
    setOpenSlipKey,
    dockSlip,
    openSlip,
    openSlipFeature,
    waitingChangeSlip,
  };
}

function ChatLogArea(props: {
  readonly logRef: { readonly current: HTMLDivElement | null };
  readonly onScroll: (event: UIEvent<HTMLDivElement>) => void;
  readonly bannerError: string | null;
  readonly actionError: string | null;
  readonly data: ReturnType<typeof useChatTranscriptData>;
  readonly state: SessionState;
  readonly chatId: string;
  readonly nowMs: number;
  readonly activeWaitingSteers: ReadonlySet<string>;
  readonly stoppingAgentKey: string | null;
  readonly onStopAgent: (key: string, channel: string, id: string) => Promise<void>;
}): ReactNode {
  return (
    <main ref={props.logRef} className="m-log" onScroll={props.onScroll}>
      {props.bannerError && (
        <div className="m-banner err" role="alert">
          <Icon name="triangle-alert" />
          <span>{props.bannerError}</span>
        </div>
      )}
      {props.actionError && (
        <div className="m-banner err" role="alert">
          <Icon name="triangle-alert" />
          <span>{props.actionError}</span>
        </div>
      )}
      {props.data.lines.length === 0 && (
        <p className="m-group-note">
          {props.data.turnRuns ? "Working on your task…" : "Send a message to start."}
        </p>
      )}
      <TranscriptStream
        lines={props.data.lines}
        view={props.data.view}
        state={props.state}
        chatId={props.chatId}
        live={props.data.live}
        nowMs={props.nowMs}
        activeSlipIds={props.data.activeSlipIds}
        activeWaitingSteers={props.activeWaitingSteers}
        stoppingAgentKey={props.stoppingAgentKey}
        onStopAgent={props.onStopAgent}
      />
    </main>
  );
}

function useMountedRef(): { readonly current: boolean } {
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return (): void => {
      mountedRef.current = false;
    };
  }, []);
  return mountedRef;
}

export default function ChatView(props: ChatViewProps): ReactNode {
  const { machine, session, state, chatId, onBack } = props;
  const logRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const mountedRef = useMountedRef();

  const [diffOpen, setDiffOpen] = useState(false);
  const [confirmCancelKey, setConfirmCancelKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [restored, setRestored] = useState<RestoredDraft | null>(null);
  const [waitingSteers, setWaitingSteers] = useState<ReadonlySet<string>>(
    (): ReadonlySet<string> => new Set(),
  );

  const data = useChatTranscriptData(state, chatId);
  const actions = useChatActions(
    session,
    chatId,
    mountedRef,
    stickRef,
    setActionError,
    setRestored,
    setWaitingSteers,
    setConfirmCancelKey,
  );
  const handleScroll = useChatScrollFollow(logRef, stickRef, data.view.items);
  const nowMs = useLiveClockMs(data.live || data.runningAgents.length > 0);
  const slips = useChatSlipSelection(data.chatSlips, state.features, data.feature);

  const activeWaitingSteers = useMemo((): ReadonlySet<string> => {
    if (!data.turnRuns || waitingSteers.size === 0) return new Set<string>();
    return new Set([...waitingSteers].filter((id) => !state.marks[id]));
  }, [data.turnRuns, waitingSteers, state.marks]);

  const openChange = state.activeChat === chatId ? state.change : null;
  const recovery = featureRecoveryFlags(data.feature);
  const bannerError = state.streamState !== "reconnecting" ? state.error : null;

  return (
    <div className="m-screen">
      <ChatHeader
        title={data.title}
        subtitle={data.subtitle}
        machineName={machine.name}
        reconnecting={state.streamState === "reconnecting"}
        changeFileCount={openChange?.files.length ?? 0}
        turnRuns={data.turnRuns}
        onBack={onBack}
        onReconnect={(): void => session.reconnectNow()}
        onOpenDiff={(): void => setDiffOpen(true)}
        onStop={actions.handleStop}
      />

      {data.feature && <FeatureWayBar feature={data.feature} />}
      <RunningAgentsStrip
        agents={data.runningAgents}
        stoppingAgentKey={actions.stoppingAgentKey}
        onStopAgent={actions.handleStopAgent}
      />

      <ChatLogArea
        logRef={logRef}
        onScroll={handleScroll}
        bannerError={bannerError}
        actionError={actionError}
        data={data}
        state={state}
        chatId={chatId}
        nowMs={nowMs}
        activeWaitingSteers={activeWaitingSteers}
        stoppingAgentKey={actions.stoppingAgentKey}
        onStopAgent={actions.handleStopAgent}
      />

      {data.feature && (recovery.needsRetry || recovery.needsFix) && (
        <FeatureRecoveryBar
          feature={data.feature}
          needsRetry={recovery.needsRetry}
          needsFix={recovery.needsFix}
          confirmCancel={confirmCancelKey !== null && confirmCancelKey === recovery.cancelKey}
          actingFeature={actions.actingFeature}
          onAction={actions.handleFeatureAction}
          onToggleConfirmCancel={(confirm: boolean): void =>
            setConfirmCancelKey(confirm ? recovery.cancelKey : null)
          }
        />
      )}

      <ChatOverlays
        dockSlip={slips.dockSlip}
        extraSlipCount={data.chatSlips.length - 1}
        openSlip={slips.openSlip}
        openSlipFeature={slips.openSlipFeature}
        diffOpen={diffOpen}
        openChange={openChange}
        waitingChangeSlip={slips.waitingChangeSlip}
        loadDiff={actions.loadDiff}
        loadShot={actions.loadShot}
        onAnswerSlip={actions.handleAnswerSlip}
        onOpenSlipKey={slips.setOpenSlipKey}
        onCloseDiff={(): void => setDiffOpen(false)}
      />

      <Composer
        turnRuns={data.turnRuns}
        queue={state.queues[chatId] ?? null}
        restored={restored}
        onSend={actions.handleSend}
        onStop={actions.handleStop}
        onTakeQueue={actions.handleTakeQueue}
        onCancelQueue={actions.handleCancelQueue}
        onResumeQueue={actions.handleResumeQueue}
      />
    </div>
  );
}
