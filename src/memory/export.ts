/**
 * The graph written as an Obsidian vault: one page per entity with its facts and links, so the
 * human can browse it as a graph.
 */
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { relativeTo, resolveReal } from "../std/compat.ts";
import { type HumanMemory, isoDay, normalizeName, splitId, type VaultEntity } from "./index.ts";

// not allowed in a Windows file name
// biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters are the point
const WINDOWS_UNSAFE_FILENAME_CHARS = /[<>:"\\|?*\x00-\x1f]/g;

/**
 * Write the graph as a vault, rewritten whole each time. Returns the pages written.
 */
export function exportVault(human: HumanMemory, folder: string): number {
  const { entities, notes } = human.vault();
  rmSync(folder, { recursive: true, force: true });
  const root = resolveReal(folder);

  /** The page of an entity, built from a sanitized name; null if it would land outside the vault (a name is data, never a path). */
  const pageOf = (e: VaultEntity): string | null => {
    const { kind, rest } = splitId(e.id);
    const named = kind === "topic" ? (normalizeName(e.name) || rest).replaceAll(" ", "-") : rest;
    const safe = named
      .split("/")
      .map((p) => p.replace(WINDOWS_UNSAFE_FILENAME_CHARS, "_"))
      .filter((s) => s !== "" && s !== "." && s !== "..")
      .map((s) => s.replace(/[ .]+$/, "") || "_")
      .join("/");
    let rel: string;
    if (kind === "note") {
      rel = path.join("notes", safe || "_");
    } else {
      const folderName =
        ({ file: "files", task: "tasks" } as Record<string, string>)[kind] ?? `${kind}s`;
      rel = path.join(folderName, `${safe || "_"}.md`);
    }
    return relativeTo(root, resolveReal(path.join(root, rel))) !== null ? rel : null;
  };

  const pages = new Map<string, string>();
  for (const e of entities) {
    const rel = pageOf(e);
    if (rel) pages.set(e.id, rel);
  }
  for (const e of entities) {
    const rel = pages.get(e.id);
    if (rel === undefined) continue;
    const target = path.join(folder, rel);
    mkdirSync(path.dirname(target), { recursive: true });
    if (splitId(e.id).kind === "note") {
      if (notes !== null) copyFileSync(path.join(notes, splitId(e.id).rest), target);
      continue;
    }
    const lines = [`# ${e.name}`, "", "## Facts"];
    for (const f of e.facts) {
      if (f.state === "retired") {
        const end = isoDay(f.until || f.at);
        lines.push(`- ~~[${f.kind}] ${f.text}~~ (#${f.id}, retired ${end}: ${f.why})`);
      } else if (f.state === "kept") {
        lines.push(`- [${f.kind}] ${f.text} (#${f.id}, ${f.source}, ${isoDay(f.at)})`);
      }
    }
    lines.push("", "## Links");
    for (const l of e.links) {
      const otherPage = pages.get(l.to);
      if (otherPage !== undefined) {
        const p = path.relative(path.dirname(target), path.join(folder, otherPage));
        const link = p.replaceAll("\\", "/").replaceAll(" ", "%20");
        lines.push(`- ${l.rel} [${l.label}](${link})`);
      }
    }
    writeFileSync(target, `${lines.join("\n")}\n`, "utf-8");
  }
  return pages.size;
}
