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

type ToolInfo = {
  view?: View;
  target?: readonly string[];
  edit?: true;
  fetch?: true;
};

const file = ["file_path"] as const;

export const TOOLS: Readonly<Record<string, ToolInfo>> = {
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

export const TARGETS: readonly ["file_path", "path", "url", "query", "pattern"] = [
  "file_path",
  "path",
  "url",
  "query",
  "pattern",
];

export const toolInfo = (name: string): ToolInfo | undefined =>
  Object.hasOwn(TOOLS, name) ? TOOLS[name] : undefined;
