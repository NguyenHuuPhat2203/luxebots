import { type HarnessTool, newHarnessTool } from "../core/domain.ts";
import { InvalidValueError } from "../std/errors.ts";
import { textOf } from "../std/text.ts";
import { type Json, toInteger } from "../std/values.ts";
import {
  type AgentMemory,
  type Caller,
  FACT_KINDS,
  FACT_SOURCES,
  MAX_ABOUT,
  type WriteOutcome,
} from "./index.ts";

function pythonIterable(value: unknown): unknown[] {
  if (value === undefined) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === "string") return [...value];
  throw new TypeError(`expected a list, not ${JSON.stringify(value)}`);
}

function argumentError(error: unknown): string {
  if (error instanceof TypeError || error instanceof InvalidValueError) {
    return `error: ${error.message}`;
  }
  throw error;
}

type TellChat = ((line: string) => Promise<void>) | null;

const STRINGS: Json = { type: "array", items: { type: "string" } };

function recallTool(agents: AgentMemory, who: Caller): HarnessTool {
  return newHarnessTool({
    name: "recall",
    description:
      "What the team recorded about this project: facts about files, features and " +
      "topics, and the decisions humans made at the gates with their reasons. Give " +
      "about (file paths, feature ids, topic names), query (words), or both. A fact " +
      "marked 'changed since' may be out of date: read the cited code before relying " +
      "on it; if it still holds, remember it again with replaces=[its id].",
    schema: {
      type: "object",
      properties: {
        query: { type: "string" },
        about: STRINGS,
        retired: { type: "boolean" },
      },
      additionalProperties: false,
    },
    handler: async (input: Json): Promise<string> =>
      agents.recall(who, {
        query: textOf(input.query ?? ""),
        about: pythonIterable(input.about ?? []).map(textOf),
        retired: Boolean(input.retired ?? false),
      }),
    readOnly: true,
  });
}

function rememberTool(agents: AgentMemory, who: Caller, told: TellChat): HarnessTool {
  return newHarnessTool({
    name: "remember",
    description:
      "Record one fact about this project's code, product or decisions for the agents " +
      "after you: one or two sentences, what it is about (file paths with :line, " +
      "feature ids, topic names) and how you know it (source: said = the human said " +
      "it, put their exact words in quote; read = you read it in the code; decided = " +
      "a human decision at a gate; inferred = your own conclusion). Not for the " +
      "human's preferences or how they like to work: your auto memory holds those. " +
      "Not what a file or CLAUDE.md already states: record what the code cannot say: a " +
      "human's decision and its reason, why something is the way it is, a trap you fell " +
      "into. Recall first; if this replaces an older fact, pass replaces.",
    schema: {
      type: "object",
      properties: {
        text: { type: "string" },
        kind: { type: "string", enum: [...FACT_KINDS] },
        about: { type: "array", items: { type: "string" }, minItems: 1, maxItems: MAX_ABOUT },
        source: { type: "string", enum: [...FACT_SOURCES] },
        quote: { type: "string" },
        replaces: { type: "array", items: { type: "integer" } },
      },
      required: ["text", "kind", "about", "source"],
      additionalProperties: false,
    },
    handler: async (input: Json): Promise<string> => {
      const text: string = textOf(input.text ?? "").trim();
      let replaces: number[];
      try {
        replaces = pythonIterable(input.replaces ?? []).map(toInteger);
      } catch (error) {
        return argumentError(error);
      }
      const outcome: WriteOutcome = agents.remember(who, {
        text,
        kind: textOf(input.kind ?? ""),
        about: pythonIterable(input.about ?? []).map(textOf),
        source: textOf(input.source ?? ""),
        quote: input.quote == null ? null : textOf(input.quote),
        replaces,
      });
      if (outcome.done && !who.writesWaitForGate && told)
        await told(`remembered #${outcome.id}: ${text}`);
      return outcome.text;
    },
    keeps: true,
  });
}

function forgetTool(agents: AgentMemory, who: Caller, told: TellChat): HarnessTool {
  return newHarnessTool({
    name: "forget",
    description:
      "Mark a fact as no longer true, with why (and the fact that replaces it, if " +
      "any). A fact the team kept is retired, never deleted: the history stays. A fact " +
      "of yours that was not approved yet is dropped.",
    schema: {
      type: "object",
      properties: {
        id: { type: "integer" },
        why: { type: "string" },
        replacedBy: { type: "integer" },
      },
      required: ["id", "why"],
      additionalProperties: false,
    },
    handler: async (input: Json): Promise<string> => {
      const why: string = textOf(input.why ?? "").trim();
      let id: number;
      let replacedBy: number | null;
      try {
        id = toInteger(input.id ?? 0);
        replacedBy = input.replacedBy == null ? null : toInteger(input.replacedBy);
      } catch (error) {
        return argumentError(error);
      }
      const outcome: WriteOutcome = agents.forget(who, id, why, replacedBy);
      if (outcome.done && !who.writesWaitForGate && told) await told(`${outcome.text}: ${why}`);
      return outcome.text;
    },
    keeps: true,
  });
}

export function memoryTools(
  agents: AgentMemory,
  who: Caller,
  { canWrite, told }: { canWrite: boolean; told: TellChat },
): readonly HarnessTool[] {
  const recall: HarnessTool = recallTool(agents, who);
  return canWrite
    ? [recall, rememberTool(agents, who, told), forgetTool(agents, who, told)]
    : [recall];
}
