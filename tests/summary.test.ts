import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { SummaryBody } from "../src/core/wire.ts";
import { summaryOf } from "../src/repo/summary.ts";
import { temporaryFolder } from "./support/helpers.ts";

const never: AbortSignal = new AbortController().signal;

async function csv(text: string, signal: AbortSignal = never): Promise<SummaryBody> {
  const file = path.join(temporaryFolder(), "t.csv");
  writeFileSync(file, text);
  const summary = await summaryOf(file, "", signal);
  assert.ok(typeof summary !== "string", String(summary));
  return summary;
}

function numberCell(row: number): string {
  if (row === 3) return "n/a";
  return row === 4 ? "" : `${row - 10}.50`;
}

test("test_each_column_is_told_by_what_most_of_its_cells_are_and_the_odd_ones_are_counted", async () => {
  const rows = Array.from({ length: 20 }, (_, i) =>
    [
      numberCell(i),
      `2026-01-${String(20 - i).padStart(2, "0")}`,
      i % 3 ? "North" : "South",
      `"1,${String(i).padStart(3, "0")}"`,
      '"1,5"',
      "",
    ].join(","),
  );
  const { rows: total, columns } = await csv(
    `num,day,where,thousands,comma,none\n${rows.join("\n")}\n`,
  );
  assert.equal(total, 20);
  const [num, day, where, thousands, comma, none] = columns;
  assert.deepEqual(
    [num.kind, num.empty, num.unparsable, num.distinct, num.minimum, num.maximum],
    ["number", 1, 1, 19, "-10.50", "9.50"],
    "numbers are ranged by value, not by their letters",
  );
  assert.deepEqual([day.kind, day.minimum, day.maximum], ["date", "2026-01-01", "2026-01-20"]);
  assert.deepEqual([where.kind, where.distinct, where.mostCommon], ["text", 2, "North"]);
  assert.deepEqual([thousands.kind, thousands.maximum], ["number", "1,019"]);
  assert.equal(comma.kind, "text", "1,5 may be 1.5 or 15: nobody can tell");
  assert.deepEqual([none.kind, none.empty], ["empty", 20]);
});

test("test_short_and_long_rows_a_header_alone_and_a_reader_who_left", async () => {
  const { columns } = await csv("a,b\n1\n1,2,3\n");
  assert.deepEqual(
    columns.map((c) => c.empty),
    [0, 1, 1],
    "a cell that is not there is an empty one",
  );
  assert.deepEqual(
    (await csv("a,b\n")).columns.map((c) => c.kind),
    ["empty", "empty"],
  );
  await assert.rejects(csv("a\n1\n", AbortSignal.abort()), { name: "AbortError" });
});

test("test_a_table_of_a_database_is_counted_as_its_file_of_text_would_be", async () => {
  const file = path.join(temporaryFolder(), "shop.db");
  const database = new DatabaseSync(file);
  database.exec("CREATE TABLE empty(x); CREATE TABLE sales(id INTEGER, city TEXT, big INTEGER)");
  const insert = database.prepare("INSERT INTO sales VALUES (?, ?, ?)");
  database.exec("BEGIN");
  for (let i = 0; i < 5000; i++) insert.run(i, i % 10 ? "Huế\n" : null, 2n ** 60n);
  database.exec("COMMIT");
  database.close();
  const summary = (await summaryOf(file, "sales", never)) as SummaryBody;
  assert.equal(summary.rows, 5000);
  assert.deepEqual(
    summary.columns.map((c) => [c.kind, c.empty, c.distinct]),
    [
      ["number", 0, 5000],
      ["text", 500, 1],
      ["number", 0, 1],
    ],
  );
  assert.equal(
    summary.columns[2].minimum,
    String(2n ** 60n),
    "as it is stored, past what a number holds",
  );
  const unnamed = (await summaryOf(file, "", never)) as SummaryBody;
  assert.equal(unnamed.rows, 0, "without a sheet it is the first table by name");
  writeFileSync(path.join(path.dirname(file), "no.db"), "text");
  assert.match(
    String(await summaryOf(path.join(path.dirname(file), "no.db"), "", never)),
    /not a SQLite/,
  );
});
