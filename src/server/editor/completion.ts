import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { User } from "../../core/users.ts";
import { unixNow } from "../../std/dates.ts";
import { isRecord } from "../../std/values.ts";
import { type EditorMessage, messageText } from "./messages.ts";
import type { OutCall, ToolDef } from "./tools.ts";

const MODEL_NAME = "luxebots";

export interface Completion {
  readonly response: ServerResponse;
  readonly messages: EditorMessage[];
  readonly tools: ToolDef[];
  readonly isStreamed: boolean;
  readonly includesUsage: boolean;
  readonly reasoningEffort: unknown;
  readonly responseId: string;
  readonly created: number;
  readonly user: User;
}

interface CompletionSource {
  body: unknown;
  response: ServerResponse;
  user: User;
}

function recordsOf(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

export function completionOf({ body, response, user }: CompletionSource): Completion {
  const request: Record<string, unknown> = isRecord(body) ? body : {};
  const streamOptions: unknown = request.stream_options;
  return {
    response,
    messages: recordsOf(request.messages),
    tools: recordsOf(request.tools),
    isStreamed: Boolean(request.stream),
    includesUsage: isRecord(streamOptions) && Boolean(streamOptions.include_usage),
    reasoningEffort: request.reasoning_effort,
    responseId: `chatcmpl-${randomBytes(8).toString("hex")}`,
    created: unixNow(),
    user,
  };
}

export function toolResults(messages: EditorMessage[]): Map<string, string> {
  return new Map(
    messages
      .filter((message: EditorMessage): boolean => message.role === "tool")
      .map((message: EditorMessage): [string, string] => [
        String(message.tool_call_id ?? ""),
        messageText(message),
      ]),
  );
}

export function trailingToolResults(messages: EditorMessage[]): Map<string, string> {
  const lastOther: number = messages.findLastIndex(
    (message: EditorMessage): boolean => message.role !== "tool",
  );
  return toolResults(messages.slice(lastOther + 1));
}

function header(completion: Completion, object: string): Record<string, unknown> {
  return { id: completion.responseId, object, created: completion.created, model: MODEL_NAME };
}

interface ChunkChoice {
  delta: Record<string, unknown>;
  finishReason?: string;
}

export function chunkJson(completion: Completion, { delta, finishReason }: ChunkChoice): string {
  return JSON.stringify({
    ...header(completion, "chat.completion.chunk"),
    choices: [{ index: 0, delta, finish_reason: finishReason ?? null }],
  });
}

export function toolCallDelta(calls: OutCall[]): Record<string, unknown> {
  return {
    tool_calls: calls.map(
      (call: OutCall, index: number): Record<string, unknown> => ({
        index,
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: call.arguments },
      }),
    ),
  };
}

interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
}

export function usageJson(completion: Completion, usage: TokenUsage): string {
  return JSON.stringify({
    ...header(completion, "chat.completion.chunk"),
    choices: [],
    usage: {
      prompt_tokens: usage.promptTokens,
      completion_tokens: usage.completionTokens,
      total_tokens: usage.promptTokens + usage.completionTokens,
    },
  });
}

export function replyBody(completion: Completion, content: string): Record<string, unknown> {
  return {
    ...header(completion, "chat.completion"),
    choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
  };
}
