import { keyOfPlace } from "../place_key.ts";
import type { ReactNode } from "react";
import {
  argsOfBlock,
  clipDiff,
  type DiffLine,
  diffLines,
  editStat,
  moreHead,
  splitLines,
  type ToolBlock,
  resultFacts,
} from "../blocks.ts";
import { Path } from "../components/Path.tsx";
import { useExpand } from "./expansion.tsx";
import { BlockBody, ErrorLines, ExpandButton, Frame, KeptHead } from "./Frame.tsx";
import { Code } from "./ReadBlock.tsx";

const NEW_FILE_FOLD_LINES = 6;

function Diff({ block }: { block: ToolBlock }): ReactNode {
  const { open, expand } = useExpand(block.key);
  const text = block.result?.text ?? "";
  const lines = diffLines(text);
  const shown = open ? lines : clipDiff(lines).shown;
  const lost = open ? (resultFacts(block.result).totalLines ?? 0) - splitLines(text).length : 0;
  return (
    <>
      {shown.map((line: DiffLine, index: number) => (
        <div key={keyOfPlace(index)} className={`code-line diff-${line.kind}`}>
          {line.text || " "}
        </div>
      ))}
      {shown.length < lines.length && (
        <ExpandButton text={moreHead(lines.length - shown.length)} onOpen={expand} />
      )}
      <KeptHead lost={lost} />
    </>
  );
}

type EditStat = ReturnType<typeof editStat>;

function NewFileHead({ stat, content }: { stat: EditStat; content: string }): ReactNode {
  const count = splitLines(content).length;
  return (
    <>
      Write: <Path path={stat.file} />
      {content && ` - ${count} ${count === 1 ? "line" : "lines"}`}
    </>
  );
}

type ChangeHeadProps = { block: ToolBlock; stat: EditStat; hasDiff: boolean };

function ChangeHead({ block, stat, hasDiff }: ChangeHeadProps): ReactNode {
  return (
    <>
      {block.tool}: <Path path={stat.file} />
      {hasDiff && (
        <>
          {" "}
          [<span className="add">+{stat.add}</span>/<span className="removed">-{stat.del}</span>]
        </>
      )}
    </>
  );
}

type EditBodyProps = { block: ToolBlock; isNewFile: boolean; lines: string[]; hasDiff: boolean };

function EditBody({ block, isNewFile, lines, hasDiff }: EditBodyProps): ReactNode {
  if (block.state === "failed") {
    return (
      <BlockBody>
        <ErrorLines id={block.key} text={block.result?.text ?? ""} />
      </BlockBody>
    );
  }
  if (isNewFile) {
    return (
      lines.length > 0 && (
        <BlockBody>
          <Code id={block.key} lines={lines} from={1} max={NEW_FILE_FOLD_LINES} />
        </BlockBody>
      )
    );
  }
  const isDone = block.state === "done" || block.state === "warning";
  return (
    isDone &&
    hasDiff && (
      <BlockBody>
        <Diff block={block} />
      </BlockBody>
    )
  );
}

export default function Edit({ b: block }: { b: ToolBlock }): ReactNode {
  const stat = editStat(block);
  const hasDiff = block.result?.kind === "diff";
  const isNewFile = block.tool === "Write" && !(hasDiff && !stat.create);
  const content = String(argsOfBlock(block).content ?? "");
  const head = isNewFile ? (
    <NewFileHead stat={stat} content={content} />
  ) : (
    <ChangeHead block={block} stat={stat} hasDiff={hasDiff} />
  );
  return (
    <Frame state={block.state} head={head}>
      <EditBody block={block} isNewFile={isNewFile} lines={splitLines(content)} hasDiff={hasDiff} />
    </Frame>
  );
}
