/**
 * The tools an agent remembers and recalls with: `recall` always, `remember` and `forget` when
 * it may write. The model's arguments are read as Python read them, so a wrong one comes back
 * as the same `error: ...` the model was always told.
 */
import { type Json, pyRepr, pyStr, ValueError } from "./compat.ts";
import { type HarnessTool, newHarnessTool } from "./domain.ts";
import { type AgentMemory, KINDS, MAX_ABOUT, type Outcome, SOURCES, type Who } from "./memory.ts";

function pyType(v: unknown): string {
  if (v === null || v === undefined) return "NoneType";
  if (Array.isArray(v)) return "list";
  if (typeof v === "object") return "dict";
  if (typeof v === "boolean") return "bool";
  if (typeof v === "number") return Number.isInteger(v) ? "int" : "float";
  return "str";
}

/** Python's `int(v)`: ValueError for a bad string, TypeError for what has no integer meaning. */
function pyInt(v: unknown): number {
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new ValueError(`cannot convert float ${v} to integer`);
    return Math.trunc(v);
  }
  if (typeof v === "string") {
    if (!/^\s*[+-]?\d+\s*$/.test(v)) {
      throw new ValueError(`invalid literal for int() with base 10: ${pyRepr(v)}`);
    }
    return Number(v);
  }
  throw new TypeError(
    `int() argument must be a string, a real number, or a bytes-like object, not '${pyType(v)}'`,
  );
}

/** What `for x in v` walks over, or a TypeError like Python's. */
function items(v: unknown): unknown[] {
  if (v === undefined) return [];
  if (Array.isArray(v)) return v;
  if (typeof v === "string") return [...v];
  throw new TypeError(`'${pyType(v)}' object is not iterable`);
}

/**
 * The tools an agent gets: recall always, remember and forget when it may write. `told` says a
 * kept fact or a forgotten one in the chat the agent works for (the lobby; a feature's run has
 * none).
 */
export function memoryTools(
  agents: AgentMemory,
  who: Who,
  write: boolean,
  told: ((line: string) => Promise<void>) | null,
): readonly HarnessTool[] {
  const recall = async (a: Json): Promise<string> =>
    agents.recall(
      who,
      pyStr(a.query ?? ""),
      items(a.about ?? []).map(pyStr),
      Boolean(a.retired ?? false),
    );

  const remember = async (a: Json): Promise<string> => {
    const text = pyStr(a.text ?? "").trim();
    let replaces: number[];
    try {
      replaces = items(a.replaces ?? []).map(pyInt);
    } catch (e) {
      if (e instanceof TypeError || e instanceof ValueError) return `error: ${e.message}`;
      throw e;
    }
    const out = agents.remember(
      who,
      text,
      pyStr(a.kind ?? ""),
      items(a.about ?? []).map(pyStr),
      pyStr(a.source ?? ""),
      a.quote == null ? null : pyStr(a.quote),
      replaces,
    );
    if (out.done && !who.pending && told) await told(`remembered #${out.id}: ${text}`);
    return out.text;
  };

  const forget = async (a: Json): Promise<string> => {
    const why = pyStr(a.why ?? "").trim();
    let out: Outcome;
    try {
      out = agents.forget(
        who,
        pyInt(a.id ?? 0),
        why,
        a.replaced_by == null ? null : pyInt(a.replaced_by),
      );
    } catch (e) {
      if (e instanceof TypeError || e instanceof ValueError) return `error: ${e.message}`;
      throw e;
    }
    if (out.done && !who.pending && told) await told(`${out.text}: ${why}`);
    return out.text;
  };

  const strings = { type: "array", items: { type: "string" } };
  const tools = [
    newHarnessTool({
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
          about: strings,
          retired: { type: "boolean" },
        },
        additionalProperties: false,
      },
      handler: recall,
      read_only: true,
    }),
    newHarnessTool({
      name: "remember",
      description:
        "Record one fact about this project's code, product or decisions for the agents " +
        "after you: one or two sentences, what it is about (file paths with :line, " +
        "feature ids, topic names) and how you know it (source: said = the human said " +
        "it, put their exact words in quote; read = you read it in the code; decided = " +
        "a human decision at a gate; inferred = your own conclusion). Not for the " +
        "human's preferences or how they like to work: your auto memory holds those. " +
        "Recall first; if this replaces an older fact, pass replaces.",
      schema: {
        type: "object",
        properties: {
          text: { type: "string" },
          kind: { type: "string", enum: [...KINDS] },
          about: { ...strings, minItems: 1, maxItems: MAX_ABOUT },
          source: { type: "string", enum: [...SOURCES] },
          quote: { type: "string" },
          replaces: { type: "array", items: { type: "integer" } },
        },
        required: ["text", "kind", "about", "source"],
        additionalProperties: false,
      },
      handler: remember,
    }),
    newHarnessTool({
      name: "forget",
      description:
        "Mark a fact as no longer true, with why (and the fact that replaces it, if " +
        "any). Nothing is deleted: the history stays.",
      schema: {
        type: "object",
        properties: {
          id: { type: "integer" },
          why: { type: "string" },
          replaced_by: { type: "integer" },
        },
        required: ["id", "why"],
        additionalProperties: false,
      },
      handler: forget,
    }),
  ];
  return write ? tools : tools.slice(0, 1);
}
