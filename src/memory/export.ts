import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { relativeTo, resolveReal } from "../std/files.ts";
import { type HumanMemory, isoDay, normalizeName, splitId, type VaultEntity } from "./index.ts";

const WINDOWS_UNSAFE_FILENAME_CHARS: RegExp = new RegExp(
  `[<>:"\\\\|?*${String.fromCharCode(0)}-${String.fromCharCode(31)}]`,
  "g",
);

const FOLDERS: Partial<Record<string, string>> = { file: "files", task: "tasks" };

function safeName(name: string): string {
  return name
    .split("/")
    .map((part) => part.replace(WINDOWS_UNSAFE_FILENAME_CHARS, "_"))
    .filter((part) => part !== "" && part !== "." && part !== "..")
    .map((part) => part.replace(/[ .]+$/, "") || "_")
    .join("/");
}

function pageOf(root: string, entity: VaultEntity): string | null {
  const { kind, rest } = splitId(entity.id);
  const named: string =
    kind === "topic" ? (normalizeName(entity.name) || rest).replaceAll(" ", "-") : rest;
  const safe: string = safeName(named) || "_";
  const page: string =
    kind === "note"
      ? path.join("notes", safe)
      : path.join(FOLDERS[kind] ?? `${kind}s`, `${safe}.md`);
  return relativeTo(root, resolveReal(path.join(root, page))) !== null ? page : null;
}

function factLines(entity: VaultEntity): string[] {
  const lines: string[] = [];
  for (const fact of entity.facts) {
    if (fact.state === "retired") {
      const end: string = isoDay(fact.until || fact.writtenAt);
      lines.push(`- ~~[${fact.kind}] ${fact.text}~~ (#${fact.id}, retired ${end}: ${fact.why})`);
    } else if (fact.state === "kept") {
      lines.push(
        `- [${fact.kind}] ${fact.text} (#${fact.id}, ${fact.source}, ${isoDay(fact.writtenAt)})`,
      );
    }
  }
  return lines;
}

function linkLines(
  entity: VaultEntity,
  from: string,
  targets: ReadonlyMap<string, string>,
): string[] {
  const lines: string[] = [];
  for (const link of entity.links) {
    const target: string | undefined = targets.get(link.target);
    if (target === undefined) continue;
    const relative: string = path.relative(path.dirname(from), target);
    const url: string = relative.replaceAll("\\", "/").replaceAll(" ", "%20");
    lines.push(`- ${link.rel} [${link.label}](${url})`);
  }
  return lines;
}

export function exportVault(human: HumanMemory, folder: string): number {
  const { entities, notes } = human.vault();
  rmSync(folder, { recursive: true, force: true });
  const root: string = resolveReal(folder);
  const targets: Map<string, string> = new Map();
  for (const entity of entities) {
    const page: string | null = pageOf(root, entity);
    if (page) targets.set(entity.id, path.join(folder, page));
  }
  for (const entity of entities) {
    const target: string | undefined = targets.get(entity.id);
    if (target === undefined) continue;
    mkdirSync(path.dirname(target), { recursive: true });
    const { kind, rest } = splitId(entity.id);
    if (kind === "note") {
      if (notes !== null) copyFileSync(path.join(notes, rest), target);
      continue;
    }
    const lines: string[] = [
      `# ${entity.name}`,
      "",
      "## Facts",
      ...factLines(entity),
      "",
      "## Links",
      ...linkLines(entity, target, targets),
    ];
    writeFileSync(target, `${lines.join("\n")}\n`, "utf-8");
  }
  return targets.size;
}
