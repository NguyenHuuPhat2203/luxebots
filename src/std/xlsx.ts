import { type FileHandle, open } from "node:fs/promises";
import { pipeline, type Readable } from "node:stream";
import { createInflateRaw, inflateRawSync } from "node:zlib";

export class XlsxError extends Error {}

interface ZipEntry {
  headerOffset: number;
  packedSize: number;
  method: number;
}

export interface RowSink {
  isWanted(): boolean;
  add(row: string[]): void;
  skip(wide: number): void;
}

type NumberFormatKind = "number" | "date" | "time" | "elapsed";

const NOT_A_WORKBOOK: string = "This file is not an Excel workbook that can be read here.";
const OLE_SIGNATURE: string = "d0cf11e0a1b11ae1";
const END_RECORD_SIGNATURE: number = 0x06054b50;
const END_RECORD_SIZE: number = 22;
const END_RECORD_SEARCH_BYTES: number = END_RECORD_SIZE + 0xffff;
const CENTRAL_ENTRY_SIGNATURE: number = 0x02014b50;
const CENTRAL_ENTRY_SIZE: number = 46;
const LOCAL_HEADER_SIZE: number = 30;
const STORED_METHOD: number = 0;
const MAX_WHOLE_PART_BYTES: number = 64 * 1024 * 1024;
const MAX_SHEET_ROWS: number = 1_048_576;
const MAX_SHEET_COLUMNS: number = 16_384;
const MAX_ELEMENT_CHARS: number = 4 * 1024 * 1024;
const MAX_SHARED_STRING_CHARS: number = 128 * 1024 * 1024;
const SHARED_STRING_OVERHEAD_CHARS: number = 16;
const TOO_LARGE: string = "This workbook holds more than can be read here.";
const STREAM_CHUNK_BYTES: number = 1 << 18;
const MS_PER_DAY: number = 86_400_000;
const SECONDS_PER_DAY: number = 86_400;
const EXCEL_UNIX_EPOCH_SERIAL: number = 25_569;
const MAC_1904_OFFSET_DAYS: number = 1462;
const FAKE_LEAP_DAY_SERIAL: number = 60;
const HIGHEST_CODE_POINT: number = 0x10ffff;

const BUILTIN_FORMAT_RANGES: readonly {
  first: number;
  last: number;
  kind: NumberFormatKind;
}[] = [
  { first: 14, last: 17, kind: "date" },
  { first: 18, last: 22, kind: "time" },
  { first: 27, last: 36, kind: "date" },
  { first: 45, last: 45, kind: "time" },
  { first: 46, last: 46, kind: "elapsed" },
  { first: 47, last: 47, kind: "time" },
  { first: 50, last: 58, kind: "date" },
];

const element = (name: string): RegExp =>
  new RegExp(
    `<(?:\\w+:)?${name}(?=[\\s/>])([^<>]*?)(?:/>|>((?:[^<]|<(?!(?:\\w+:)?${name}[\\s/>]))*?)</(?:\\w+:)?${name}>)`,
    "g",
  );
const attribute = (name: string): RegExp =>
  new RegExp(`(?:^|\\s)(?:\\w+:)?${name}\\s*=\\s*["']([^"']*)`);

const ROW: RegExp = element("row");
const CELL: RegExp = element("c");
const STRING_ITEM: RegExp = element("si");
const VALUE: RegExp = element("v");
const FORMULA: RegExp = element("f");
const TEXT_RUN: RegExp = element("t");
const PHONETIC: RegExp = element("rPh");
const RELATIONSHIP: RegExp = element("Relationship");
const SHEET: RegExp = element("sheet");
const NUMBER_FORMAT: RegExp = element("numFmt");
const CELL_FORMATS: RegExp = element("cellXfs");
const CELL_FORMAT: RegExp = element("xf");

const REFERENCE: RegExp = attribute("r");
const TYPE: RegExp = attribute("t");
const STYLE: RegExp = attribute("s");
const NAME: RegExp = attribute("name");
const RELATION_ID: RegExp = attribute("id");
const PLAIN_ID: RegExp = /(?:^|\s)Id\s*=\s*["']([^"']*)/;
const TARGET: RegExp = attribute("Target");
const FORMAT_ID: RegExp = attribute("numFmtId");
const FORMAT_CODE: RegExp = attribute("formatCode");

const attributeValue = (pattern: RegExp, attributes: string): string =>
  xmlText(pattern.exec(attributes)?.[1] ?? "");

function elementContent(pattern: RegExp, xml: string): string | null {
  pattern.lastIndex = 0;
  const match = pattern.exec(xml);
  return match === null ? null : (match[2] ?? "");
}

const NAMED_ENTITIES: ReadonlyMap<string, string> = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
]);

function decodedEntity(all: string, hex: string, decimal: string, name: string): string {
  if (name) return NAMED_ENTITIES.get(name) ?? all;
  const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
  return code <= HIGHEST_CODE_POINT ? String.fromCodePoint(code) : all;
}

function xmlText(xml: string): string {
  const decoded = xml.includes("&")
    ? xml.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, decodedEntity)
    : xml;
  return decoded.includes("_x")
    ? decoded.replace(/_x([0-9a-f]{4})_/gi, (_, hex: string): string =>
        String.fromCharCode(Number.parseInt(hex, 16)),
      )
    : decoded;
}

const stringItemText = (xml: string): string =>
  [...xml.replace(PHONETIC, "").matchAll(TEXT_RUN)].map((run) => xmlText(run[2] ?? "")).join("");

function columnOf(reference: string): number {
  let column = 0;
  for (const character of reference) {
    const letter = character.charCodeAt(0) - 64;
    if (letter < 1 || letter > 26) break;
    column = column * 26 + letter;
  }
  return column - 1;
}

function builtinKindOf(id: number): NumberFormatKind {
  const range = BUILTIN_FORMAT_RANGES.find(({ first, last }) => id >= first && id <= last);
  return range?.kind ?? "number";
}

function kindOfCode(code: string): NumberFormatKind {
  if (/\[(h+|m+|s+)\]/i.test(code)) return "elapsed";
  const bare = code.replace(/"[^"]*"|\\.|_.|\*.|\[[^\]]*\]/g, "").split(";")[0];
  if (/general/i.test(bare) || !/[ymdhs]/i.test(bare)) return "number";
  return /[hs]/i.test(bare) ? "time" : "date";
}

const twoDigits = (value: number): string => String(value).padStart(2, "0");

function elapsedText(days: number): string {
  const seconds = Math.round(Math.abs(days) * SECONDS_PER_DAY);
  const sign = days < 0 ? "-" : "";
  const hours = twoDigits(Math.floor(seconds / 3600));
  const minutes = twoDigits(Math.floor(seconds / 60) % 60);
  return `${sign}${hours}:${minutes}:${twoDigits(seconds % 60)}`;
}

function daysSince1900(serial: number, isFrom1904: boolean): number {
  if (isFrom1904) return serial + MAC_1904_OFFSET_DAYS;
  return serial > 0 && serial < FAKE_LEAP_DAY_SERIAL ? serial + 1 : serial;
}

function dateText(serial: number, kind: NumberFormatKind, isFrom1904: boolean): string {
  if (kind === "elapsed") return elapsedText(serial);
  const days = daysSince1900(serial, isFrom1904);
  const date = new Date(Math.round((days - EXCEL_UNIX_EPOCH_SERIAL) * MS_PER_DAY));
  if (serial < 0 || Number.isNaN(date.getTime())) return String(serial);
  const [day, time] = date.toISOString().split("T");
  const clock = time.replace(/(\.000)?Z$/, "");
  if (serial < 1 && !isFrom1904) return clock;
  return kind === "date" && clock === "00:00:00" ? day : `${day} ${clock}`;
}

async function readAt(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const bytes = Buffer.alloc(length);
  const { bytesRead } = await file.read(bytes, 0, length, position);
  return bytes.subarray(0, bytesRead);
}

async function centralDirectory(file: FileHandle, size: number): Promise<Buffer> {
  const tailLength = Math.min(size, END_RECORD_SEARCH_BYTES);
  const tail = await readAt(file, size - tailLength, tailLength);
  let end = tail.length - END_RECORD_SIZE;
  while (end >= 0 && tail.readUInt32LE(end) !== END_RECORD_SIGNATURE) end--;
  if (end < 0) throw new XlsxError(NOT_A_WORKBOOK);
  const length = tail.readUInt32LE(end + 12);
  const offset = tail.readUInt32LE(end + 16);
  if (offset + length > size) throw new XlsxError(NOT_A_WORKBOOK);
  return readAt(file, offset, length);
}

function listedEntries(list: Buffer): Map<string, ZipEntry> {
  const entries = new Map<string, ZipEntry>();
  let i = 0;
  while (i + CENTRAL_ENTRY_SIZE <= list.length) {
    if (list.readUInt32LE(i) !== CENTRAL_ENTRY_SIGNATURE) break;
    const nameStart = i + CENTRAL_ENTRY_SIZE;
    const nameLength = list.readUInt16LE(i + 28);
    entries.set(list.toString("utf-8", nameStart, nameStart + nameLength), {
      method: list.readUInt16LE(i + 10),
      packedSize: list.readUInt32LE(i + 20),
      headerOffset: list.readUInt32LE(i + 42),
    });
    i = nameStart + nameLength + list.readUInt16LE(i + 30) + list.readUInt16LE(i + 32);
  }
  return entries;
}

async function entriesOf(file: FileHandle): Promise<Map<string, ZipEntry>> {
  const { size } = await file.stat();
  const head = await readAt(file, 0, OLE_SIGNATURE.length / 2);
  if (head.toString("hex") === OLE_SIGNATURE)
    throw new XlsxError(
      "This is an old Excel file (.xls) or one with a password. Save it as .xlsx without a password to see it here.",
    );
  return listedEntries(await centralDirectory(file, size));
}

function relationshipTargets(links: string): Map<string, string> {
  return new Map(
    [...links.matchAll(RELATIONSHIP)].map((match) => [
      attributeValue(PLAIN_ID, match[1]),
      attributeValue(TARGET, match[1]),
    ]),
  );
}

async function takeElements(
  text: Readable,
  tag: string,
  take: (xml: string) => void,
): Promise<void> {
  let held = "";
  let closingTag = "";
  for await (const chunk of text) {
    held += chunk;
    closingTag ||= `</${/<(\w+:)?(?:worksheet|sst)[\s>]/.exec(held)?.[1] ?? ""}${tag}>`;
    const cut = held.lastIndexOf(closingTag);
    if (held.length - Math.max(cut, 0) > MAX_ELEMENT_CHARS) throw new XlsxError(TOO_LARGE);
    if (cut < 0) continue;
    take(held.slice(0, cut + closingTag.length));
    held = held.slice(cut + closingTag.length);
  }
  take(held);
}

interface ElementQuery {
  readonly tag: string;
  readonly pattern: RegExp;
}

function ignoreFailure(): void {}

export class Workbook {
  readonly sheets: string[] = [];
  private readonly file: FileHandle;
  private readonly entries: Map<string, ZipEntry>;
  private readonly partBySheet: Map<string, string> = new Map<string, string>();
  private isFrom1904: boolean = false;
  private kindByStyle: NumberFormatKind[] | null = null;
  private sharedStrings: string[] | null = null;

  private constructor(file: FileHandle, entries: Map<string, ZipEntry>) {
    this.file = file;
    this.entries = entries;
  }

  static async use<Result>(
    file: string,
    use: (book: Workbook) => Promise<Result>,
  ): Promise<Result> {
    const handle = await open(file);
    try {
      const book = new Workbook(handle, await entriesOf(handle));
      await book.listSheets();
      return await use(book);
    } finally {
      await handle.close();
    }
  }

  private async listSheets(): Promise<void> {
    const xml = await this.part("xl/workbook.xml");
    const links = await this.part("xl/_rels/workbook.xml.rels");
    if (xml === null || links === null) throw new XlsxError(NOT_A_WORKBOOK);
    this.isFrom1904 = /date1904\s*=\s*["'](1|true)/.test(xml);
    const targets = relationshipTargets(links);
    for (const match of xml.matchAll(SHEET)) this.addSheet(match[1], targets);
    if (this.sheets.length === 0) throw new XlsxError("This workbook has no sheet with cells.");
  }

  private addSheet(attributes: string, targets: ReadonlyMap<string, string>): void {
    const target = targets.get(attributeValue(RELATION_ID, attributes)) ?? "";
    const part = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
    if (!/worksheets\//.test(part) || !this.entries.has(part)) return;
    const name = attributeValue(NAME, attributes);
    this.sheets.push(name);
    this.partBySheet.set(name, part);
  }

  async rows(sheet: string, sink: RowSink): Promise<void> {
    const part = this.partBySheet.get(sheet);
    if (part === undefined) throw new XlsxError(`This workbook has no sheet ${sheet}.`);
    this.kindByStyle ??= await this.styles();
    this.sharedStrings ??= await this.readSharedStrings();
    let lastHeldRow = 0;
    let rowNumber = 0;
    await this.eachElement(part, { tag: "row", pattern: ROW }, (attributes, xml): void => {
      rowNumber = Number(attributeValue(REFERENCE, attributes)) || rowNumber + 1;
      if (rowNumber > MAX_SHEET_ROWS) throw new XlsxError(TOO_LARGE);
      const lastCellEnd = xml.lastIndexOf("c>");
      if (lastCellEnd < 0) return;
      if (lastHeldRow > 0) {
        for (let gap = lastHeldRow + 1; gap < rowNumber; gap++) sink.add([]);
      }
      lastHeldRow = Math.max(lastHeldRow, rowNumber);
      this.giveRow(sink, xml, lastCellEnd);
    });
  }

  private giveRow(sink: RowSink, xml: string, lastCellEnd: number): void {
    if (sink.isWanted()) {
      sink.add(this.cells(xml));
      return;
    }
    const reference = xml.lastIndexOf(' r="', lastCellEnd);
    const last = reference < 0 ? -1 : columnOf(xml.slice(reference + 4, reference + 8));
    if (last >= MAX_SHEET_COLUMNS) throw new XlsxError(TOO_LARGE);
    sink.skip(last + 1);
  }

  private async readSharedStrings(): Promise<string[]> {
    const strings: string[] = [];
    const query: ElementQuery = { tag: "si", pattern: STRING_ITEM };
    let heldChars = 0;
    await this.eachElement("xl/sharedStrings.xml", query, (_, xml): void => {
      heldChars += xml.length + SHARED_STRING_OVERHEAD_CHARS;
      if (heldChars > MAX_SHARED_STRING_CHARS) throw new XlsxError(TOO_LARGE);
      strings.push(xml);
    });
    return strings;
  }

  private cells(xml: string): string[] {
    const row: string[] = [];
    let column = -1;
    for (const match of xml.matchAll(CELL)) {
      const named = columnOf(attributeValue(REFERENCE, match[1]));
      column = named >= 0 ? named : column + 1;
      if (column >= MAX_SHEET_COLUMNS) throw new XlsxError(TOO_LARGE);
      if (match[2] === undefined) continue;
      while (row.length < column) row.push("");
      row[column] = this.cell(match[1], match[2]);
    }
    return row;
  }

  private cell(attributes: string, xml: string): string {
    const type = attributeValue(TYPE, attributes);
    if (type === "inlineStr") return stringItemText(xml);
    const value = elementContent(VALUE, xml);
    if (value === null || value === "") {
      const formula = elementContent(FORMULA, xml);
      return formula ? `=${xmlText(formula)}` : "";
    }
    if (type === "s") return stringItemText(this.sharedStrings?.[Number(value)] ?? "");
    if (type === "b") return value === "1" ? "TRUE" : "FALSE";
    if (type !== "" && type !== "n") return xmlText(value);
    return this.numberText(value, attributes);
  }

  private numberText(value: string, attributes: string): string {
    const number = Number(value);
    if (Number.isNaN(number)) return value;
    const style = Number(attributeValue(STYLE, attributes) || 0);
    const kind = this.kindByStyle?.[style] ?? "number";
    return kind === "number" ? String(number) : dateText(number, kind, this.isFrom1904);
  }

  private async styles(): Promise<NumberFormatKind[]> {
    const xml = (await this.part("xl/styles.xml")) ?? "";
    const codes = new Map(
      [...xml.matchAll(NUMBER_FORMAT)].map((match) => [
        Number(attributeValue(FORMAT_ID, match[1])),
        attributeValue(FORMAT_CODE, match[1]),
      ]),
    );
    const formats = elementContent(CELL_FORMATS, xml) ?? "";
    return [...formats.matchAll(CELL_FORMAT)].map((match): NumberFormatKind => {
      const id = Number(attributeValue(FORMAT_ID, match[1]));
      const code = codes.get(id);
      return code === undefined ? builtinKindOf(id) : kindOfCode(code);
    });
  }

  private async dataStart(entry: ZipEntry): Promise<number> {
    const header = Buffer.alloc(LOCAL_HEADER_SIZE);
    await this.file.read(header, 0, LOCAL_HEADER_SIZE, entry.headerOffset);
    const nameLength = header.readUInt16LE(26);
    const extraLength = header.readUInt16LE(28);
    return entry.headerOffset + LOCAL_HEADER_SIZE + nameLength + extraLength;
  }

  private async part(name: string): Promise<string | null> {
    const entry = this.entries.get(name);
    if (entry === undefined) return null;
    if (entry.packedSize > MAX_WHOLE_PART_BYTES) throw new XlsxError(NOT_A_WORKBOOK);
    const packed = Buffer.alloc(entry.packedSize);
    await this.file.read(packed, 0, entry.packedSize, await this.dataStart(entry));
    const bytes =
      entry.method === STORED_METHOD
        ? packed
        : inflateRawSync(packed, { maxOutputLength: MAX_WHOLE_PART_BYTES });
    return bytes.toString("utf-8");
  }

  private async textStream(entry: ZipEntry): Promise<Readable> {
    const start = await this.dataStart(entry);
    const raw = this.file.createReadStream({
      start,
      end: start + entry.packedSize - 1,
      autoClose: false,
      highWaterMark: STREAM_CHUNK_BYTES,
    });
    const text =
      entry.method === STORED_METHOD
        ? raw
        : pipeline(raw, createInflateRaw({ chunkSize: STREAM_CHUNK_BYTES }), ignoreFailure);
    return text.setEncoding("utf-8");
  }

  private async eachElement(
    name: string,
    { tag, pattern }: ElementQuery,
    visit: (attributes: string, xml: string) => void,
  ): Promise<void> {
    const entry = this.entries.get(name);
    if (entry === undefined || entry.packedSize === 0) return;
    await takeElements(await this.textStream(entry), tag, (xml: string): void => {
      for (const match of xml.matchAll(pattern)) visit(match[1], match[2] ?? "");
    });
  }
}
