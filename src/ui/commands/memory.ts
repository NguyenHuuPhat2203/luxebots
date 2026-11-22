/** /search and /memory: what the project's log and the agents' memory hold. */
import { realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { pyRepr } from "../../compat.ts";
import { memoryFiles, projectDir, removeMemoryFile } from "../../home.ts";
import type { Graph } from "../../memory.ts";
import { exportVault } from "../../memory_export.ts";
import { SEARCH, type UiLog } from "../../uilog.ts";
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

/**
 * `/memory`: the team's facts in brief, and the auto memory's files as links the
 * editor opens (edit and save them there, every session reads them); `/memory <thing>`
 * shows its facts, `forget <id> [why]` retires one, `keep <id>` refuses a waiting
 * retirement, `rm <id|file.md>` deletes one,
 * `export` writes an Obsidian vault. `repo` names the memory it shows (null on a company
 * server: its files are on the server, the web UI shows them).
 */
function memory(g: Graph | null, repo: string | null, arg: string): string {
  const [sub, restRaw] = partition(arg.trim());
  const rest = restRaw.trim();
  // ponytail: ASCII digits only; Python's `\d` and int() also take other Unicode digits
  const fact = /^#?([0-9]+)$/.exec(rest);
  if (sub === "rm" && !fact) {
    if (repo === null) return ON_SERVER;
    return removeMemoryFile(repo, rest) === "deleted"
      ? `deleted ${rest}`
      : `no memory file ${pyRepr(rest)} (/memory lists them)`;
  }
  if (g === null && arg.trim()) return "memory is not available here";
  if (sub === "rm" && g) {
    return fact ? g.human.rm(Number(fact[1])).text : "usage: /memory rm <id|file.md>";
  }
  if (sub === "forget" && g) {
    const m = /^#?([0-9]+)\s*(.*)$/s.exec(rest);
    return m ? g.human.forget(Number(m[1]), m[2]).text : "usage: /memory forget <id> [why]";
  }
  if (sub === "keep" && g) {
    return fact ? g.human.keep(Number(fact[1])) : "usage: /memory keep <id>";
  }
  if (sub === "apply" && g) {
    return /^[0-9]+$/.test(rest) ? g.cleanup.apply(Number(rest)) : "usage: /memory apply <n>";
  }
  if (sub === "export" && g) {
    if (repo === null) return "the vault is not written on a company server";
    const folder = path.join(projectDir(repo), "vault");
    return (
      `wrote ${exportVault(g.human, folder)} pages to ${folder}: open that folder as a vault in ` +
      "Obsidian (Open folder as vault) to see the graph"
    );
  }
  if (arg.trim() && g) return g.human.show(arg);
  if (repo === null) {
    if (g) return g.human.overview();
    return ON_SERVER;
  }
  const files = memoryFiles(repo);
  if (g === null && files.length === 0) {
    return "no memory yet: the agents write it as they learn about this project and you";
  }
  const links = files.map((f) => `- [${path.basename(f)}](${asUri(f)})`).join("\n");
  if (g === null) {
    return `the agents' memory of this project:\n${links}\nopen one to edit it, or /memory rm it`;
  }
  return (
    g.human.overview() +
    (files.length > 0
      ? `\nthe auto memory's files (open one to edit it, or /memory rm it):\n${links}`
      : "")
  );
}

/** `apps`: the names of the chat apps, which tell a chat app's chat from the web's. */
export function memoryCommands(
  log: UiLog,
  graph: Graph | null,
  repo: string | null,
  apps: readonly string[],
): Part {
  return {
    "/search": async (arg, { say }) => say(search(log, apps, arg)),
    "/memory": async (arg, { say }) => say(memory(graph, repo, arg)),
  };
}
