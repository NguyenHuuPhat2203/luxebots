import { keyOfPlace } from "../place_key.ts";
import type { ReactNode } from "react";
import { argsOfBlock, moreHead, type Todo, type ToolBlock, todoRows, todosOf } from "../blocks.ts";
import { useExpand } from "./expansion.tsx";
import { BlockBody, ErrorLines, ExpandButton, Frame, TreeLine } from "./Frame.tsx";

const TASK_FOLD_COUNT = 8;
const MARKS: Record<Todo["status"], string> = {
  completed: "[x]",
  in_progress: "[~]",
  pending: "[ ]",
};

function headOf(todos: readonly Todo[]): string {
  if (!todos.length) return "Todo";
  const done = todos.filter((todo: Todo): boolean => todo.status === "completed").length;
  return `Todo ${todos.length} ${todos.length === 1 ? "task" : "tasks"} - ${done}/${todos.length} done`;
}

export default function TodoList({ b: block }: { b: ToolBlock }): ReactNode {
  const { open, expand } = useExpand(block.key);
  const todos = todosOf(argsOfBlock(block));
  const { shown, hidden } = todoRows(todos, open ? todos.length : TASK_FOLD_COUNT);
  return (
    <Frame state={block.state} head={headOf(todos)}>
      {block.state === "failed" ? (
        <BlockBody>
          <ErrorLines id={block.key} text={block.result?.text ?? ""} />
        </BlockBody>
      ) : (
        todos.length > 0 && (
          <BlockBody>
            {shown.map((todo: Todo, index: number) => (
              <TreeLine
                key={keyOfPlace(index)}
                lead={index === shown.length - 1 && !hidden ? "'- " : "|- "}
              >
                <span className={`todo ${todo.status}`}>
                  {MARKS[todo.status]} {todo.content}
                </span>
              </TreeLine>
            ))}
            {hidden > 0 && <ExpandButton text={moreHead(hidden, "tasks")} onOpen={expand} />}
          </BlockBody>
        )
      )}
    </Frame>
  );
}
