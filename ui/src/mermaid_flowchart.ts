export type FlowNode = { id: string; text: string; open: string; close: string; cls: string };
export type FlowEdge = { kind: "edge"; from: string; target: string; link: string; text: string };
type NodesItem = { kind: "nodes"; ids: string[] };
type StyleItem = { kind: "style"; ids: string[]; css: string };
type ClassItem = { kind: "class"; ids: string[]; name: string };
type Item =
  | FlowEdge
  | NodesItem
  | { kind: "sub" | "end" | "raw"; line: string }
  | StyleItem
  | ClassItem;
export type Flow = { head: string; items: Item[]; nodes: Map<string, FlowNode>; subs: Set<string> };

const HEAD_LINE = /^\s*(?:flowchart|graph)(?:\s+(?:TB|TD|BT|RL|LR))?\s*;?\s*$/;
const NODE_ID = /[\p{L}\p{N}_]+(?:[-.][\p{L}\p{N}_]+)*/uy;
const SHAPES_LONGEST_FIRST: readonly { open: string; closes: readonly string[] }[] = [
  { open: "(((", closes: [")))"] },
  { open: "((", closes: ["))"] },
  { open: "([", closes: ["])"] },
  { open: "[[", closes: ["]]"] },
  { open: "[(", closes: [")]"] },
  { open: "{{", closes: ["}}"] },
  { open: "[/", closes: ["/]", "\\]"] },
  { open: "[\\", closes: ["\\]", "/]"] },
  { open: "(", closes: [")"] },
  { open: "[", closes: ["]"] },
  { open: "{", closes: ["}"] },
  { open: ">", closes: ["]"] },
];
const ARROWS_WITH_WORDS_INSIDE: readonly { pattern: RegExp; linkStart: string }[] = [
  { pattern: /--\s+([^\n|]+?)\s+(--+[->xo])/y, linkStart: "" },
  { pattern: /-\.\s+([^\n|]+?)\s+(\.-+>?)/y, linkStart: "-" },
  { pattern: /==\s+([^\n|]+?)\s+(==+[=>xo])/y, linkStart: "" },
];
const PLAIN_ARROW = /(?:<(?=[-=])|[xo](?=--|==|-\.))?(?:-\.+-[>xo]?|--+[->xo]|==+[=>xo]|~~~+)/y;

const unquoted = (words: string): string =>
  words
    .trim()
    .replace(/^"([\s\S]*)"$/, "$1")
    .replaceAll("#quot;", '"');
const quoted = (words: string): string =>
  `"${words.replaceAll('"', "#quot;").replaceAll("\n", "<br>")}"`;

type Arrow = { link: string; text: string };

class FlowLineReader {
  private position = 0;
  private readonly line: string;
  private readonly flow: Flow;

  constructor(line: string, flow: Flow) {
    this.line = line;
    this.flow = flow;
  }

  read(): boolean {
    let left = this.boxes();
    if (!left) return false;
    this.flow.items.push({ kind: "nodes", ids: left });
    while (this.position < this.line.length && this.line[this.position] !== ";") {
      const arrow = this.arrow();
      if (!arrow) return false;
      const right = this.boxes();
      if (!right) return false;
      for (const from of left)
        for (const target of right) this.flow.items.push({ kind: "edge", from, target, ...arrow });
      left = right;
    }
    return this.line.slice(this.position + 1).trim() === "";
  }

  private skipBlanks(): void {
    while (this.line[this.position] === " " || this.line[this.position] === "\t") this.position++;
  }

  private take(pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = this.position;
    const match = pattern.exec(this.line);
    if (match) this.position = pattern.lastIndex;
    return match;
  }

  private arrow(): Arrow | null {
    let inside: Arrow | null = null;
    for (const { pattern, linkStart } of ARROWS_WITH_WORDS_INSIDE) {
      const match = this.take(pattern);
      if (match) inside = { link: linkStart + match[2], text: unquoted(match[1]) };
    }
    if (inside) return inside;
    const link = this.take(PLAIN_ARROW)?.[0];
    if (!link) return null;
    this.skipBlanks();
    return { link, text: unquoted(this.take(/\|([^|]*)\|/y)?.[1] ?? "") };
  }

  private boxes(): string[] | null {
    const ids: string[] = [];
    do {
      this.skipBlanks();
      const id = this.box();
      if (id === null) return null;
      ids.push(id);
      this.skipBlanks();
    } while (this.line[this.position] === "&" && ++this.position);
    return ids;
  }

  private box(): string | null {
    const id = this.take(NODE_ID)?.[0];
    if (!id || this.line.startsWith("@", this.position)) return null;
    const known = this.flow.nodes.get(id) ?? { id, text: id, open: "", close: "", cls: "" };
    const node = this.shaped(known);
    if (!node) return null;
    const cls = this.take(/:::([\w-]+)/y)?.[1];
    this.flow.nodes.set(id, cls ? { ...node, cls } : node);
    return id;
  }

  private shaped(node: FlowNode): FlowNode | null {
    const shape = SHAPES_LONGEST_FIRST.find((candidate) =>
      this.line.startsWith(candidate.open, this.position),
    );
    if (!shape) return node;
    const { open, closes } = shape;
    const textStart = this.position + open.length;
    const inQuotes = /^\s*"[^"]*"\s*/.exec(this.line.slice(textStart))?.[0];
    const ends = closes
      .map((closing) => ({
        end: this.line.indexOf(closing, textStart + (inQuotes?.length ?? 0)),
        close: closing,
      }))
      .filter((found) => found.end >= 0)
      .sort((first, second) => first.end - second.end);
    const { end, close } = ends[0] ?? { end: -1, close: "" };
    if (end < 0 || (inQuotes && end !== textStart + inQuotes.length)) return null;
    this.position = end + close.length;
    return { ...node, text: unquoted(this.line.slice(textStart, end)), open, close };
  }
}

type FlowReading = { flow: Flow; depth: number };
type Statement = { line: string; word: string; rest: string };
type StatementReader = (statement: Statement, reading: FlowReading) => boolean;

const readChain = ({ line }: Statement, { flow }: FlowReading): boolean =>
  new FlowLineReader(line, flow).read();

function keepRaw({ line }: Statement, { flow }: FlowReading): boolean {
  flow.items.push({ kind: "raw", line });
  return true;
}

const keepRawWithArguments = (statement: Statement, reading: FlowReading): boolean =>
  statement.rest === "" ? readChain(statement, reading) : keepRaw(statement, reading);

function openSubgraph({ line, rest }: Statement, reading: FlowReading): boolean {
  const id = /^("[^"]*"|[^\s[]+)/.exec(rest)?.[0];
  if (!id) return false;
  reading.flow.subs.add(id);
  reading.depth++;
  reading.flow.items.push({ kind: "sub", line });
  return true;
}

function closeSubgraph({ rest }: Statement, reading: FlowReading): boolean {
  if (rest !== "" || reading.depth === 0) return false;
  reading.depth--;
  reading.flow.items.push({ kind: "end", line: "end" });
  return true;
}

function readStyling({ word, rest }: Statement, { flow }: FlowReading): boolean {
  const [, targets, value] = /^(\S+)\s+(.+)$/.exec(rest) ?? [];
  if (!targets) return false;
  const ids = targets.split(",");
  flow.items.push(
    word === "style" ? { kind: "style", ids, css: value } : { kind: "class", ids, name: value },
  );
  return true;
}

const refuse = (): boolean => false;

const STATEMENT_READERS: Readonly<Record<string, StatementReader>> = {
  direction: keepRawWithArguments,
  classDef: keepRawWithArguments,
  subgraph: openSubgraph,
  end: closeSubgraph,
  style: readStyling,
  class: readStyling,
  linkStyle: refuse,
  click: refuse,
  accTitle: refuse,
  accDescr: refuse,
};

function readStatement(line: string, reading: FlowReading): boolean {
  const word = /^[a-zA-Z]+(?=\s|;|$)/.exec(line)?.[0] ?? "";
  const rest = line.slice(word.length).replace(/;$/, "").trim();
  const statement = { line, word, rest };
  if (line.startsWith("%%")) return keepRaw(statement, reading);
  const reader = Object.hasOwn(STATEMENT_READERS, word) ? STATEMENT_READERS[word] : readChain;
  return reader(statement, reading);
}

export function readFlow(source: string): Flow | null {
  const lines = source.replaceAll("\r", "").split("\n");
  const first = lines.findIndex((line) => line.trim() !== "" && !line.trim().startsWith("%%"));
  if (first < 0 || !HEAD_LINE.test(lines[first])) return null;
  const flow: Flow = {
    head: lines.slice(0, first + 1).join("\n"),
    items: [],
    nodes: new Map(),
    subs: new Set(),
  };
  const reading: FlowReading = { flow, depth: 0 };
  for (const raw of lines.slice(first + 1)) {
    const line = raw.trim();
    if (line !== "" && !readStatement(line, reading)) return null;
  }
  return reading.depth === 0 ? flow : null;
}

class FlowWriter {
  private readonly written = new Set<string>();
  private readonly scopes: Set<string>[] = [new Set<string>()];
  private readonly lines: string[];
  private readonly flow: Flow;

  constructor(flow: Flow) {
    this.flow = flow;
    this.lines = [flow.head];
  }

  write(): string {
    for (const [index, item] of this.flow.items.entries()) this.writeItem(item, index);
    return `${this.lines.join("\n")}\n`;
  }

  private writeItem(item: Item, index: number): void {
    const indent = "  ".repeat(this.scopes.length - (item.kind === "end" ? 1 : 0));
    if (item.kind === "sub") this.scopes.push(new Set());
    if (item.kind === "end") this.scopes.pop();
    if (item.kind === "nodes") this.writeLoneNodes(item, index, indent);
    else if (item.kind === "edge") this.writeEdge(item, indent);
    else if (item.kind === "style")
      this.lines.push(`${indent}style ${item.ids.join(",")} ${item.css}`);
    else if (item.kind === "class")
      this.lines.push(`${indent}class ${item.ids.join(",")} ${item.name}`);
    else this.lines.push(indent + item.line);
  }

  private writeEdge(edge: FlowEdge, indent: string): void {
    const label = edge.text && `|${quoted(edge.text)}|`;
    const from = this.nameOf(edge.from);
    this.lines.push(`${indent}${from} ${edge.link}${label} ${this.nameOf(edge.target)}`);
  }

  private writeLoneNodes(item: NodesItem, index: number, indent: string): void {
    const here = this.scopes[this.scopes.length - 1];
    const next = this.flow.items[index + 1];
    const isNamedByNextArrow = (id: string): boolean =>
      item.ids.length === 1 && next?.kind === "edge" && next.from === id;
    const alone = item.ids.filter(
      (id) => !this.flow.subs.has(id) && !here.has(id) && !isNamedByNextArrow(id),
    );
    if (alone.length > 0) this.lines.push(indent + alone.map((id) => this.nameOf(id)).join(" & "));
  }

  private nameOf(id: string): string {
    this.scopes[this.scopes.length - 1].add(id);
    const node = this.flow.nodes.get(id);
    if (!node || this.written.has(id)) return id;
    this.written.add(id);
    const shape = node.open ? node.open + quoted(node.text) + node.close : "";
    return id + shape + (node.cls ? `:::${node.cls}` : "");
  }
}

export function writeFlow(flow: Flow): string {
  return new FlowWriter(flow).write();
}

export const edgesOf = (flow: Flow): FlowEdge[] =>
  flow.items.filter((item) => item.kind === "edge");

const serialOf = (drawnName: string): number => Number(/\d+$/.exec(drawnName)?.[0] ?? 0);
const endsOf = (drawnName: string): string => drawnName.replace(/_\d+$/, "");

export function edgeAt(flow: Flow, names: readonly string[]): number[] {
  const edges = edgesOf(flow);
  return names.map((name) => {
    const ends = endsOf(name);
    const twins = names
      .filter((other) => endsOf(other) === ends)
      .sort((first, second) => serialOf(first) - serialOf(second));
    const matching = edges.flatMap((edge, index) =>
      `L_${edge.from}_${edge.target}` === ends ? [index] : [],
    );
    return matching[twins.indexOf(name)] ?? -1;
  });
}

const FILL = /(^|,)\s*fill:\s*([^,;]+)/;

export const fillOf = (flow: Flow, id: string): string | null =>
  flow.items.reduce<string | null>(
    (colour, item) =>
      item.kind === "style" && item.ids.includes(id)
        ? (FILL.exec(item.css)?.[2].trim() ?? colour)
        : colour,
    null,
  );

export function filled(flow: Flow, id: string, colour: string): Flow {
  const index = flow.items.findLastIndex(
    (candidate) =>
      candidate.kind === "style" && candidate.ids.length === 1 && candidate.ids[0] === id,
  );
  const current = flow.items[index];
  const kept = current?.kind === "style" ? current.css.replace(FILL, "").replace(/^,/, "") : "";
  const item: Item = {
    kind: "style",
    ids: [id],
    css: [`fill:${colour}`, kept].filter(Boolean).join(","),
  };
  return { ...flow, items: index < 0 ? [...flow.items, item] : flow.items.with(index, item) };
}

export function named(flow: Flow, id: string, text: string): Flow {
  const node = flow.nodes.get(id);
  if (!node) return flow;
  const shape = node.open ? {} : { open: "[", close: "]" };
  return { ...flow, nodes: new Map(flow.nodes).set(id, { ...node, ...shape, text }) };
}

export function added(flow: Flow, from: string | null, text: string): { flow: Flow; id: string } {
  let serial = 1;
  while (flow.nodes.has(`n${serial}`) || flow.subs.has(`n${serial}`)) serial++;
  const id = `n${serial}`;
  const nodes = new Map(flow.nodes).set(id, { id, text, open: "[", close: "]", cls: "" });
  const grown = { ...flow, nodes, items: [...flow.items, { kind: "nodes" as const, ids: [id] }] };
  return { id, flow: from === null ? grown : joined({ ...flow, nodes }, from, id) };
}

export const joined = (flow: Flow, from: string, to: string): Flow => ({
  ...flow,
  items: [...flow.items, { kind: "edge", from, target: to, link: "-->", text: "" }],
});

export function rewired(
  flow: Flow,
  edgeIndex: number,
  change: Partial<Omit<FlowEdge, "k">> | null,
): Flow {
  const edge = edgesOf(flow)[edgeIndex];
  if (!edge) return flow;
  const replacement = (): Item[] => {
    if (change) return [{ ...edge, ...change }];
    return [edge.from, edge.target]
      .filter((id) => !flow.subs.has(id))
      .map((id) => ({ kind: "nodes", ids: [id] }));
  };
  return {
    ...flow,
    items: flow.items.flatMap((item): Item[] => (item === edge ? replacement() : [item])),
  };
}

function withoutNode(item: Item, id: string, subs: ReadonlySet<string>): Item[] {
  if (item.kind === "edge") {
    if (item.from !== id && item.target !== id) return [item];
    const other = item.from === id ? item.target : item.from;
    return other === id || subs.has(other) ? [] : [{ kind: "nodes", ids: [other] }];
  }
  if (item.kind !== "nodes" && item.kind !== "style" && item.kind !== "class") return [item];
  const ids = item.ids.filter((other) => other !== id);
  return ids.length > 0 ? [{ ...item, ids }] : [];
}

export function without(flow: Flow, id: string): Flow {
  const nodes = new Map(flow.nodes);
  nodes.delete(id);
  return { ...flow, nodes, items: flow.items.flatMap((item) => withoutNode(item, id, flow.subs)) };
}

const PICTURE_TAG: RegExp =
  /<(?:img|image)\b|<[a-z][^<>]*[\s/"'](?:src|srcset|poster|background|xlink:href)\s*=/i;
const STYLE_STATEMENT: RegExp =
  /(?:^|;)[ \t]*(?:style|classDef|linkStyle|UpdateElementStyle|UpdateRelStyle|UpdateBoundaryStyle)\b/i;
const URL_CALL: RegExp = /url\s*\(/i;
const COLOURED_BLOCK: RegExp = /(?:^|;)[ \t]*(?:rect|box)[ \t]+url\s*\(/i;
const PICTURE_IN_ATTRIBUTES: RegExp = /\bimg\b|\\[xuU\r\n]/i;

export const MAX_DIAGRAM_CHARS: number = 500_000;

export function loadsFromElsewhere(source: string): boolean {
  if (PICTURE_TAG.test(source)) return true;
  const attributes: number = source.indexOf("@{");
  if (attributes !== -1 && PICTURE_IN_ATTRIBUTES.test(source.slice(attributes + 2))) return true;
  return source
    .split(/[\r\n]/)
    .some(
      (line) => COLOURED_BLOCK.test(line) || (STYLE_STATEMENT.test(line) && URL_CALL.test(line)),
    );
}
