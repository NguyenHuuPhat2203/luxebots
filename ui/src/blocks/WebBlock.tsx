import {
  argsOfBlock,
  type ToolBlock,
  clipRows,
  domainOf,
  formatBytes,
  formatDuration,
  traceInput,
  KEPT,
  splitLines,
  moreHead,
  target,
} from "../blocks.ts";
import { Bar, Body, dash, Err, Frame, Lines, More, TreeLine, useExpand } from "./Frame";

const SOURCES = 8; // sources shown, folded or open
const SNIPPET = 3; // lines of a search's text when it named no source
const PAGE = 12; // lines of a fetched page before the fold

/** WebSearch: a frame, `web Web Search: query - 5 sources`, and a `Sources` section (`|- title (domain)`); an answer
 *  without sources shows the first lines of its text. */
export function WebSearch({ b }: { b: ToolBlock }) {
  const { open, expand } = useExpand(b.key);
  const sources = (traceInput(b.result).sources ?? []).slice(0, SOURCES);
  const text = b.result?.text ?? "";
  const lines = splitLines(text);
  const shown = open ? lines : clipRows(lines, SNIPPET).shown;
  const query = target("WebSearch", argsOfBlock(b)) || b.use?.text || "";
  const head = dash([
    `Web Search: ${query}`,
    ...(b.result && sources.length
      ? [`${sources.length} ${sources.length === 1 ? "source" : "sources"}`]
      : []),
  ]);
  return (
    <Frame state={b.state} head={head}>
      {b.state === "failed" ? (
        <Body>
          <Err id={b.key} text={text} />
        </Body>
      ) : sources.length > 0 ? (
        <>
          <Bar>Sources</Bar>
          <Body>
            {sources.map((s, i) => (
              <TreeLine key={s.url} lead={i === sources.length - 1 ? "'- " : "|- "}>
                {s.title || s.url} <span className="blk-dim">({domainOf(s.url)})</span>
              </TreeLine>
            ))}
          </Body>
        </>
      ) : (
        lines.length > 0 && (
          <Body>
            <Lines lines={shown} />
            {shown.length < lines.length && (
              <More text={moreHead(lines.length - shown.length)} onOpen={expand} />
            )}
          </Body>
        )
      )}
    </Frame>
  );
}

/** WebFetch: a frame, `[+] Fetch url`, the first lines of the page, and in the foot `200 - 12.3 KB - 0.8s`. */
export function WebFetch({ b }: { b: ToolBlock }) {
  const { open, expand } = useExpand(b.key);
  const r = traceInput(b.result);
  const text = b.result?.text ?? "";
  const lines = splitLines(text);
  const shown = open ? lines : clipRows(lines, PAGE).shown;
  const lost = open ? (r.totalLines ?? 0) - lines.length : 0;
  const url = target("WebFetch", argsOfBlock(b)) || r.url || b.use?.text || "";
  const foot = [
    r.httpStatus !== undefined && String(r.httpStatus),
    r.bytes !== undefined && formatBytes(r.bytes),
    r.durationMs !== undefined && formatDuration(r.durationMs),
  ].filter((x): x is string => !!x);
  return (
    <Frame state={b.state} head={`Fetch ${url}`} foot={foot.length ? dash(foot) : undefined}>
      {b.state === "failed" ? (
        <Body>
          <Err id={b.key} text={text} />
        </Body>
      ) : (
        lines.length > 0 && (
          <Body>
            <Lines lines={shown} cls="ln muted" />
            {shown.length < lines.length && (
              <More text={moreHead(lines.length - shown.length)} onOpen={expand} />
            )}
            {lost > 0 && <div className="ln blk-dim">{KEPT.head(lost)}</div>}
          </Body>
        )
      )}
    </Frame>
  );
}
