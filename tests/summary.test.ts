/** What each column of a data file holds, counted by the app itself. */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { SummaryBody } from "../src/core/wire.ts";
import { summaryOf } from "../src/repo/summary.ts";
import { tmpDir } from "./support/helpers.ts";

const never = new AbortController().signal;

async function csv(text: string, signal = never): Promise<SummaryBody> {
  const at = path.join(tmpDir(), "t.csv");
  writeFileSync(at, text);
  const got = await summaryOf(at, "", signal);
  assert.ok(typeof got !== "string", String(got));
  return got;
}

test("test_each_column_is_told_by_what_most_of_its_cells_are_and_the_odd_ones_are_counted", async () => {
  const rows = Array.from({ length: 20 }, (_, i) =>
    [
      i === 3 ? "n/a" : i === 4 ? "" : `${i - 10}.50`,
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
    [num.kind, num.empty, num.odd, num.distinct, num.low, num.high],
    ["number", 1, 1, 19, "-10.50", "9.50"], // by value, not by its letters
  );
  assert.deepEqual([day.kind, day.low, day.high], ["date", "2026-01-01", "2026-01-20"]);
  assert.deepEqual([where.kind, where.distinct, where.top], ["text", 2, "North"]);
  assert.deepEqual([thousands.kind, thousands.high], ["number", "1,019"]);
  assert.equal(comma.kind, "text"); // 1.5 or 15: nobody can tell
  assert.deepEqual([none.kind, none.empty], ["empty", 20]);
});

test("test_short_and_long_rows_a_header_alone_and_a_reader_who_left", async () => {
  const { columns } = await csv("a,b\n1\n1,2,3\n");
  assert.deepEqual(
    columns.map((c) => c.empty),
    [0, 1, 1], // a cell that is not there is an empty one
  );
  assert.deepEqual(
    (await csv("a,b\n")).columns.map((c) => c.kind),
    ["empty", "empty"],
  );
  await assert.rejects(csv("a\n1\n", AbortSignal.abort()), { name: "AbortError" });
});

test("test_a_table_of_a_database_is_counted_as_its_file_of_text_would_be", async () => {
  const at = path.join(tmpDir(), "shop.db");
  const db = new DatabaseSync(at);
  db.exec("CREATE TABLE empty(x); CREATE TABLE sales(id INTEGER, city TEXT, big INTEGER)");
  const add = db.prepare("INSERT INTO sales VALUES (?, ?, ?)");
  db.exec("BEGIN");
  for (let i = 0; i < 5000; i++) add.run(i, i % 10 ? "Huế\n" : null, 2n ** 60n);
  db.exec("COMMIT");
  db.close();
  const got = (await summaryOf(at, "sales", never)) as SummaryBody;
  assert.equal(got.rows, 5000);
  assert.deepEqual(
    got.columns.map((c) => [c.kind, c.empty, c.distinct]),
    [
      ["number", 0, 5000],
      ["text", 500, 1],
      ["number", 0, 1],
    ],
  );
  assert.equal(got.columns[2].low, String(2n ** 60n)); // as it is stored, past what a number holds
  assert.equal(((await summaryOf(at, "", never)) as SummaryBody).rows, 0); // the first one by name
  writeFileSync(path.join(path.dirname(at), "no.db"), "text");
  assert.match(
    String(await summaryOf(path.join(path.dirname(at), "no.db"), "", never)),
    /not a SQLite/,
  );
});
