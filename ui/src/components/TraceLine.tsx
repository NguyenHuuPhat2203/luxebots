import { memo, useEffect, useRef, useState } from "react";
import Avatar from "./Avatar.tsx";
import { formatDuration } from "../blocks.ts";
import { resultInput } from "../feed.ts";
import { money, roleName } from "../format.ts";
import Face from "./Face.tsx";
import Icon from "./Icon.tsx";
import Markdown from "./Markdown.tsx";
import type { TraceMessage } from "../types.ts";

const Role = ({ r }: { r: string }) => <span className={`role r-${r}`}>{r}</span>;

/** Who speaks or works in the stretch below: the face in the margin, the name, and when it began (`at`: unix s). */
export function Speaker(p: { role: string; at?: number }) {
  return (
    <div className="speaker">
      <Face name={p.role} size={44} />
      <b>{roleName(p.role)}</b>
      {p.at !== undefined && (
        <time title={new Date(p.at * 1000).toLocaleString()}>
          {new Date(p.at * 1000).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
            hourCycle: "h23",
          })}
        </time>
      )}
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const label = copied ? "Copied" : "Copy message";
  return (
    <button
      type="button"
      className="ghost msg-copy"
      aria-label={label}
      title={label}
      onClick={
        () =>
          navigator.clipboard
            ?.writeText(text)
            .then(() => {
              setCopied(true);
              clearTimeout(timer.current);
              timer.current = window.setTimeout(() => setCopied(false), 1500);
            })
            .catch(() => {}) // the browser refused (no permission, insecure page): the icon stays
      }
    >
      <Icon name={copied ? "check" : "copy"} />
    </button>
  );
}

/** An agent's words: Markdown with no box. `head` puts a small face and the role above it (inside a card; the chat's own
 *  lines have a `Speaker`); hovering it shows a button that copies the Markdown as written. A streaming one has no button. */
export function Prose({ m, head }: { m: TraceMessage; head: boolean }) {
  const live = m.kind === "delta";
  return (
    <div className={live ? "msg live" : "msg"} data-row={m.id}>
      {head && (
        <div className="msg-head">
          <Avatar name={m.role} />
          <span className={`r-${m.role}`}>{m.role}</span>
        </div>
      )}
      <div className="msg-body">
        <Markdown text={m.text} />
        {!live && <CopyButton text={m.text} />}
      </div>
    </div>
  );
}

/** One line that stands alone: a subagent's words inside its card, or the turn's end (cost and time, or why it failed).
 *  Tool calls are blocks (`BlockView`), not lines. */
function Transcript({ m }: { m: TraceMessage }) {
  switch (m.kind) {
    case "text":
      return (
        <div className="line prose" data-row={m.id}>
          <Role r={m.role} /> {m.text}
        </div>
      );
    case "delta":
      return (
        <div className="line prose">
          <Role r={m.role} /> {m.text}
          <span className="cursor" aria-hidden />
        </div>
      );
    case "result": {
      const info = resultInput(m);
      const meta = [
        info.costUsd != null && money(info.costUsd, 3),
        info.durationMs != null && formatDuration(info.durationMs),
      ]
        .filter(Boolean)
        .join(" · ");
      return (
        <div className={info.isError ? "turn-end err" : "turn-end"} data-row={m.id}>
          {info.isError && <Icon name="circle-x" />}
          {info.isError || !meta ? m.text : meta}
        </div>
      );
    }
    default:
      return null;
  }
}
export default memo(Transcript);
