import { useEffect, useState } from "react";
import Avatar from "./Avatar";
import { clock, type Working } from "./dock";
import Icon from "./Icon";

/** The unix second, ticking once a second while `on`. */
function useNow(on: boolean) {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (!on) return;
    setNow(Date.now() / 1000);
    const t = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

/** What runs now, in one line (`2 running, review 0:42, test 0:10`); open, a row each: who, doing what, for how long.
 *  A row scrolls the transcript to its card (`jump` of Log; the card's `data-row`). */
export default function RunningStrip(p: {
  rows: readonly Working[];
  onJump: (row: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const now = useNow(p.rows.length > 0);
  if (!p.rows.length) return null;
  const since = (r: Working) => (r.at ? clock(now - r.at) : "");
  return (
    <section className="strip">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="list-tree" />
        <span className="strip-line">
          {p.rows.length} running
          {p.rows.slice(0, 3).map((r) => (
            <span key={r.key}>
              {" · "}
              {r.name} {since(r)}
            </span>
          ))}
          {p.rows.length > 3 && ` · +${p.rows.length - 3}`}
        </span>
        <Icon name={open ? "chevron-down" : "chevron-right"} />
      </button>
      {open && (
        <ul>
          {p.rows.map((r) => (
            <li key={r.key}>
              <button
                type="button"
                disabled={r.row === undefined}
                title="Show it in the transcript"
                onClick={() => r.row !== undefined && p.onJump(r.row)}
              >
                <Avatar name={r.name} size={18} />
                <b>{r.name}</b>
                <span className="strip-step">{r.step}</span>
                <time>{since(r)}</time>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
