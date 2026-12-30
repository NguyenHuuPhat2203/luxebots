import { randomUUID } from "node:crypto";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv-provider.js";
import type { HarnessTool, RequestAccess, ShellWatch } from "../core/domain.ts";
import { RESERVED } from "../core/mcp.ts";
import { errorText } from "../std/errors.ts";
import type { Json } from "../std/values.ts";

const SERVER_VERSION: string = "1.0.0";

interface ToolGuards {
  readonly beforeWrite: ((path: string) => string | null) | null;
  readonly watch: ShellWatch | null;
  readonly ask: RequestAccess["canUseTool"];
  readonly validator: () => AjvJsonSchemaValidator;
}

type LentToolHooks = Partial<Pick<ToolGuards, "beforeWrite" | "watch" | "ask">>;

interface ToolCall {
  readonly tool: HarnessTool;
  readonly input: Json;
  readonly signal: AbortSignal;
}

function textResult(text: string): CallToolResult {
  return { content: [{ type: "text", text }] };
}

function errorResult(text: string): CallToolResult {
  return { ...textResult(text), isError: true };
}

function listedTool(tool: HarnessTool): Tool {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.schema as Tool["inputSchema"],
    ...(tool.readOnly ? { annotations: { readOnlyHint: true } } : {}),
  };
}

async function refusalOf(call: ToolCall, guards: ToolGuards): Promise<string | null> {
  const { tool, input, signal } = call;
  const checked = guards.validator().getValidator(tool.schema)(input);
  if (!checked.valid) return `Invalid arguments for ${tool.name}: ${checked.errorMessage}`;
  if (tool.keeps && guards.ask !== null) {
    const notKept = await guards.ask(tool.name, input, signal, "keep");
    if (notKept !== null) return notKept;
  }
  const file = tool.writes?.(input) ?? null;
  return file !== null && guards.beforeWrite !== null ? guards.beforeWrite(file) : null;
}

async function runWatched(call: ToolCall, watch: ShellWatch | null): Promise<string> {
  const { tool, input } = call;
  const isBackground = watch === null ? undefined : tool.shell?.(input);
  if (watch === null || isBackground === undefined) return await tool.handler(input);
  const callId = randomUUID();
  await watch.before(callId, { isBackground });
  let hasRun = false;
  try {
    const text = await tool.handler(input);
    hasRun = true;
    return text;
  } finally {
    await watch.after(callId, { ended: !hasRun });
  }
}

async function callLentTool(call: ToolCall, guards: ToolGuards): Promise<CallToolResult> {
  try {
    const refused = await refusalOf(call, guards);
    if (refused !== null) return errorResult(refused);
    return textResult(await runWatched(call, guards.watch));
  } catch (error) {
    return errorResult(errorText(error));
  }
}

export function sdkServer(
  functions: readonly HarnessTool[],
  { beforeWrite = null, watch = null, ask = null }: LentToolHooks = {},
): McpSdkServerConfigWithInstance {
  const server = new McpServer(
    { name: RESERVED, version: SERVER_VERSION },
    { capabilities: { tools: {} } },
  );
  const toolsByName = new Map(functions.map((tool) => [tool.name, tool]));
  let validator: AjvJsonSchemaValidator | null = null;
  const guards: ToolGuards = {
    beforeWrite,
    watch,
    ask,
    validator: (): AjvJsonSchemaValidator => {
      validator ??= new AjvJsonSchemaValidator();
      return validator;
    },
  };
  server.server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: functions.map(listedTool),
  }));
  server.server.setRequestHandler(CallToolRequestSchema, async (request, { signal }) => {
    const tool = toolsByName.get(request.params.name);
    if (tool === undefined) {
      throw new McpError(ErrorCode.MethodNotFound, `Tool '${request.params.name}' not found`);
    }
    return await callLentTool({ tool, input: request.params.arguments ?? {}, signal }, guards);
  });
  return { type: "sdk", name: RESERVED, instance: server };
}
