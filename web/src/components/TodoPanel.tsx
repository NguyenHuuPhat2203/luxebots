import { useState } from "react";
import type { Todo } from "../blocks";
import { todosDone } from "../dock";
import Icon, { type IconName } from "./Icon";

const ICON: Record<Todo["status"], IconName> = {
  pending: "circle",
  in_progress: "loader-circle",
  completed: "circle-check",
};

/** The agent's checklist (its latest `TodoWrite`): `Progress 2/4`, and open, each item with its state. It starts shut
 *  above the composer and `startOpen` in the Work pane, which has the room. */
export default function TodoPanel(p: { todos: readonly Todo[]; startOpen?: boolean }) {
  const [open, setOpen] = useState(p.startOpen ?? false);
  return (
    <section className="progress">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="list-checks" />
        <span>
          Progress {todosDone(p.todos)}/{p.todos.length}
        </span>
        <Icon name={open ? "chevron-down" : "chevron-right"} />
      </button>
      {open && (
        <ul>
          {p.todos.map((t, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a checklist is rewritten whole; its items have no id
            <li key={i} className={t.status}>
              <Icon name={ICON[t.status]} />
              <span>{t.status === "in_progress" ? t.activeForm : t.content}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
