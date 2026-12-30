/**
 * The Canvas: the figures the agents of a project made (charts, diagrams, mockups, PDFs, pages), kept so the
 * human can zoom into them, compare their versions and write notes on them. A chart is kept as its values (Plotly's
 * JSON), so its points can be asked about, and a figure knows the script and the data files it was made from. A figure gets here in two ways: an
 * agent shows it (`show_figure`, `tool`), or a chat's developer left a picture in its change (`collect`). Its
 * bytes are copied, named by their hash, so a version stays when its file is written again or its copy of the
 * code is discarded. QA's screenshots are listed with them and stay where they are. Kept in `<project>/canvas/`,
 * the list in `canvas.json`.
 */
import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type HarnessTool, newHarnessTool } from "../core/domain.ts";
import type { FigureEdit, FigureEdited, FigureMark, FigureVersion } from "../core/wire.ts";
import {
  isDir,
  isFile,
  readJson,
  relativeTo,
  resolveReal,
  sha256Hex,
  unixNow,
  writeJson,
} from "../std/compat.ts";

/** What a figure's file can be, and how the page draws it. */
const KINDS: Readonly<Record<string, FigureVersion["kind"]>> = {
  ".png": "image",
  ".jpg": "image",
  ".jpeg": "image",
  ".gif": "image",
  ".webp": "image",
  ".svg": "image",
  ".json": "chart",
  ".mmd": "diagram",
  ".pdf": "pdf",
  ".html": "page",
};
const kindOf = (file: string): FigureVersion["kind"] | undefined =>
  KINDS[path.extname(file).toLowerCase()];

/** What a chart's file is called in a repo, so that another JSON file of a change is not taken for one. */
const CHART_FILE = /\.plotly\.json$/i;

/** Whether `bytes` are a chart as Plotly writes it (`fig.write_json`): its traces under `data`. */
function isChart(bytes: string): boolean {
  try {
    const fig = JSON.parse(bytes) as { data?: unknown } | null;
    return Array.isArray(fig?.data) && fig.data.every((t) => typeof t === "object" && t !== null);
  } catch {
    return false;
  }
}

/** Why `source` is no diagram the Canvas draws; null: it is one. Settings in it would be another way to reach the page. */
function noDiagram(source: string): string | null {
  if (/^\s*---|%%\{/.test(source))
    return "takes no settings: leave out %%{init}%% and the --- block";
  const first = source.split("\n").find((l) => l.trim() !== "" && !l.trim().startsWith("%%"));
  return /^\s*[a-z]/i.test(first ?? "")
    ? null
    : "is not Mermaid: it starts with its kind, such as classDiagram";
}

const NO_CHART =
  "is not a Plotly figure: JSON with its traces in the array data (NaN is not JSON: use null)";

/** The largest figure kept. */
const MAX_BYTES = 20 * 1024 * 1024;
/** How many pictures of one change are taken: a turn that writes a data set of images is not a gallery. */
const MAX_TAKEN = 30;

/** One version of a figure, as it is kept. */
interface Rec {
  id: number;
  /** the chat or the feature whose agent made it */
  channel: string;
  title: string;
  /** its path in the repo; null: the agent drew it for the Canvas only */
  file: string | null;
  /** the script and the data files it was made from, when its agent said */
  script?: string;
  data?: string[];
  /** its bytes: `<hash>.<ext>` in the folder */
  name: string;
  /** what the human changed by hand ("": drew on it); none: an agent made this version */
  hand?: string;
  /** what the human drew, and the picture without it, by its `name` */
  drawn?: { marks: FigureMark[]; under: string };
  /** unix s */
  at: number;
}

export interface CanvasDeps {
  /** `<project>/canvas` */
  dir: string;
  /** QA's screenshots, `<shots>/<feature>/<name>.png`; null: there are none */
  shots: string | null;
  /** the chat a feature answers to, or null */
  chatOf: (feature: string) => string | null;
}

/** What the versions of one figure share: its file, or the title it was drawn under. */
const of = (r: Pick<Rec, "file" | "title">): string => r.file ?? r.title;

/** How much of what a human changed is told to the agent; the last words count. */
const MAX_HAND = 6000;

/** `v` as marks a page can draw; null: it is something else. */
function marksIn(v: unknown): FigureMark[] | null {
  if (!Array.isArray(v) || v.length > 500) return null;
  const share = (n: unknown) => typeof n === "number" && Math.abs(n) <= 10; // a mark may reach beside the picture
  const good = v.every((m: Partial<Record<string, unknown>> | null) => {
    if (typeof m?.c !== "string" || !/^#[0-9a-f]{6}$/i.test(m.c)) return false;
    if (m.k === "pen")
      return (
        Array.isArray(m.p) &&
        m.p.length <= 5000 &&
        m.p.every((p) => Array.isArray(p) && p.length === 2 && p.every(share))
      );
    if (!share(m.x) || !share(m.y)) return false;
    if (m.k === "text") return typeof m.t === "string" && m.t.length <= 1000;
    return ["arrow", "rect", "oval"].includes(String(m.k)) && share(m.x2) && share(m.y2);
  });
  return good ? (v as FigureMark[]) : null;
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** `file`, named from `cwd`, as it is kept: its path in the repo, a full one outside it (data often is); null: there is none. */
function named(cwd: string, file: string): string | null {
  const full = resolveReal(path.resolve(cwd, file));
  return isFile(full) ? (relativeTo(resolveReal(cwd), full) ?? full).replaceAll("\\", "/") : null;
}

/** An SVG as a picture needs it: with its namespace (a browser shows nothing without), and as large as its viewBox when it says no size. */
function asPicture(svg: string): string {
  return svg.replace(/<svg\b[^>]*>/, (tag) => {
    const box = /\sviewBox=["'][-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)["']/.exec(tag);
    const size = box && !/\swidth=/.test(tag) ? ` width="${box[1]}" height="${box[2]}"` : "";
    const space = /\sxmlns=/.test(tag) ? "" : ' xmlns="http://www.w3.org/2000/svg"';
    return `<svg${space}${size}${tag.slice(4)}`;
  });
}

export class Canvas {
  private readonly d: CanvasDeps;
  private readonly file: string;
  private recs: Rec[];

  constructor(deps: CanvasDeps) {
    this.d = deps;
    this.file = path.join(deps.dir, "canvas.json");
    this.recs = readJson<Rec[]>(this.file, []);
  }

  /** Every figure of the project, each version by itself, newest first. */
  list(): FigureVersion[] {
    const kept = this.recs.map((r) => this.figure(r));
    return [...kept, ...this.shots()].sort((a, b) => b.at - a.at || (b.id ?? 0) - (a.id ?? 0));
  }

  private figure(r: Rec): FigureVersion {
    return {
      id: r.id,
      chat: this.chatOf(r.channel),
      title: r.title,
      of: of(r),
      file: r.file,
      kind: kindOf(r.name) ?? "image",
      script: r.script ?? null,
      data: r.data ?? [],
      url: `/api/canvas/${r.name}`,
      hand: r.hand ?? null,
      drawn: r.drawn ? { marks: r.drawn.marks, under: `/api/canvas/${r.drawn.under}` } : null,
      at: r.at,
    };
  }

  /** The chat of a channel: a chat is its own, a feature answers to one. */
  private chatOf(channel: string): string | null {
    return channel === "" || channel.includes(":") ? channel : this.d.chatOf(channel);
  }

  /** QA's screenshots, where `repo/browser.ts` saved them. */
  private shots(): FigureVersion[] {
    const root = this.d.shots;
    if (root === null || !isDir(root)) return [];
    return readdirSync(root, { recursive: true, encoding: "utf-8" }).flatMap(
      (rel): FigureVersion[] => {
        const [feature, name, deeper] = rel.split(path.sep);
        if (!name?.endsWith(".png") || deeper !== undefined) return [];
        const title = name.slice(0, -4).replaceAll("-", " ");
        return [
          {
            id: null,
            chat: this.d.chatOf(feature),
            title,
            of: `${feature}/${name}`,
            file: null,
            kind: "image",
            script: null,
            data: [],
            url: `/api/features/${feature}/shots/${name}`,
            hand: null,
            drawn: null,
            at: statSync(path.join(root, rel)).mtimeMs / 1000,
          },
        ];
      },
    );
  }

  /** Where the bytes named `name` (the last part of a figure's `url`) are, or null. */
  path(name: string): string | null {
    const file = path.join(this.d.dir, name);
    return this.uses(name) && isFile(file) ? file : null;
  }

  /** Whether a version needs the bytes named `name`. */
  private uses(name: string): boolean {
    return this.recs.some((r) => r.name === name || r.drawn?.under === name);
  }

  /** A version leaves the Canvas; the file it was copied from is not touched. False: there is none with this id. */
  remove(id: number): boolean {
    const gone = this.recs.find((r) => r.id === id);
    if (gone === undefined) return false;
    this.recs = this.recs.filter((r) => r !== gone);
    this.save();
    for (const name of [gone.name, gone.drawn?.under ?? gone.name]) {
      const file = path.join(this.d.dir, name);
      if (!this.uses(name) && isFile(file)) unlinkSync(file);
    }
    return true;
  }

  /**
   * The human's version of the figure `id`, put after its newest one; the file of the repo it came from is not touched.
   * A string: why not. null: there is no such figure.
   */
  change(id: number, to: FigureEdit): FigureEdited | string | null {
    const rec = this.recs.find((r) => r.id === id);
    if (rec === undefined) return null;
    const { channel, title } = rec;
    const kind = kindOf(rec.name);
    const said = typeof to.said === "string" ? to.said : "";
    let made: { bytes: Buffer; from: string; hand: string; drawn?: Rec["drawn"] };
    if (kind === "chart" || kind === "diagram") {
      const source = typeof to.source === "string" ? to.source : "";
      const why = kind === "chart" ? (isChart(source) ? null : NO_CHART) : noDiagram(source);
      if (why !== null) return `the ${kind} ${why}`;
      // a chart's changes add up since an agent's version; a diagram's words say them all
      const hand = kind === "chart" ? [rec.hand, said].filter(Boolean).join("\n") : source;
      made = { bytes: Buffer.from(source, "utf-8"), from: rec.name, hand: hand.slice(-MAX_HAND) };
    } else if (kind === "image") {
      const marks = marksIn(to.marks);
      if (marks === null) return "the marks cannot be read";
      const under = rec.drawn?.under ?? rec.name;
      if (marks.length === 0) {
        const file = this.path(under);
        if (file === null) return "the picture is gone";
        made = { bytes: readFileSync(file), from: under, hand: "" };
      } else {
        const type = to.picture?.mediaType;
        if ((type !== "image/png" && type !== "image/jpeg") || typeof to.picture?.data !== "string")
          return "the picture is missing";
        made = {
          bytes: Buffer.from(to.picture.data, "base64"),
          from: type === "image/png" ? "drawn.png" : "drawn.jpg",
          hand: "",
          drawn: { marks, under },
        };
      }
    } else return "only a picture, a chart or a diagram can be changed here";
    if (made.bytes.length > MAX_BYTES) return "it is larger than 20 MB";
    const done = this.add(channel, { ...made, file: rec.file, title });
    return { figure: this.figure(done.rec), version: done.version };
  }

  /**
   * The pictures, the diagrams (`*.mmd`) and the charts (`*.plotly.json`) among `files` (relative to `cwd`), the files a chat's change holds:
   * each one whose bytes the Canvas has not got yet is a new version. A page is not taken: in a repo it is usually the
   * app's own source.
   */
  collect(channel: string, cwd: string, files: readonly string[]): void {
    const pictures = files
      .filter((f) => CHART_FILE.test(f) || ["image", "pdf", "diagram"].includes(kindOf(f) ?? ""))
      .slice(0, MAX_TAKEN);
    for (const rel of pictures) {
      const full = path.join(cwd, rel);
      if (!isFile(full) || statSync(full).size > MAX_BYTES) continue; // deleted by the change, or too large
      const bytes = readFileSync(full);
      if (kindOf(rel) === "chart" && !isChart(bytes.toString("utf-8"))) continue;
      if (kindOf(rel) === "diagram" && noDiagram(bytes.toString("utf-8")) !== null) continue;
      this.add(channel, { file: rel, title: null, bytes, from: rel });
    }
  }

  /**
   * One version kept: its record, and which version of its figure it is. The same bytes as the version before
   * are no new one (a new title renames it), and an agent's that are what its own last version held are not either: the
   * human changed that one by hand since. `title` null: the figure keeps its own, else its file's name; so it
   * does what it was made from when nothing is said of it.
   */
  private add(
    channel: string,
    f: {
      file: string | null;
      title: string | null;
      bytes: Buffer;
      from: string;
      script?: string;
      data?: string[];
      hand?: string;
      drawn?: Rec["drawn"];
    },
  ): { rec: Rec; version: number } {
    const name = `${sha256Hex(f.bytes).slice(0, 32)}${path.extname(f.from).toLowerCase()}`;
    const key = f.file ?? f.title;
    const before = this.recs.filter((r) => r.channel === channel && of(r) === key);
    const last = before.at(-1);
    const script = f.script ?? last?.script;
    const data = f.data ?? last?.data;
    const same = f.hand === undefined ? before.findLast((r) => r.hand === undefined) : last;
    if (same?.name === name) {
      Object.assign(same, { title: f.title ?? same.title, script, data });
      this.save();
      return { rec: same, version: before.indexOf(same) + 1 };
    }
    mkdirSync(this.d.dir, { recursive: true });
    writeFileSync(path.join(this.d.dir, name), f.bytes);
    const rec: Rec = {
      id: Math.max(0, ...this.recs.map((r) => r.id)) + 1,
      channel,
      title: f.title ?? last?.title ?? path.basename(f.from),
      file: f.file,
      script,
      data,
      name,
      hand: f.hand,
      drawn: f.drawn,
      at: unixNow(),
    };
    this.recs.push(rec);
    this.save();
    return { rec, version: before.length + 1 };
  }

  /** A diagram the app drew itself, made from the file `data`: its address. The same title again is a new version. */
  draw(channel: string, title: string, source: string, data: string): string {
    const bytes = Buffer.from(source, "utf-8");
    const { rec } = this.add(channel, {
      file: null,
      title,
      bytes,
      from: "drawn.mmd",
      data: [data],
    });
    return `/api/canvas/${rec.name}`;
  }

  private save(): void {
    writeJson(this.file, this.recs);
  }

  /** `show_figure` for an agent of `channel` that works in `cwd`: only a file inside it is shown. */
  tool(channel: string, cwd: string): HarnessTool {
    return newHarnessTool({
      name: "show_figure",
      description:
        "Put a figure on the Canvas, where the human zooms into it, compares its versions and writes notes on it:" +
        " a chart, a diagram, a mockup, a screenshot. Use it whenever they ask to see, draw, sketch or plot" +
        " something. Give exactly one of: file (a png, jpg, gif, webp, svg, pdf, html, .mmd or .plotly.json file of the" +
        " repo, by its path), chart (a Plotly figure as JSON: {data, layout}), diagram (Mermaid: classDiagram," +
        " erDiagram, flowchart, sequenceDiagram, stateDiagram-v2 and the like, with no settings in it), svg (a whole SVG document you draw," +
        " with a viewBox and a white background) or html (a whole page, its styles and scripts inline). Show" +
        " numbers as a chart (chart, or a .plotly.json file written with fig.write_json): the human clicks its" +
        " points and asks about them; html cannot be clicked. Draw classes, tables of a database, flows and states as a diagram, not as svg: it is laid" +
        " out for you. Read the code or the schema first and draw only what is there, under its own names; more than" +
        " about 25 boxes cannot be read, so make several, one per part, and say what you left out. chart, diagram," +
        " svg and html are kept for the Canvas only:" +
        " no file is written to the repo. The same file, or the same title, again is a new version. Of a figure" +
        " made from data, name the script and the dataFiles: the human sees them, and a question about the" +
        " figure is answered from them. The human may change a figure by hand: the answer then says what, for you to keep.",
      schema: {
        type: "object",
        properties: {
          title: { type: "string", description: "a few words that name the figure" },
          file: { type: "string" },
          chart: {
            type: "object",
            description: "a Plotly figure: {data: [traces], layout: {...}}",
          },
          diagram: { type: "string", description: "Mermaid's source, starting with its kind" },
          svg: { type: "string" },
          html: { type: "string" },
          script: { type: "string", description: "the path of the script that made it" },
          dataFiles: {
            type: "array",
            items: { type: "string" },
            description: "the paths of the data files it was made from",
          },
        },
        required: ["title"],
        additionalProperties: false,
      },
      handler: async (a): Promise<string> => {
        const [title, file, diagram, svg, html, script] = [
          a.title,
          a.file,
          a.diagram,
          a.svg,
          a.html,
          a.script,
        ].map(text);
        const chart =
          typeof a.chart === "object" && a.chart ? JSON.stringify(a.chart) : text(a.chart);
        if (title === "") return "error: title is empty";
        if ([file, chart, diagram, svg, html].filter((x) => x !== "").length !== 1)
          return "error: give exactly one of file, chart, diagram, svg and html";
        if (diagram !== "" && noDiagram(diagram) !== null)
          return `error: diagram ${noDiagram(diagram)}`;
        if (chart !== "" && !isChart(chart)) return `error: chart ${NO_CHART}`;
        const made: { script?: string; data?: string[] } = {};
        for (const f of [script, ...(Array.isArray(a.dataFiles) ? a.dataFiles.map(text) : [])]) {
          if (f === "") continue;
          const kept = named(cwd, f);
          if (kept === null) return `error: no such file: ${f}`;
          if (f === script) made.script = kept;
          else made.data = [...(made.data ?? []), kept];
        }
        if (svg !== "" && !/<svg\b/.test(svg)) return "error: svg is not an SVG document";
        let shown: { file: string | null; bytes: Buffer; from: string };
        if (file === "") {
          const [drawn, from] =
            chart !== ""
              ? [chart, "drawn.json"]
              : diagram !== ""
                ? [diagram, "drawn.mmd"]
                : svg !== ""
                  ? [asPicture(svg), "drawn.svg"]
                  : [html, "drawn.html"];
          shown = { file: null, bytes: Buffer.from(drawn, "utf-8"), from };
        } else {
          const full = resolveReal(path.resolve(cwd, file));
          const rel = relativeTo(resolveReal(cwd), full);
          if (rel === null) return `error: ${file} is outside the repo`;
          if (kindOf(rel) === undefined)
            return `error: ${file} is not one of ${Object.keys(KINDS).join(", ")}`;
          if (!isFile(full)) return `error: no such file: ${file}`;
          if (statSync(full).size > MAX_BYTES) return `error: ${file} is larger than 20 MB`;
          shown = { file: rel, bytes: readFileSync(full), from: rel };
          if (kindOf(rel) === "chart" && !isChart(shown.bytes.toString("utf-8")))
            return `error: ${file} ${NO_CHART}`;
          const why = kindOf(rel) === "diagram" ? noDiagram(shown.bytes.toString("utf-8")) : null;
          if (why !== null) return `error: ${file} ${why}`;
        }
        const key = shown.file ?? title;
        const last = this.recs.findLast((r) => r.channel === channel && of(r) === key);
        const { rec, version } = this.add(channel, { ...shown, ...made, title });
        const lost = last?.hand
          ? `The human had changed this figure by hand. If yours lacks it, put it in and show it again:\n${last.hand}\n\n`
          : "";
        return `${lost}on the Canvas: "${title}", version ${version} (${rec.name})`;
      },
    });
  }
}
