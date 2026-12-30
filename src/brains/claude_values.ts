import type { NonNullableUsage } from "@anthropic-ai/claude-agent-sdk";
import type { Usage } from "../core/domain.ts";
import type { Json } from "../std/compat.ts";

export const MCP_PREFIX: string = "mcp__luxebots__";
export const SHELL_TOOL: string = "Bash";
export const STRUCTURED_OUTPUT_TOOL: string = "StructuredOutput";
export const BUILTIN_WRITER_TOOLS: readonly string[] = [
  "Edit",
  "Write",
  "MultiEdit",
  "NotebookEdit",
];

export function holdsAnything(value: unknown): boolean {
  if (value === null || value === undefined || value === false || value === 0 || value === "") {
    return false;
  }
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value).length > 0;
  return true;
}

export function objectOf(raw: unknown): Json {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Json) : {};
}

export function unprefixed(toolName: string): string {
  return toolName.startsWith(MCP_PREFIX) ? toolName.slice(MCP_PREFIX.length) : toolName;
}

export function writtenFileOf(toolInput: Json): string {
  const file = toolInput.file_path || toolInput.filePath || toolInput.notebook_path;
  return typeof file === "string" ? file : "";
}

export function usageOf(apiUsage: NonNullableUsage, contextTokens: number): Usage {
  return {
    input: apiUsage.input_tokens,
    cacheRead: apiUsage.cache_read_input_tokens,
    cacheWrite: apiUsage.cache_creation_input_tokens,
    cacheWrite1h: apiUsage.cache_creation?.ephemeral_1h_input_tokens ?? 0,
    output: apiUsage.output_tokens,
    context: contextTokens,
  };
}

interface ApiPromptUsage {
  readonly input_tokens: number;
  readonly cache_read_input_tokens?: number | null;
  readonly cache_creation_input_tokens?: number | null;
}

export function promptTokens(apiUsage: ApiPromptUsage): number {
  return (
    apiUsage.input_tokens +
    (apiUsage.cache_read_input_tokens ?? 0) +
    (apiUsage.cache_creation_input_tokens ?? 0)
  );
}

export function runCostSince(sessionTotalUsd: number, spentBeforeUsd: number): number {
  const isResumedTotal = sessionTotalUsd >= spentBeforeUsd;
  return isResumedTotal ? sessionTotalUsd - spentBeforeUsd : sessionTotalUsd;
}
