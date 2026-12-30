import { type ReactNode, useEffect, useRef, useState, type ChangeEvent } from "react";
import type { ChatListing, FeatureSummary, SearchHit } from "../../../src/core/wire.ts";
import { request } from "../api.ts";
import { timeAgo, useDismiss } from "../shared.tsx";
import Icon from "./Icon.tsx";

const MIN_QUERY_CHARS: number = 2;
const SEARCH_DELAY_MS: number = 250;

function highlightMatch(text: string, query: string): ReactNode {
  const start = text.toLowerCase().indexOf(query.toLowerCase());
  if (start < 0 || !query) return text;
  return (
    <>
      {text.slice(0, start)}
      <mark>{text.slice(start, start + query.length)}</mark>
      {text.slice(start + query.length)}
    </>
  );
}

function hitChat(hit: SearchHit, features: readonly FeatureSummary[]): string {
  if (hit.channel === "" || hit.channel.includes(":")) return hit.channel;
  return features.find((feature) => feature.id === hit.channel)?.chat ?? "";
}

function hitSource(
  hit: SearchHit,
  chats: readonly ChatListing[],
  features: readonly FeatureSummary[],
): string {
  const feature = features.find((candidate) => candidate.id === hit.channel);
  const title = feature
    ? feature.title || feature.id
    : chats.find((chat) => chat.id === hit.channel)?.title || "Untitled chat";
  return [title, hit.role].filter(Boolean).join(" · ");
}

function useSearchHits(query: string): SearchHit[] {
  const [hits, setHits] = useState<SearchHit[]>([]);
  useEffect(() => {
    const text = query.trim();
    if (text.length < MIN_QUERY_CHARS) {
      setHits([]);
      return;
    }
    let isStale = false;
    const timer = setTimeout(async (): Promise<void> => {
      const reply = await request<SearchHit[]>(`/api/search?q=${encodeURIComponent(text)}`);
      if (reply.ok && !isStale) setHits(reply.body);
    }, SEARCH_DELAY_MS);
    return (): void => {
      isStale = true;
      clearTimeout(timer);
    };
  }, [query]);
  return hits;
}

type SearchProps = {
  chats: ChatListing[];
  features: FeatureSummary[];
  open: (chat: string, id: number) => void;
  openRequest: object | null;
};

export default function Search({
  chats,
  features,
  open: openHit,
  openRequest,
}: SearchProps): ReactNode {
  const [isShown, setShown] = useState(false);
  const [query, setQuery] = useState("");
  const hits = useSearchHits(query);
  const box = useRef<HTMLDivElement>(null);
  const close = (): void => setShown(false);

  useDismiss(isShown, box, close);
  useEffect(() => {
    if (openRequest) setShown(true);
  }, [openRequest]);

  return (
    <div className="popover find" ref={box}>
      <button
        type="button"
        aria-expanded={isShown}
        onClick={(): void => (isShown ? close() : setShown(true))}
      >
        <Icon name="search" />
        <span>Search tasks and chats</span>
      </button>
      {isShown && (
        <div className="popover-panel search">
          <input
            ref={focusOnMount}
            value={query}
            onChange={(event: ChangeEvent<HTMLInputElement>): void => setQuery(event.target.value)}
            placeholder="Search every chat and feature"
            aria-label="Search"
          />
          <ul className="popover-list">
            {query.trim().length >= MIN_QUERY_CHARS && hits.length === 0 && (
              <li className="none">No match.</li>
            )}
            {hits.map(
              (hit): ReactNode => (
                <li key={hit.id}>
                  <button
                    type="button"
                    onClick={(): void => {
                      close();
                      openHit(hitChat(hit, features), hit.id);
                    }}
                  >
                    <span>{highlightMatch(hit.text, query.trim())}</span>
                    <small>{hitSource(hit, chats, features)}</small>
                    {hit.at && <time>{timeAgo(hit.at)}</time>}
                  </button>
                </li>
              ),
            )}
          </ul>
        </div>
      )}
    </div>
  );
}

function focusOnMount(element: HTMLInputElement | null): void {
  element?.focus();
}
