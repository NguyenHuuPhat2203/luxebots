import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { CanvasBody, ErdBody } from "../src/core/wire.ts";
import { erd } from "../src/repo/erd.ts";
import { shapeOf } from "../src/repo/sqlite.ts";
import { personalApp, startServer, temporaryFolder } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";
import { CHAT, ScriptedWriter } from "./support/writer.ts";

async function drawn(sql: string): Promise<{ lines: string[]; keysOnly: boolean }> {
  const file = path.join(temporaryFolder(), "t.db");
  const database = new DatabaseSync(file);
  database.exec(sql);
  database.close();
  const tables = await shapeOf(file);
  assert.ok(typeof tables !== "string", String(tables));
  const { source, keysOnly } = erd(tables);
  return { lines: source.split("\n").map((l) => l.trim()), keysOnly };
}

test("test_an_erd_has_the_keys_a_database_declares_and_marks_what_only_the_names_suggest", async () => {
  const { lines } = await drawn(`
    CREATE TABLE tbl_categories (id INTEGER PRIMARY KEY, "tên \`x\`" DOUBLE PRECISION NOT NULL, loose);
    CREATE TABLE products (sku TEXT PRIMARY KEY, categoryId INTEGER, code TEXT UNIQUE);
    CREATE TABLE Orders (id INTEGER PRIMARY KEY);
    CREATE TABLE lines (order_id INTEGER REFERENCES orders, sku TEXT NOT NULL, n INTEGER, PRIMARY KEY (order_id, n));
    CREATE TABLE notes (order_id INTEGER, n INTEGER, paid INTEGER, product_id INTEGER, FOREIGN KEY (order_id, n) REFERENCES lines (order_id, n));
    CREATE TABLE bills (order_id INTEGER PRIMARY KEY REFERENCES Orders (id), gone_id INTEGER REFERENCES gone (id));
    CREATE VIEW v AS SELECT 1 AS category_id;`);
  const box = lines.indexOf('"tbl_categories" {');
  assert.deepEqual(lines.slice(box + 1, box + 4), [
    "INTEGER `id` PK",
    "DOUBLE_PRECISION `tên 'x'`",
    "any `loose`",
  ]);
  assert.ok(lines.includes("TEXT `code` UK"));
  assert.ok(!lines.some((l) => l.startsWith('"v"')));
  assert.deepEqual(
    lines.filter((l) => l.includes(" : ")).sort(),
    [
      '"Orders" ||--o{ "lines" : "order_id"',
      '"Orders" ||--o| "bills" : "order_id"',
      '"lines" |o--o{ "notes" : "order_id, n"',
      '"products" ||..o{ "lines" : "sku (guess)"',
      '"tbl_categories" |o..o{ "products" : "categoryId (guess)"',
    ],
    "a key that is the other table's key is at most one; a number column never guesses a text key or a table that is not there",
  );
});

test("test_an_erd_of_too_many_columns_has_only_those_that_lead_somewhere", async () => {
  const wide = Array.from({ length: 200 }, (_, i) => `c${i} TEXT`).join(", ");
  const { lines, keysOnly } = await drawn(`
    CREATE TABLE a (id INTEGER PRIMARY KEY, ${wide});
    CREATE TABLE b (a_id INTEGER, ${wide});
    CREATE TABLE c (x TEXT);`);
  assert.ok(keysOnly);
  assert.deepEqual(lines, [
    ...["erDiagram", '"a" {', "INTEGER `id` PK", "}", '"b" {', "INTEGER `a_id`", "}", '"c"'],
    ...['"a" |o..o{ "b" : "a_id (guess)"', ""],
  ]);
});

test("test_the_erd_of_a_file_goes_on_the_canvas_of_its_chat_and_again_only_when_it_changed", async () => {
  freshHome();
  const dir = temporaryFolder();
  const repo = path.join(dir, "repo");
  mkdirSync(repo);
  const database = new DatabaseSync(path.join(repo, "shop.db"));
  const { app } = personalApp(dir, new ScriptedWriter(repo), { repo });
  const server = await startServer(app);
  const draw = async (
    file: string,
  ): Promise<{ status: number; body: ErdBody & { error?: string } }> => {
    const query = new URLSearchParams({ chat: CHAT, file });
    const reply = await fetch(`${server.url}/api/code/erd?${query}`, { method: "POST" });
    return { status: reply.status, body: (await reply.json()) as ErdBody & { error?: string } };
  };
  const figures = async (): Promise<CanvasBody["figures"]> =>
    ((await (await fetch(`${server.url}/api/canvas`)).json()) as CanvasBody).figures;
  try {
    assert.equal((await draw("gone.db")).status, 404);
    database.exec("PRAGMA user_version = 1");
    const none = await draw("shop.db");
    assert.deepEqual([none.status, none.body.error], [409, "This database has no tables."]);
    database.exec("CREATE TABLE a (id INTEGER PRIMARY KEY)");
    const { url } = (await draw("shop.db")).body;
    assert.equal((await draw("shop.db")).body.url, url);
    const [figure, ...more] = await figures();
    assert.deepEqual(
      [figure.title, figure.kind, figure.chat, figure.data, figure.url, more.length],
      ["ERD of shop.db", "diagram", CHAT, ["shop.db"], url, 0],
    );
    assert.match(await (await fetch(server.url + url)).text(), /^erDiagram\n {2}"a" \{/);
    database.exec("CREATE TABLE b (id INTEGER PRIMARY KEY)");
    await draw("shop.db");
    assert.equal((await figures()).length, 2);
  } finally {
    database.close();
    await server.close();
  }
});
