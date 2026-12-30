import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { CHECKS_FILE } from "../core/flow.ts";
import { isFile, type Json, sha256Hex } from "../std/compat.ts";
import { CachedJsonFile } from "./cache.ts";
import * as checks from "./checks.ts";

interface Saved {
  readonly on: boolean;
  readonly checks: string;
  readonly also: string[];
}

const MAX_OTHER_CHECKOUT_HASHES = 20;
const INSTRUCTION_FILES: readonly string[] = ["CLAUDE.md", ".claude/CLAUDE.md", "AGENTS.md"];
const PROJECT_FOLDERS: readonly string[] = ["skills", "agents", "rules"];

export const NOT_TRUSTED: string =
  "this folder is not trusted yet: its CLAUDE.md, .claude/ and checks are left out, and what" +
  " executes waits for your OK. /trust shows what it holds; /trust on uses it.";

function asRecord(value: unknown): Json {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};
}

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function recordInFile(file: string): Json {
  try {
    return asRecord(JSON.parse(readFileSync(file, "utf-8")));
  } catch {
    return {};
  }
}

function hookLines(settingsFile: string): string[] {
  const hooks = asRecord(recordInFile(settingsFile).hooks);
  return Object.entries(hooks).flatMap(([event, matchers]) =>
    asList(matchers)
      .flatMap((matcher) => asList(asRecord(matcher).hooks))
      .map((entry) => asRecord(entry).command)
      .filter((command) => typeof command === "string")
      .map((command) => `.claude/settings.json hook (${event}): ${command}`),
  );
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

  constructor(file: string | null, repo: string) {
    this.recordFile = file === null ? null : new CachedJsonFile(file);
    this.repo = repo;
    this.guardCheckout(repo);
  }

  guardCheckout(dir: string): void {
    if (this.recordFile !== null) checks.guard(dir, () => this.refusal(dir));
  }

  private saved(): Saved {
    return { on: false, checks: "", also: [], ...this.recordFile?.read({}) };
  }

  private save(record: Saved): void {
    this.recordFile?.write(record);
  }

  private checksHash(dir: string): string {
    const file = path.join(dir, CHECKS_FILE);
    return isFile(file) ? sha256Hex(readFileSync(file, "utf-8").replaceAll("\r\n", "\n")) : "";
  }

  get isTrusted(): boolean {
    return this.recordFile === null || this.saved().on;
  }

  refusal(dir: string = this.repo): string | null {
    if (this.recordFile === null) return null;
    const record = this.saved();
    if (!record.on) return "this folder is not trusted (/trust)";
    const current = this.checksHash(dir);
    return current === record.checks || record.also.includes(current)
      ? null
      : "it changed since its human read it: approve the change that edits it, or /trust on again";
  }

  set(isTrusted: boolean): void {
    this.save({
      on: isTrusted,
      checks: isTrusted ? this.checksHash(this.repo) : "",
      also: isTrusted ? this.saved().also : [],
    });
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
      return names.length > 0 ? [`.claude/${folder}: ${names.join(", ")}`] : [];
    });
  }

  whatTrustTurnsOn(): string[] {
    const lines = [
      ...INSTRUCTION_FILES.filter((name) => isFile(this.inRepo(name))).map(
        (name) => `${name}: instructions every agent reads`,
      ),
      ...hookLines(this.inRepo(".claude", "settings.json")),
      ...serverLines(this.inRepo(".mcp.json")),
      ...this.folderLines(),
    ];
    if (isFile(this.inRepo(CHECKS_FILE))) {
      lines.push(`${CHECKS_FILE}:\n${readFileSync(this.inRepo(CHECKS_FILE), "utf-8").trimEnd()}`);
    }
    return lines;
  }
}
