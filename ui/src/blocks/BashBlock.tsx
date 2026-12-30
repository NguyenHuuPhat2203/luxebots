import { keyOfPlace } from "../place_key.ts";
import type { ReactNode } from "react";
import {
  argsOfBlock,
  formatDuration,
  KEPT,
  moreHead,
  moreTail,
  splitLines,
  type ToolBlock,
  resultFacts,
} from "../blocks.ts";
import { Elapsed } from "../components/Elapsed.tsx";
import JobView from "../components/JobView.tsx";
import {
  BlockBody,
  ExpandButton,
  Frame,
  Glyph,
  joinWithDashes,
  SectionLabel,
  TextLines,
} from "./Frame.tsx";
import { type Fold, useFold } from "./useFold.ts";

const COMMAND_FOLD_LINES = 6;
const OUTPUT_FOLD_LINES = 10;
const FAILED_OUTPUT_FOLD_LINES = 8;

type Args = Record<string, unknown>;

function durationPart(block: ToolBlock, args: Args): ReactNode {
  const timeout = typeof args.timeout === "number" ? args.timeout : undefined;
  const limit = timeout ? `/${formatDuration(timeout)}` : "";
  const durationMs = resultFacts(block.result).durationMs;
  if (durationMs !== undefined) return `t: ${formatDuration(durationMs)}${limit}`;
  if (block.state !== "running" || !block.at) return null;
  return (
    <>
      t: <Elapsed sinceMs={block.at * 1000} />
      {limit}
    </>
  );
}

function resultParts(block: ToolBlock): ReactNode[] {
  if (!block.result) return [];
  const facts = resultFacts(block.result);
  const exit = facts.exitCode !== undefined ? `exit ${facts.exitCode}` : "";
  const note = facts.exitNote ?? exit;
  const parts: ReactNode[] = [
    <>
      <Glyph state={block.state} />
      {block.state === "failed" && note ? ` ${note}` : ""}
    </>,
  ];
  if (facts.interrupted) parts.push("interrupted");
  if (typeof facts.timedOutMs === "number") parts.push("timed out");
  return parts;
}

function footParts(block: ToolBlock, args: Args): ReactNode[] {
  const facts = resultFacts(block.result);
  const duration = durationPart(block, args);
  const parts = [...(duration === null ? [] : [duration]), ...resultParts(block)];
  if (facts.backgroundId) parts.push(`background ${facts.backgroundId}`);
  else if (args.run_in_background) parts.push("background");
  return parts;
}

function Command({ lines, fold }: { lines: readonly string[]; fold: Fold<string> }): ReactNode {
  return (
    <BlockBody>
      {fold.shown.map((line: string, index: number) => (
        <div key={keyOfPlace(index)} className="code-line command">
          {index === 0 ? <span className="command-symbol">$ </span> : "  "}
          {line}
        </div>
      ))}
      {fold.shown.length < lines.length && (
        <ExpandButton text={moreHead(fold.hidden)} onOpen={fold.expand} />
      )}
    </BlockBody>
  );
}

type OutputProps = { block: ToolBlock; lines: readonly string[]; fold: Fold<string> };

function Output({ block, lines, fold }: OutputProps): ReactNode {
  const facts = resultFacts(block.result);
  const total = facts.totalLines ?? lines.length;
  const isTailCut = fold.isOpen && facts.clip === "tail" && total > lines.length;
  return (
    <>
      <SectionLabel>Output</SectionLabel>
      <BlockBody>
        {isTailCut && <div className="code-line block-dim">{KEPT.tail(total - lines.length)}</div>}
        {fold.hidden > 0 && (
          <ExpandButton
            text={moreTail(total - fold.shown.length, fold.shown.length, total)}
            onOpen={fold.expand}
          />
        )}
        <TextLines
          lines={fold.shown}
          lineClass={block.state === "failed" ? "code-line error" : "code-line"}
        />
        {facts.view && <JobView view={facts.view} />}
      </BlockBody>
    </>
  );
}

export default function Bash({ b: block }: { b: ToolBlock }): ReactNode {
  const args = argsOfBlock(block);
  const description = typeof args.description === "string" ? args.description : "";
  const command = splitLines(String(args.command ?? block.use?.text ?? ""));
  const output = splitLines(block.result?.text ?? "");
  const commandFold = useFold(block.key, command, COMMAND_FOLD_LINES);
  const outputMax = block.state === "failed" ? FAILED_OUTPUT_FOLD_LINES : OUTPUT_FOLD_LINES;
  const outputFold = useFold(block.key, output, outputMax, { edge: "tail" });
  const parts = footParts(block, args);
  return (
    <Frame
      state={block.state}
      head={<span className="muted">{description || "Bash"}</span>}
      foot={parts.length ? joinWithDashes(parts) : undefined}
    >
      {command.length > 0 && <Command lines={command} fold={commandFold} />}
      {(output.length > 0 || resultFacts(block.result).view) && (
        <Output block={block} lines={output} fold={outputFold} />
      )}
      {block.task && output.length === 0 && (
        <BlockBody>
          <div className="code-line block-dim">{block.task.text}</div>
        </BlockBody>
      )}
    </Frame>
  );
}
