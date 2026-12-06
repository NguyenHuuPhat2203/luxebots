/** What Claude's SDK messages carry, read as plain values: tool names, tool inputs, and a run's tokens and cost. */
import type { NonNullableUsage } from "@anthropic-ai/claude-agent-sdk";
import type { Usage } from "../core/domain.ts";
import type { Json } from "../std/compat.ts";

/** Whether a raw JSON value holds anything: not null, false, 0, "" or an empty list or object. */
export function truthy(x: unknown): boolean {
  if (x === null || x === undefined || x === false || x === 0 || x === "") return false;
  if (Array.isArray(x)) return x.length > 0;
  if (typeof x === "object") return Object.keys(x).length > 0;
  return true;
}

/** An object the SDK types as `unknown` (a tool's input or result), `{}` when it is none. */
export function inputOf(raw: unknown): Json {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Json) : {};
}

/** How Claude Code names tools from our in-process MCP server. */
export const MCP_PREFIX = "mcp__luxebots__";

/** `name` without the prefix Claude Code gives our MCP server's tools. */
export function unprefixed(name: string): string {
  return name.startsWith(MCP_PREFIX) ? name.slice(MCP_PREFIX.length) : name;
}

/** A run's token counts from the API's usage (the run's total) -> `BrainResult.usage`. */
export function usage(u: NonNullableUsage, context: number): Usage {
  return {
    input: u.input_tokens,
    cache_read: u.cache_read_input_tokens,
    cache_write: u.cache_creation_input_tokens,
    cache_write_1h: u.cache_creation?.ephemeral_1h_input_tokens ?? 0, // a CLI may leave the split out
    output: u.output_tokens,
    context,
  };
}

/** The prompt of one model call: what the context holds. */
export function promptTokens(u: {
  input_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}): number {
  return u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
}

/** A run's own cost, from its session's total and what the session had cost before it. */
export function since(total: number, spent: number): number {
  return total >= spent ? total - spent : total; // a total below the past: not resumed
}
