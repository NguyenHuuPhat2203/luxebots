import { type ChangeEvent, type ReactNode, useState } from "react";
import type { ErdBody } from "../../../src/core/wire.ts";
import { request } from "../api.ts";
import { useOpenFigure } from "../blocks/openers.ts";
import { Path } from "./Path.tsx";

type TableBarProps = {
  chat: string;
  file: string;
  partName: "sheet" | "table";
  sheetNames: readonly string[];
  shownSheet: string;
  onSheet: (sheet: string) => void;
  onRefusal: (refusal: string) => void;
  isSummaryOn: boolean;
  onToggleSummary: () => void;
  views: ReactNode;
};

type ErdButtonProps = {
  chat: string;
  file: string;
  onRefusal: (refusal: string) => void;
  onDrawn: (url: string) => void;
};

function ErdButton({ chat, file, onRefusal, onDrawn }: ErdButtonProps): ReactNode {
  const [drawing, setDrawing] = useState(false);
  const draw = async (): Promise<void> => {
    setDrawing(true);
    const query = new URLSearchParams({ chat, file });
    const reply = await request<ErdBody>(`/api/code/erd?${query}`, { method: "POST" });
    setDrawing(false);
    onRefusal(reply.ok ? "" : reply.error);
    if (reply.ok) onDrawn(reply.body.url);
  };
  return (
    <button
      type="button"
      title="Draw the tables and how they belong together, on the Canvas"
      disabled={drawing}
      onClick={(): void => void draw()}
    >
      {drawing ? "Drawing…" : "Draw ERD"}
    </button>
  );
}

export function TableBar({
  chat,
  file,
  partName,
  sheetNames,
  shownSheet,
  onSheet,
  onRefusal,
  isSummaryOn,
  onToggleSummary,
  views,
}: TableBarProps): ReactNode {
  const openFigure = useOpenFigure();
  return (
    <div className="file-bar">
      <p title={file}>
        <bdi>
          <Path path={file} />
        </bdi>
      </p>
      {sheetNames.length > 1 && (
        <select
          aria-label={partName === "sheet" ? "Sheet" : "Table"}
          value={shownSheet}
          onChange={(event: ChangeEvent<HTMLSelectElement>): void => onSheet(event.target.value)}
        >
          {sheetNames.map((name: string) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      )}
      {partName === "table" && sheetNames.length > 0 && openFigure && (
        <ErdButton chat={chat} file={file} onRefusal={onRefusal} onDrawn={openFigure} />
      )}
      <button
        type="button"
        aria-pressed={isSummaryOn}
        title="What each column holds, counted over all rows by the app itself"
        onClick={onToggleSummary}
      >
        Column summary
      </button>
      {views}
    </div>
  );
}
