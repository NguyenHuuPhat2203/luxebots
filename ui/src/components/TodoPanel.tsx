import { type ReactNode, useState } from "react";
import type { Todo } from "../blocks.ts";
import { todosDone } from "../dock.ts";
import Icon, { type IconName } from "./Icon.tsx";

const STATUS_ICON: Record<Todo["status"], IconName> = {
  pending: "circle",
  in_progress: "loader-circle",
  completed: "circle-check",
};

type TodoPanelProps = { todos: readonly Todo[]; startOpen?: boolean };

export default function TodoPanel({ todos, startOpen }: TodoPanelProps): ReactNode {
  const [isOpen, setOpen] = useState(startOpen ?? false);
  return (
    <section className="progress">
      <button type="button" aria-expanded={isOpen} onClick={(): void => setOpen(!isOpen)}>
        <Icon name="list-checks" />
        <span>
          Progress {todosDone(todos)}/{todos.length}
        </span>
        <Icon name={isOpen ? "chevron-down" : "chevron-right"} />
      </button>
      {isOpen && (
        <ul>
          {todos
            .map((todo, index) => ({ todo, place: index }))
            .map(
              ({ todo, place }): ReactNode => (
                <li key={place} className={todo.status}>
                  <Icon name={STATUS_ICON[todo.status]} />
                  <span>{todo.status === "in_progress" ? todo.activeForm : todo.content}</span>
                </li>
              ),
            )}
        </ul>
      )}
    </section>
  );
}
