// What the page knows of each tool, in one table: pure, no React and no DOM, so node checks it (tests/web/blocks.test.ts).

/** The renderers of a tool's block (`blocks/BlockView.tsx` maps each to its component). */
export type View =
  | "bash"
  | "edit"
  | "figure"
  | "files"
  | "kill"
  | "memory"
  | "proc"
  | "read"
  | "search"
  | "todo"
  | "web-fetch"
  | "web-search";

/** `view`: how its block is drawn (none: the generic one). `target`: the arguments the bar names, the first one set. `edit`:
 *  it writes files, so its call ends with a `diff` and the office types it as a write. `fetch`: it only reads or fetches,
 *  and the office shows a fetch. The VS Code tools have no view: the editor draws them. */
type Tool = {
  view?: View;
  target?: readonly string[];
  edit?: true;
  fetch?: true;
};

const file = ["file_path"] as const;

export const TOOLS: Readonly<Record<string, Tool>> = {
  Bash: { view: "bash", target: ["description"] },
  Read: { view: "read", target: file, fetch: true },
  Edit: { view: "edit", target: file, edit: true },
  MultiEdit: { view: "edit", target: file, edit: true },
  NotebookEdit: { view: "edit", target: ["notebook_path", "file_path"], edit: true },
  Write: { view: "edit", target: file, edit: true },
  Grep: { view: "search", target: ["pattern"], fetch: true },
  Glob: { view: "search", target: ["pattern"], fetch: true },
  TodoWrite: { view: "todo" },
  WebSearch: { view: "web-search", target: ["query"], fetch: true },
  WebFetch: { view: "web-fetch", target: ["url"], fetch: true },
  BashOutput: { view: "proc" },
  TaskOutput: { view: "proc" },
  KillShell: { view: "kill" },
  TaskStop: { view: "kill" },
  recall: { view: "memory" },
  remember: { view: "memory" },
  forget: { view: "memory" },
  FileChange: { view: "files" },
  show_figure: { view: "figure" },
  read_file: { fetch: true },
  file_search: { fetch: true },
  grep_search: { fetch: true },
  semantic_search: { fetch: true },
  list_dir: { fetch: true },
  search_workspace_symbols: { fetch: true },
  view_image: { fetch: true },
  get_errors: { fetch: true },
  get_changed_files: { fetch: true },
  fetch_webpage: { fetch: true },
  replace_string_in_file: { edit: true },
  multi_replace_string_in_file: { edit: true },
  insert_edit_into_file: { edit: true },
  apply_patch: { edit: true },
  create_file: { edit: true },
  create_directory: { edit: true },
  edit_notebook_file: { edit: true },
  vscode_edit: { edit: true },
  vscode_write: { edit: true },
};

/** What a tool not in the table is about: whichever of these arguments it has. */
export const TARGETS = ["file_path", "path", "url", "query", "pattern"] as const;

/** The table's entry for `name`, or nothing for a tool it does not know. */
export const toolInfo = (name: string): Tool | undefined =>
  Object.hasOwn(TOOLS, name) ? TOOLS[name] : undefined;
