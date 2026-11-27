/** /search and /memory: what the project's log and the agents' memory hold. */
import { realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { memoryFiles, projectDir, removeMemoryFile } from "../../core/home.ts";
import { SEARCH, type UiLog } from "../../core/uilog.ts";
import { exportVault } from "../../memory/export.ts";
import type { Memory } from "../../memory/index.ts";
import { pyRepr } from "../../std/compat.ts";
import { type Part, partition, words } from "./part.ts";

/** What `/memory` says where the project's files are on the server's disk, not here. */
const ON_SERVER = "the agents' memory is on the server here: read and edit it in the web UI";

/** `Path.resolve().as_uri()`. */
function asUri(p: string): string {
  let real = path.resolve(p);
  try {
    real = realpathSync.native(real);
  } catch {
    // a path that is not there keeps its resolved spelling
  }
  return pathToFileURL(real).href;
}

/** The log's lines holding `q`, newest first, each with the chat it is in. */
function search(log: UiLog, apps: readonly string[], q: string): string {
  if ([...q].length < 2) return "usage: /search <text> (2 characters or more)";
  const hits = log.search(q);
  if (hits.length === 0) return `${SEARCH}"${q}": nothing`;
  const titles = new Map(log.chats(apps).map((c) => [c.id, c.title]));
  const rows = hits.map((h) => {
    const where = titles.get(h.channel) || `feature ${h.channel}`;
    const who = h.role || (h.type === "human" ? "you" : "note");
    return `- ${where.slice(0, 40)} · ${who}: ${words(h.text).join(" ")}`;
  });
  return `${SEARCH}"${q}": ${hits.length}, newest first\n${rows.join("\n")}`;
}

/** The auto memory's files as the links an editor opens. */
function fileLinks(files: readonly string[]): string {
  return files.map((f) => `- [${path.basename(f)}](${asUri(f)})`).join("\n");
}

/** `/memory rm file.md`: one of the auto memory's files. */
function removeFile(repo: string | null, name: string): string {
  if (repo === null) return ON_SERVER;
  return removeMemoryFile(repo, name) === "deleted"
    ? `deleted ${name}`
    : `no memory file ${pyRepr(name)} (/memory lists them)`;
}

/** `/memory` with no graph here: only the auto memory's files, when the repo is on this disk. */
function filesOnly(repo: string | null): string {
  if (repo === null) return ON_SERVER;
  const files = memoryFiles(repo);
  if (files.length === 0) {
    return "no memory yet: the agents write it as they learn about this project and you";
  }
  return `the agents' memory of this project:\n${fileLinks(files)}\nopen one to edit it, or /memory rm it`;
}

/**
 * `/memory`: the team's facts in brief, and the auto memory's files as links the
 * editor opens (edit and save them there, every session reads them); `/memory <thing>`
 * shows its facts, `forget <id> [why]` retires one, `keep <id>` refuses a waiting
 * retirement, `rm <id|file.md>` deletes one,
 * `export` writes an Obsidian vault. `repo` names the memory it shows (null on a company
 * server: its files are on the server, the web UI shows them).
 */
function memory(g: Memory | null, repo: string | null, arg: string): string {
  const [sub, restRaw] = partition(arg.trim());
  const rest = restRaw.trim();
  // ponytail: ASCII digits only; Python's `\d` and int() also take other Unicode digits
  const fact = /^#?([0-9]+)$/.exec(rest);
  if (sub === "rm") {
    if (!fact) return removeFile(repo, rest); // a file needs no graph
    if (g !== null) return g.human.rm(Number(fact[1])).text;
  }
  if (g === null) return arg.trim() ? "memory is not available here" : filesOnly(repo);
  switch (sub) {
    case "forget": {
      const m = /^#?([0-9]+)\s*(.*)$/s.exec(rest);
      return m ? g.human.forget(Number(m[1]), m[2]).text : "usage: /memory forget <id> [why]";
    }
    case "keep":
      return fact ? g.human.keep(Number(fact[1])) : "usage: /memory keep <id>";
    case "apply":
      return /^[0-9]+$/.test(rest) ? g.cleanup.apply(Number(rest)) : "usage: /memory apply <n>";
    case "export": {
      if (repo === null) return "the vault is not written on a company server";
      const folder = path.join(projectDir(repo), "vault");
      return (
        `wrote ${exportVault(g.human, folder)} pages to ${folder}: open that folder as a vault in ` +
        "Obsidian (Open folder as vault) to see the graph"
      );
    }
  }
  if (arg.trim()) return g.human.show(arg);
  const files = repo === null ? [] : memoryFiles(repo);
  const links = `\nthe auto memory's files (open one to edit it, or /memory rm it):\n${fileLinks(files)}`;
  return g.human.overview() + (files.length > 0 ? links : "");
}

/** `apps`: the names of the chat apps, which tell a chat app's chat from the web's. */
export function memoryCommands(
  log: UiLog,
  graph: Memory | null,
  repo: string | null,
  apps: readonly string[],
): Part {
  return {
    "/search": async (arg, { say }) => say(search(log, apps, arg)),
    "/memory": async (arg, { say }) => say(memory(graph, repo, arg)),
  };
}
