import type { ReactNode } from "react";
import { pathParts } from "../blocks.ts";
import { useRel } from "../blocks/openers.ts";

export function Path({ path }: { path: string }): ReactNode {
  const { dir, name } = pathParts(useRel()(path));
  return (
    <>
      <span className="block-dim">{dir}</span>
      <span className="path-name">{name}</span>
    </>
  );
}
