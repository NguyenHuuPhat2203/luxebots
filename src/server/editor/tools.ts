/**
 * VS Code: the editor runs the tools, Claude Code only thinks.
 *
 * A request's origin rules its tools: every agent a VS Code request sets off (the developer,
 * and the business-analyst/tech-lead/coders/QA of a feature it starts or whose gate it
 * answers) works with that editor's tools; a web UI request's agents use Claude Code's
 * built-ins. A Copilot request carries `tools` (OpenAI function schemas); they become
 * in-process MCP tools; a call is sent back to Copilot as `tool_calls` through the chat's
 * `Bridge`, VS Code runs it (diff with Keep/Undo, its own confirmations) and the next
 * request brings a `role: tool` message, which `Bridge.resolve` hands back to the waiting
 * call. Calls from agents running in the background wait for that chat's next open response.
 * A call that writes a file names it (`HarnessTool.writes`): the file is kept as it was
 * before the editor gets the call, so the developer's change and a Reject see it too.
 * Bash is the editor's terminal (`run_in_terminal`): VS Code shows each command and runs it
 * once the human allows it (or its own auto-approve rules do). It is a shell command
 * (`HarnessTool.shell`): the files it changes are kept like a write's, snapshots taken around
 * the call, a background one (`isBackground`) until the turn ends. Reads (`READS`) carry MCP
 * `readOnlyHint`, so Claude Code runs a message's reads at once and they reach VS Code in one
 * response; edits and the terminal go one call at a time, in order.
 *
 * Modes (`LUXEBOTS_EDITOR_TOOLS`, read once by the CLI and given to `EditorEndpoint`):
 * - `mcp` (default): every built-in file tool off, the editor's tools under their own names
 *   (the OpenCode / Amp shape).
 * - `wrap` (fallback): Read/Glob/Grep stay built-in; `vscode_edit` / `vscode_write` take the
 *   arguments Claude knows from Edit/Write and run them as the editor's edit tools; the
 *   terminal keeps its own schema (it has no Claude-shaped twin).
 * - `native`: the editor's tools are ignored; Claude Code edits the disk as in the web UI.
 */

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { type HarnessTool, newHarnessTool, Toolkit } from "../../core/domain.ts";
import { withTimeout } from "../../std/aio.ts";
import type { Json } from "../../std/compat.ts";

export const WAIT = 600; // ponytail: 10 min for the human to Keep/Undo; then the call fails and Claude goes on

/** Built-in -> the editor tools standing in for it (subagents' tool lists, `mcp` mode). */
const STANDS_IN: Readonly<Record<string, readonly string[]>> = {
  Read: ["read_file", "view_image", "get_errors"],
  Glob: ["file_search", "list_dir"],
  Grep: ["grep_search", "semantic_search", "search_workspace_symbols"],
  // Writes go one edit per call, in order (the human's call, 2026-11-11): Copilot's batch
  // edit tools (multi_replace_string_in_file, apply_patch) are never lent, even if offered.
  Edit: ["replace_string_in_file", "insert_edit_into_file"],
  Write: ["create_file", "create_directory"],
  Bash: ["run_in_terminal"],
};
/** Tools that change nothing (`HarnessTool.read_only`): a message's calls to them run at once. */
const READS: ReadonlySet<string> = new Set([
  ...["Read", "Glob", "Grep"].flatMap((k) => STANDS_IN[k]),
  "get_changed_files",
  "test_search",
]);
// Only the editor's file tools and its terminal reach Claude. Not tasks, tests, notebook
// cells or VS Code commands, not Copilot's agent plumbing, and not the user's MCP servers
// (a git MCP returned 257 KB; every schema also rides along on each model call).
// ponytail: Copilot 0.73 names (toolNames.ts); add one here to lend it.
const ALLOWED: ReadonlySet<string> = new Set([...Object.values(STANDS_IN).flat(), ...READS]);
/**
 * The editor's tools that write a file, which they name in `filePath` (Copilot's argument):
 * every Edit and Write stand-in but the one that makes a folder, so one lent later is kept too.
 */
const WRITERS: ReadonlySet<string> = new Set(
  [...STANDS_IN.Edit, ...STANDS_IN.Write].filter((n) => n !== "create_directory"),
);
/** The editor's tools that run a shell command: Copilot's `isBackground` leaves it running after the call. */
const SHELLS: ReadonlySet<string> = new Set(STANDS_IN.Bash);
/** `HarnessTool.writes` of a tool that names its file in `key`. */
const fileIn =
  (key: string) =>
  (args: Record<string, unknown>): string | null => {
    const v = args[key];
    return typeof v === "string" ? v : null;
  };
const NAME = /^[A-Za-z0-9_-]{1,49}$/; // 64-char API limit minus "mcp__luxebots__"

/** A call out to the editor, as it is sent in a response's `tool_calls`. */
export interface OutCall {
  id: string;
  name: string;
  arguments: string;
}

/** Claude's calls out to the editor and the editor's results back, across requests. */
export class Bridge {
  private out: OutCall[] = [];
  private last = 0.0; // when the latest call came in
  private pending = new Map<string, (text: string) => void>();

  async call(name: string, args: Record<string, unknown>): Promise<string> {
    const cid = `call_${randomBytes(8).toString("hex")}`;
    const result = new Promise<string>((resolve) => this.pending.set(cid, resolve));
    this.last = performance.now() / 1000;
    this.out.push({ id: cid, name, arguments: JSON.stringify(args) });
    try {
      return await withTimeout(result, WAIT * 1000);
    } catch (e) {
      if (!(e instanceof Error && e.name === "TimeoutError")) throw e;
      return `error: the editor never ran ${name} (the human left the turn)`;
    } finally {
      this.pending.delete(cid);
    }
  }

  /**
   * Calls to send, once none came for `settle` s. One model message's reads reach the
   * bridge ~0.3 s apart (measured 2026-11-11): a quiet spell sends them in one response,
   * and calls of parallel subagents share it too.
   */
  take(settle = 0.5): OutCall[] {
    if (this.out.length === 0 || performance.now() / 1000 - this.last < settle) return [];
    const out = this.out;
    this.out = [];
    return out;
  }

  resolve(results: Record<string, string>): void {
    for (const [cid, text] of Object.entries(results)) this.pending.get(cid)?.(text);
  }
}

/** VS Code Ask mode lends no tools: read-only (Claude's own Read/Glob/Grep), no edits, no shell. */
export const ASK = new Toolkit(
  [],
  { Edit: [], Write: [], Bash: [] },
  {
    readonly: true,
  },
);

/**
 * Company server, nothing lent (Ask mode, the web UI, a chat this run never saw): no file or
 * shell tool at all, since the built-ins would act on the server's disk.
 */
export const NO_TOOLS = new Toolkit(
  [],
  Object.fromEntries(Object.keys(STANDS_IN).map((k) => [k, []])),
  {
    readonly: true,
    note:
      "# Where the project is\n" +
      "The project is on the user's machine, not on this one, and this turn has no tool to" +
      " reach it. Answer from the conversation and what the user attached. To have files read" +
      " or changed, the user must ask from VS Code in Agent mode: say so when it is needed.",
  },
);

/**
 * `Toolkit.note` on a company server: the agent's own process sits in an empty folder
 * on another machine (one model took the user's workspace for "another project" and
 * refused), and the repo's CLAUDE.md is not loaded for it. `environment` = what the
 * editor says about the user's machine (OS, shell), or "".
 */
export function remoteNote(workspace: string, environment: string): string {
  const where = workspace !== "" ? ` at \`${workspace}\`` : "";
  const drive = /^[A-Za-z]:[\\/]/.test(workspace);
  const env = environment || `That machine runs ${drive ? "Windows" : "Linux or macOS"}.`;
  return (
    "# Where the project is\n" +
    `The project is the user's VS Code workspace${where}, on the user's machine, not on` +
    ` this one. ${env}\n` +
    "Reach it only through the editor tools you were given, with absolute paths under" +
    " that folder, in that machine's path style and shell. Your own working directory is" +
    " an empty scratch folder on a server: nothing of the project is there, never use it." +
    " Before your first change, read `CLAUDE.md` at the workspace root (if it exists) and" +
    " follow it."
  );
}

/** One of the editor's tools as it sends it: an OpenAI function schema (the parts read here). */
interface EditorFunction {
  name: string;
  description?: string;
  parameters?: Json;
}

/** A tool of a request's `tools`: an OpenAI function schema, as far as it is read. */
export interface ToolDef {
  function?: Partial<EditorFunction>;
}

/** The ways an editor's tools are lent (the modes above); `LUXEBOTS_EDITOR_TOOLS` names one. */
export const EDITOR_TOOLS = ["mcp", "wrap", "native"] as const;
export type EditorTools = (typeof EDITOR_TOOLS)[number];

/**
 * The tools an editor request lends to every agent it sets off; null = built-ins
 * (`native` mode). No tools offered (Ask mode) = read-only.
 */
export function toolkit(
  bridge: Bridge,
  tools: readonly ToolDef[],
  mode: EditorTools,
): Toolkit | null {
  if (mode === "native") return null;
  const offered = new Map<string, EditorFunction>();
  for (const t of tools) {
    // one cast, at the editor border
    const f = t.function ?? {};
    if (typeof f.name === "string" && ALLOWED.has(f.name) && NAME.test(f.name)) {
      offered.set(f.name, f as EditorFunction);
    }
  }
  if (offered.size === 0) return ASK;
  if (mode === "mcp") {
    const fns = [...offered.values()].map((f) => passthrough(bridge, f));
    const swap = Object.fromEntries(
      Object.entries(STANDS_IN).map(([k, v]) => [k, v.filter((n) => offered.has(n))]),
    );
    return new Toolkit(fns, swap);
  }
  if (offered.has("replace_string_in_file") && offered.has("create_file")) {
    return wrapped(bridge, offered);
  }
  return ASK; // wrap mode without the editor's edit tools
}

function passthrough(bridge: Bridge, f: EditorFunction): HarnessTool {
  const name = f.name;
  const schema = { type: "object", properties: {}, ...(f.parameters || {}) };
  return newHarnessTool({
    name,
    description: f.description ?? "",
    schema,
    handler: (args) => bridge.call(name, args),
    readOnly: READS.has(name),
    writes: WRITERS.has(name) ? fileIn("filePath") : null,
    shell: SHELLS.has(name) ? (args) => args.isBackground === true : null,
  });
}

const EDIT = {
  type: "object",
  properties: {
    file_path: { type: "string", description: "absolute path" },
    old_string: { type: "string", description: "exact text to replace, unique" },
    new_string: { type: "string" },
    replace_all: { type: "boolean", default: false },
  },
  required: ["file_path", "old_string", "new_string"],
};
const WRITE = {
  type: "object",
  properties: { file_path: { type: "string" }, content: { type: "string" } },
  required: ["file_path", "content"],
};

/**
 * Fallback: Edit/Write arguments, run as the editor's edit tools; Bash = the editor's
 * terminal under its own schema, or no shell when it is not offered.
 */
function wrapped(bridge: Bridge, offered: Map<string, EditorFunction>): Toolkit {
  // One replace of the whole file: create_file refuses an existing file and
  // replace_string_in_file changes only one occurrence.
  // `filePath` is `str(Path(file))`: separators as the OS spells them.
  const swap = (file: string, text: string): Promise<string> =>
    bridge.call("replace_string_in_file", {
      filePath: path.normalize(file),
      oldString: readFileSync(file, "utf-8"),
      newString: text,
    });

  const edit = async (a: Record<string, unknown>): Promise<string> => {
    const [file, old, now] = [a.file_path, a.old_string, a.new_string] as string[];
    if (a.replace_all) {
      return swap(
        file,
        readFileSync(file, "utf-8").replaceAll(old, () => now),
      );
    }
    return bridge.call("replace_string_in_file", {
      filePath: file,
      oldString: old,
      newString: now,
    });
  };

  const write = async (a: Record<string, unknown>): Promise<string> => {
    const [file, content] = [a.file_path, a.content] as string[];
    if (existsSync(file)) return swap(file, content);
    return bridge.call("create_file", { filePath: file, content });
  };

  const term = STANDS_IN.Bash.flatMap((n) => {
    const f = offered.get(n);
    return f ? [passthrough(bridge, f)] : [];
  });
  const fns = [
    newHarnessTool({
      name: "vscode_edit",
      description: "Replace a string in a file; VS Code shows the diff.",
      schema: EDIT,
      handler: edit,
      writes: fileIn("file_path"),
    }),
    newHarnessTool({
      name: "vscode_write",
      description: "Create a file, or overwrite one in VS Code.",
      schema: WRITE,
      handler: write,
      writes: fileIn("file_path"),
    }),
    ...term,
  ];
  const bash = term.map((f) => f.name);
  return new Toolkit(fns, { Edit: ["vscode_edit"], Write: ["vscode_write"], Bash: bash });
}
