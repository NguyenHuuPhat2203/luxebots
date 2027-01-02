import { Fragment, type ReactNode, type RefObject, useRef } from "react";
import type { PaneContext } from "../pane_dom.ts";
import { paneIds, type Split, type Tree } from "../pane_layout.ts";
import PaneGroup from "./PaneGroup.tsx";
import Splitter from "./Splitter.tsx";

type PaneTreeProps = { tree: Tree; path: number[]; context: PaneContext };
type PaneSplitProps = { split: Split; path: number[]; context: PaneContext };

export default function PaneTree({ tree, path, context }: PaneTreeProps): ReactNode {
  return tree.kind === "tabs" ? (
    <PaneGroup group={tree} context={context} />
  ) : (
    <PaneSplit split={tree} path={path} context={context} />
  );
}

function PaneSplit({ split, path, context }: PaneSplitProps): ReactNode {
  const host = useRef<HTMLDivElement>(null);
  const cells: RefObject<(HTMLDivElement | null)[]> = useRef([]);
  return (
    <div className="pane-split" data-dir={split.dir} ref={host}>
      {split.kids.map((child, i) => (
        <Fragment key={paneIds(child)[0]}>
          {i > 0 && (
            <Splitter
              split={split}
              path={path}
              position={i - 1}
              host={host}
              cells={cells}
              context={context}
            />
          )}
          <div
            className="pane-cell"
            style={{ flexGrow: split.sizes[i] }}
            ref={(cell: HTMLDivElement | null): void => {
              cells.current[i] = cell;
            }}
          >
            <PaneTree tree={child} path={[...path, i]} context={context} />
          </div>
        </Fragment>
      ))}
    </div>
  );
}
