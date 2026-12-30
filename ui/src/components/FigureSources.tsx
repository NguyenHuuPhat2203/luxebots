import type { ReactNode } from "react";
import { useOpenFile } from "../blocks/openers.ts";

type FigureSourcesProps = { script: string | null; data: readonly string[] };

export function FigureSources({ script, data }: FigureSourcesProps): ReactNode {
  const openFile = useOpenFile();
  const source = (file: string): ReactNode =>
    openFile && !/^(\/|[a-z]:)/i.test(file) ? (
      <button
        key={file}
        type="button"
        title={`Open ${file}`}
        onClick={(): void => openFile({ file })}
      >
        {file}
      </button>
    ) : (
      <span key={file}>{file}</span>
    );
  return (
    <p className="canvas-made">
      {script && <>Made by {source(script)}</>}
      {data.length > 0 && <>{script ? " from " : "Made from "}</>}
      {data.flatMap((file, index) => (index === 0 ? [source(file)] : [", ", source(file)]))}
    </p>
  );
}
