import { type ComponentType, memo } from "react";
import { type Block, sameBlock } from "../blocks.ts";
import Bash from "./bash";
import Edit from "./edit";
import Generic from "./generic";
import Read from "./read";
import Search from "./search";

/** Tool → the renderer of its block; a tool not in the table is drawn by `Generic`. A block with its own look (Task,
 *  Todo, Web…) is one more row here. */
const RENDERERS: Record<string, ComponentType<{ b: Block }>> = {
  Bash,
  Read,
  Edit,
  MultiEdit: Edit,
  NotebookEdit: Edit,
  Write: Edit,
  Grep: Search,
  Glob: Search,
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
