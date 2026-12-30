import { keyOfPlace } from "../place_key.ts";
import type { ReactNode } from "react";
import {
  argsOfBlock,
  foundCount,
  moreHead,
  splitLines,
  type ToolBlock,
  unbullet,
} from "../blocks.ts";
import { ErrorLines, ExpandButton, Plain, TextLines, TreeLine } from "./Frame.tsx";
import { type Fold, useFold } from "./useFold.ts";

const RECALL_FOLD_FACTS = 8;
const NOTE_FOLD_LINES = 3;
const HEAD_TEXT_CHARS = 60;

const truncate = (text: string): string =>
  text.length > HEAD_TEXT_CHARS ? `${text.slice(0, HEAD_TEXT_CHARS - 1)}…` : text;
const stringItems = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item: unknown): item is string => typeof item === "string")
    : [];

type HeadFacts = { block: ToolBlock; text: string; isBad: boolean };

function memoryHead({ block, text, isBad }: HeadFacts): string {
  const args = argsOfBlock(block);
  const about = stringItems(args.about).join(", ");
  if (block.tool === "recall") {
    const query = [typeof args.query === "string" ? args.query : "", about]
      .filter(Boolean)
      .join(" ");
    const found = block.result && !isBad ? `${foundCount(text)} found` : "";
    return [`Recall: ${query}`, found].filter(Boolean).join(" - ");
  }
  if (block.tool === "remember") return `Remember: ${truncate(about || String(args.text ?? ""))}`;
  return `Forget ${args.id ?? ""}`;
}

function Facts({ total, fold }: { total: number; fold: Fold<string> }): ReactNode {
  return (
    <>
      {fold.shown.map((fact: string, index: number) => (
        <TreeLine
          key={keyOfPlace(index)}
          lead={index === fold.shown.length - 1 && fold.shown.length === total ? "'- " : "|- "}
        >
          {fact}
        </TreeLine>
      ))}
      {fold.hidden > 0 && (
        <ExpandButton text={moreHead(fold.hidden, "facts")} onOpen={fold.expand} />
      )}
    </>
  );
}

type AnswerProps = { block: ToolBlock; text: string; isBad: boolean };

function Answer({ block, text, isBad }: AnswerProps): ReactNode {
  const isRecall = block.tool === "recall";
  const lines = splitLines(text).map(unbullet);
  const fold = useFold(block.key, lines, isRecall ? RECALL_FOLD_FACTS : NOTE_FOLD_LINES);
  if (isBad) return <ErrorLines id={block.key} text={text} indent />;
  if (isRecall) return foundCount(text) > 0 && <Facts total={lines.length} fold={fold} />;
  return (
    <>
      <TextLines lines={fold.shown} lineClass="code-line block-dim" />
      {fold.hidden > 0 && <ExpandButton text={moreHead(fold.hidden)} onOpen={fold.expand} />}
    </>
  );
}

export default function Memory({ b: block }: { b: ToolBlock }): ReactNode {
  const text = block.result?.text ?? "";
  const isBad = block.state === "failed" || /^error:/i.test(text.trim());
  return (
    <Plain state={isBad ? "failed" : block.state} head={memoryHead({ block, text, isBad })}>
      <Answer block={block} text={text} isBad={isBad} />
    </Plain>
  );
}
