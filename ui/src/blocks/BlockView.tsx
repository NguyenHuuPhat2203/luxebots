import { type ComponentType, memo, type ReactNode } from "react";
import { blockLooksSame } from "../blocks.ts";
import { toolInfo, type View } from "../tool_table.ts";
import Bash from "./BashBlock.tsx";
import Edit from "./EditBlock.tsx";
import Figure from "./FigureBlock.tsx";
import Files from "./FilesBlock.tsx";
import Generic from "./GenericBlock.tsx";
import Memory from "./MemoryBlock.tsx";
import { Kill, Proc } from "./ProcessBlock.tsx";
import Read from "./ReadBlock.tsx";
import Search from "./SearchBlock.tsx";
import Todo from "./TodoBlock.tsx";
import { WebFetch, WebSearch } from "./WebBlock.tsx";
import type { BlockProps } from "./Frame.tsx";

const VIEWS: Record<View, ComponentType<BlockProps>> = {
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

function BlockView({ block }: BlockProps): ReactNode {
  const view = toolInfo(block.tool)?.view;
  const Renderer = view ? VIEWS[view] : Generic;
  return (
    <div className="block-wrap" data-row={block.row.id}>
      <Renderer block={block} />
    </div>
  );
}
export default memo(BlockView, (previous: BlockProps, next: BlockProps): boolean =>
  blockLooksSame(previous.block, next.block),
);
