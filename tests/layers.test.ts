import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

// Inner -> outer. A module imports only from layers before its own. A module is one file
// (`<folder>/<file>`), or one whole package: files of a package may import each other.
const PACKAGES = new Set(["memory", "orchestrator", "server"]);
const LAYERS: Set<string>[] = [
  new Set([
    "core/wire",
    "std/aio",
    "std/compat",
    "std/csv",
    "std/difflib",
    "std/redact",
    "std/seal",
    "std/xlsx",
    "std/stored_files",
  ]),
  new Set([
    "core/secrets",
    "std/proc",
    "std/web_call",
    "agents/model_output",
    "chat/figure_formats",
    "integrations/chat_transport",
    "integrations/git_contract",
    "repo/cache",
  ]),
  new Set([
    "core/field_names_migration",
    "core/flow",
    "core/notes_journal",
    "core/release",
    "core/secrets_migration",
    "integrations/discord",
    "integrations/slack",
    "integrations/slack_bot",
    "integrations/telegram",
    "mail/mime",
    "mail/oauth",
    "repo/git_guard",
    "repo/repo",
    "repo/sqlite",
    "repo/undo",
    "repo/widgets",
    "std/processes",
    "std/toml",
    "chat/figure_edits",
    "integrations/fake_git_host",
    "integrations/git_api",
  ]),
  new Set([
    "brains/claude_cli",
    "chat/change_slip",
    "core/domain",
    "core/home",
    "core/users",
    "repo/checks",
    "repo/cochange",
    "repo/erd",
    "repo/files",
    "repo/shadow",
    "repo/tables",
    "std/background",
    "chat/change_store",
    "integrations/github_host",
    "integrations/gitlab_host",
  ]),
  new Set([
    "integrations/git_host",
    "brains/auth",
    "brains/brain",
    "brains/sessions",
    "chat/analyses",
    "chat/approvals",
    "chat/fleet",
    "chat/follow_up_queue",
    "chat/originals",
    "chat/rewinds",
    "chat/seats",
    "chat/steering",
    "chat/turn_checks",
    "chat/turns",
    "core/mcp",
    "core/settings",
    "core/uilog",
    "mail/google",
    "mail/microsoft_graph",
    "memory",
    "repo/browser",
    "repo/pdf",
    "repo/summary",
    "repo/trust",
    "chat/open_change",
    "chat/shell_windows",
    "chat/show_figure",
  ]),
  new Set([
    "core/git_config",
    "repo/worktree",
    "chat/canvas",
    "chat/changes",
    "brains/claude_models",
    "brains/claude_sdk",
    "brains/claude_values",
    "brains/cli",
    "brains/meter",
    "chat/turn_reader",
  ]),
  new Set([
    "repo/history",
    "chat/copies",
    "brains/claude_prompt",
    "brains/claude_trace",
    "chat/data_guard",
  ]),
  new Set(["repo/branches", "brains/claude_hooks"]),
  new Set(["brains/antigravity", "brains/claude", "brains/codex", "mail/source"]),
  new Set(["agents/agents", "mail/mail_store", "mail/mailboxes"]),
  new Set(["agents/lobby_agents", "mail/inbox_config", "mail/mail_listing"]),
  new Set([
    "agents/roster",
    "chat/answer_check",
    "chat/chat_search",
    "chat/watchdog",
    "mail/inbox",
  ]),
  new Set(["orchestrator", "chat/developer_memory", "chat/message_routing"]),
  new Set([
    "chat/department_answers",
    "chat/developer_checks",
    "chat/gate_answers",
    "chat/side_questions",
    "chat/turn_aftermath",
  ]),
  new Set(["chat/developer"]),
  new Set([
    "chat/humans",
    "chat/autoresearch",
    "chat/context",
    "reports/retro",
    "reports/routines",
    "reports/stats",
  ]),
  new Set(["chat/lobby"]),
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
