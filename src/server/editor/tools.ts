import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { MCP_PREFIX } from "../../brains/claude_values.ts";
import { type HarnessTool, newHarnessTool, Toolkit } from "../../core/domain.ts";
import { withTimeout } from "../../std/aio.ts";
import type { Json } from "../../std/compat.ts";

export const EDITOR_CALL_WAIT_MS = 600_000;
const CALL_SETTLE_MS = 500;
const API_TOOL_NAME_MAX_CHARS = 64;

const STANDS_IN: Readonly<Record<string, readonly string[]>> = {
  Read: ["read_file", "view_image", "get_errors"],
  Glob: ["file_search", "list_dir"],
  Grep: ["grep_search", "semantic_search", "search_workspace_symbols"],
  Edit: ["replace_string_in_file", "insert_edit_into_file"],
  Write: ["create_file", "create_directory"],
  Bash: ["run_in_terminal"],
};
const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  ...["Read", "Glob", "Grep"].flatMap((builtin: string): readonly string[] => STANDS_IN[builtin]),
  "get_changed_files",
  "test_search",
]);
const ALLOWED_TOOLS: ReadonlySet<string> = new Set([
  ...Object.values(STANDS_IN).flat(),
  ...READ_ONLY_TOOLS,
]);
const FILE_WRITING_TOOLS: ReadonlySet<string> = new Set(
  [...STANDS_IN.Edit, ...STANDS_IN.Write].filter(
    (name: string): boolean => name !== "create_directory",
  ),
);
const SHELL_TOOLS: ReadonlySet<string> = new Set(STANDS_IN.Bash);
const TOOL_NAME = new RegExp(`^[A-Za-z0-9_-]{1,${API_TOOL_NAME_MAX_CHARS - MCP_PREFIX.length}}$`);

type ToolArguments = Record<string, unknown>;

function pathArgument(key: string): (args: ToolArguments) => string | null {
  return (args: ToolArguments): string | null => {
    const value: unknown = args[key];
    return typeof value === "string" ? value : null;
  };
}

export interface OutCall {
  id: string;
  name: string;
  arguments: string;
}

export class EditorCallRelay {
  private out: OutCall[] = [];
  private lastCallAtMs: number = 0;
  private readonly pending: Map<string, (text: string) => void> = new Map();

  async call(name: string, args: ToolArguments): Promise<string> {
    const callId: string = `call_${randomBytes(8).toString("hex")}`;
    const result = new Promise<string>((resolve: (text: string) => void): void => {
      this.pending.set(callId, resolve);
    });
    this.lastCallAtMs = performance.now();
    this.out.push({ id: callId, name, arguments: JSON.stringify(args) });
    try {
      return await withTimeout(result, EDITOR_CALL_WAIT_MS);
    } catch (error) {
      if (!(error instanceof Error && error.name === "TimeoutError")) throw error;
      return `error: the editor never ran ${name} (the human left the turn)`;
    } finally {
      this.pending.delete(callId);
    }
  }

  takeSettled(quietMs: number = CALL_SETTLE_MS): OutCall[] {
    if (this.out.length === 0 || performance.now() - this.lastCallAtMs < quietMs) return [];
    const taken: OutCall[] = this.out;
    this.out = [];
    return taken;
  }

  resolve(results: Record<string, string>): void {
    for (const [callId, text] of Object.entries(results)) this.pending.get(callId)?.(text);
  }
}

export const ASK_MODE_TOOLKIT: Toolkit = new Toolkit(
  [],
  { Edit: [], Write: [], Bash: [] },
  { readonly: true },
);

export const NO_TOOLS: Toolkit = new Toolkit(
  [],
  Object.fromEntries(
    Object.keys(STANDS_IN).map((builtin: string): [string, string[]] => [builtin, []]),
  ),
  {
    readonly: true,
    note:
      "# Where the project is\n" +
      "The project is on the user's machine, not on this one, and this turn has no tool to" +
      " reach it. Answer from the conversation and what the user attached. To have files read" +
      " or changed, the user must ask from VS Code in Agent mode: say so when it is needed.",
  },
);

interface UserMachine {
  workspace: string;
  environment: string;
}

export function remoteNote({ workspace, environment }: UserMachine): string {
  const where: string = workspace !== "" ? ` at \`${workspace}\`` : "";
  const isWindows: boolean = /^[A-Za-z]:[\\/]/.test(workspace);
  const machine: string =
    environment || `That machine runs ${isWindows ? "Windows" : "Linux or macOS"}.`;
  return (
    "# Where the project is\n" +
    `The project is the user's VS Code workspace${where}, on the user's machine, not on` +
    ` this one. ${machine}\n` +
    "Reach it only through the editor tools you were given, with absolute paths under" +
    " that folder, in that machine's path style and shell. Your own working directory is" +
    " an empty scratch folder on a server: nothing of the project is there, never use it." +
    " Before your first change, read `CLAUDE.md` at the workspace root (if it exists) and" +
    " follow it."
  );
}

interface EditorFunction {
  name: string;
  description?: string;
  parameters?: Json;
}

export interface ToolDef {
  function?: Partial<EditorFunction>;
}

export const EDITOR_TOOLS = ["mcp", "wrap", "native"] as const;
export type EditorTools = (typeof EDITOR_TOOLS)[number];

function isLendable(offered: Partial<EditorFunction>): offered is EditorFunction {
  const name: unknown = offered.name;
  return typeof name === "string" && ALLOWED_TOOLS.has(name) && TOOL_NAME.test(name);
}

function lendableFunctions(tools: readonly ToolDef[]): Map<string, EditorFunction> {
  const lendable: Map<string, EditorFunction> = new Map();
  for (const tool of tools) {
    const offered: Partial<EditorFunction> = tool.function ?? {};
    if (isLendable(offered)) lendable.set(offered.name, offered);
  }
  return lendable;
}

export interface ToolkitOptions {
  readonly relay: EditorCallRelay;
  readonly tools: readonly ToolDef[];
  readonly mode: EditorTools;
}

export function toolkitFor({ relay, tools, mode }: ToolkitOptions): Toolkit | null {
  if (mode === "native") return null;
  const offered: Map<string, EditorFunction> = lendableFunctions(tools);
  if (offered.size === 0) return ASK_MODE_TOOLKIT;
  if (mode === "mcp") return passthroughKit(relay, offered);
  if (offered.has("replace_string_in_file") && offered.has("create_file")) {
    return wrappedKit(relay, offered);
  }
  return ASK_MODE_TOOLKIT;
}

function passthroughKit(bridge: EditorCallRelay, offered: Map<string, EditorFunction>): Toolkit {
  const functions: HarnessTool[] = [...offered.values()].map(
    (lent: EditorFunction): HarnessTool => passthrough(bridge, lent),
  );
  const swap: Record<string, string[]> = Object.fromEntries(
    Object.entries(STANDS_IN).map(([builtin, standIns]): [string, string[]] => [
      builtin,
      standIns.filter((name: string): boolean => offered.has(name)),
    ]),
  );
  return new Toolkit(functions, swap);
}

function passthrough(bridge: EditorCallRelay, lent: EditorFunction): HarnessTool {
  const name: string = lent.name;
  return newHarnessTool({
    name,
    description: lent.description ?? "",
    schema: { type: "object", properties: {}, ...(lent.parameters || {}) },
    handler: (args: ToolArguments): Promise<string> => bridge.call(name, args),
    readOnly: READ_ONLY_TOOLS.has(name),
    writes: FILE_WRITING_TOOLS.has(name) ? pathArgument("filePath") : null,
    shell: SHELL_TOOLS.has(name)
      ? (args: ToolArguments): boolean => args.isBackground === true
      : null,
  });
}

const EDIT_SCHEMA = {
  type: "object",
  properties: {
    file_path: { type: "string", description: "absolute path" },
    old_string: { type: "string", description: "exact text to replace, unique" },
    new_string: { type: "string" },
    replace_all: { type: "boolean", default: false },
  },
  required: ["file_path", "old_string", "new_string"],
};
const WRITE_SCHEMA = {
  type: "object",
  properties: { file_path: { type: "string" }, content: { type: "string" } },
  required: ["file_path", "content"],
};

interface Replacement {
  file: string;
  oldString: string;
  newString: string;
}

function replaceInFile(bridge: EditorCallRelay, replacement: Replacement): Promise<string> {
  const { file, oldString, newString } = replacement;
  return bridge.call("replace_string_in_file", {
    filePath: path.normalize(file),
    oldString,
    newString,
  });
}

function editTool(bridge: EditorCallRelay): HarnessTool {
  const handler = (args: ToolArguments): Promise<string> => {
    const file: string = String(args.file_path ?? "");
    const oldString: string = String(args.old_string ?? "");
    const newString: string = String(args.new_string ?? "");
    if (!args.replace_all) return replaceInFile(bridge, { file, oldString, newString });
    const current: string = readFileSync(file, "utf-8");
    const replaced: string = current.replaceAll(oldString, (): string => newString);
    return replaceInFile(bridge, { file, oldString: current, newString: replaced });
  };
  return newHarnessTool({
    name: "vscode_edit",
    description: "Replace a string in a file; VS Code shows the diff.",
    schema: EDIT_SCHEMA,
    handler: async (args: ToolArguments): Promise<string> => handler(args),
    writes: pathArgument("file_path"),
  });
}

function writeTool(bridge: EditorCallRelay): HarnessTool {
  const handler = (args: ToolArguments): Promise<string> => {
    const file: string = String(args.file_path ?? "");
    const content: string = String(args.content ?? "");
    if (!existsSync(file)) return bridge.call("create_file", { filePath: file, content });
    const current: string = readFileSync(file, "utf-8");
    return replaceInFile(bridge, { file, oldString: current, newString: content });
  };
  return newHarnessTool({
    name: "vscode_write",
    description: "Create a file, or overwrite one in VS Code.",
    schema: WRITE_SCHEMA,
    handler: async (args: ToolArguments): Promise<string> => handler(args),
    writes: pathArgument("file_path"),
  });
}

function wrappedKit(bridge: EditorCallRelay, offered: Map<string, EditorFunction>): Toolkit {
  const terminalTools: HarnessTool[] = STANDS_IN.Bash.flatMap((name: string): HarnessTool[] => {
    const lent: EditorFunction | undefined = offered.get(name);
    return lent ? [passthrough(bridge, lent)] : [];
  });
  return new Toolkit([editTool(bridge), writeTool(bridge), ...terminalTools], {
    Edit: ["vscode_edit"],
    Write: ["vscode_write"],
    Bash: terminalTools.map((tool: HarnessTool): string => tool.name),
  });
}
