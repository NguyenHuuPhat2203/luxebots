import type { ReactNode } from "react";
import type { ColumnSummary } from "../../../src/core/wire.ts";

const KIND_LABELS: Record<ColumnSummary["kind"], string> = {
  number: "Number",
  date: "Date",
  text: "Text",
  empty: "Nothing in it",
};
const SHARE_PERCENT = 100;
const SMALLEST_SHOWN_PERCENT = 0.1;

export const formatCount = (count: number): string => count.toLocaleString("en");

function emptyText(empty: number, rows: number): string {
  if (empty === 0) return "0";
  const share = (empty / Math.max(rows, 1)) * SHARE_PERCENT;
  const shown = share < SMALLEST_SHOWN_PERCENT ? "<0.1" : share.toFixed(1);
  return `${formatCount(empty)} (${shown}%)`;
}

function Range({ column }: { column: ColumnSummary }): ReactNode {
  return (
    <>
      <div>
        <dt>Lowest</dt>
        <dd title={column.low}>{column.low}</dd>
      </div>
      <div>
        <dt>Highest</dt>
        <dd title={column.high}>{column.high}</dd>
      </div>
    </>
  );
}

export function ColumnHolds({ column, rows }: { column: ColumnSummary; rows: number }): ReactNode {
  const { kind } = column;
  return (
    <dl>
      <div>
        <dt>{KIND_LABELS[kind]}</dt>
      </div>
      <div className={column.empty > 0 ? "look" : undefined}>
        <dt>Empty</dt>
        <dd>{emptyText(column.empty, rows)}</dd>
      </div>
      {column.odd > 0 && (
        <div className="look">
          <dt>{kind === "date" ? "Not a date" : "Not a number"}</dt>
          <dd>{formatCount(column.odd)}</dd>
        </div>
      )}
      {kind !== "empty" && (
        <div>
          <dt>Different</dt>
          <dd>
            {column.more && "over "}
            {formatCount(column.distinct)}
          </dd>
        </div>
      )}
      {(kind === "number" || kind === "date") && <Range column={column} />}
      {column.top && (
        <div>
          <dt>Most common</dt>
          <dd title={column.top}>{column.top}</dd>
        </div>
      )}
    </dl>
  );
}
