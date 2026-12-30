import { type ComponentType, memo } from "react";
import { type ToolBlock, blockLooksSame } from "../blocks.ts";
import { toolInfo, type View } from "../tool_table.ts";
import Bash from "./BashBlock";
import Edit from "./EditBlock";
import Figure from "./FigureBlock";
import Files from "./FilesBlock";
import Generic from "./GenericBlock";
import Memory from "./MemoryBlock";
import { Kill, Proc } from "./ProcessBlock";
import Read from "./ReadBlock";
import Search from "./SearchBlock";
import Todo from "./TodoBlock";
import { WebFetch, WebSearch } from "./WebBlock";

/** The renderer of each way a tool's block is drawn (`TOOLS` says which tool is drawn which way); a tool with none is drawn
 *  by `Generic`. The `Agent` calls of a turn are drawn together by the Task block (`task.tsx`), not here. */
const VIEWS: Record<View, ComponentType<{ b: ToolBlock }>> = {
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
function BlockView({ b }: { b: ToolBlock }) {
  const view = toolInfo(b.tool)?.view;
  const Renderer = view ? VIEWS[view] : Generic;
  return (
    <div className="blk-wrap" data-row={b.row.id}>
      <Renderer b={b} />
    </div>
  );
}
export default memo(BlockView, (a, b) => blockLooksSame(a.b, b.b));
