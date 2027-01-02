import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const PACKAGES = new Set(["std", "memory", "orchestrator", "server"]);
const LAYERS: Set<string>[] = [
  new Set(["core/defaults", "core/plan_rules", "core/wire", "repo/file_kinds", "std"]),
  new Set([
    "agents/model_output",
    "chat/figure_formats",
    "core/secrets",
    "integrations/chat_transport",
    "integrations/git_contract",
    "repo/cache",
  ]),
  new Set([
    "chat/figure_edits",
    "core/field_names_migration",
    "core/flow",
    "core/notes_journal",
    "core/release",
    "core/secrets_migration",
    "integrations/discord",
    "integrations/fake_git_host",
    "integrations/git_api",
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
  ]),
  new Set([
    "brains/claude_cli",
    "chat/change_slip",
    "chat/change_store",
    "core/domain",
    "core/home",
    "core/users",
    "integrations/github_host",
    "integrations/gitlab_host",
    "repo/checks",
    "repo/cochange",
    "repo/erd",
    "repo/files",
    "repo/shadow",
    "repo/tables",
  ]),
  new Set([
    "brains/auth",
    "brains/brain",
    "brains/sessions",
    "chat/agent_picks",
    "chat/analyses",
    "chat/approvals",
    "chat/fleet",
    "chat/metrics",
    "chat/follow_up_queue",
    "chat/open_change",
    "chat/originals",
    "chat/rewinds",
    "chat/seats",
    "chat/shell_windows",
    "chat/show_figure",
    "chat/steering",
    "chat/turn_checks",
    "chat/turns",
    "core/mcp",
    "core/settings",
    "core/uilog",
    "integrations/git_host",
    "mail/google",
    "mail/microsoft_graph",
    "memory",
    "repo/browser",
    "repo/pdf",
    "repo/summary",
    "repo/trust",
  ]),
  new Set([
    "brains/claude_models",
    "brains/claude_sdk",
    "brains/claude_values",
    "brains/cli",
    "brains/meter",
    "chat/canvas",
    "chat/changes",
    "chat/turn_reader",
    "core/git_config",
    "repo/worktree",
  ]),
  new Set([
    "brains/claude_prompt",
    "brains/claude_trace",
    "chat/copies",
    "chat/data_guard",
    "repo/history",
  ]),
  new Set(["brains/claude_hooks", "repo/branches"]),
  new Set(["brains/antigravity", "brains/claude", "brains/codex", "mail/source"]),
  new Set(["agents/agents", "mail/mail_store", "mail/mailboxes"]),
  new Set(["agents/lobby_agents", "mail/inbox_config", "mail/mail_listing"]),
  new Set([
    "agents/roster",
    "chat/answer_check",
    "chat/challenge",
    "chat/chat_search",
    "chat/watchdog",
    "mail/inbox",
  ]),
  new Set(["chat/developer_memory", "chat/message_routing", "orchestrator"]),
  new Set([
    "chat/department_answers",
    "chat/developer_checks",
    "chat/gate_answers",
    "chat/side_questions",
    "chat/turn_aftermath",
  ]),
  new Set(["chat/developer"]),
  new Set([
    "chat/autoresearch",
    "chat/context",
    "chat/humans",
    "reports/retro",
    "reports/routines",
    "reports/stats",
  ]),
  new Set(["chat/lobby"]),
  new Set(["server"]),
];
const RANK: Map<string, number> = new Map(
  LAYERS.flatMap((names, layer) => [...names].map((name) => [name, layer] as const)),
);
const SRC: string = path.resolve(import.meta.dirname, "..", "src");

function moduleOf(pathInSrc: string): string {
  const [folder, file] = pathInSrc.replace(/\.ts$/, "").split("/");
  if (folder === "cli") return "server";
  return PACKAGES.has(folder) ? folder : `${folder}/${file}`;
}

const IMPORT: RegExp =
  /\b(?:import|export)\s+(?:type\s+)?[\w$*{},\s]*?\sfrom\s*["']([^"']+)["']|\bimport\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g;

function importedModules(file: string, source: string): Set<string> {
  const found = new Set<string>();
  for (const match of source.matchAll(IMPORT)) {
    const specifier: string = match[1] ?? match[2] ?? match[3];
    if (!specifier.startsWith(".")) continue;
    const pathInSrc: string = path.relative(SRC, path.resolve(path.dirname(file), specifier));
    if (pathInSrc.startsWith("..")) continue;
    found.add(moduleOf(pathInSrc.split(path.sep).join("/")));
  }
  return found;
}

function typeScriptFiles(folder: string, endings: readonly string[] = [".ts"]): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry): string[] => {
    const entryPath: string = path.join(folder, entry.name);
    if (entry.isDirectory()) return typeScriptFiles(entryPath, endings);
    return endings.some((ending) => entry.name.endsWith(ending)) ? [entryPath] : [];
  });
}

function brokenImports(pathInSrc: string, source: string): string[] {
  const importer: string = moduleOf(pathInSrc);
  const rank: number | undefined = RANK.get(importer);
  assert.ok(rank !== undefined, `src/${pathInSrc} is in no layer: add it to LAYERS`);
  const imported: string[] = [...importedModules(path.join(SRC, pathInSrc), source)]
    .filter((name) => name !== importer)
    .sort();
  return imported.flatMap((name): string[] => {
    const importedRank: number | undefined = RANK.get(name);
    if ((importedRank ?? LAYERS.length) < rank) return [];
    return [
      `src/${pathInSrc} (layer ${rank + 1}) imports ${name} (layer ${importedRank === undefined ? "?" : importedRank + 1}): move the shared piece into an inner layer, or have the outer layer pass it in`,
    ];
  });
}

test("test_an_inner_layer_never_imports_an_outer_one", () => {
  const broken: string[] = typeScriptFiles(SRC).flatMap((file) =>
    brokenImports(path.relative(SRC, file).split(path.sep).join("/"), readFileSync(file, "utf8")),
  );
  assert.ok(broken.length === 0, broken.join("\n"));
});

test("test_the_page_shares_only_the_wire_types_and_the_plan_rules_with_the_server_and_those_import_nothing", () => {
  const shared: readonly string[] = ["core/wire", "core/plan_rules"];
  const page: string = path.resolve(import.meta.dirname, "..", "ui", "src");
  const strays: string[] = typeScriptFiles(page, [".ts", ".tsx"]).flatMap((file) =>
    [...importedModules(file, readFileSync(file, "utf8"))]
      .filter((name) => !shared.includes(name))
      .map(
        (name) =>
          `ui/src/${path.relative(page, file).split(path.sep).join("/")} imports ${name}: the page is built without the server's packages, so what both share goes into core/wire.ts or core/plan_rules.ts`,
      ),
  );
  assert.deepEqual(strays, []);
  for (const name of shared) {
    const source: string = readFileSync(path.join(SRC, `${name}.ts`), "utf8");
    assert.deepEqual(
      [...source.matchAll(IMPORT)].map((match) => match[0]),
      [],
    );
  }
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
  assert.equal(
    brokenImports("core/flow.ts", `import { d } from "./domain.ts";`).length,
    1,
    "one folder is not one layer: a file may not import a later file of its own folder",
  );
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
  assert.deepEqual([...importedModules(file, source)].sort(), [
    "brains/brain",
    "chat/lobby",
    "core/domain",
    "core/settings",
    "memory",
    "orchestrator",
    "server",
  ]);
});
