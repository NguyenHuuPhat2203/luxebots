import { type ComponentType, memo } from "react";
import { type Block, sameBlock } from "../blocks.ts";
import Bash from "./bash";
import Edit from "./edit";
import Files from "./files";
import Generic from "./generic";
import Memory from "./memory";
import { Kill, Proc } from "./proc";
import Read from "./read";
import Search from "./search";
import Todo from "./todo";
import { WebFetch, WebSearch } from "./web";

/** Tool → the renderer of its block; a tool not in the table is drawn by `Generic`. The `Agent` calls of a turn are drawn
 *  together by the Task block (`task.tsx`), not here. */
const RENDERERS: Record<string, ComponentType<{ b: Block }>> = {
  Bash,
  Read,
  Edit,
  MultiEdit: Edit,
  NotebookEdit: Edit,
  Write: Edit,
  Grep: Search,
  Glob: Search,
  TodoWrite: Todo,
  WebSearch,
  WebFetch,
  BashOutput: Proc,
  TaskOutput: Proc,
  KillShell: Kill,
  TaskStop: Kill,
  recall: Memory,
  remember: Memory,
  forget: Memory,
  FileChange: Files,
};

/** One tool block, at `data-row` (the id of its first line) so a search hit can scroll to it. It draws again only when
 *  what it shows changed (`sameBlock`). */
function BlockView({ b }: { b: Block }) {
  const Renderer = Object.hasOwn(RENDERERS, b.tool) ? RENDERERS[b.tool] : Generic;
  return (
    <div className="blk-wrap" data-row={b.row.id}>
      <Renderer b={b} />
    </div>
  );
}
export default memo(BlockView, (a, b) => sameBlock(a.b, b.b));
