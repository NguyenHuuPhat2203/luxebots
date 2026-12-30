import type { ChangeEvent, KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import type { PdfSearch } from "../usePdfSearch.ts";
import Icon from "./Icon.tsx";
import { focusOnMount } from "../rendering.ts";

type PdfFindBarProps = { search: PdfSearch; query: string };

function statusOf(query: string, search: PdfSearch): string {
  if (query.trim() === "") return "";
  if (search.hits.length === 0) return "Not found";
  return `${search.currentHitIndex + 1} of ${search.hits.length}`;
}

export default function PdfFindBar({ search, query }: PdfFindBarProps): ReactNode {
  const hasNoHit = search.hits.length === 0;
  const keyDown = (event: ReactKeyboardEvent): void => {
    if (event.key === "Enter") search.step(event.shiftKey ? -1 : 1);
    else if (event.key === "Escape") search.setQuery(null);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <search className="pdf-find">
      <input
        id="pdf-find"
        ref={focusOnMount}
        value={query}
        placeholder="Find in the PDF"
        aria-label="Find in the PDF"
        onChange={(event: ChangeEvent<HTMLInputElement>): void =>
          search.setQuery(event.target.value)
        }
        onKeyDown={keyDown}
      />
      <span role="status">{statusOf(query, search)}</span>
      <button
        type="button"
        className="icon-button"
        title="The one before (Shift+Enter)"
        aria-label="The one before"
        disabled={hasNoHit}
        onClick={(): void => search.step(-1)}
      >
        <Icon name="arrow-up" />
      </button>
      <button
        type="button"
        className="icon-button"
        title="The next one (Enter)"
        aria-label="The next one"
        disabled={hasNoHit}
        onClick={(): void => search.step(1)}
      >
        <Icon name="arrow-down" />
      </button>
      <button
        type="button"
        className="icon-button"
        title="Close (Esc)"
        aria-label="Close the search"
        onClick={(): void => search.setQuery(null)}
      >
        <Icon name="x" />
      </button>
    </search>
  );
}
