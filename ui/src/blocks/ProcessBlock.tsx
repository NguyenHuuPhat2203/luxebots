import { keyOfPlace } from "../place_key.ts";
import type { ReactNode } from "react";
import { argsOfBlock, moreTail, splitLines, type ToolBlock, resultFacts } from "../blocks.ts";
import { ErrorLines, ExpandButton, Plain, TreeLine } from "./Frame.tsx";
import { useFold } from "./useFold.ts";

const OUTPUT_FOLD_LINES = 3;
const OPEN_OUTPUT_LINES = 12;

const processIdOf = (block: ToolBlock): string => {
  const args = argsOfBlock(block);
  return String(args.task_id ?? args.shell_id ?? args.bash_id ?? args.id ?? "");
};

export function Proc({ b: block }: { b: ToolBlock }): ReactNode {
  const text = block.result?.text ?? "";
  const lines = splitLines(text);
  const total = resultFacts(block.result).totalLines ?? lines.length;
  const { shown, expand } = useFold(block.key, lines, OUTPUT_FOLD_LINES, {
    edge: "tail",
    openMax: OPEN_OUTPUT_LINES,
  });
  const isDone = block.state === "done" || block.state === "warning";
  return (
    <Plain
      state={block.state}
      glyph={isDone ? "info" : block.state}
      head={<>Proc {processIdOf(block)}</>}
    >
      {block.state === "failed" ? (
        <ErrorLines id={block.key} text={text} indent />
      ) : (
        <>
          {shown.map((line: string, index: number) => (
            <TreeLine key={keyOfPlace(index)} lead="| ">
              {line || " "}
            </TreeLine>
          ))}
          {total > shown.length && (
            <ExpandButton
              text={moreTail(total - shown.length, shown.length, total)}
              onOpen={expand}
            />
          )}
        </>
      )}
    </Plain>
  );
}

export function Kill({ b: block }: { b: ToolBlock }): ReactNode {
  const isFailed = block.state === "failed";
  return (
    <Plain state={isFailed ? "failed" : "stopped"} head={`Proc kill ${processIdOf(block)}`}>
      {isFailed && <ErrorLines id={block.key} text={block.result?.text ?? ""} indent />}
    </Plain>
  );
}
