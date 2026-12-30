import { keyOfPlace } from "../place_key.ts";
import { memo, type ReactNode, type RefObject } from "react";
import type { Summary } from "../useColumnSummary.ts";
import { ColumnHolds, formatCount } from "./ColumnHolds.tsx";

const LONG_CELL_CHARS = 40;

export type Pins = ReadonlyMap<string, number>;
export type MarkCell = (row: number, column: string, value: string) => void;

type TableRowProps = {
  row: number;
  values: readonly string[];
  columnNames: readonly string[];
  isRightAligned: readonly boolean[];
  pins: Pins | undefined;
  onMark: MarkCell;
};

function samePins(previous: Pins | undefined, next: Pins | undefined): boolean {
  if (previous === next) return true;
  if (!previous || !next || previous.size !== next.size) return false;
  return [...previous].every(([column, index]) => next.get(column) === index);
}

const sameRow = (previous: TableRowProps, next: TableRowProps): boolean =>
  previous.row === next.row &&
  previous.values === next.values &&
  previous.columnNames === next.columnNames &&
  previous.isRightAligned === next.isRightAligned &&
  previous.onMark === next.onMark &&
  samePins(previous.pins, next.pins);

function TableRowView({
  row,
  values,
  columnNames,
  isRightAligned,
  pins,
  onMark,
}: TableRowProps): ReactNode {
  return (
    <tr>
      <th className="data-table-row-number" scope="row">
        {formatCount(row)}
      </th>
      {columnNames.map((column: string, index: number) => {
        const value = values[index] ?? "";
        const pin = pins?.get(column);
        return (
          <td
            key={keyOfPlace(index)}
            className={isRightAligned[index] ? "data-table-right" : undefined}
          >
            <button
              type="button"
              title={value.length > LONG_CELL_CHARS ? value : undefined}
              aria-pressed={pin !== undefined}
              onClick={(): void => onMark(row, column, value)}
            >
              {pin !== undefined && <b className="canvas-pin">{pin + 1}</b>}
              {value === "" ? <i>empty</i> : value}
            </button>
          </td>
        );
      })}
    </tr>
  );
}

const TableRow = memo(TableRowView, sameRow);

type SummaryRowProps = { columns: readonly string[]; summary: Summary | null };

function SummaryRow({ columns, summary }: SummaryRowProps): ReactNode {
  return (
    <tbody className="data-table-summary">
      <tr>
        <th className="data-table-row-number" scope="row">
          <span className="screen-reader-only">Summary</span>
        </th>
        {summary && "columns" in summary ? (
          columns.map((_, index: number) => (
            <td key={keyOfPlace(index)}>
              {summary.columns[index] && (
                <ColumnHolds column={summary.columns[index]} rows={summary.rows} />
              )}
            </td>
          ))
        ) : (
          <td colSpan={Math.max(columns.length, 1)}>
            <p role="status">{summary ? `No summary: ${summary.why}` : "Counting every row…"}</p>
          </td>
        )}
      </tr>
    </tbody>
  );
}

function HeaderRow({
  columns,
  isRightAligned,
}: {
  columns: readonly string[];
  isRightAligned: readonly boolean[];
}): ReactNode {
  return (
    <thead>
      <tr>
        <th className="data-table-row-number" scope="col">
          <span className="screen-reader-only">Row</span>
        </th>
        {columns.map((column: string, index: number) => (
          <th
            key={keyOfPlace(index)}
            scope="col"
            className={isRightAligned[index] ? "data-table-right" : undefined}
          >
            {column}
          </th>
        ))}
      </tr>
    </thead>
  );
}

type TableGridProps = {
  boxRef: RefObject<HTMLDivElement | null>;
  columns: readonly string[];
  columnNames: readonly string[];
  rows: readonly (readonly string[])[];
  firstRow: number;
  isRightAligned: readonly boolean[];
  summary: { body: Summary | null } | null;
  pinsByRow: ReadonlyMap<number, Pins>;
  onMark: MarkCell;
};

export function TableGrid({
  boxRef,
  columns,
  columnNames,
  rows,
  firstRow,
  isRightAligned,
  summary,
  pinsByRow,
  onMark,
}: TableGridProps): ReactNode {
  return (
    <div className="data-table-box" ref={boxRef}>
      <table className="data-table">
        <HeaderRow columns={columns} isRightAligned={isRightAligned} />
        {summary && <SummaryRow columns={columns} summary={summary.body} />}
        <tbody>
          {rows.map((values: readonly string[], index: number) => {
            const row = firstRow + index + 1;
            return (
              <TableRow
                key={row}
                row={row}
                values={values}
                columnNames={columnNames}
                isRightAligned={isRightAligned}
                pins={pinsByRow.get(row)}
                onMark={onMark}
              />
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
