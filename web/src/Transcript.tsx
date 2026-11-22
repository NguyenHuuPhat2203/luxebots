import { memo, useState } from "react";
import Icon from "./Icon";
import type { Trace } from "./types";

function diffClass(l: string) {
  if (l.startsWith("+++") || l.startsWith("---") || l.startsWith("diff ") || l.startsWith("index "))
    return "meta";
  if (l.startsWith("@@")) return "hunk";
  if (l.startsWith("+")) return "add";
  if (l.startsWith("-")) return "del";
  return "ctx";
}

const Role = ({ r }: { r: string }) => <span className={`role r-${r}`}>[{r}]</span>;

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
          <Icon name="wrench" /> <b>{m.tool}</b> <span className="dim">{m.text.slice(-160)}</span>
          <span className="cursor">▍</span>
        </div>
      ) : (
        <div className="line prose">
          <Role r={m.role} /> {m.text}
          <span className="cursor">▍</span>
        </div>
      );
    case "result":
      return (
        <div className="line result" data-row={m.id}>
          <Role r={m.role} /> <Icon name="check" /> {m.text}
        </div>
      );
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
            className="line-toggle"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <Icon name="wrench" /> <b>{m.tool}</b> {m.text}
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
    case "diff":
      return (
        <div className="diff" data-row={m.id}>
          {m.text.split("\n").map((l, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: lines of a diff repeat; their place is their identity
            <div key={i} className={diffClass(l)}>
              {l || " "}
            </div>
          ))}
        </div>
      );
  }
}
export default memo(Transcript);
