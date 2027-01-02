import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { CHECKS_FILE } from "../core/flow.ts";
import { isDir, isFile, sha256Hex } from "../std/files.ts";
import { isRecord, type Json } from "../std/values.ts";
import { CachedJsonFile, readOnceSettled, type Stamped } from "./cache.ts";
import { proposed, suggested } from "./checks.ts";

interface Saved {
  readonly on: boolean;
  readonly checks: string;
  readonly also: string[];
  readonly installedChecks: string;
}

const MAX_OTHER_CHECKOUT_HASHES = 20;
const MAX_HASHED_CHECKOUTS = 64;
const INSTRUCTION_FILES: readonly string[] = ["CLAUDE.md", ".claude/CLAUDE.md", "AGENTS.md"];
const PROJECT_FOLDERS: readonly string[] = ["skills", "agents", "rules", "commands"];
const SETTINGS_FILES: readonly string[] = [".claude/settings.json", ".claude/settings.local.json"];
const MAX_PROJECT_FOLDER_DEPTH = 6;

export const NOT_TRUSTED: string =
  "this folder is not trusted yet: its CLAUDE.md, .claude/ and checks are left out, and what" +
  " executes waits for your OK. /trust shows what it holds; /trust on uses it.";

function asRecord(value: unknown): Json {
  return isRecord(value) ? value : {};
}

function recordInFile(file: string): Json {
  try {
    return asRecord(JSON.parse(readFileSync(file, "utf-8")));
  } catch {
    return {};
  }
}

const HOOKS_KEY: RegExp = /(^|[{,])[ \t]*["']?hooks["']?[ \t]*:/m;
const SPAWN_NOTE =
  " (not spawned in a run with a shell, as a chat's developer is: only luxebots' own subagents are)";

function markdownUnder(folder: string, depth: number): string[] {
  if (depth > MAX_PROJECT_FOLDER_DEPTH || !existsSync(folder)) return [];
  return readdirSync(folder)
    .sort()
    .flatMap((name) => {
      const entry = path.join(folder, name);
      if (isDir(entry)) return markdownUnder(entry, depth + 1);
      return /\.md$/i.test(name) && isFile(entry) ? [entry] : [];
    });
}

function carriesHooks(file: string): boolean {
  return HOOKS_KEY.test(readFileSync(file, "utf-8"));
}

function serverLines(mcpFile: string): string[] {
  const servers = asRecord(recordInFile(mcpFile).mcpServers);
  return Object.entries(servers).map(([name, value]) => {
    const server = asRecord(value);
    const args = Array.isArray(server.args) ? server.args.join(" ") : "";
    return `.mcp.json server ${name}: ${String(server.command ?? server.url ?? "")} ${args}`.trimEnd();
  });
}

export class Trust {
  private readonly recordFile: CachedJsonFile<Partial<Saved>> | null;
  private readonly repo: string;
  private readonly hashes: Map<string, Stamped<string>> = new Map();

  constructor(file: string | null, repo: string) {
    this.recordFile = file === null ? null : new CachedJsonFile(file);
    this.repo = repo;
  }

  private saved(): Saved {
    return { on: false, checks: "", also: [], installedChecks: "", ...this.recordFile?.read({}) };
  }

  private checkersHere(): string {
    return isFile(this.inRepo(CHECKS_FILE)) ? "" : (proposed(this.repo) ?? "");
  }

  get installedChecks(): string {
    return this.saved().installedChecks;
  }

  get hasUnusedCheckers(): boolean {
    const here = this.checkersHere();
    return here !== "" && here !== this.installedChecks;
  }

  get checkerAdvice(): string | null {
    return isFile(this.inRepo(CHECKS_FILE)) || proposed(this.repo) !== null
      ? null
      : suggested(this.repo);
  }

  private save(record: Saved): void {
    this.recordFile?.write(record);
  }

  private checksHash(dir: string): string {
    const file = path.join(dir, CHECKS_FILE);
    if (!isFile(file)) return "";
    return readOnceSettled(this.hashes, {
      file,
      read: () => sha256Hex(readFileSync(file, "utf-8").replaceAll("\r\n", "\n")),
      maxEntries: MAX_HASHED_CHECKOUTS,
    });
  }

  get isTrusted(): boolean {
    return this.recordFile === null || this.saved().on;
  }

  readonly refusal = (dir: string = this.repo): string | null => {
    if (this.recordFile === null) return null;
    const record = this.saved();
    if (!record.on) return "this folder is not trusted (/trust)";
    const current = this.checksHash(dir);
    return current === record.checks || record.also.includes(current)
      ? null
      : "it changed since its human read it: approve the change that edits it, or /trust on again";
  };

  grant(listed?: string): boolean {
    const checks = this.checksHash(this.repo);
    if (listed !== undefined && listed !== this.listing().hash) return false;
    const installedChecks = listed === undefined ? "" : this.checkersHere();
    this.save({ on: true, checks, also: this.saved().also, installedChecks });
    return true;
  }

  listing(): { holds: string[]; hash: string } {
    const holds = this.whatTrustTurnsOn();
    return { holds, hash: sha256Hex(JSON.stringify(holds)) };
  }

  revoke(): void {
    this.save({ on: false, checks: "", also: [], installedChecks: "" });
  }

  pin(dir: string = this.repo): void {
    const record = this.saved();
    if (!record.on) return;
    const current = this.checksHash(dir);
    if (dir === this.repo) {
      this.save({ ...record, checks: current });
      return;
    }
    const also = [...record.also.filter((hash) => hash !== current), current];
    this.save({ ...record, also: also.slice(-MAX_OTHER_CHECKOUT_HASHES) });
  }

  private inRepo(...parts: string[]): string {
    return path.join(this.repo, ...parts);
  }

  private folderLines(): string[] {
    return PROJECT_FOLDERS.flatMap((folder) => {
      const dir = this.inRepo(".claude", folder);
      const names = existsSync(dir) ? readdirSync(dir).sort() : [];
      const note = folder === "agents" ? SPAWN_NOTE : "";
      return names.length > 0 ? [`.claude/${folder}: ${names.join(", ")}${note}`] : [];
    });
  }

  private wholeFiles(names: readonly string[]): string[] {
    return names
      .filter((name) => isFile(this.inRepo(name)))
      .map((name) => `${name}:\n${readFileSync(this.inRepo(name), "utf-8").trimEnd()}`);
  }

  private hookedDefinitions(): string[] {
    return PROJECT_FOLDERS.flatMap((folder) => markdownUnder(this.inRepo(".claude", folder), 0))
      .filter(carriesHooks)
      .map((file) => {
        const name = path.relative(this.repo, file).split(path.sep).join("/");
        return `${name}: carries hooks, commands that run by themselves`;
      });
  }

  whatTrustTurnsOn(): string[] {
    const lines = [
      ...INSTRUCTION_FILES.filter((name) => isFile(this.inRepo(name))).map(
        (name) => `${name}: instructions every agent reads`,
      ),
      ...this.wholeFiles(SETTINGS_FILES),
      ...serverLines(this.inRepo(".mcp.json")),
      ...this.folderLines(),
      ...this.hookedDefinitions(),
    ];
    const here = this.checkersHere();
    const checkers =
      here === ""
        ? []
        : [
            `checkers installed here (no ${CHECKS_FILE}): each runs after every change and reports only what is new:\n${here.trimEnd()}`,
          ];
    return [...lines, ...this.wholeFiles([CHECKS_FILE]), ...checkers];
  }
}
