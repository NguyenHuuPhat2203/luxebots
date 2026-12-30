// A flowchart of Mermaid, changed box by box: read, changed and written again. Pure, node checks it (tests/ui/mermaid_flowchart.test.ts). It reads
// what agents write; with anything it does not know (`linkStyle`, `click`, `@{…}`) the chart is no `Flow`, and its words are changed instead.

/** A box: its words, and the brackets that give it its shape ("" for none: its name is its words). */
export type FlowNode = { id: string; text: string; open: string; close: string; cls: string };
export type FlowEdge = { k: "edge"; from: string; to: string; link: string; text: string };
type Item =
  | FlowEdge
  | { k: "nodes"; ids: string[] }
  | { k: "sub" | "end" | "raw"; line: string }
  | { k: "style"; ids: string[]; css: string }
  | { k: "class"; ids: string[]; name: string };
export type Flow = { head: string; items: Item[]; nodes: Map<string, FlowNode>; subs: Set<string> };

const HEAD = /^\s*(?:flowchart|graph)(?:\s+(?:TB|TD|BT|RL|LR))?\s*;?\s*$/;
const ID = /[\p{L}\p{N}_]+(?:[-.][\p{L}\p{N}_]+)*/uy;
/** The longest first: `((` is no `(`. */
const SHAPES: readonly (readonly [string, readonly string[]])[] = [
  ["(((", [")))"]],
  ["((", ["))"]],
  ["([", ["])"]],
  ["[[", ["]]"]],
  ["[(", [")]"]],
  ["{{", ["}}"]],
  ["[/", ["/]", "\\]"]],
  ["[\\", ["\\]", "/]"]],
  ["(", [")"]],
  ["[", ["]"]],
  ["{", ["}"]],
  [">", ["]"]],
];
/** An arrow with its words inside (`-- yes -->`), and one without. */
const SAID: readonly (readonly [RegExp, string])[] = [
  [/--\s+([^\n|]+?)\s+(--+[->xo])/y, ""],
  [/-\.\s+([^\n|]+?)\s+(\.-+>?)/y, "-"],
  [/==\s+([^\n|]+?)\s+(==+[=>xo])/y, ""],
];
const LINK = /(?:<(?=[-=])|[xo](?=--|==|-\.))?(?:-\.+-[>xo]?|--+[->xo]|==+[=>xo]|~~~+)/y;

const plain = (s: string) =>
  s
    .trim()
    .replace(/^"([\s\S]*)"$/, "$1")
    .replaceAll("#quot;", '"');
const quoted = (s: string) => `"${s.replaceAll('"', "#quot;").replaceAll("\n", "<br>")}"`;

/** `source` as a flowchart that can be changed box by box; null: it is another kind, or holds what this does not read. */
export function readFlow(source: string): Flow | null {
  const lines = source.replaceAll("\r", "").split("\n");
  const first = lines.findIndex((l) => l.trim() !== "" && !l.trim().startsWith("%%"));
  if (first < 0 || !HEAD.test(lines[first])) return null;
  const f: Flow = {
    head: lines.slice(0, first + 1).join("\n"),
    items: [],
    nodes: new Map(),
    subs: new Set(),
  };
  let depth = 0;
  for (const whole of lines.slice(first + 1)) {
    const line = whole.trim();
    const word = /^[a-zA-Z]+(?=\s|;|$)/.exec(line)?.[0] ?? "";
    const rest = line.slice(word.length).replace(/;$/, "").trim();
    if (line === "") continue;
    if (line.startsWith("%%") || ((word === "direction" || word === "classDef") && rest !== ""))
      f.items.push({ k: "raw", line });
    else if (word === "subgraph") {
      const id = /^("[^"]*"|[^\s[]+)/.exec(rest)?.[0];
      if (!id) return null;
      f.subs.add(id);
      depth++;
      f.items.push({ k: "sub", line });
    } else if (word === "end" && rest === "") {
      if (--depth < 0) return null;
      f.items.push({ k: "end", line: "end" });
    } else if (word === "style" || word === "class") {
      const [, ids, more] = /^(\S+)\s+(.+)$/.exec(rest) ?? [];
      if (!ids) return null;
      const of = ids.split(",");
      f.items.push(
        word === "style" ? { k: "style", ids: of, css: more } : { k: "class", ids: of, name: more },
      );
    } else if (
      ["linkStyle", "click", "accTitle", "accDescr", "end"].includes(word) ||
      !chain(line, f)
    )
      return null;
  }
  return depth === 0 ? f : null;
}

/** One line of boxes and arrows, put into `f`; false: it is not one. */
function chain(line: string, f: Flow): boolean {
  let at = 0;
  const skip = () => {
    while (line[at] === " " || line[at] === "\t") at++;
  };
  const take = (re: RegExp): RegExpExecArray | null => {
    re.lastIndex = at;
    const m = re.exec(line);
    if (m) at = re.lastIndex;
    return m;
  };
  const box = (): string | null => {
    const id = take(ID)?.[0];
    if (!id || line.startsWith("@", at)) return null;
    const known = f.nodes.get(id);
    const shape = SHAPES.find(([open]) => line.startsWith(open, at));
    let node: FlowNode = known ?? { id, text: id, open: "", close: "", cls: "" };
    if (shape) {
      const [open, closes] = shape;
      const from = at + open.length;
      const inner = /^\s*"[^"]*"\s*/.exec(line.slice(from))?.[0];
      const ends = closes
        .map((c) => [line.indexOf(c, from + (inner?.length ?? 0)), c] as const)
        .filter(([i]) => i >= 0);
      const [end, close] = ends.sort((a, b) => a[0] - b[0])[0] ?? [-1, ""];
      if (end < 0 || (inner && end !== from + inner.length)) return null;
      node = { ...node, text: plain(line.slice(from, end)), open, close };
      at = end + close.length;
    }
    const cls = take(/:::([\w-]+)/y)?.[1];
    f.nodes.set(id, cls ? { ...node, cls } : node);
    return id;
  };
  const boxes = (): string[] | null => {
    const ids: string[] = [];
    do {
      skip();
      const id = box();
      if (id === null) return null;
      ids.push(id);
      skip();
    } while (line[at] === "&" && ++at);
    return ids;
  };
  let left = boxes();
  if (!left) return false;
  f.items.push({ k: "nodes", ids: left });
  while (at < line.length && line[at] !== ";") {
    let [link, text] = ["", ""];
    for (const [re, start] of SAID) {
      const m = take(re);
      if (m) [link, text] = [start + m[2], plain(m[1])];
    }
    if (link === "") {
      link = take(LINK)?.[0] ?? "";
      if (link === "") return false;
      skip();
      text = plain(take(/\|([^|]*)\|/y)?.[1] ?? "");
    }
    const right = boxes();
    if (!right) return false;
    for (const from of left)
      for (const to of right) f.items.push({ k: "edge", from, to, link, text });
    left = right;
  }
  return line.slice(at + 1).trim() === "";
}

/** `f` as Mermaid's words: a box says its own where it comes first. */
export function writeFlow(f: Flow): string {
  const said = new Set<string>();
  const scopes = [new Set<string>()];
  const name = (id: string): string => {
    scopes[scopes.length - 1].add(id);
    const n = f.nodes.get(id);
    if (!n || said.has(id)) return id;
    said.add(id);
    return id + (n.open ? n.open + quoted(n.text) + n.close : "") + (n.cls ? `:::${n.cls}` : "");
  };
  const out = [f.head];
  for (const i of f.items) {
    const pad = "  ".repeat(scopes.length - (i.k === "end" ? 1 : 0));
    if (i.k === "sub") scopes.push(new Set());
    if (i.k === "end") scopes.pop();
    if (i.k === "nodes") {
      // one that an arrow here names needs no line of its own
      const here = scopes[scopes.length - 1];
      const alone = i.ids.filter((id) => !f.subs.has(id) && !here.has(id) && !linked(f, i, id));
      if (alone.length > 0) out.push(pad + alone.map(name).join(" & "));
    } else if (i.k === "edge")
      out.push(`${pad}${name(i.from)} ${i.link}${i.text && `|${quoted(i.text)}|`} ${name(i.to)}`);
    else if (i.k === "style") out.push(`${pad}style ${i.ids.join(",")} ${i.css}`);
    else if (i.k === "class") out.push(`${pad}class ${i.ids.join(",")} ${i.name}`);
    else out.push(pad + i.line);
  }
  return `${out.join("\n")}\n`;
}

/** Whether the line after `item` is an arrow that starts at `id`, so that the order of the boxes stays. */
function linked(f: Flow, item: Item, id: string): boolean {
  const next = f.items[f.items.indexOf(item) + 1];
  return item.k === "nodes" && item.ids.length === 1 && next?.k === "edge" && next.from === id;
}

export const edgesOf = (f: Flow): FlowEdge[] => f.items.filter((i) => i.k === "edge");

/** Which arrow of `f` each arrow of the drawing is, by the name Mermaid gives it (`L_<from>_<to>_<n>`, n growing); -1: none. */
export function edgeAt(f: Flow, names: readonly string[]): number[] {
  const edges = edgesOf(f);
  const n = (s: string) => Number(/\d+$/.exec(s)?.[0] ?? 0);
  return names.map((name) => {
    const of = name.replace(/_\d+$/, "");
    const twins = names.filter((o) => o.replace(/_\d+$/, "") === of).sort((a, b) => n(a) - n(b));
    const mine = edges.flatMap((e, i) => (`L_${e.from}_${e.to}` === of ? [i] : []));
    return mine[twins.indexOf(name)] ?? -1;
  });
}

const FILL = /(^|,)\s*fill:\s*([^,;]+)/;
/** The colour of a box that has one of its own. */
export const fillOf = (f: Flow, id: string): string | null =>
  f.items.reduce<string | null>(
    (c, i) => (i.k === "style" && i.ids.includes(id) ? (FILL.exec(i.css)?.[2].trim() ?? c) : c),
    null,
  );

export function filled(f: Flow, id: string, colour: string): Flow {
  // a line for several boxes stays theirs
  const at = f.items.findLastIndex((i) => i.k === "style" && i.ids.length === 1 && i.ids[0] === id);
  const now = f.items[at];
  const css = now?.k === "style" ? now.css.replace(FILL, "").replace(/^,/, "") : "";
  const item: Item = {
    k: "style",
    ids: [id],
    css: [`fill:${colour}`, css].filter(Boolean).join(","),
  };
  return { ...f, items: at < 0 ? [...f.items, item] : f.items.with(at, item) };
}

export function named(f: Flow, id: string, text: string): Flow {
  const n = f.nodes.get(id);
  if (!n) return f;
  const shape = n.open ? {} : { open: "[", close: "]" };
  return { ...f, nodes: new Map(f.nodes).set(id, { ...n, ...shape, text }) };
}

/** A new box, after `from` or (null) by itself -> with its name. */
export function added(f: Flow, from: string | null, text: string): { flow: Flow; id: string } {
  let n = 1;
  while (f.nodes.has(`n${n}`) || f.subs.has(`n${n}`)) n++;
  const id = `n${n}`;
  const nodes = new Map(f.nodes).set(id, { id, text, open: "[", close: "]", cls: "" });
  const flow = { ...f, nodes, items: [...f.items, { k: "nodes" as const, ids: [id] }] };
  return { id, flow: from === null ? flow : joined({ ...f, nodes }, from, id) };
}

export const joined = (f: Flow, from: string, to: string): Flow => ({
  ...f,
  items: [...f.items, { k: "edge", from, to, link: "-->", text: "" }],
});

/** The arrow `at` changed; null: gone, its boxes stay. */
export function rewired(f: Flow, at: number, to: Partial<Omit<FlowEdge, "k">> | null): Flow {
  const e = edgesOf(f)[at];
  if (!e) return f;
  const stay = [e.from, e.to].filter((id) => !f.subs.has(id));
  return {
    ...f,
    items: f.items.flatMap((i): Item[] =>
      i !== e ? [i] : to ? [{ ...e, ...to }] : stay.map((id) => ({ k: "nodes", ids: [id] })),
    ),
  };
}

/** `f` without the box `id` and its arrows. */
export function without(f: Flow, id: string): Flow {
  const nodes = new Map(f.nodes);
  nodes.delete(id);
  return {
    ...f,
    nodes,
    items: f.items.flatMap((i): Item[] => {
      if (i.k === "edge") {
        if (i.from !== id && i.to !== id) return [i];
        const other = i.from === id ? i.to : i.from;
        return other === id || f.subs.has(other) ? [] : [{ k: "nodes", ids: [other] }];
      }
      if (i.k !== "nodes" && i.k !== "style" && i.k !== "class") return [i];
      const ids = i.ids.filter((x) => x !== id);
      return ids.length > 0 ? [{ ...i, ids }] : [];
    }),
  };
}
