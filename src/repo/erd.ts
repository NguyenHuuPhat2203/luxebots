/** The tables of a database as an ERD in Mermaid's words: what is declared, and what the names of the columns suggest. Pure. */
import type { TableShape } from "./sqlite.ts";

/** Past this many columns in all, only those that lead to another table are drawn: more cannot be read. */
const MAX_DRAWN_COLUMNS = 250;

/** A line between two tables: `columns` of `from` name a row of `to`. `guess`: nobody declared it. */
interface Link {
  readonly from: TableShape;
  readonly to: TableShape;
  readonly columns: readonly string[];
  readonly guess: boolean;
}

const low = (s: string) => s.toLowerCase();
const same = (a: string, b: string) => low(a) === low(b);
/** One of the things a table is named after: `tbl_categories` holds a `category`. */
const single = (s: string) =>
  low(s)
    .replace(/^(tbl|dim|fact|fct|stg)_/, "")
    .replace(/ies$/, "y")
    .replace(/(ss|x|ch|sh)es$/, "$1")
    .replace(/([^s])s$/, "$1");
/** What a column is named after when it names a row: `customer_id`, `customerId` and `id_customer` a `customer`; null: it does not look like one. */
const named = (column: string): string | null =>
  /^(.+?)_?(?:id|key|code)$/i.exec(column)?.[1] ?? /^id_(.+)$/i.exec(column)?.[1] ?? null;
const whole = (type: string) => /int/i.test(type);

/** The table a column seems to name a row of, by its name and by whether both are whole numbers. */
function guessed(
  column: { name: string; type: string },
  own: TableShape,
  tables: readonly TableShape[],
): TableShape | null {
  const after = named(column.name);
  const others = tables.flatMap((t) => {
    const key = t.columns.filter((c) => c.pk);
    return t !== own && key.length === 1 && whole(key[0].type) === whole(column.type)
      ? [{ t, key: key[0].name }]
      : [];
  });
  const byTable = others.filter(({ t }) => after !== null && single(t.name) === single(after));
  const byKey = others.filter(({ key }) => !same(key, "id") && same(key, column.name));
  const found = byTable.length > 0 ? byTable : byKey;
  return found.length === 1 ? found[0].t : null; // two that fit: neither
}

function linksOf(tables: readonly TableShape[]): Link[] {
  return tables.flatMap((from) => {
    const declared = from.refs.flatMap((r): Link[] => {
      const to = tables.find((t) => same(t.name, r.table));
      return to ? [{ from, to, columns: r.columns, guess: false }] : [];
    });
    const taken = new Set(from.refs.flatMap((r) => r.columns.map(low)));
    const rest = from.columns.flatMap((c): Link[] => {
      const to = taken.has(low(c.name)) ? null : guessed(c, from, tables);
      return to ? [{ from, to, columns: [c.name], guess: true }] : [];
    });
    return [...declared, ...rest];
  });
}

/** A name in quotes; what Mermaid cannot read in one is a `_`. */
const entity = (name: string) => `"${name.replace(/["%\\\p{Cc}]/gu, "_")}"`;
const word = (name: string) => `\`${name.replace(/[`\p{Cc}]/gu, "'")}\``;
const typed = (type: string) =>
  type
    .trim()
    .replace(/[^A-Za-z0-9_(),]+/g, "_")
    .replace(/^(?=[^A-Za-z])/, "_") || "any";

/** The ERD as Mermaid's source. `keysOnly`: there are too many columns, so only the ones that lead to a table are in it. */
export function erd(tables: readonly TableShape[]): { source: string; keysOnly: boolean } {
  const links = linksOf(tables);
  const keysOnly = tables.reduce((n, t) => n + t.columns.length, 0) > MAX_DRAWN_COLUMNS;
  const boxes = tables.map((t) => {
    const leads = new Set(links.filter((l) => l.from === t).flatMap((l) => l.columns.map(low)));
    const declared = new Set(t.refs.flatMap((r) => r.columns.map(low)));
    const lines = t.columns
      .filter((c) => !keysOnly || c.pk || leads.has(low(c.name)))
      .map((c) => {
        const alone = !c.pk && t.unique.some((u) => u.length === 1 && same(u[0], c.name));
        const keys = [c.pk && "PK", declared.has(low(c.name)) && "FK", alone && "UK"];
        return `    ${typed(c.type)} ${word(c.name)} ${keys.filter(Boolean).join(", ")}`.trimEnd();
      });
    return lines.length > 0
      ? `  ${entity(t.name)} {\n${lines.join("\n")}\n  }`
      : `  ${entity(t.name)}`;
  });
  const lines = links.map((l) => {
    const cols = l.columns.map(low);
    const own = l.from.columns.filter((c) => cols.includes(low(c.name)));
    const one = l.from.unique.some((u) => u.every((c) => cols.includes(low(c))));
    const line = `${own.every((c) => c.required) ? "||" : "|o"}${l.guess ? ".." : "--"}${one ? "o|" : "o{"}`;
    const label = `${l.columns.join(", ")}${l.guess ? " (guess)" : ""}`.replace(
      /["%\\\p{Cc}]/gu,
      "_",
    );
    return `  ${entity(l.to.name)} ${line} ${entity(l.from.name)} : "${label}"`;
  });
  return { source: `${["erDiagram", ...boxes, ...lines].join("\n")}\n`, keysOnly };
}
