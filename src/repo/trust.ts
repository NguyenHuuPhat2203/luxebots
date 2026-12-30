/**
 * Whether its human trusts a repo, kept in the project's state folder: never in the repo, whose
 * files cannot say it of themselves. A repo that is not trusted decides nothing by its own
 * files: its CLAUDE.md and `.claude/` are not loaded, its checks file declares nothing
 * (`checks.guard`), and what executes waits for a human (the lobby asks). Trust is for the
 * checks file as it was read: giving it pins the file's hash, and so does a human's approval of
 * a change that edits it; an edit nobody approved leaves it unread until one of the two.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { CHECKS_FILE } from "../core/flow.ts";
import { isFile, type Json, readJson, sha256Hex, writeJson } from "../std/compat.ts";
import * as checks from "./checks.ts";

interface Saved {
  on: boolean;
  /** sha256 of the checks file as its human read it; "" when the repo had none */
  checks: string;
  /** the same of the checks files a human approved in another checkout of the repo (`pin`) */
  also: string[];
}

/** How many hashes of `Saved.also` are kept: the newest ones. */
const MAX_OTHER_CHECKOUT_HASHES = 20;

/** What a chat's owner hears of a repo nobody trusted yet. */
export const NOT_TRUSTED =
  "this folder is not trusted yet: its CLAUDE.md, .claude/ and checks are left out, and what" +
  " executes waits for your OK. /trust shows what it holds; /trust on uses it.";

/** A JSON file's object, or `{}` when it has none or does not parse: `holds` only names what is there. */
function objectIn(file: string): Json {
  try {
    const d: unknown = JSON.parse(readFileSync(file, "utf-8"));
    return d !== null && typeof d === "object" && !Array.isArray(d) ? (d as Json) : {};
  } catch {
    return {};
  }
}

const dict = (x: unknown): Json =>
  x !== null && typeof x === "object" && !Array.isArray(x) ? (x as Json) : {};

export class Trust {
  private readonly file: string | null;
  private readonly repo: string;

  /**
   * `file`: where the answer is kept; null: nothing here to trust, so it is always on (a company
   * server's project, whose repo is on its user's machine). From now on the repo's checks file
   * loads only while `why` has nothing to say.
   */
  constructor(file: string | null, repo: string) {
    this.file = file;
    this.repo = repo;
    this.covers(repo);
  }

  /**
   * `dir` is another checkout of the repo (a feature's git worktree): its checks file loads
   * only while `why(dir)` has nothing to say. Its files come from a branch, which is not what
   * the human read in the repo.
   */
  covers(dir: string): void {
    if (this.file !== null) checks.guard(dir, () => this.why(dir));
  }

  private saved(): Saved {
    const none: Saved = { on: false, checks: "", also: [] };
    return this.file === null ? none : { ...none, ...readJson<Partial<Saved>>(this.file, {}) };
  }

  private save(s: Saved): void {
    if (this.file === null) return;
    writeJson(this.file, s);
  }

  /**
   * The hash of the checks file of `dir` as it is now; "" when it has none. Line endings do
   * not count: git may check the same file out with other ones in another checkout.
   */
  private now(dir = this.repo): string {
    const file = path.join(dir, CHECKS_FILE);
    return isFile(file) ? sha256Hex(readFileSync(file, "utf-8").replaceAll("\r\n", "\n")) : "";
  }

  get on(): boolean {
    return this.file === null || this.saved().on;
  }

  /** Why nothing the checks file of `dir` (the repo, or a checkout `covers` named) declares counts now, or null. */
  why(dir = this.repo): string | null {
    if (this.file === null) return null;
    const s = this.saved();
    if (!s.on) return "this folder is not trusted (/trust)";
    const now = this.now(dir);
    return now === s.checks || s.also.includes(now)
      ? null
      : "it changed since its human read it: approve the change that edits it, or /trust on again";
  }

  /** Trust given (the checks file as it is now is the one read) or taken back. */
  set(on: boolean): void {
    this.save({ on, checks: on ? this.now() : "", also: on ? this.saved().also : [] });
  }

  /**
   * A human approved a change that edits the checks file: it is the one read now. `dir`: the
   * checkout the change was made in, when it is not the repo.
   */
  pin(dir = this.repo): void {
    const s = this.saved();
    if (!s.on) return;
    const now = this.now(dir);
    this.save(
      dir === this.repo
        ? { ...s, checks: now }
        : {
            ...s,
            also: [...s.also.filter((h) => h !== now), now].slice(-MAX_OTHER_CHECKOUT_HASHES),
          },
    );
  }

  /**
   * What the repo holds that trust turns on, one line each, for the human about to give it:
   * the instructions an agent would read, and every command that would run on its own.
   */
  holds(): string[] {
    const at = (...parts: string[]) => path.join(this.repo, ...parts);
    const out: string[] = [];
    for (const name of ["CLAUDE.md", ".claude/CLAUDE.md", "AGENTS.md"]) {
      if (isFile(at(name))) out.push(`${name}: instructions every agent reads`);
    }
    const hooks = dict(objectIn(at(".claude", "settings.json")).hooks);
    for (const [event, matchers] of Object.entries(hooks)) {
      for (const m of Array.isArray(matchers) ? matchers : []) {
        const list = dict(m).hooks;
        for (const h of Array.isArray(list) ? list : []) {
          const command = dict(h).command;
          if (typeof command === "string")
            out.push(`.claude/settings.json hook (${event}): ${command}`);
        }
      }
    }
    for (const [name, server] of Object.entries(dict(objectIn(at(".mcp.json")).mcpServers))) {
      const s = dict(server);
      const args = Array.isArray(s.args) ? s.args.join(" ") : "";
      out.push(`.mcp.json server ${name}: ${String(s.command ?? s.url ?? "")} ${args}`.trimEnd());
    }
    for (const folder of ["skills", "agents", "rules"]) {
      const dir = at(".claude", folder);
      const names = existsSync(dir) ? readdirSync(dir).sort() : [];
      if (names.length > 0) out.push(`.claude/${folder}: ${names.join(", ")}`);
    }
    if (isFile(at(CHECKS_FILE))) {
      out.push(`${CHECKS_FILE}:\n${readFileSync(at(CHECKS_FILE), "utf-8").trimEnd()}`);
    }
    return out;
  }
}
