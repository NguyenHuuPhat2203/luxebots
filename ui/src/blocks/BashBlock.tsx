import type { ReactNode } from "react";
import {
  argsOfBlock,
  type ToolBlock,
  clipRows,
  formatDuration,
  traceInput,
  KEPT,
  splitLines,
  moreHead,
  moreTail,
} from "../blocks.ts";
import JobView from "../components/JobView.tsx";
import { Bar, Body, dash, Frame, Glyph, Lines, More, useClock, useExpand } from "./Frame";

const CMD = 6; // command lines before the fold
const OUT = 10; // output lines before the fold
const ERR = 8; // a failed call shows fewer

/** Bash: the command (`$ cmd`), then Output (its end), then what a known CLI's output says; the foot has the time, the
 *  state, and a note on how it ended. */
export default function Bash({ b }: { b: ToolBlock }) {
  const args = argsOfBlock(b);
  const r = traceInput(b.result);
  const { open, expand } = useExpand(b.key);
  useClock(b.state === "running");
  const failed = b.state === "failed";
  const desc = typeof args.description === "string" ? args.description : "";
  const cmd = splitLines(String(args.command ?? b.use?.text ?? ""));
  const cmdShown = open ? cmd : clipRows(cmd, CMD).shown;
  const out = splitLines(b.result?.text ?? "");
  const total = r.totalLines ?? out.length;
  const outShown = open ? out : clipRows(out, failed ? ERR : OUT, "tail").shown;
  const timeout = typeof args.timeout === "number" ? args.timeout : undefined;
  const took =
    r.durationMs ?? (b.state === "running" && b.at ? Date.now() - b.at * 1000 : undefined);
  const foot: ReactNode[] = [];
  if (took !== undefined)
    foot.push(`t: ${formatDuration(took)}${timeout ? `/${formatDuration(timeout)}` : ""}`);
  if (b.result) {
    const note = r.exitNote ?? (r.exitCode !== undefined ? `exit ${r.exitCode}` : "");
    foot.push(
      <>
        <Glyph state={b.state} />
        {failed && note ? ` ${note}` : ""}
      </>,
    );
    if (r.interrupted) foot.push("interrupted");
    if (typeof r.timedOutMs === "number") foot.push("timed out");
  }
  if (r.backgroundId) foot.push(`background ${r.backgroundId}`);
  else if (args.run_in_background) foot.push("background");
  return (
    <Frame
      state={b.state}
      head={<span className="muted">{desc || "Bash"}</span>}
      foot={foot.length ? dash(foot) : undefined}
    >
      {cmd.length > 0 && (
        <Body>
          {cmdShown.map((l, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: lines repeat; their place is their identity
            <div key={i} className="ln cmd">
              {i === 0 ? <span className="sym">$ </span> : "  "}
              {l}
            </div>
          ))}
          {cmdShown.length < cmd.length && (
            <More text={moreHead(cmd.length - cmdShown.length)} onOpen={expand} />
          )}
        </Body>
      )}
      {(out.length > 0 || r.view) && (
        <>
          <Bar>Output</Bar>
          <Body>
            {open && r.clip === "tail" && total > out.length && (
              <div className="ln blk-dim">{KEPT.tail(total - out.length)}</div>
            )}
            {outShown.length < out.length && (
              <More
                text={moreTail(total - outShown.length, outShown.length, total)}
                onOpen={expand}
              />
            )}
            <Lines lines={outShown} cls={failed ? "ln err" : "ln"} />
            {r.view && <JobView view={r.view} />}
          </Body>
        </>
      )}
      {b.task && out.length === 0 && (
        <Body>
          <div className="ln blk-dim">{b.task.text}</div>
        </Body>
      )}
    </Frame>
  );
}
