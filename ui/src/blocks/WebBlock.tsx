import type { ReactNode } from "react";
import {
  argsOfBlock,
  domainOf,
  formatBytes,
  formatDuration,
  moreHead,
  splitLines,
  type ToolBlock,
  targetOf,
  resultFacts,
} from "../blocks.ts";
import {
  BlockBody,
  ErrorLines,
  ExpandButton,
  Frame,
  joinWithDashes,
  KeptHead,
  SectionLabel,
  TextLines,
  TreeLine,
  type BlockProps,
} from "./Frame.tsx";
import { useFold } from "./useFold.ts";

const MAX_SOURCES = 8;
const SNIPPET_LINES = 3;
const PAGE_FOLD_LINES = 12;

type Source = NonNullable<ReturnType<typeof resultFacts>["sources"]>[number];

function Sources({ sources }: { sources: readonly Source[] }): ReactNode {
  return (
    <>
      <SectionLabel>Sources</SectionLabel>
      <BlockBody>
        {sources.map((source: Source, index: number) => (
          <TreeLine key={source.url} lead={index === sources.length - 1 ? "'- " : "|- "}>
            {source.title || source.url} <span className="block-dim">({domainOf(source.url)})</span>
          </TreeLine>
        ))}
      </BlockBody>
    </>
  );
}

function headOfSearch(block: ToolBlock, sourceCount: number): ReactNode {
  const query = targetOf("WebSearch", argsOfBlock(block)) || block.use?.text || "";
  const parts = [`Web Search: ${query}`];
  if (block.result && sourceCount) {
    parts.push(`${sourceCount} ${sourceCount === 1 ? "source" : "sources"}`);
  }
  return joinWithDashes(parts);
}

export function WebSearch({ block }: BlockProps): ReactNode {
  const sources = (resultFacts(block.result).sources ?? []).slice(0, MAX_SOURCES);
  const text = block.result?.text ?? "";
  const lines = splitLines(text);
  const { shown, hidden, expand } = useFold(block.key, lines, SNIPPET_LINES);
  const snippet = lines.length > 0 && (
    <BlockBody>
      <TextLines lines={shown} />
      {hidden > 0 && <ExpandButton text={moreHead(hidden)} onOpen={expand} />}
    </BlockBody>
  );
  const answer = sources.length > 0 ? <Sources sources={sources} /> : snippet;
  return (
    <Frame state={block.state} head={headOfSearch(block, sources.length)}>
      {block.state === "failed" ? (
        <BlockBody>
          <ErrorLines id={block.key} text={text} />
        </BlockBody>
      ) : (
        answer
      )}
    </Frame>
  );
}

function footOfFetch(block: ToolBlock): ReactNode {
  const facts = resultFacts(block.result);
  const parts = [
    facts.httpStatus !== undefined && String(facts.httpStatus),
    facts.bytes !== undefined && formatBytes(facts.bytes),
    facts.durationMs !== undefined && formatDuration(facts.durationMs),
  ].filter((part: string | false): part is string => !!part);
  return parts.length ? joinWithDashes(parts) : undefined;
}

export function WebFetch({ block }: BlockProps): ReactNode {
  const facts = resultFacts(block.result);
  const text = block.result?.text ?? "";
  const lines = splitLines(text);
  const { isOpen, shown, hidden, expand } = useFold(block.key, lines, PAGE_FOLD_LINES);
  const lost = isOpen ? (facts.totalLines ?? 0) - lines.length : 0;
  const url = targetOf("WebFetch", argsOfBlock(block)) || facts.url || block.use?.text || "";
  return (
    <Frame state={block.state} head={`Fetch ${url}`} foot={footOfFetch(block)}>
      {block.state === "failed" ? (
        <BlockBody>
          <ErrorLines id={block.key} text={text} />
        </BlockBody>
      ) : (
        lines.length > 0 && (
          <BlockBody>
            <TextLines lines={shown} lineClass="code-line muted" />
            {hidden > 0 && <ExpandButton text={moreHead(hidden)} onOpen={expand} />}
            <KeptHead lost={lost} />
          </BlockBody>
        )
      )}
    </Frame>
  );
}
