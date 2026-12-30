import type { KeyboardEvent, ReactNode } from "react";
import { ROWS_PER_PAGE, pageOf, MAX_COLUMNS } from "../table_page.ts";
import type { ShownTable } from "../useTablePage.ts";
import { formatCount } from "./ColumnHolds.tsx";
import Icon from "./Icon.tsx";

type PagerProps = { from: number; total: number; onGo: (from: number) => void };

function Pager({ from, total, onGo }: PagerProps): ReactNode {
  return (
    <>
      <label>
        Go to row
        <input
          type="number"
          min={1}
          max={total}
          onKeyDown={(event: KeyboardEvent<HTMLInputElement>): void => {
            if (event.key === "Enter") onGo(pageOf(Number(event.currentTarget.value), total));
          }}
        />
      </label>
      <button
        type="button"
        className="icon-button"
        title="The rows before"
        aria-label="The rows before"
        disabled={from === 0}
        onClick={(): void => onGo(from - ROWS_PER_PAGE)}
      >
        <Icon name="chevron-left" />
      </button>
      <button
        type="button"
        className="icon-button"
        title="The rows after"
        aria-label="The rows after"
        disabled={from + ROWS_PER_PAGE >= total}
        onClick={(): void => onGo(from + ROWS_PER_PAGE)}
      >
        <Icon name="chevron-right" />
      </button>
    </>
  );
}

type TableFooterProps = { table: ShownTable; from: number; onGo: (from: number) => void };

export function TableFooter({ table, from, onGo }: TableFooterProps): ReactNode {
  const { total } = table;
  const range = `Rows ${formatCount(table.from + 1)} to ${formatCount(table.from + table.rows.length)} of ${formatCount(total)}`;
  return (
    <div className="data-table-foot">
      <span>
        {total === 0 ? "No rows" : range}
        {`, ${formatCount(table.columns.length)} columns`}
        {table.columns.length > MAX_COLUMNS && `, the first ${MAX_COLUMNS} shown`}
      </span>
      {total > ROWS_PER_PAGE && <Pager from={from} total={total} onGo={onGo} />}
    </div>
  );
}
