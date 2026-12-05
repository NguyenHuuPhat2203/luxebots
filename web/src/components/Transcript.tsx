import { memo, useEffect, useRef, useState } from "react";
import Avatar from "./Avatar.tsx";
import { fmtDur } from "../blocks.ts";
import { resultInput } from "../feed.ts";
import { money } from "../fmt.ts";
import Icon from "./Icon.tsx";
import Markdown from "./Markdown.tsx";
import type { Trace } from "../types.ts";

const Role = ({ r }: { r: string }) => <span className={`role r-${r}`}>{r}</span>;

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

/** An agent's words in the chat: Markdown with no box. `head` puts the avatar and the role above it (the first of a stretch
 *  of one speaker); hovering it shows a button that copies the Markdown as written. A streaming one has no button. */
export function Prose({ m, head }: { m: Trace; head: boolean }) {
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
function Transcript({ m }: { m: Trace }) {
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
        info.cost_usd != null && money(info.cost_usd, 3),
        info.duration_ms != null && fmtDur(info.duration_ms),
      ]
        .filter(Boolean)
        .join(" · ");
      return (
        <div className={info.is_error ? "turn-end err" : "turn-end"} data-row={m.id}>
          {info.is_error && <Icon name="circle-x" />}
          {info.is_error || !meta ? m.text : meta}
        </div>
      );
    }
    default:
      return null;
  }
}
export default memo(Transcript);
