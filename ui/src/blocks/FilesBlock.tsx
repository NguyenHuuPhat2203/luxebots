import { type ToolBlock, clipRows, moreHead } from "../blocks.ts";
import { Body, Err, Frame, More, TreeLine, useExpand } from "./Frame";

const FOLD = 8; // paths before the fold

/** Codex's FileChange: a frame, `~ Files: 3 changed`, the paths as a tree (the call's text lists them). */
export default function Files({ b }: { b: ToolBlock }) {
  const { open, expand } = useExpand(b.key);
  const paths = (b.use?.text ?? b.row.text).split(", ").filter(Boolean);
  const { shown } = clipRows(paths, open ? paths.length : FOLD);
  return (
    <Frame state={b.state} head={`Files: ${paths.length} changed`}>
      {b.state === "failed" ? (
        <Body>
          <Err id={b.key} text={b.result?.text ?? ""} />
        </Body>
      ) : (
        paths.length > 0 && (
          <Body>
            {shown.map((p, i) => (
              <TreeLine key={p} lead={i === paths.length - 1 ? "'- " : "|- "}>
                {p}
              </TreeLine>
            ))}
            {shown.length < paths.length && (
              <More text={moreHead(paths.length - shown.length, "paths")} onOpen={expand} />
            )}
          </Body>
        )
      )}
    </Frame>
  );
}
