import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { deflateRawSync, gzipSync } from "node:zlib";
import { PARQUET_COMPRESSORS, readTable, type Table } from "../src/repo/tables.ts";
import { temporaryFolder } from "./support/helpers.ts";

const LOCAL_EXTRA_FIELD_BYTES: number = 4;

function zip(files: Record<string, string>, stored: readonly string[] = []): Buffer {
  const parts: Buffer[] = [];
  const list: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const method = stored.includes(name) ? 0 : 8;
    const data = method === 0 ? Buffer.from(text) : deflateRawSync(text);
    const own = Buffer.alloc(30);
    own.writeUInt32LE(0x04034b50, 0);
    own.writeUInt16LE(method, 8);
    own.writeUInt16LE(name.length, 26);
    own.writeUInt16LE(LOCAL_EXTRA_FIELD_BYTES, 28);
    const item = Buffer.alloc(46);
    item.writeUInt32LE(0x02014b50, 0);
    item.writeUInt16LE(method, 10);
    item.writeUInt32LE(data.length, 20);
    item.writeUInt16LE(name.length, 28);
    item.writeUInt32LE(offset, 42);
    const extraOnlyInLocalHeader = Buffer.alloc(LOCAL_EXTRA_FIELD_BYTES);
    const whole = Buffer.concat([own, Buffer.from(name), extraOnlyInLocalHeader, data]);
    parts.push(whole);
    list.push(item, Buffer.from(name));
    offset += whole.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt32LE(Buffer.concat(list).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...list, end]);
}

const BOOK = {
  "xl/workbook.xml":
    '<workbook xmlns:r="r"><sheets><sheet name="S &amp; T" sheetId="1" r:id="rId1"/><sheet name="Chart" sheetId="2" r:id="rId2"/><sheet name="Two" sheetId="3" r:id="rId3"/></sheets></workbook>',
  "xl/_rels/workbook.xml.rels":
    '<Relationships><Relationship Id="rId1" Target="worksheets/one.xml"/><Relationship Id="rId2" Target="chartsheets/c.xml"/><Relationship Target="/xl/worksheets/two.xml" Id="rId3"/></Relationships>',
  "xl/styles.xml":
    '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="&quot;day&quot; yyyy\\-mm\\-dd"/><numFmt numFmtId="165" formatCode="[h]:mm"/><numFmt numFmtId="166" formatCode="0.0&quot; days&quot;"/></numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164" fontId="1"><alignment/></xf><xf numFmtId="22"/><xf numFmtId="165"/><xf numFmtId="166"/></cellXfs></styleSheet>',
  "xl/sharedStrings.xml":
    "<sst><si><t>when</t></si><si><r><t>Hà </t></r><r><rPr/><t>Nội</t></r><rPh><t>no</t></rPh></si><si/><si><t>a &lt; b_x000D_ &#233;</t></si></sst>",
  "xl/worksheets/one.xml": `<worksheet><cols><col min="1"/></cols><sheetData>
<row r="2"><c r="A2" s="1"/></row>
<row r="3"><c r="A3" t="s"><v>0</v></c><c r="C3" t="inlineStr"><is><t>where</t></is></c></row>
<row r="4"><c r="A4" s="1"><v>46113</v></c><c r="B4" s="3"><v>46113.395833333336</v></c><c r="C4" t="s"><v>1</v></c></row>
<row r="5"><c r="A5" s="2"><v>15</v></c><c r="B5" s="3"><v>0.5</v></c><c r="C5" t="s"><v>3</v></c></row>
<row r="8"><c r="A8" s="4"><v>1.25</v></c><c r="B8" s="5"><v>0.30000000000000004</v></c><c r="C8" t="b"><v>1</v></c><c r="D8" t="e"><v>#N/A</v></c><c r="AB8" t="str"><f>A1&amp;"x"</f><v>x</v></c></row>
<row r="9"><c r="A9"><f>SUM(A1:A2)</f></c></row>
<row r="90"><c r="A90" s="1"/></row>
</sheetData></worksheet>`,
  "xl/worksheets/two.xml":
    "<x:worksheet><x:sheetData><x:row><x:c><x:v>1</x:v></x:c><x:c><x:v>2</x:v></x:c></x:row><x:row/><x:row><x:c/><x:c><x:v>3</x:v></x:c></x:row></x:sheetData></x:worksheet>",
};

test("test_a_workbook_is_read_by_its_sheets_as_what_its_cells_hold", async () => {
  const dir = temporaryFolder();
  const file = path.join(dir, "book.xlsx");
  const unpackedFromAnotherWriter = ["xl/worksheets/two.xml"];
  writeFileSync(file, zip(BOOK, unpackedFromAnotherWriter));
  const read = async (from: number, count: number, sheet: string = ""): Promise<Table> =>
    (await readTable(file, { from, count, sheet })) as Table;
  const all = await read(0, 100);
  assert.deepEqual(
    [all.sheets, all.sheet],
    [["S & T", "Two"], "S & T"],
    "a chart's sheet has no cells",
  );
  assert.equal(all.columns.length, 28, "as far as the widest row reaches");
  assert.deepEqual(all.columns.slice(0, 4), ["when", "", "where", ""]);
  assert.deepEqual(all.rows.slice(0, 2), [
    ["2026-04-01", "2026-04-01 09:30:00", "Hà Nội"],
    ["1900-01-15", "12:00:00", "a < b\r é"],
  ]);
  assert.deepEqual(all.rows.slice(2, 4), [[], []], "empty rows between two others count");
  assert.deepEqual(all.rows[4].slice(0, 4), ["30:00:00", "0.30000000000000004", "TRUE", "#N/A"]);
  assert.equal(all.rows[4][27], "x");
  assert.deepEqual(all.rows[5], ["=SUM(A1:A2)"], "a formula is never calculated");
  assert.equal(all.total, 6);
  for (let i = 0; i <= 6; i++)
    assert.deepEqual(
      await read(i, 1),
      { ...all, rows: all.rows.slice(i, i + 1) },
      `the rows that are only counted count the same: from ${i}`,
    );

  const two = await read(0, 10, "Two");
  assert.deepEqual([two.columns, two.rows, two.sheet], [["1", "2"], [[], ["", "3"]], "Two"]);
  assert.equal((await read(0, 10, "gone")).sheet, "S & T");

  const dates1904Book = {
    ...BOOK,
    "xl/workbook.xml": BOOK["xl/workbook.xml"].replace(
      "<sheets>",
      '<workbookPr date1904="1"/><sheets>',
    ),
  };
  writeFileSync(file, zip(dates1904Book));
  const oldMacDate = (await read(0, 1)).rows[0][0];
  assert.equal(oldMacDate, "2030-04-02", "Excel on an old Mac counted from 1904");
  const whole = zip(BOOK);
  for (const [bytes, why] of [
    [whole.subarray(0, 900), /not an Excel workbook/],
    [Buffer.from(""), /not an Excel workbook/],
    [Buffer.from("d0cf11e0a1b11ae1", "hex"), /old Excel file.*password/],
    [zip({ "a.txt": "x" }), /not an Excel workbook/],
    [
      Buffer.concat([whole.subarray(0, 60), Buffer.alloc(40, 1), whole.subarray(100)]),
      /could not be read/,
    ],
  ] as const) {
    writeFileSync(file, bytes);
    assert.match(String(await readTable(file, { from: 0, count: 1 })), why);
  }
});

const PYARROW_ZSTD_PARQUET: Buffer = Buffer.from(
  "UEFSMRUGFRQVFFwVBhUCFQYVABUEFQASHAAAAAMFQFAAAP////8VBhUkFSRcFQYVAhUGFQAVBBUAEhwAAAADA/qWUrpi" +
    "TgYAwL3w//////8VBhU0FTRcFQYVABUGFQAVBBUAEhwAAAAGAQAAil14RWMBAgAAAAAAAAADAAAAAAAAABUGFRQVFFwV" +
    "BhUEFQYVABUGFQQSHAAAAAYAAwcAAQAAAGEVBhUYFRhcFQYVAhUGFQAVBBUAEhwAAAADBQIAAAAAAQAAAAAVBBmMNQAY" +
    "BnNjaGVtYRUKABUCJQIYA2RheSUMTGwAAAAVBCUCGAJhdCUUTIwSHCwAAAAAABUEJQIYAW4ANQIYBHRhZ3MVAhUGTDwA" +
    "AAA1BBgEbGlzdBUCABUMJQIYB2VsZW1lbnQlAEwcAAAAFQwlAhgDcmF3ABYGGRwZXCYAHBUCGSUGABkYA2RheRUMFgYW" +
    "RBZEJghJHBUAFQAVAgA8KQYZJgIEAAAAJgAcFQQZJQYAGRgCYXQVDBYGFlQWVCZMSRwVABUAFQIAPCkGGSYCBAAAACYA" +
    "HBUEGSUGABkYAW4VDBYGFmQWZCagAUkcFQAVABUCADwpBhkmAAYAAAAmABwVDBklBgAZOAR0YWdzBGxpc3QHZWxlbWVu" +
    "dBUMFgYWRBZEJoQCSRwVABUAFQIAPBYCGSYGABlGAgIAAgAAACYAHBUMGSUGABkYA3JhdxUMFgYWSBZIJsgCSRwVABUA" +
    "FQIAPBYEGQYZJgIEAAAAFogDFgYmCBaIAwAoIHBhcnF1ZXQtY3BwLWFycm93IHZlcnNpb24gMjcuMC4wGVwcAAAcAAAc" +
    "AAAcAAAcAAAArgEAAFBBUjE=",
  "base64",
);

test("test_a_parquet_file_is_read_where_the_page_is", async () => {
  const file = path.join(temporaryFolder(), "t.parquet");
  writeFileSync(file, PYARROW_ZSTD_PARQUET);
  const all = (await readTable(file, { from: 0, count: 10 })) as Table;
  assert.deepEqual(all, {
    columns: ["day", "at", "n", "tags", "raw"],
    rows: [
      ["2026-04-01", "2026-04-01 09:30:00.000250", "100000000000000000", '["a"]', "(bytes)"],
      ["", "1969-12-31 23:59:59", "2", "[]", ""],
      ["1969-12-31", "", "3", "", ""],
    ],
    total: 3,
  });
  assert.deepEqual(await readTable(file, { from: 2, count: 10 }), {
    ...all,
    rows: all.rows.slice(2),
  });
  assert.deepEqual(await readTable(file, { from: 5, count: 10 }), { ...all, rows: [] });
  writeFileSync(file, PYARROW_ZSTD_PARQUET.subarray(0, 300));
  assert.match(String(await readTable(file, { from: 0, count: 1 })), /could not be read/);
});

test("test_a_sqlite_file_is_read_by_its_tables_and_nothing_is_written_beside_it", async () => {
  const dir = temporaryFolder();
  const file = path.join(dir, "shop #1.db");
  const database = new DatabaseSync(file);
  database.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE "odd ""name" (id INTEGER PRIMARY KEY, big INTEGER, note TEXT, raw BLOB);
    INSERT INTO "odd ""name" VALUES (1, 9007199254740993, 'Hà Nội', x'01'), (2, NULL, '', NULL), (3, 1.5, 'c', NULL);
    CREATE TABLE a (x);
    CREATE VIRTUAL TABLE words USING fts5(body);
    CREATE VIEW twice AS SELECT id, id FROM "odd ""name";
    CREATE VIEW endless AS WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c) SELECT n FROM c;`);
  const read = async (from: number, count: number, sheet: string = ""): Promise<Table> =>
    (await readTable(file, { from, count, sheet })) as Table;
  const all = await read(0, 100, 'odd "name');
  assert.deepEqual(
    all,
    {
      columns: ["id", "big", "note", "raw"],
      rows: [
        ["1", "9007199254740993", "Hà Nội", "(bytes)"],
        ["2", "", "", ""],
        ["3", "1.5", "c", ""],
      ],
      total: 3,
      sheets: ["a", 'odd "name', "words", "endless", "twice"],
      sheet: 'odd "name',
    },
    "no table of SQLite's own, nor the search's",
  );
  database.close();
  assert.deepEqual(readdirSync(dir), ["shop #1.db"]);
  const bytes = readFileSync(file);
  assert.deepEqual((await read(1, 1, 'odd "name')).rows, all.rows.slice(1, 2));
  assert.deepEqual((await read(0, 1, "twice")).rows, [["1", "1"]]);
  assert.deepEqual([(await read(0, 1, "gone")).sheet, (await read(0, 1)).rows], ["a", []]);
  assert.deepEqual(
    readdirSync(dir),
    ["shop #1.db"],
    "a plain reader of a WAL database would leave two files beside it",
  );
  assert.ok(readFileSync(file).equals(bytes));

  writeFileSync(file, bytes.subarray(0, 5000));
  assert.match(String(await readTable(file, { from: 0, count: 1 })), /could not be read/);
  writeFileSync(file, "Berkeley, or a password");
  assert.match(
    String(await readTable(file, { from: 0, count: 1 })),
    /not a SQLite database, or it is encrypted/,
  );
  new DatabaseSync(path.join(dir, "new.db")).exec("PRAGMA user_version = 1");
  assert.match(
    String(await readTable(path.join(dir, "new.db"), { from: 0, count: 1 })),
    /has no tables/,
  );
});

const oneSheet = (rows: string, strings = "<sst/>"): Buffer =>
  zip({
    "xl/workbook.xml":
      '<workbook xmlns:r="r"><sheets><sheet name="One" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="rId1" Target="worksheets/one.xml"/></Relationships>',
    "xl/sharedStrings.xml": strings,
    "xl/worksheets/one.xml": `<worksheet><sheetData>${rows}</sheetData></worksheet>`,
  });

test("test_a_small_workbook_that_claims_a_huge_sheet_is_refused_at_once", async () => {
  const file = path.join(temporaryFolder(), "bomb.xlsx");
  const cell = '<c r="A1"><v>1</v></c>';
  for (const rows of [
    `<row r="1">${cell}</row><row r="999999999999">${cell}</row>`,
    `<row r="1">${cell}</row><row r="1048577">${cell}</row>`,
    '<row r="1"><c r="ZZZZZZZ1"><v>1</v></c></row>',
    '<row r="1"><c r="XFE1"><v>1</v></c></row>',
    `<row r="1"><c r="A1"><v>${"1".repeat(17 * 1024 * 1024)}</v></c></row>`,
    `<row r="1"><c r="A1"><v>${"1".repeat(8 * 1024 * 1024)}</v></c></row>`,
  ]) {
    writeFileSync(file, oneSheet(rows));
    const started = performance.now();
    assert.match(
      String(await readTable(file, { from: 0, count: 5 })),
      /holds more than can be read/,
    );
    assert.ok(performance.now() - started < 3000, rows.slice(0, 80));
  }
});

test("test_rows_that_are_never_closed_are_read_in_time_that_grows_with_their_number", async () => {
  const file = path.join(temporaryFolder(), "open.xlsx");
  writeFileSync(file, oneSheet("<row>".repeat(100_000) + "<row ".repeat(100_000)));
  const started = performance.now();
  await readTable(file, { from: 0, count: 5 });
  assert.ok(performance.now() - started < 3000);
});

test("test_a_parquet_page_is_not_unpacked_past_the_size_it_declares", () => {
  const packed = gzipSync(Buffer.alloc(1 << 20));
  assert.throws(() => PARQUET_COMPRESSORS.GZIP?.(packed, 1024), /larger than/i);
});
