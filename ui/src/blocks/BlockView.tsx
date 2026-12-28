import { type ComponentType, memo } from "react";
import { type Block, sameBlock } from "../blocks.ts";
import { toolInfo, type View } from "../tools.ts";
import Bash from "./bash";
import Edit from "./edit";
import Figure from "./figure";
import Files from "./files";
import Generic from "./generic";
import Memory from "./memory";
import { Kill, Proc } from "./proc";
import Read from "./read";
import Search from "./search";
import Todo from "./todo";
import { WebFetch, WebSearch } from "./web";

/** The renderer of each way a tool's block is drawn (`TOOLS` says which tool is drawn which way); a tool with none is drawn
 *  by `Generic`. The `Agent` calls of a turn are drawn together by the Task block (`task.tsx`), not here. */
const VIEWS: Record<View, ComponentType<{ b: Block }>> = {
  bash: Bash,
  edit: Edit,
  figure: Figure,
  files: Files,
  kill: Kill,
  memory: Memory,
  proc: Proc,
  read: Read,
  search: Search,
  todo: Todo,
  "web-fetch": WebFetch,
  "web-search": WebSearch,
};

/** One tool block, at `data-row` (the id of its first line) so a search hit can scroll to it. It draws again only when
 *  what it shows changed (`sameBlock`). */
function BlockView({ b }: { b: Block }) {
  const view = toolInfo(b.tool)?.view;
  const Renderer = view ? VIEWS[view] : Generic;
  return (
    <div className="blk-wrap" data-row={b.row.id}>
      <Renderer b={b} />
    </div>
  );
}
export default memo(BlockView, (a, b) => sameBlock(a.b, b.b));
