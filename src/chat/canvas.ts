/**
 * The Canvas: the figures the agents of a project made (charts, diagrams, mockups, PDFs, pages), kept so the
 * human can zoom into them, compare their versions and write notes on them. A figure gets here in two ways: an
 * agent shows it (`show_figure`, `tool`), or a chat's developer left a picture in its change (`collect`). Its
 * bytes are copied, named by their hash, so a version stays when its file is written again or its copy of the
 * code is discarded. QA's screenshots are listed with them and stay where they are. Kept in `<project>/canvas/`,
 * the list in `canvas.json`.
 */
import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type HarnessTool, newHarnessTool } from "../core/domain.ts";
import type { Figure } from "../core/wire.ts";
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
const KINDS: Readonly<Record<string, Figure["kind"]>> = {
  ".png": "image",
  ".jpg": "image",
  ".jpeg": "image",
  ".gif": "image",
  ".webp": "image",
  ".svg": "image",
  ".pdf": "pdf",
  ".html": "page",
};
const kindOf = (file: string): Figure["kind"] | undefined =>
  KINDS[path.extname(file).toLowerCase()];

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
  /** its bytes: `<hash>.<ext>` in the folder */
  name: string;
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

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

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
  list(): Figure[] {
    const kept = this.recs.map(
      (r): Figure => ({
        id: r.id,
        chat: this.chatOf(r.channel),
        title: r.title,
        of: of(r),
        file: r.file,
        kind: kindOf(r.name) ?? "image",
        url: `/api/canvas/${r.name}`,
        at: r.at,
      }),
    );
    return [...kept, ...this.shots()].sort((a, b) => b.at - a.at || (b.id ?? 0) - (a.id ?? 0));
  }

  /** The chat of a channel: a chat is its own, a feature answers to one. */
  private chatOf(channel: string): string | null {
    return channel === "" || channel.includes(":") ? channel : this.d.chatOf(channel);
  }

  /** QA's screenshots, where `repo/browser.ts` saved them. */
  private shots(): Figure[] {
    const root = this.d.shots;
    if (root === null || !isDir(root)) return [];
    return readdirSync(root, { recursive: true, encoding: "utf-8" }).flatMap((rel): Figure[] => {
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
          url: `/api/features/${feature}/shots/${name}`,
          at: statSync(path.join(root, rel)).mtimeMs / 1000,
        },
      ];
    });
  }

  /** Where the bytes named `name` (the last part of a figure's `url`) are, or null. */
  path(name: string): string | null {
    const file = path.join(this.d.dir, name);
    return this.recs.some((r) => r.name === name) && isFile(file) ? file : null;
  }

  /** A version leaves the Canvas; the file it was copied from is not touched. False: there is none with this id. */
  remove(id: number): boolean {
    const gone = this.recs.find((r) => r.id === id);
    if (gone === undefined) return false;
    this.recs = this.recs.filter((r) => r !== gone);
    this.save();
    const file = path.join(this.d.dir, gone.name);
    if (!this.recs.some((r) => r.name === gone.name) && isFile(file)) unlinkSync(file);
    return true;
  }

  /**
   * The pictures among `files` (relative to `cwd`), the files a chat's change holds: each one whose bytes the
   * Canvas has not got yet is a new version. A page is not taken: in a repo it is usually the app's own source.
   */
  collect(channel: string, cwd: string, files: readonly string[]): void {
    const pictures = files.filter((f) => (kindOf(f) ?? "page") !== "page").slice(0, MAX_TAKEN);
    for (const rel of pictures) {
      const full = path.join(cwd, rel);
      if (!isFile(full) || statSync(full).size > MAX_BYTES) continue; // deleted by the change, or too large
      this.add(channel, { file: rel, title: null, bytes: readFileSync(full), from: rel });
    }
  }

  /**
   * One version kept: its record, and which version of its figure it is. The same bytes as the version before
   * are no new one (a new title renames it). `title` null: the figure keeps its own, else its file's name.
   */
  private add(
    channel: string,
    f: { file: string | null; title: string | null; bytes: Buffer; from: string },
  ): { rec: Rec; version: number } {
    const name = `${sha256Hex(f.bytes).slice(0, 32)}${path.extname(f.from).toLowerCase()}`;
    const key = f.file ?? f.title;
    const before = this.recs.filter((r) => r.channel === channel && of(r) === key);
    const last = before.at(-1);
    if (last?.name === name) {
      if (f.title !== null && f.title !== last.title) {
        last.title = f.title;
        this.save();
      }
      return { rec: last, version: before.length };
    }
    mkdirSync(this.d.dir, { recursive: true });
    writeFileSync(path.join(this.d.dir, name), f.bytes);
    const rec: Rec = {
      id: Math.max(0, ...this.recs.map((r) => r.id)) + 1,
      channel,
      title: f.title ?? last?.title ?? path.basename(f.from),
      file: f.file,
      name,
      at: unixNow(),
    };
    this.recs.push(rec);
    this.save();
    return { rec, version: before.length + 1 };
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
        " something. Give exactly one of: file (a png, jpg, gif, webp, svg, pdf or html file of the repo, by its" +
        " path), svg (a whole SVG document you draw, with a viewBox and a white background) or html (a whole page," +
        " its styles and scripts inline). svg and html are kept for the Canvas only: no file is written to the" +
        " repo. The same file, or the same title, again is a new version.",
      schema: {
        type: "object",
        properties: {
          title: { type: "string", description: "a few words that name the figure" },
          file: { type: "string" },
          svg: { type: "string" },
          html: { type: "string" },
        },
        required: ["title"],
        additionalProperties: false,
      },
      handler: async (a): Promise<string> => {
        const [title, file, svg, html] = [a.title, a.file, a.svg, a.html].map(text);
        if (title === "") return "error: title is empty";
        if ([file, svg, html].filter((x) => x !== "").length !== 1)
          return "error: give exactly one of file, svg and html";
        if (svg !== "" && !/<svg\b/.test(svg)) return "error: svg is not an SVG document";
        let shown: { file: string | null; bytes: Buffer; from: string };
        if (file === "") {
          const bytes = Buffer.from(svg === "" ? html : asPicture(svg), "utf-8");
          shown = { file: null, bytes, from: svg === "" ? "drawn.html" : "drawn.svg" };
        } else {
          const full = resolveReal(path.resolve(cwd, file));
          const rel = relativeTo(resolveReal(cwd), full);
          if (rel === null) return `error: ${file} is outside the repo`;
          if (kindOf(rel) === undefined)
            return `error: ${file} is not one of ${Object.keys(KINDS).join(", ")}`;
          if (!isFile(full)) return `error: no such file: ${file}`;
          if (statSync(full).size > MAX_BYTES) return `error: ${file} is larger than 20 MB`;
          shown = { file: rel, bytes: readFileSync(full), from: rel };
        }
        const { rec, version } = this.add(channel, { ...shown, title });
        return `on the Canvas: "${title}", version ${version} (${rec.name})`;
      },
    });
  }
}
