/**
 * The tools an agent remembers and recalls with: `recall` always, `remember` and `forget` when
 * it may write. The model's arguments are read as Python read them, so a wrong one comes back
 * as the same `error: ...` the model was always told.
 */

import { type HarnessTool, newHarnessTool } from "../core/domain.ts";
import { InvalidValueError, type Json, pyType, textOf, toInteger } from "../std/compat.ts";
import { type AgentMemory, type Caller, FACT_SOURCES, KINDS, MAX_ABOUT } from "./index.ts";

/** What `for x in v` walks over, or a TypeError like Python's. */
function pythonIterable(v: unknown): unknown[] {
  if (v === undefined) return [];
  if (Array.isArray(v)) return v;
  if (typeof v === "string") return [...v];
  throw new TypeError(`'${pyType(v)}' object is not iterable`);
}

/** The `error: ...` a model's bad argument comes back as; anything else thrown is a bug. */
function argError(e: unknown): string {
  if (e instanceof TypeError || e instanceof InvalidValueError) return `error: ${e.message}`;
  throw e;
}

type TellChat = ((line: string) => Promise<void>) | null;

const STRINGS = { type: "array", items: { type: "string" } };

/** `recall` reads for the model but writes to the memory: it counts what it shows as read and brings the notes up to date. */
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
    handler: async (a: Json): Promise<string> =>
      agents.recall(who, textOf(a.query ?? ""), pythonIterable(a.about ?? []).map(textOf), {
        retired: Boolean(a.retired ?? false),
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
        kind: { type: "string", enum: [...KINDS] },
        about: { ...STRINGS, minItems: 1, maxItems: MAX_ABOUT },
        source: { type: "string", enum: [...FACT_SOURCES] },
        quote: { type: "string" },
        replaces: { type: "array", items: { type: "integer" } },
      },
      required: ["text", "kind", "about", "source"],
      additionalProperties: false,
    },
    handler: async (a: Json): Promise<string> => {
      const text = textOf(a.text ?? "").trim();
      let replaces: number[];
      try {
        replaces = pythonIterable(a.replaces ?? []).map(toInteger);
      } catch (e) {
        return argError(e);
      }
      const out = agents.remember(who, {
        text,
        kind: textOf(a.kind ?? ""),
        about: pythonIterable(a.about ?? []).map(textOf),
        source: textOf(a.source ?? ""),
        quote: a.quote == null ? null : textOf(a.quote),
        replaces,
      });
      if (out.done && !who.gated && told) await told(`remembered #${out.id}: ${text}`);
      return out.text;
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
    handler: async (a: Json): Promise<string> => {
      const why = textOf(a.why ?? "").trim();
      let id: number;
      let replacedBy: number | null;
      try {
        id = toInteger(a.id ?? 0);
        replacedBy = a.replacedBy == null ? null : toInteger(a.replacedBy);
      } catch (e) {
        return argError(e);
      }
      const out = agents.forget(who, id, why, replacedBy);
      if (out.done && !who.gated && told) await told(`${out.text}: ${why}`);
      return out.text;
    },
    keeps: true,
  });
}

/**
 * The tools an agent gets: recall always, remember and forget when it may write. `told` says a
 * kept fact or a forgotten one in the chat the agent works for (the lobby; a feature's run has
 * none).
 */
export function memoryTools(
  agents: AgentMemory,
  who: Caller,
  write: boolean,
  told: TellChat,
): readonly HarnessTool[] {
  const recall = recallTool(agents, who);
  return write
    ? [recall, rememberTool(agents, who, told), forgetTool(agents, who, told)]
    : [recall];
}
