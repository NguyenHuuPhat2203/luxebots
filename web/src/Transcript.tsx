import { memo, useEffect, useRef, useState } from "react";
import Avatar from "./Avatar";
import { diffStat, fmtSecs, resultInput } from "./feed";
import Icon, { type IconName } from "./Icon";
import Markdown from "./Markdown";
import type { Trace } from "./types";

function diffClass(l: string) {
  if (l.startsWith("+++") || l.startsWith("---") || l.startsWith("diff ") || l.startsWith("index "))
    return "meta";
  if (l.startsWith("@@")) return "hunk";
  if (l.startsWith("+")) return "add";
  if (l.startsWith("-")) return "del";
  return "ctx";
}

const TOOL_ICON: Record<string, IconName> = {
  Bash: "terminal",
  Read: "eye",
  Edit: "file-pen",
  Write: "file-pen",
  MultiEdit: "file-pen",
  NotebookEdit: "file-pen",
  FileChange: "file-pen",
  Grep: "file-search",
  Glob: "file-search",
  WebSearch: "globe",
  WebFetch: "globe",
  Agent: "bot",
  TodoWrite: "list-checks",
};
const toolIcon = (tool?: string | null) => TOOL_ICON[tool ?? ""] ?? "wrench";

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

/** One line of a run: a step inside a group or a card, or a line that stands alone (the turn's end). */
function Transcript({ m }: { m: Trace }) {
  const [open, setOpen] = useState(false);
  switch (m.kind) {
    case "text":
      return (
        <div className="line prose" data-row={m.id}>
          <Role r={m.role} /> {m.text}
        </div>
      );
    case "delta":
      return m.tool ? (
        <div className="line tool live">
          <Icon name={toolIcon(m.tool)} /> <b>{m.tool}</b>{" "}
          <span className="step-sum">{m.text.slice(-160)}</span>
          <span className="cursor" aria-hidden />
        </div>
      ) : (
        <div className="line prose">
          <Role r={m.role} /> {m.text}
          <span className="cursor" aria-hidden />
        </div>
      );
    case "result": {
      const info = resultInput(m);
      const meta = [
        info.cost_usd != null && `$${info.cost_usd.toFixed(3)}`,
        info.duration_ms != null && fmtSecs(info.duration_ms),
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
    case "task":
      return (
        <div className="line dim" data-row={m.id}>
          <Icon name="hourglass" /> {m.text}
        </div>
      );
    case "rate_limit":
      return null;
    case "tool_use":
      return (
        <div className="line tool" data-row={m.id}>
          <button
            type="button"
            className={open ? "line-toggle open" : "line-toggle"}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <Icon name={toolIcon(m.tool)} /> <b>{m.tool}</b>{" "}
            <span className="step-sum">{m.text}</span>
          </button>
          {open && (
            <pre>
              {Object.entries(m.input ?? {})
                .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
                .join("\n")}
            </pre>
          )}
        </div>
      );
    case "tool_result": {
      const long = m.text.length > 200;
      const text = open || !long ? m.text : `${m.text.slice(0, 200)}…`;
      return (
        <div className="line dim" data-row={m.id}>
          <Icon name="corner-down-right" />{" "}
          {long ? (
            <button
              type="button"
              className="line-toggle"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              {text}
            </button>
          ) : (
            text
          )}
        </div>
      );
    }
    case "diff": {
      const s = diffStat(m.text);
      return (
        <div className="diff" data-row={m.id}>
          <button
            type="button"
            className="diff-head"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <Icon name="file-pen" />
            <span className="diff-file">{s.file || "diff"}</span>
            <span className="diff-add">+{s.add}</span>
            <span className="diff-del">−{s.del}</span>
            <Icon name={open ? "chevron-down" : "chevron-right"} />
          </button>
          {open && (
            <div className="diff-body">
              {m.text.split("\n").map((l, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: lines of a diff repeat; their place is their identity
                <div key={i} className={diffClass(l)}>
                  {l || " "}
                </div>
              ))}
            </div>
          )}
        </div>
      );
    }
  }
}
export default memo(Transcript);
