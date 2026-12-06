/** The in-process MCP server that lends Claude the harness's own tools. */
import { randomUUID } from "node:crypto";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv-provider.js";
import type { BrainRequest, HarnessTool, ShellWatch } from "../core/domain.ts";
import { RESERVED } from "../core/mcp.ts";
import { errorText } from "../std/compat.ts";

/**
 * The in-process MCP server for `fns`: `tools/list` returns each `HarnessTool.schema` (JSON
 * Schema) as it is, `tools/call` validates the arguments against it and runs the handler.
 * A call of a tool that `writes` a file (an editor's file tools) hands that file to
 * `beforeWrite` first, as the PreToolUse hook does for Claude Code's own (`keep`): its text
 * refuses the call, which then never reaches the handler. One that runs a `shell` command (the
 * editor's terminal) is wrapped in `watch.before` and `after`, as the Bash hooks do. One that
 * `keeps` something (a fact, a skill) is put to `ask` first, as tier `keep`: its text refuses it.
 * A handler that throws, bad arguments and an unknown tool all come back as error results
 * for the model. The TS SDK's `createSdkMcpServer` wants Zod, so the
 * server is built by hand; the SDK only needs `{type: "sdk", name, instance}` with an
 * `instance.connect(transport)`.
 */
export function sdkServer(
  fns: readonly HarnessTool[],
  beforeWrite: ((path: string) => string | null) | null = null,
  watch: ShellWatch | null = null,
  ask: BrainRequest["can_use_tool"] = null,
): McpSdkServerConfigWithInstance {
  const mcp = new McpServer({ name: RESERVED, version: "1.0.0" }, { capabilities: { tools: {} } });
  const byName = new Map(fns.map((f) => [f.name, f]));
  const validator = new AjvJsonSchemaValidator();
  const failed = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
  mcp.server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: fns.map(
      (f): Tool => ({
        name: f.name,
        description: f.description,
        inputSchema: f.schema as Tool["inputSchema"],
        // lets calls overlap
        ...(f.read_only ? { annotations: { readOnlyHint: true } } : {}),
      }),
    ),
  }));
  mcp.server.setRequestHandler(CallToolRequestSchema, async (request, { signal }) => {
    const f = byName.get(request.params.name);
    if (f === undefined) {
      throw new McpError(ErrorCode.MethodNotFound, `Tool '${request.params.name}' not found`);
    }
    const args = request.params.arguments ?? {};
    try {
      const checked = validator.getValidator(f.schema)(args);
      if (!checked.valid) return failed(`Invalid arguments for ${f.name}: ${checked.errorMessage}`);
      const unkept = f.keeps && ask !== null ? await ask(f.name, args, signal, "keep") : null;
      if (unkept !== null) return failed(unkept);
      const file = f.writes?.(args) ?? null;
      const refused = file !== null && beforeWrite !== null ? beforeWrite(file) : null;
      if (refused !== null) return failed(refused);
      const background = watch !== null ? f.shell?.(args) : undefined; // undefined: no shell command
      const id = randomUUID();
      if (watch !== null && background !== undefined) await watch.before(id, background);
      let ran = false; // a call that throws ran no command: its window closes now, even a background one's
      try {
        const text = await f.handler(args);
        ran = true;
        return { content: [{ type: "text" as const, text }] };
      } finally {
        if (watch !== null && background !== undefined) await watch.after(id, !ran);
      }
    } catch (e) {
      return failed(errorText(e));
    }
  });
  // McpServer.connect is the instance the SDK connects over its in-memory transport.
  return { type: "sdk", name: RESERVED, instance: mcp };
}
