import type { KeyboardEvent, ReactNode } from "react";
import { PAGE, pageOf, WIDE } from "../table_page.ts";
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
        className="ib"
        title="The rows before"
        aria-label="The rows before"
        disabled={from === 0}
        onClick={(): void => onGo(from - PAGE)}
      >
        <Icon name="chevron-left" />
      </button>
      <button
        type="button"
        className="ib"
        title="The rows after"
        aria-label="The rows after"
        disabled={from + PAGE >= total}
        onClick={(): void => onGo(from + PAGE)}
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
    <div className="dt-foot">
      <span>
        {total === 0 ? "No rows" : range}
        {`, ${formatCount(table.columns.length)} columns`}
        {table.columns.length > WIDE && `, the first ${WIDE} shown`}
      </span>
      {total > PAGE && <Pager from={from} total={total} onGo={onGo} />}
    </div>
  );
}
