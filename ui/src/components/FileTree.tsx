import {
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CodeBody, FileAct } from "../../../src/core/wire.ts";
import { post } from "../api.ts";
import { parentFolders, searchFiles, type FileTreeNode, treeOf } from "../file_tree.ts";
import { FileRow, type Naming, NodeRows, type TreeRows } from "./FileRows.tsx";
import Icon from "./Icon.tsx";
import { NameForm } from "./NameForm.tsx";
import { Path } from "./Path.tsx";

const openFolders = new Set<string>();

export type FileOpenOptions = { keepTab: boolean };

export type FilesProps = {
  chat: string;
  openFile: string;
  onOpen: (file: string, options: FileOpenOptions) => void;
  hasUnsaved: (file: string) => boolean;
  onRenamed: (file: string, newPath: string) => void;
  onDeleted: (file: string) => void;
  shouldFocusFind: boolean;
  onFound: () => void;
};

type FileTreeProps = FilesProps & { code: CodeBody; reload: () => void };

type FileActions = {
  failed: string;
  createFile: (file: string) => Promise<string>;
  rename: (file: string, newPath: string) => Promise<string>;
  remove: (file: string) => Promise<void>;
};

function useFileActions({
  chat,
  reload,
  onOpen,
  hasUnsaved,
  onRenamed,
  onDeleted,
}: FileTreeProps): FileActions {
  const [failed, setFailed] = useState("");
  const fileAction = async (action: FileAct): ReturnType<typeof post<{ file: string }>> => {
    setFailed("");
    const reply = await post<{ file: string }>(
      `/api/code/file?chat=${encodeURIComponent(chat)}`,
      action,
    );
    reload();
    return reply;
  };
  const createFile = async (file: string): Promise<string> => {
    const reply = await fileAction({ do: "create", file });
    if (!reply.ok) return reply.error;
    onOpen(reply.body.file, { keepTab: true });
    return "";
  };
  const rename = async (file: string, newPath: string): Promise<string> => {
    if (newPath.trim() === file) return "";
    const reply = await fileAction({ do: "rename", file, to: newPath });
    if (!reply.ok) return reply.error;
    onRenamed(file, reply.body.file);
    return "";
  };
  const remove = async (file: string): Promise<void> => {
    const lost = hasUnsaved(file) ? " What you typed in it and did not save is lost." : "";
    if (!confirm(`Delete ${file}? It goes to the Recycle Bin.${lost}`)) return;
    const reply = await fileAction({ do: "delete", file });
    if (reply.ok) onDeleted(file);
    else setFailed(reply.error);
  };
  return { failed, createFile, rename, remove };
}

function useUnfolding(open: string): (dir: string) => void {
  const [, setRevision] = useState(0);
  const shown = useRef("");
  if (shown.current !== open) {
    shown.current = open;
    for (const dir of parentFolders(open)) openFolders.add(dir);
  }
  return (dir: string): void => {
    if (!openFolders.delete(dir)) openFolders.add(dir);
    setRevision((revision: number): number => revision + 1);
  };
}

function useFindFocus(find: boolean, onFound: () => void): RefObject<HTMLInputElement | null> {
  const field = useRef<HTMLInputElement>(null);
  useEffect((): void => {
    if (!find) return;
    field.current?.select();
    field.current?.focus();
    onFound();
  }, [find, onFound]);
  return field;
}

type FinderProps = {
  field: RefObject<HTMLInputElement | null>;
  query: string;
  setQuery: (query: string) => void;
  firstHit: string | undefined;
  onOpen: FilesProps["onOpen"];
};

function Finder({ field, query, setQuery, firstHit, onOpen }: FinderProps): ReactNode {
  return (
    <input
      ref={field}
      type="text"
      aria-label="Find a file"
      placeholder="Find a file"
      spellCheck={false}
      value={query}
      onChange={(event: ChangeEvent<HTMLInputElement>): void => setQuery(event.target.value)}
      onKeyDown={(event: KeyboardEvent): void => {
        if (event.key === "Enter" && firstHit) onOpen(firstHit, { keepTab: false });
        if (event.key === "Escape") setQuery("");
      }}
    />
  );
}

type TreeListProps = {
  tree: TreeRows;
  files: CodeBody["files"];
  nodes: readonly FileTreeNode[];
  hits: string[] | null;
};

function TreeList({ tree, files, nodes, hits }: TreeListProps): ReactNode {
  return (
    <ul>
      {hits ? (
        hits.map((file: string) => (
          <FileRow key={file} tree={tree} path={file} name={<Path path={file} />} depth={0} />
        ))
      ) : (
        <NodeRows tree={tree} nodes={nodes} depth={0} />
      )}
      {(hits ?? files).length === 0 && (
        <li className="work-none">{hits ? "No file has that name." : "No files yet."}</li>
      )}
    </ul>
  );
}

export function FileTree(props: FileTreeProps): ReactNode {
  const { files, copy } = props.code;
  const [query, setQuery] = useState("");
  const [naming, setNaming] = useState<Naming>(null);
  const nodes = useMemo((): FileTreeNode[] => treeOf(files), [files]);
  const toggleFolder = useUnfolding(props.openFile);
  const field = useFindFocus(props.shouldFocusFind, props.onFound);
  const { failed, createFile, rename, remove } = useFileActions(props);
  const hits = query.trim() === "" ? null : searchFiles(files, query);
  const tree: TreeRows = {
    open: props.openFile,
    naming,
    openFolders,
    setNaming,
    toggleFolder,
    onOpen: props.onOpen,
    rename,
    remove,
  };
  return (
    <nav className="file-tree" aria-label="Files">
      <Finder
        field={field}
        query={query}
        setQuery={setQuery}
        firstHit={hits?.[0]}
        onOpen={props.onOpen}
      />
      <div className="file-tree-head">
        <p>{copy ? "This task's own copy of the code" : "Your project's folder"}</p>
        <button type="button" onClick={(): void => setNaming({ dir: "" })}>
          <Icon name="file-plus" />
          New file
        </button>
      </div>
      {naming && "dir" in naming && (
        <NameForm
          key={naming.dir}
          label="Name of the new file, with its folder"
          start={naming.dir}
          submitLabel="Create"
          submit={createFile}
          onClose={(): void => setNaming(null)}
        />
      )}
      {failed && (
        <p className="file-failed" role="alert">
          {failed}
        </p>
      )}
      <TreeList tree={tree} files={files} nodes={nodes} hits={hits} />
    </nav>
  );
}
