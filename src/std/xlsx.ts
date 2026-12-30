/**
 * A reader of Excel workbooks (.xlsx, .xlsm): a sheet's rows as text, one after the other, so a large sheet is never held
 * whole. A workbook is a zip of XML files; both are read here as far as cells need it. A cell is what is stored in it: a
 * number unrounded, a date as `2026-04-01 09:30:00`, a formula's last result (its text when it has none).
 */
import { type FileHandle, open } from "node:fs/promises";
import { pipeline } from "node:stream";
import { createInflateRaw, inflateRawSync } from "node:zlib";

/** Why a workbook cannot be read, in words for a human. */
export class XlsxError extends Error {}

/** A file inside the zip: where its header is, and how it is packed. */
interface Entry {
  at: number;
  packed: number;
  method: number;
}

/** Who takes a sheet's rows: one it does not want is only counted (`pass`, with how many columns it reaches), which is ten times as fast. */
export interface RowSink {
  wants(): boolean;
  add(row: string[]): void;
  pass(wide: number): void;
}

/** How a number is shown: as itself, a date, a date with its time, or hours that go past a day. */
type Kind = "number" | "date" | "time" | "elapsed";

const NOT_A_WORKBOOK = "This file is not an Excel workbook that can be read here.";
const END = 0x06054b50; // the zip's end record
const ITEM = 0x02014b50; // one entry of its list
const LARGEST_PART = 64 * 1024 * 1024; // the largest file of the zip read at once (styles, the list of sheets)
const DAY = 86_400_000;

/** An element's opening tag with its attributes, then its content (undefined: it has none). A name may have a prefix (`x:row`). */
const element = (name: string): RegExp =>
  new RegExp(`<(?:\\w+:)?${name}(?=[\\s/>])([^>]*?)(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${name}>)`, "g");
/** An attribute's value in a tag's attributes. */
const attr = (name: string): RegExp =>
  new RegExp(`(?:^|\\s)(?:\\w+:)?${name}\\s*=\\s*["']([^"']*)`);

const [ROW, CELL, SI, VALUE, FORMULA, TEXT, PHONETIC] = [
  "row",
  "c",
  "si",
  "v",
  "f",
  "t",
  "rPh",
].map(element);
const [REF, TYPE, STYLE, NAME, ID, TARGET, FORMAT, CODE] = [
  "r",
  "t",
  "s",
  "name",
  "id",
  "Target",
  "numFmtId",
  "formatCode",
].map(attr);
const read = (re: RegExp, attrs: string): string => plain(re.exec(attrs)?.[1] ?? "");
const inner = (re: RegExp, xml: string): string | null => {
  re.lastIndex = 0;
  const m = re.exec(xml);
  return m === null ? null : (m[2] ?? "");
};

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** XML text as the text it stands for (and Excel's own `_x000D_`). */
function plain(s: string): string {
  const t = s.includes("&")
    ? s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
        if (name) return NAMED[name] ?? all;
        const code = hex ? Number.parseInt(hex, 16) : Number(dec);
        return code <= 0x10ffff ? String.fromCodePoint(code) : all;
      })
    : s;
  return t.includes("_x")
    ? t.replace(/_x([0-9a-f]{4})_/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
    : t;
}

/** The text of a string that may be in runs of several fonts, without the reading aids of East Asian text. */
const textOf = (xml: string): string =>
  [...xml.replace(PHONETIC, "").matchAll(TEXT)].map((m) => plain(m[2] ?? "")).join("");

/** `BC12` -> 54: the column, counted from 0; -1: the reference names none. */
function columnOf(ref: string): number {
  let n = 0;
  for (const c of ref) {
    const at = c.charCodeAt(0) - 64;
    if (at < 1 || at > 26) break;
    n = n * 26 + at;
  }
  return n - 1;
}

/** What a number format shows, by its id (Excel's own) or its code. */
function kindOf(id: number, code: string | undefined): Kind {
  if (code === undefined) {
    if (id === 46) return "elapsed";
    if ((id >= 18 && id <= 22) || id === 45 || id === 47) return "time";
    return (id >= 14 && id <= 17) || (id >= 27 && id <= 36) || (id >= 50 && id <= 58)
      ? "date"
      : "number";
  }
  if (/\[(h+|m+|s+)\]/i.test(code)) return "elapsed";
  const bare = code.replace(/"[^"]*"|\\.|_.|\*.|\[[^\]]*\]/g, "").split(";")[0];
  if (/general/i.test(bare) || !/[ymdhs]/i.test(bare)) return "number";
  return /[hs]/i.test(bare) ? "time" : "date";
}

const two = (n: number): string => String(n).padStart(2, "0");

/** The number `v` stored for a date (days since 1900, or 1904 on an old Mac) as text. */
function dateText(v: number, kind: Kind, from1904: boolean): string {
  if (kind === "elapsed") {
    const s = Math.round(Math.abs(v) * 86_400);
    return `${v < 0 ? "-" : ""}${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
  }
  // Excel counts a 29 February 1900 that never was: the days before it are one less
  const days = from1904 ? v + 1462 : v > 0 && v < 60 ? v + 1 : v;
  const at = new Date(Math.round((days - 25_569) * DAY));
  if (v < 0 || Number.isNaN(at.getTime())) return String(v);
  const [day, time] = at.toISOString().split("T");
  const clock = time.replace(/(\.000)?Z$/, "");
  if (v < 1 && !from1904) return clock; // a time of no day
  return kind === "date" && clock === "00:00:00" ? day : `${day} ${clock}`;
}

/** The files of the zip `file` by name, from the list at its end. */
async function entriesOf(file: FileHandle): Promise<Map<string, Entry>> {
  const { size } = await file.stat();
  const take = async (from: number, length: number): Promise<Buffer> => {
    const b = Buffer.alloc(length);
    const { bytesRead } = await file.read(b, 0, length, from);
    return b.subarray(0, bytesRead);
  };
  const head = await take(0, 8);
  if (head.toString("hex") === "d0cf11e0a1b11ae1")
    throw new XlsxError(
      "This is an old Excel file (.xls) or one with a password. Save it as .xlsx without a password to see it here.",
    );
  const tail = await take(Math.max(0, size - 65_557), Math.min(size, 65_557)); // a comment may follow the record
  let at = tail.length - 22;
  while (at >= 0 && tail.readUInt32LE(at) !== END) at--;
  if (at < 0) throw new XlsxError(NOT_A_WORKBOOK);
  const [length, from] = [tail.readUInt32LE(at + 12), tail.readUInt32LE(at + 16)];
  if (from + length > size) throw new XlsxError(NOT_A_WORKBOOK);
  const list = await take(from, length);
  const found = new Map<string, Entry>();
  for (let i = 0; i + 46 <= list.length && list.readUInt32LE(i) === ITEM; ) {
    const name = list.readUInt16LE(i + 28);
    found.set(list.toString("utf-8", i + 46, i + 46 + name), {
      method: list.readUInt16LE(i + 10),
      packed: list.readUInt32LE(i + 20),
      at: list.readUInt32LE(i + 42),
    });
    i += 46 + name + list.readUInt16LE(i + 30) + list.readUInt16LE(i + 32);
  }
  return found;
}

export class Workbook {
  /** the names of its sheets, in their order */
  readonly sheets: string[] = [];
  private readonly file: FileHandle;
  private readonly entries: Map<string, Entry>;
  /** a sheet's file in the zip, by its name */
  private readonly parts = new Map<string, string>();
  private from1904 = false;
  private kinds: Kind[] | null = null;
  /** the texts the cells share, as XML until one is shown */
  private strings: string[] | null = null;

  private constructor(file: FileHandle, entries: Map<string, Entry>) {
    this.file = file;
    this.entries = entries;
  }

  /** `fn` with the workbook at `file`, which is closed after it. */
  static async with<T>(file: string, fn: (book: Workbook) => Promise<T>): Promise<T> {
    const handle = await open(file);
    try {
      const book = new Workbook(handle, await entriesOf(handle));
      await book.list();
      return await fn(book);
    } finally {
      await handle.close();
    }
  }

  private async list(): Promise<void> {
    const xml = await this.part("xl/workbook.xml");
    const links = await this.part("xl/_rels/workbook.xml.rels");
    if (xml === null || links === null) throw new XlsxError(NOT_A_WORKBOOK);
    this.from1904 = /date1904\s*=\s*["'](1|true)/.test(xml);
    const targets = new Map(
      [...links.matchAll(element("Relationship"))].map((m) => [
        read(/(?:^|\s)Id\s*=\s*["']([^"']*)/, m[1]),
        read(TARGET, m[1]),
      ]),
    );
    for (const m of xml.matchAll(element("sheet"))) {
      const target = targets.get(read(ID, m[1])) ?? "";
      const part = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
      if (!/worksheets\//.test(part) || !this.entries.has(part)) continue; // a chart on a sheet of its own has no cells
      const name = read(NAME, m[1]);
      this.sheets.push(name);
      this.parts.set(name, part);
    }
    if (this.sheets.length === 0) throw new XlsxError("This workbook has no sheet with cells.");
  }

  /**
   * The rows of `sheet`, in order, from the first that holds something: an empty one between two others is a row, those
   * after the last are none.
   */
  async rows(sheet: string, to: RowSink): Promise<void> {
    const part = this.parts.get(sheet);
    if (part === undefined) throw new XlsxError(`This workbook has no sheet ${sheet}.`);
    this.kinds ??= await this.styles();
    if (this.strings === null) {
      const strings: string[] = [];
      await this.each("xl/sharedStrings.xml", "si", SI, (_, xml) => strings.push(xml));
      this.strings = strings;
    }
    let last = 0; // the number of the last row that held something
    let at = 0;
    await this.each(part, "row", ROW, (attrs, xml) => {
      at = Number(read(REF, attrs)) || at + 1;
      const end = xml.lastIndexOf("c>"); // the last cell that holds something is closed here
      if (end < 0) return;
      if (last > 0) for (let gap = last + 1; gap < at; gap++) to.add([]);
      last = at;
      if (to.wants()) to.add(this.cells(xml));
      else {
        const ref = xml.lastIndexOf(' r="', end);
        to.pass(ref < 0 ? 0 : columnOf(xml.slice(ref + 4, ref + 8)) + 1);
      }
    });
  }

  private cells(xml: string): string[] {
    const row: string[] = [];
    let at = -1;
    for (const m of xml.matchAll(CELL)) {
      const named = columnOf(read(REF, m[1]));
      at = named >= 0 ? named : at + 1;
      if (m[2] === undefined) continue;
      while (row.length < at) row.push("");
      row[at] = this.cell(m[1], m[2]);
    }
    return row;
  }

  private cell(attrs: string, xml: string): string {
    const type = read(TYPE, attrs);
    if (type === "inlineStr") return textOf(xml);
    const v = inner(VALUE, xml);
    if (v === null || v === "") {
      const formula = inner(FORMULA, xml);
      return formula ? `=${plain(formula)}` : "";
    }
    if (type === "s") return textOf(this.strings?.[Number(v)] ?? "");
    if (type === "b") return v === "1" ? "TRUE" : "FALSE";
    if (type !== "" && type !== "n") return plain(v); // a formula's text, an error, an ISO date
    const n = Number(v);
    if (Number.isNaN(n)) return v;
    const kind = this.kinds?.[Number(read(STYLE, attrs) || 0)] ?? "number";
    return kind === "number" ? String(n) : dateText(n, kind, this.from1904);
  }

  /** What each cell style shows a number as. */
  private async styles(): Promise<Kind[]> {
    const xml = (await this.part("xl/styles.xml")) ?? "";
    const codes = new Map(
      [...xml.matchAll(element("numFmt"))].map((m) => [
        Number(read(FORMAT, m[1])),
        read(CODE, m[1]),
      ]),
    );
    const of = inner(element("cellXfs"), xml) ?? "";
    return [...of.matchAll(element("xf"))].map((m) => {
      const id = Number(read(FORMAT, m[1]));
      return kindOf(id, codes.get(id));
    });
  }

  /** Where the packed bytes of `e` begin: its own header may be longer than the list says. */
  private async start(e: Entry): Promise<number> {
    const b = Buffer.alloc(30);
    await this.file.read(b, 0, 30, e.at);
    return e.at + 30 + b.readUInt16LE(26) + b.readUInt16LE(28);
  }

  /** A small file of the zip as text; null: there is none. */
  private async part(name: string): Promise<string | null> {
    const e = this.entries.get(name);
    if (e === undefined) return null;
    if (e.packed > LARGEST_PART) throw new XlsxError(NOT_A_WORKBOOK);
    const b = Buffer.alloc(e.packed);
    await this.file.read(b, 0, e.packed, await this.start(e));
    return (e.method === 0 ? b : inflateRawSync(b, { maxOutputLength: LARGEST_PART })).toString(
      "utf-8",
    );
  }

  /** Each element `tag` (`re` finds it) of a file of the zip, which is unpacked piece by piece: `on` gets its attributes and its content. */
  private async each(
    name: string,
    tag: string,
    re: RegExp,
    on: (attrs: string, xml: string) => void,
  ): Promise<void> {
    const e = this.entries.get(name);
    if (e === undefined) return;
    if (e.packed === 0) return;
    const start = await this.start(e);
    const raw = this.file.createReadStream({
      start,
      end: start + e.packed - 1,
      autoClose: false,
      highWaterMark: 1 << 18,
    });
    // a broken file ends the loop below with its error
    const text =
      e.method === 0 ? raw : pipeline(raw, createInflateRaw({ chunkSize: 1 << 18 }), () => {});
    text.setEncoding("utf-8");
    let held = "";
    let close = "";
    const take = (xml: string) => {
      for (const m of xml.matchAll(re)) on(m[1], m[2] ?? "");
    };
    for await (const chunk of text) {
      held += chunk;
      close ||= `</${/<(\w+:)?(?:worksheet|sst)[\s>]/.exec(held)?.[1] ?? ""}${tag}>`;
      const cut = held.lastIndexOf(close);
      if (cut < 0) continue;
      take(held.slice(0, cut + close.length));
      held = held.slice(cut + close.length);
    }
    take(held);
  }
}
