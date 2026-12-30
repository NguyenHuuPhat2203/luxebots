import type { ReactNode } from "react";
import { moreHead, type ToolBlock } from "../blocks.ts";
import { BlockBody, ErrorLines, ExpandButton, Frame, TreeLine } from "./Frame.tsx";
import { useFold } from "./useFold.ts";

const PATH_FOLD_COUNT = 8;

export default function Files({ b: block }: { b: ToolBlock }): ReactNode {
  const paths = (block.use?.text ?? block.row.text).split(", ").filter(Boolean);
  const { shown, hidden, expand } = useFold(block.key, paths, PATH_FOLD_COUNT);
  return (
    <Frame state={block.state} head={`Files: ${paths.length} changed`}>
      {block.state === "failed" ? (
        <BlockBody>
          <ErrorLines id={block.key} text={block.result?.text ?? ""} />
        </BlockBody>
      ) : (
        paths.length > 0 && (
          <BlockBody>
            {shown.map((path: string, index: number) => (
              <TreeLine key={path} lead={index === paths.length - 1 ? "'- " : "|- "}>
                {path}
              </TreeLine>
            ))}
            {hidden > 0 && <ExpandButton text={moreHead(hidden, "paths")} onOpen={expand} />}
          </BlockBody>
        )
      )}
    </Frame>
  );
}
