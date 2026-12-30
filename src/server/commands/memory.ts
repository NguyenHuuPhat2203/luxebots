import { realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { memoryFiles, projectDir, removeMemoryFile } from "../../core/home.ts";
import { SEARCH, type UiLog } from "../../core/uilog.ts";
import { exportVault } from "../../memory/export.ts";
import type { Memory } from "../../memory/index.ts";
import { pyRepr } from "../../std/compat.ts";
import { type CommandCall, type Part, splitFirstWord, splitWords } from "./part.ts";

interface Outcome {
  readonly text: string;
  readonly isRefused: boolean;
}

interface FactRequest {
  readonly graph: Memory;
  readonly repo: string | null;
  readonly rest: string;
}

type FactHandler = (request: FactRequest) => Outcome;

const ON_SERVER: string =
  "the agents' memory is on the server here: read and edit it in the web UI";
const FACT_ID: RegExp = /^#?([0-9]+)$/;
const FACT_AND_REASON: RegExp = /^#?([0-9]+)\s*(.*)$/s;
const MIN_SEARCH_LENGTH: number = 2;
const MAX_TITLE_LENGTH: number = 40;

function done(text: string): Outcome {
  return { text, isRefused: false };
}

function refused(text: string): Outcome {
  return { text, isRefused: true };
}

function asUri(file: string): string {
  return pathToFileURL(resolvedPath(path.resolve(file))).href;
}

function resolvedPath(absolute: string): string {
  try {
    return realpathSync.native(absolute);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return absolute;
    throw error;
  }
}

function search(log: UiLog, apps: readonly string[], query: string): Outcome {
  if ([...query].length < MIN_SEARCH_LENGTH)
    return refused("usage: /search <text> (2 characters or more)");
  const hits = log.search(query);
  if (hits.length === 0) return done(`${SEARCH}"${query}": nothing`);
  const titles = new Map(log.chats(apps).map((chat) => [chat.id, chat.title]));
  const rows = hits.map((hit) => {
    const where = titles.get(hit.channel) || `feature ${hit.channel}`;
    const who = hit.role || (hit.type === "human" ? "you" : "note");
    return `- ${where.slice(0, MAX_TITLE_LENGTH)} · ${who}: ${splitWords(hit.text).join(" ")}`;
  });
  return done(`${SEARCH}"${query}": ${hits.length}, newest first\n${rows.join("\n")}`);
}

function fileLinks(files: readonly string[]): string {
  return files.map((file) => `- [${path.basename(file)}](${asUri(file)})`).join("\n");
}

function removeFile(repo: string | null, name: string): Outcome {
  if (repo === null) return refused(ON_SERVER);
  return removeMemoryFile(repo, name) === "deleted"
    ? done(`deleted ${name}`)
    : refused(`no memory file ${pyRepr(name)} (/memory lists them)`);
}

function filesOnly(repo: string | null): Outcome {
  if (repo === null) return refused(ON_SERVER);
  const files = memoryFiles(repo);
  if (files.length === 0) {
    return done("no memory yet: the agents write it as they learn about this project and you");
  }
  return done(
    `the agents' memory of this project:\n${fileLinks(files)}\nopen one to edit it, or /memory rm it`,
  );
}

function forgetFact({ graph, rest }: FactRequest): Outcome {
  const match = FACT_AND_REASON.exec(rest);
  if (!match) return refused("usage: /memory forget <id> [why]");
  const outcome = graph.human.forget(Number(match[1]), match[2]);
  return { text: outcome.text, isRefused: outcome.id === null };
}

function keepFact({ graph, rest }: FactRequest): Outcome {
  const match = FACT_ID.exec(rest);
  return match
    ? done(graph.human.declineRetirement(Number(match[1])))
    : refused("usage: /memory keep <id>");
}

function applyProposal({ graph, rest }: FactRequest): Outcome {
  return /^[0-9]+$/.test(rest)
    ? done(graph.cleanup.apply(Number(rest)))
    : refused("usage: /memory apply <n>");
}

function exportGraph({ graph, repo }: FactRequest): Outcome {
  if (repo === null) return refused("the vault is not written on a company server");
  const folder = path.join(projectDir(repo), "vault");
  return done(
    `wrote ${exportVault(graph.human, folder)} pages to ${folder}: open that folder as a vault in ` +
      "Obsidian (Open folder as vault) to see the graph",
  );
}

const FACT_HANDLERS: Readonly<Record<string, FactHandler>> = {
  forget: forgetFact,
  keep: keepFact,
  apply: applyProposal,
  export: exportGraph,
};

export const MEMORY_HELP: string =
  "/memory <file|feature id|topic|#id> shows one · /memory forget <id> [why] · " +
  "/memory keep <id> · /memory apply <n> (a clean-up the memory routine proposed) · " +
  "/memory export (an Obsidian vault)";

function overview(graph: Memory, repo: string | null): Outcome {
  const files = repo === null ? [] : memoryFiles(repo);
  const links = `\nthe auto memory's files (open one to edit it, or /memory rm it):\n${fileLinks(files)}`;
  const summary = `${graph.human.overview()}\n${MEMORY_HELP}`;
  return done(summary + (files.length > 0 ? links : ""));
}

function removeMemory(graph: Memory | null, repo: string | null, rest: string): Outcome | null {
  const fact = FACT_ID.exec(rest);
  if (!fact) return removeFile(repo, rest);
  if (graph === null) return null;
  const outcome = graph.human.deleteFact(Number(fact[1]));
  return { text: outcome.text, isRefused: outcome.id === null };
}

function memory(graph: Memory | null, repo: string | null, argument: string): Outcome {
  const [verb, tail] = splitFirstWord(argument.trim());
  const rest = tail.trim();
  const removed = verb === "rm" ? removeMemory(graph, repo, rest) : null;
  if (removed !== null) return removed;
  if (graph === null)
    return argument.trim() ? refused("memory is not available here") : filesOnly(repo);
  if (Object.hasOwn(FACT_HANDLERS, verb)) return FACT_HANDLERS[verb]({ graph, repo, rest });
  return argument.trim() ? done(graph.human.show(argument)) : overview(graph, repo);
}

async function sayOutcome(call: CommandCall, { text, isRefused }: Outcome): Promise<boolean> {
  await call.say(text);
  return !isRefused;
}

export function memoryCommands(
  log: UiLog,
  graph: Memory | null,
  repo: string | null,
  apps: readonly string[],
): Part {
  return {
    "/search": (argument: string, call: CommandCall): Promise<boolean> =>
      sayOutcome(call, search(log, apps, argument)),
    "/memory": (argument: string, call: CommandCall): Promise<boolean> =>
      sayOutcome(call, memory(graph, repo, argument)),
  };
}
