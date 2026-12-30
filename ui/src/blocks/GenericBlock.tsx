import type { ReactNode } from "react";
import {
  argsOfBlock,
  moreHead,
  paramsLine,
  splitLines,
  type ToolBlock,
  resultFacts,
} from "../blocks.ts";
import { ErrorLines, ExpandButton, KeptHead, Plain, TextLines, TreeLine } from "./Frame.tsx";
import { useFold } from "./useFold.ts";

const RESULT_FOLD_LINES = 4;

export default function Generic({ b: block }: { b: ToolBlock }): ReactNode {
  const params = paramsLine(argsOfBlock(block));
  const text = block.result?.text ?? "";
  const lines = splitLines(text);
  const { isOpen, shown, hidden, expand } = useFold(block.key, lines, RESULT_FOLD_LINES);
  const lost = isOpen ? (resultFacts(block.result).totalLines ?? 0) - lines.length : 0;
  return (
    <Plain state={block.state} head={block.tool}>
      {params && (
        <TreeLine lead="'- " dim>
          {isOpen ? (
            <span className="parameters open">{params}</span>
          ) : (
            <button type="button" className="row-toggle parameters" onClick={expand}>
              {params}
            </button>
          )}
        </TreeLine>
      )}
      {block.state === "failed" ? (
        <ErrorLines id={block.key} text={text} />
      ) : (
        <>
          <TextLines lines={shown} lineClass="code-line out" />
          {hidden > 0 && <ExpandButton text={moreHead(hidden)} onOpen={expand} />}
          <KeptHead lost={lost} />
        </>
      )}
    </Plain>
  );
}
