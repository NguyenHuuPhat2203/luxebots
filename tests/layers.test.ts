import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

// Inner -> outer. A module imports only from layers before its own;
// modules of one package (orchestrator, ui) may import each other.
const LAYERS: Set<string>[] = [
  new Set(["aio", "compat", "difflib", "wire"]),
  new Set([
    "repo",
    "undo",
    "slack",
    "telegram",
    "discord",
    "slack_bot",
    "toml",
    "proc",
    "flow",
    "widgets",
    "oauth",
    "mime",
  ]),
  new Set(["domain", "home", "users", "background", "checks", "auth", "shadow"]),
  new Set([
    "brain",
    "sessions",
    "settings",
    "browser",
    "memory",
    "graph",
    "google",
    "uilog",
    "changes",
    "approvals",
    "steering",
    "queue",
    "turn_checks",
  ]),
  new Set(["codex", "claude", "memory_tools", "memory_export", "mail_source"]),
  new Set(["agents", "mailboxes"]),
  new Set(["roster", "inbox"]),
  new Set(["orchestrator"]),
  new Set(["lobby", "context", "routines", "retro", "stats"]),
  new Set(["ui"]),
];
const RANK = new Map(LAYERS.flatMap((names, i) => [...names].map((n) => [n, i] as const)));
const SRC = path.resolve(import.meta.dirname, "..", "src");

/** The module a first path segment under `src` belongs to: cli.ts is the ui layer. */
function moduleOf(top: string): string {
  const name = top.replace(/\.ts$/, "");
  return name === "cli" ? "ui" : name;
}

const IMPORT =
  /\b(?:import|export)\s+(?:type\s+)?[\w$*{},\s]*?\sfrom\s*["']([^"']+)["']|\bimport\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g;

/** Top-level names under `src` that the file imports. */
function importsOf(file: string, source: string): Set<string> {
  const found = new Set<string>();
  for (const m of source.matchAll(IMPORT)) {
    const spec = m[1] ?? m[2] ?? m[3];
    if (!spec.startsWith(".")) continue;
    const rel = path.relative(SRC, path.resolve(path.dirname(file), spec));
    if (rel.startsWith("..")) continue;
    found.add(moduleOf(rel.split(path.sep)[0]));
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
  const mine = moduleOf(rel.split("/")[0]);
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
  assert.deepEqual(brokenImports("cli.ts", `import { s } from "./ui/server.ts";`), []);
  assert.deepEqual(brokenImports("ui/server.ts", `import { d } from "./domain.ts";`), []);
  assert.deepEqual(brokenImports("cli.ts", `import { d } from "./domain.ts";`), []);
  assert.equal(brokenImports("domain.ts", `import { s } from "./ui/server.ts";`).length, 1);
  assert.equal(brokenImports("lobby.ts", `import { c } from "./cli.ts";`).length, 1);
});

test("test_the_import_scan_sees_static_type_re_export_side_effect_and_dynamic_imports_multi_line_too", () => {
  const file = path.join(SRC, "agents.ts");
  const source = `
    import { A } from "./brain.ts";
    import type { B } from "./domain.ts";
    export { C } from "./orchestrator/state.ts";
    export * as D from "./lobby.ts";
    import "./settings.ts";
    const m = await import("./ui/server.ts");
    import {
      X,
      Y as Z,
    } from "./memory.ts";
    import fs from "node:fs";
    import z from "zod";
    export const f = () => 1;
  `;
  assert.deepEqual([...importsOf(file, source)].sort(), [
    "brain",
    "domain",
    "lobby",
    "memory",
    "orchestrator",
    "settings",
    "ui",
  ]);
});
