import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

// Inner -> outer. A module imports only from layers before its own. A module is one file
// (`<folder>/<file>`), or one whole package: files of a package may import each other.
const PACKAGES = new Set(["memory", "orchestrator", "server"]);
const LAYERS: Set<string>[] = [
  new Set([
    "std/aio",
    "std/compat",
    "std/csv",
    "std/xlsx",
    "std/difflib",
    "std/redact",
    "std/seal",
    "core/wire",
  ]),
  new Set(["core/secrets", "std/web_call", "std/proc"]),
  new Set([
    "std/processes",
    "repo/repo",
    "repo/undo",
    "repo/git_guard",
    "integrations/slack",
    "integrations/telegram",
    "integrations/discord",
    "integrations/slack_bot",
    "integrations/git_host",
    "std/toml",
    "core/flow",
    "core/release",
    "repo/widgets",
    "repo/sqlite",
    "mail/oauth",
    "mail/mime",
    "core/secrets_migration",
    "core/field_names_migration",
    "core/notes_journal",
  ]),
  new Set([
    "core/domain",
    "chat/change_slip",
    "core/home",
    "core/users",
    "std/background",
    "repo/checks",
    "brains/claude_cli",
    "repo/shadow",
    "repo/cochange",
    "repo/files",
    "repo/tables",
    "repo/erd",
    "repo/worktree",
    "core/git_config",
  ]),
  new Set([
    "brains/auth",
    "brains/brain",
    "brains/sessions",
    "core/settings",
    "repo/browser",
    "repo/pdf",
    "repo/summary",
    "memory",
    "mail/microsoft_graph",
    "mail/google",
    "core/uilog",
    "chat/analyses",
    "chat/canvas",
    "chat/changes",
    "chat/approvals",
    "chat/steering",
    "chat/fleet",
    "chat/originals",
    "chat/follow_up_queue",
    "chat/rewinds",
    "chat/seats",
    "chat/turns",
    "chat/turn_checks",
    "repo/trust",
    "repo/history",
    "core/mcp",
  ]),
  new Set([
    "brains/cli",
    "brains/claude_sdk",
    "brains/claude_values",
    "brains/claude_models",
    "brains/meter",
    "chat/copies",
    "repo/branches",
  ]),
  new Set(["brains/claude_trace", "brains/claude_prompt"]),
  new Set(["brains/claude_hooks"]),
  new Set(["brains/codex", "brains/claude", "brains/antigravity", "mail/source"]),
  new Set(["agents/agents", "mail/mailboxes", "mail/mail_store"]),
  new Set(["agents/lobby_agents"]),
  new Set([
    "agents/roster",
    "mail/inbox",
    "chat/watchdog",
    "chat/answer_check",
    "chat/chat_search",
  ]),
  new Set(["orchestrator"]),
  new Set(["chat/developer"]),
  new Set(["chat/humans"]),
  new Set([
    "chat/lobby",
    "chat/context",
    "chat/autoresearch",
    "reports/routines",
    "reports/retro",
    "reports/stats",
  ]),
  new Set(["server"]),
];
const RANK = new Map(LAYERS.flatMap((names, i) => [...names].map((n) => [n, i] as const)));
const SRC = path.resolve(import.meta.dirname, "..", "src");

/** The module the file at `src/<rel>` belongs to: its package, or itself; cli.ts is the ui layer. */
function moduleOf(rel: string): string {
  const [top, file] = rel.replace(/\.ts$/, "").split("/");
  if (top === "cli") return "server";
  return PACKAGES.has(top) ? top : `${top}/${file}`;
}

const IMPORT =
  /\b(?:import|export)\s+(?:type\s+)?[\w$*{},\s]*?\sfrom\s*["']([^"']+)["']|\bimport\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g;

/** The modules under `src` that the file imports. */
function importsOf(file: string, source: string): Set<string> {
  const found = new Set<string>();
  for (const m of source.matchAll(IMPORT)) {
    const spec = m[1] ?? m[2] ?? m[3];
    if (!spec.startsWith(".")) continue;
    const rel = path.relative(SRC, path.resolve(path.dirname(file), spec));
    if (rel.startsWith("..")) continue;
    found.add(moduleOf(rel.split(path.sep).join("/")));
  }
  return found;
}

function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? tsFiles(p) : e.name.endsWith(".ts") ? [p] : [];
  });
}

/** Layer violations of the file at `src/<rel>` whose text is `source`. */
function brokenImports(rel: string, source: string): string[] {
  const mine = moduleOf(rel);
  const rank = RANK.get(mine);
  assert.ok(rank !== undefined, `src/${rel} is in no layer: add it to LAYERS`);
  const broken: string[] = [];
  const deps = [...importsOf(path.join(SRC, rel), source)].filter((d) => d !== mine).sort();
  for (const dep of deps) {
    const depRank = RANK.get(dep);
    if ((depRank ?? LAYERS.length) >= rank) {
      broken.push(
        `src/${rel} (layer ${rank}) imports ${dep} (layer ${depRank ?? "?"}): move the shared piece into an inner layer, or have the outer layer pass it in`,
      );
    }
  }
  return broken;
}

test("test_an_inner_layer_never_imports_an_outer_one", () => {
  const broken = tsFiles(SRC).flatMap((file) =>
    brokenImports(path.relative(SRC, file).split(path.sep).join("/"), readFileSync(file, "utf8")),
  );
  assert.ok(broken.length === 0, broken.join("\n"));
});

test("test_cli_ts_is_in_the_ui_layer_it_may_import_ui_and_every_inner_layer_and_inner_modules_may_not_import_it", () => {
  assert.deepEqual(brokenImports("cli.ts", `import { s } from "./server/server.ts";`), []);
  assert.deepEqual(brokenImports("server/server.ts", `import { d } from "../core/domain.ts";`), []);
  assert.deepEqual(brokenImports("cli.ts", `import { d } from "./core/domain.ts";`), []);
  assert.equal(
    brokenImports("core/domain.ts", `import { s } from "../server/server.ts";`).length,
    1,
  );
  assert.equal(brokenImports("chat/lobby.ts", `import { c } from "../cli.ts";`).length, 1);
  // one folder is not one layer: a file may not import a later file of its own folder
  assert.equal(brokenImports("std/aio.ts", `import { b } from "./background.ts";`).length, 1);
  assert.deepEqual(brokenImports("memory/facts.ts", `import { t } from "./tools.ts";`), []);
});

test("test_the_import_scan_sees_static_type_re_export_side_effect_and_dynamic_imports_multi_line_too", () => {
  const file = path.join(SRC, "agents", "agents.ts");
  const source = `
    import { A } from "../brains/brain.ts";
    import type { B } from "../core/domain.ts";
    export { C } from "../orchestrator/state.ts";
    export * as D from "../chat/lobby.ts";
    import "../core/settings.ts";
    const m = await import("../server/server.ts");
    import {
      X,
      Y as Z,
    } from "../memory/index.ts";
    import fs from "node:fs";
    import z from "zod";
    export const f = () => 1;
  `;
  assert.deepEqual([...importsOf(file, source)].sort(), [
    "brains/brain",
    "chat/lobby",
    "core/domain",
    "core/settings",
    "memory",
    "orchestrator",
    "server",
  ]);
});
