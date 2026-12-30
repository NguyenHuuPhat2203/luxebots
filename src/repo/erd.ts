import type { TableShape } from "./sqlite.ts";

const MAX_DRAWN_COLUMNS: number = 250;
const UNREADABLE_IN_QUOTES: RegExp = /["%\\\p{Cc}]/gu;

type Column = TableShape["columns"][number];

interface Link {
  readonly from: TableShape;
  readonly target: TableShape;
  readonly columns: readonly string[];
  readonly isGuess: boolean;
}

interface KeyedTable {
  readonly table: TableShape;
  readonly key: Column;
}

const isSameName = (first: string, second: string): boolean =>
  first.toLowerCase() === second.toLowerCase();

const singularOf = (name: string): string =>
  name
    .toLowerCase()
    .replace(/^(tbl|dim|fact|fct|stg)_/, "")
    .replace(/ies$/, "y")
    .replace(/(ss|x|ch|sh)es$/, "$1")
    .replace(/([^s])s$/, "$1");

const referencedName = (column: string): string | null =>
  /^(.+?)_?(?:id|key|code)$/i.exec(column)?.[1] ?? /^id_(.+)$/i.exec(column)?.[1] ?? null;

const isIntegerType = (type: string): boolean => /int/i.test(type);

function guessedTarget(
  column: Column,
  own: TableShape,
  keyed: readonly KeyedTable[],
): TableShape | null {
  const after: string | null = referencedName(column.name);
  const others: KeyedTable[] = keyed.filter(
    ({ table, key }) => table !== own && isIntegerType(key.type) === isIntegerType(column.type),
  );
  const byTable: KeyedTable[] = others.filter(
    ({ table }) => after !== null && singularOf(table.name) === singularOf(after),
  );
  const byKey: KeyedTable[] = others.filter(
    ({ key }) => !isSameName(key.name, "id") && isSameName(key.name, column.name),
  );
  const found: KeyedTable[] = byTable.length > 0 ? byTable : byKey;
  return found.length === 1 ? found[0].table : null;
}

function declaredLinks(from: TableShape, tables: readonly TableShape[]): Link[] {
  return from.foreignKeys.flatMap((foreignKey): Link[] => {
    const target: TableShape | undefined = tables.find((table) =>
      isSameName(table.name, foreignKey.table),
    );
    return target ? [{ from, target, columns: foreignKey.columns, isGuess: false }] : [];
  });
}

function guessedLinks(from: TableShape, keyed: readonly KeyedTable[]): Link[] {
  const declared: Set<string> = declaredColumns(from);
  return from.columns.flatMap((column): Link[] => {
    const target: TableShape | null = declared.has(column.name.toLowerCase())
      ? null
      : guessedTarget(column, from, keyed);
    return target ? [{ from, target, columns: [column.name], isGuess: true }] : [];
  });
}

function declaredColumns(table: TableShape): Set<string> {
  return new Set(
    table.foreignKeys.flatMap((key) => key.columns.map((column) => column.toLowerCase())),
  );
}

function linksOf(tables: readonly TableShape[]): Link[] {
  const keyed: KeyedTable[] = tables.flatMap((table) => {
    const primary: Column[] = table.columns.filter((column) => column.isPrimaryKey);
    return primary.length === 1 ? [{ table, key: primary[0] }] : [];
  });
  return tables.flatMap((from) => [...declaredLinks(from, tables), ...guessedLinks(from, keyed)]);
}

const entityName = (name: string): string => `"${name.replace(UNREADABLE_IN_QUOTES, "_")}"`;
const attributeName = (name: string): string => `\`${name.replace(/[`\p{Cc}]/gu, "'")}\``;
const attributeType = (type: string): string =>
  type
    .trim()
    .replace(/[^A-Za-z0-9_(),]+/g, "_")
    .replace(/^(?=[^A-Za-z])/, "_") || "any";

function attributeLine(table: TableShape, column: Column): string {
  const name: string = column.name.toLowerCase();
  const isUniqueAlone: boolean =
    !column.isPrimaryKey &&
    table.uniqueColumnSets.some((set) => set.length === 1 && isSameName(set[0], column.name));
  const keys: string = [
    column.isPrimaryKey && "PK",
    declaredColumns(table).has(name) && "FK",
    isUniqueAlone && "UK",
  ]
    .filter(Boolean)
    .join(", ");
  return `    ${attributeType(column.type)} ${attributeName(column.name)} ${keys}`.trimEnd();
}

function entityBlock(table: TableShape, links: readonly Link[], keysOnly: boolean): string {
  const leading: Set<string> = new Set(
    links
      .filter((link) => link.from === table)
      .flatMap((link) => link.columns.map((column) => column.toLowerCase())),
  );
  const lines: string[] = table.columns
    .filter((column) => !keysOnly || column.isPrimaryKey || leading.has(column.name.toLowerCase()))
    .map((column) => attributeLine(table, column));
  return lines.length > 0
    ? `  ${entityName(table.name)} {\n${lines.join("\n")}\n  }`
    : `  ${entityName(table.name)}`;
}

function relationLine(link: Link): string {
  const names: Set<string> = new Set(link.columns.map((column) => column.toLowerCase()));
  const own: Column[] = link.from.columns.filter((column) => names.has(column.name.toLowerCase()));
  const isOneToOne: boolean = link.from.uniqueColumnSets.some((set) =>
    set.every((column) => names.has(column.toLowerCase())),
  );
  const target: string = own.every((column) => column.isRequired) ? "||" : "|o";
  const line: string = `${target}${link.isGuess ? ".." : "--"}${isOneToOne ? "o|" : "o{"}`;
  const label: string = `${link.columns.join(", ")}${link.isGuess ? " (guess)" : ""}`.replace(
    UNREADABLE_IN_QUOTES,
    "_",
  );
  return `  ${entityName(link.target.name)} ${line} ${entityName(link.from.name)} : "${label}"`;
}

export function erd(tables: readonly TableShape[]): { source: string; keysOnly: boolean } {
  const links: Link[] = linksOf(tables);
  const keysOnly: boolean =
    tables.reduce((total, table) => total + table.columns.length, 0) > MAX_DRAWN_COLUMNS;
  const boxes: string[] = tables.map((table) => entityBlock(table, links, keysOnly));
  const lines: string[] = links.map(relationLine);
  return { source: `${["erDiagram", ...boxes, ...lines].join("\n")}\n`, keysOnly };
}
