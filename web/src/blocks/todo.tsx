import { argsOfBlock, type Block, moreHead, todoRows, todosOf } from "../blocks.ts";
import { Body, Err, Frame, More, TreeLine, useExpand } from "./Frame";

const FOLD = 8; // tasks before the fold
const MARK = { completed: "[x]", in_progress: "[~]", pending: "[ ]" } as const;

/** TodoWrite: a frame, `[x] Todo 4 tasks - 2/4 done`, and the list as a tree: a done task struck through and dim, the one
 *  in progress in the main colour. Folded: the last one done, those in progress, then those waiting. */
export default function Todo({ b }: { b: Block }) {
  const { open, expand } = useExpand(b.key);
  const todos = todosOf(argsOfBlock(b));
  const done = todos.filter((t) => t.status === "completed").length;
  const { shown, hidden } = todoRows(todos, open ? todos.length : FOLD);
  const head = todos.length
    ? `Todo ${todos.length} ${todos.length === 1 ? "task" : "tasks"} - ${done}/${todos.length} done`
    : "Todo";
  return (
    <Frame state={b.state} sym="[x]" head={head}>
      {b.state === "failed" ? (
        <Body>
          <Err id={b.key} text={b.result?.text ?? ""} />
        </Body>
      ) : (
        todos.length > 0 && (
          <Body>
            {shown.map((t, i) => (
              <TreeLine
                // biome-ignore lint/suspicious/noArrayIndexKey: two tasks may read the same; their place is their identity
                key={i}
                lead={i === shown.length - 1 && !hidden ? "'- " : "|- "}
              >
                <span className={`todo ${t.status}`}>
                  {MARK[t.status]} {t.content}
                </span>
              </TreeLine>
            ))}
            {hidden > 0 && <More text={moreHead(hidden, "tasks")} onOpen={expand} />}
          </Body>
        )
      )}
    </Frame>
  );
}
