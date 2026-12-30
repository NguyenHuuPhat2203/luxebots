import { keyOfPlace } from "../place_key.ts";
import { memo, type ReactNode } from "react";
import {
  argsOfBlock,
  type BlockState,
  moreHead,
  rangeLabel,
  readRange,
  sameReads,
  splitLines,
  type ToolBlock,
  targetOf,
  resultFacts,
} from "../blocks.ts";
import { Path } from "../components/Path.tsx";
import { useExpand } from "./expansion.tsx";
import { BlockBody, ErrorLines, ExpandButton, Frame, Glyph, KeptHead, lead } from "./Frame.tsx";
import { useFold } from "./useFold.ts";

const FILE_FOLD_LINES = 12;

type CodeProps = { id: string; lines: string[]; from?: number; max: number; total?: number };

export function Code({ id, lines, from, max, total }: CodeProps): ReactNode {
  const { isOpen, shown, expand } = useFold(id, lines, max);
  const last = from === undefined ? 0 : from + shown.length - 1;
  const lost = total !== undefined && total > lines.length ? total - lines.length : 0;
  return (
    <>
      {shown.map((line: string, index: number) => (
        <div key={keyOfPlace(index)} className="code-row">
          {from !== undefined && (
            <span className="code-gutter" style={{ minWidth: `${String(last).length}ch` }}>
              {from + index}
            </span>
          )}
          <span className="code">{line || " "}</span>
        </div>
      ))}
      {shown.length < lines.length && (
        <ExpandButton text={moreHead(lines.length - shown.length)} onOpen={expand} />
      )}
      {isOpen && <KeptHead lost={lost} />}
    </>
  );
}

const pathOf = (block: ToolBlock): string =>
  targetOf("Read", argsOfBlock(block)) || block.use?.text.split("\n")[0] || "";

function FileBody({ block }: { block: ToolBlock }): ReactNode {
  const facts = resultFacts(block.result);
  const lines = splitLines(block.result?.text ?? "");
  if (block.state === "failed") {
    return (
      <BlockBody>
        <ErrorLines id={block.key} text={block.result?.text ?? ""} />
      </BlockBody>
    );
  }
  if (facts.image) {
    return (
      <BlockBody>
        <div className="code-line block-dim">(image)</div>
      </BlockBody>
    );
  }
  return (
    lines.length > 0 && (
      <BlockBody>
        <Code
          id={block.key}
          lines={lines}
          from={facts.fromLine}
          max={FILE_FOLD_LINES}
          total={facts.totalLines}
        />
      </BlockBody>
    )
  );
}

export default function Read({ b: block }: { b: ToolBlock }): ReactNode {
  const facts = resultFacts(block.result);
  return (
    <Frame
      state={block.state}
      head={
        <>
          Read <Path path={pathOf(block)} />
          {rangeLabel(readRange(argsOfBlock(block), facts))}
        </>
      }
      foot={facts.truncated ? "truncated" : undefined}
    >
      <FileBody block={block} />
    </Frame>
  );
}

function ReadRow({ block }: { block: ToolBlock }): ReactNode {
  const { open, expand } = useExpand(block.key);
  const facts = resultFacts(block.result);
  const lines = splitLines(block.result?.text ?? "");
  const isUnfinished = block.state !== "done" && block.state !== "warning";
  return (
    <>
      <button type="button" className="row-toggle" aria-expanded={open} onClick={expand}>
        {isUnfinished && (
          <>
            <Glyph state={block.state} />{" "}
          </>
        )}
        <Path path={pathOf(block)} />
        {rangeLabel(readRange(argsOfBlock(block), facts))}
      </button>
      {open && block.state === "failed" && (
        <ErrorLines id={`${block.key}:err`} text={block.result?.text ?? ""} indent />
      )}
      {open && block.state !== "failed" && lines.length > 0 && (
        <div className="group-code">
          <Code
            id={`${block.key}:all`}
            lines={lines}
            from={facts.fromLine}
            max={FILE_FOLD_LINES}
            total={facts.totalLines}
          />
        </div>
      )}
    </>
  );
}

function groupState(blocks: readonly ToolBlock[]): BlockState {
  if (blocks.some((block: ToolBlock): boolean => block.state === "running")) return "running";
  return blocks.some((block: ToolBlock): boolean => block.state === "failed") ? "failed" : "done";
}

function ReadGroup({ blocks }: { blocks: ToolBlock[] }): ReactNode {
  return (
    <div className="block plain group">
      <div className="plain-head">
        <Glyph state={groupState(blocks)} /> Read ({blocks.length})
      </div>
      {blocks.map((block: ToolBlock, index: number) => (
        <div key={block.key} className="tree">
          <span className="lead" aria-hidden>
            {lead(index === blocks.length - 1 ? "'- " : "|- ")}
          </span>
          <div className="tree-text">
            <ReadRow block={block} />
          </div>
        </div>
      ))}
    </div>
  );
}

export const ReadGroupView = memo(ReadGroup, sameReads);
