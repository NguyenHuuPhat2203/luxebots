import { keyOfPlace } from "../place_key.ts";
import type { ReactNode } from "react";
import { type BlockState, KEPT, moreHead, splitLines } from "../blocks.ts";
import { useFold } from "./useFold.ts";
import "../styles/blocks.css";

export { Path } from "../components/Path.tsx";
export { useClock } from "./clock.ts";
export { ExpandProvider, useExpandApi } from "./expansion.tsx";
export {
  OpenChangedFileProvider,
  OpenFigureProvider,
  OpenFileProvider,
  RepoRootProvider,
  useOpenChangedFile,
  useOpenFigure,
  useOpenFile,
  useRel,
  useRepoRoot,
} from "./openers.ts";

const ERROR_FOLD_LINES = 8;
const TREE_GLYPHS: Record<string, string> = {
  "|- ": "├─ ",
  "'- ": "└─ ",
  "|  ": "│  ",
  "| ": "│ ",
};

export const Glyph = ({ state }: { state: BlockState | "info" }): ReactNode => (
  <span className={`block-glyph ${state}`} role="img" aria-label={state} title={state} />
);

export const SectionLabel = ({ children }: { children: ReactNode }): ReactNode => (
  <div className="block-section">{children}</div>
);

export const BlockBody = ({ children }: { children: ReactNode }): ReactNode => (
  <div className="block-body">{children}</div>
);

type FrameProps = { state: BlockState; head: ReactNode; foot?: ReactNode; children?: ReactNode };

export function Frame({ state, head, foot, children }: FrameProps): ReactNode {
  return (
    <div className={`block block-${state}`}>
      <div className="block-head">
        <Glyph state={state} />
        <span className="block-head-label">{head}</span>
      </div>
      {children}
      {foot ? <div className="block-foot">{foot}</div> : null}
    </div>
  );
}

type PlainProps = {
  state: BlockState;
  glyph?: BlockState | "info";
  head: ReactNode;
  children?: ReactNode;
};

export function Plain({ state, glyph = state, head, children }: PlainProps): ReactNode {
  return (
    <div className={`block plain block-${state}`}>
      <div className="plain-head">
        <Glyph state={glyph} /> {head}
      </div>
      {children}
    </div>
  );
}

export const lead = (treeLead: string): string => TREE_GLYPHS[treeLead] ?? treeLead;

type TreeLineProps = { lead: string; children: ReactNode; dim?: boolean };

export function TreeLine({ lead: treeLead, children, dim: isDim }: TreeLineProps): ReactNode {
  return (
    <div className={isDim ? "tree block-dim" : "tree"}>
      <span className="lead" aria-hidden>
        {lead(treeLead)}
      </span>
      <span className="tree-text">{children}</span>
    </div>
  );
}

export function ExpandButton({ text, onOpen }: { text: string; onOpen: () => void }): ReactNode {
  return (
    <button type="button" className="more" onClick={onOpen}>
      {text} [Ctrl+O: Expand]
    </button>
  );
}

export function KeptHead({ lost }: { lost: number }): ReactNode {
  return lost > 0 ? <div className="code-line block-dim">{KEPT.head(lost)}</div> : null;
}

type TextLinesProps = { lines: readonly string[]; lineClass?: string };

export function TextLines({ lines, lineClass = "code-line" }: TextLinesProps): ReactNode {
  return (
    <>
      {lines.map((line: string, index: number) => (
        <div key={keyOfPlace(index)} className={lineClass}>
          {line || " "}
        </div>
      ))}
    </>
  );
}

type ErrorLinesProps = { id: string; text: string; max?: number; indent?: boolean };

export function ErrorLines({
  id,
  text,
  max = ERROR_FOLD_LINES,
  indent: isIndented,
}: ErrorLinesProps): ReactNode {
  const { shown, hidden, expand } = useFold(id, splitLines(text), max);
  return (
    <div className={isIndented ? "error indent" : "error"}>
      <TextLines lines={shown} lineClass="code-line error" />
      {hidden > 0 && <ExpandButton text={moreHead(hidden)} onOpen={expand} />}
    </div>
  );
}

export const joinWithDashes = (parts: readonly ReactNode[]): ReactNode =>
  parts.map((part: ReactNode, index: number) => (
    <span key={keyOfPlace(index)}>
      {index > 0 && " - "}
      {part}
    </span>
  ));
