import type { KeyboardEvent, ReactNode } from "react";
import type { FileTreeNode } from "../file_tree.ts";
import Icon from "./Icon.tsx";
import { NameForm } from "./NameForm.tsx";
import type { FileOpenOptions } from "./FileTree.tsx";

const TREE_BASE_PX = 10;
const TREE_INDENT_PX = 16;

const indentOf = (depth: number): number => TREE_BASE_PX + depth * TREE_INDENT_PX;

export type Naming = { dir: string } | { file: string } | null;

export type TreeRows = {
  open: string;
  naming: Naming;
  openFolders: ReadonlySet<string>;
  setNaming: (naming: Naming) => void;
  toggleFolder: (dir: string) => void;
  onOpen: (file: string, options: FileOpenOptions) => void;
  rename: (file: string, newPath: string) => Promise<string>;
  remove: (file: string) => Promise<void>;
};

type FileRowProps = { tree: TreeRows; path: string; name: ReactNode; depth: number };

export function FileRow({ tree, path, name, depth }: FileRowProps): ReactNode {
  const { naming, setNaming, remove } = tree;
  if (naming && "file" in naming && naming.file === path)
    return (
      <li>
        <NameForm
          label="Its name, with its folder"
          start={path}
          submitLabel="Rename"
          submit={(newPath: string): Promise<string> => tree.rename(path, newPath)}
          onClose={(): void => setNaming(null)}
        />
      </li>
    );
  return (
    <li>
      <div className="file-tree-row">
        <button
          type="button"
          title={path}
          aria-current={path === tree.open || undefined}
          aria-keyshortcuts="F2 Delete"
          style={{ paddingLeft: indentOf(depth) }}
          onClick={(): void => tree.onOpen(path, { keepTab: false })}
          onDoubleClick={(): void => tree.onOpen(path, { keepTab: true })}
          onKeyDown={(event: KeyboardEvent): void => {
            if (event.key === "F2") setNaming({ file: path });
            if (event.key === "Delete") void remove(path);
          }}
        >
          <Icon name="file" />
          <span>{name}</span>
        </button>
        <button
          type="button"
          className="file-tree-action"
          tabIndex={-1}
          title="Rename or move (F2)"
          aria-label={`Rename or move ${path}`}
          onClick={(): void => setNaming({ file: path })}
        >
          <Icon name="pencil" />
        </button>
        <button
          type="button"
          className="file-tree-action"
          tabIndex={-1}
          title="Delete (Del)"
          aria-label={`Delete ${path}`}
          onClick={(): void => void remove(path)}
        >
          <Icon name="trash-2" />
        </button>
      </div>
    </li>
  );
}

type NodeRowsProps = { tree: TreeRows; nodes: readonly FileTreeNode[]; depth: number };

function FolderRow({
  tree,
  node,
  depth,
}: {
  tree: TreeRows;
  node: FileTreeNode;
  depth: number;
}): ReactNode {
  const open = tree.openFolders.has(node.path);
  return (
    <li>
      <div className="file-tree-row">
        <button
          type="button"
          aria-expanded={open}
          style={{ paddingLeft: indentOf(depth) }}
          onClick={(): void => tree.toggleFolder(node.path)}
        >
          <Icon name={open ? "chevron-down" : "chevron-right"} />
          <span>{node.name}</span>
        </button>
        <button
          type="button"
          className="file-tree-action"
          tabIndex={-1}
          title="New file in this folder"
          aria-label={`New file in ${node.path}`}
          onClick={(): void => tree.setNaming({ dir: `${node.path}/` })}
        >
          <Icon name="file-plus" />
        </button>
      </div>
      {open && (
        <ul>
          <NodeRows tree={tree} nodes={node.kids ?? []} depth={depth + 1} />
        </ul>
      )}
    </li>
  );
}

export function NodeRows({ tree, nodes, depth }: NodeRowsProps): ReactNode {
  return nodes.map((node: FileTreeNode) =>
    node.kids ? (
      <FolderRow key={node.path} tree={tree} node={node} depth={depth} />
    ) : (
      <FileRow key={node.path} tree={tree} path={node.path} name={node.name} depth={depth} />
    ),
  );
}
