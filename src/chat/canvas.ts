import { mkdirSync, readdirSync, type Stats, statSync, unlinkSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { HarnessTool } from "../core/domain.ts";
import type { FigureEdit, FigureEdited, FigureVersion } from "../core/wire.ts";
import { unixNow } from "../std/dates.ts";
import { isDir, isFile, readJson, sha256Hex, writeJson } from "../std/files.ts";
import { type DrawnOver, EDITORS, type EditedFigure } from "./figure_edits.ts";
import { kindOf, MAX_FIGURE_BYTES } from "./figure_formats.ts";
import {
  contentProblem,
  type KeptFigure,
  type ShownFigure,
  showFigureTool,
} from "./show_figure.ts";

const CHART_FILE = /\.plotly\.json$/i;
const MAX_FILES_TAKEN = 30;
const NAME_HASH_LENGTH = 32;

interface FigureRecord {
  id: number;
  channel: string;
  title: string;
  file: string | null;
  script?: string;
  data?: string[];
  name: string;
  hand?: string;
  drawn?: DrawnOver;
  at: number;
}

export interface CanvasDependencies {
  dir: string;
  shots: string | null;
  chatOf: (feature: string) => string | null;
}

interface NewVersion {
  file: string | null;
  title: string | null;
  bytes: Buffer;
  from: string;
  script?: string;
  data?: string[];
  hand?: string;
  drawn?: DrawnOver;
}

interface Version {
  record: FigureRecord;
  version: number;
}

interface Collected {
  signature: string;
  id: number;
}

const figureKey = (record: Pick<FigureRecord, "file" | "title">): string =>
  record.file ?? record.title;

const isPicture = (file: string): boolean =>
  CHART_FILE.test(file) || ["image", "pdf", "diagram"].includes(kindOf(file) ?? "");

export class Canvas {
  private readonly dependencies: CanvasDependencies;
  private readonly indexFile: string;
  private records: FigureRecord[];
  private nextId: number;
  private readonly collected = new Map<string, Collected>();

  constructor(dependencies: CanvasDependencies) {
    this.dependencies = dependencies;
    this.indexFile = path.join(dependencies.dir, "canvas.json");
    this.records = readJson<FigureRecord[]>(this.indexFile, []);
    this.nextId = 1 + this.records.reduce((highest, record) => Math.max(highest, record.id), 0);
  }

  list(): FigureVersion[] {
    const kept: FigureVersion[] = this.records.map((record) => this.figure(record));
    return [...kept, ...this.screenshots()].sort(
      (first, second) => second.at - first.at || (second.id ?? 0) - (first.id ?? 0),
    );
  }

  path(name: string): string | null {
    const file: string = path.join(this.dependencies.dir, name);
    return this.isUsed(name) && isFile(file) ? file : null;
  }

  remove(id: number): boolean {
    const gone = this.records.find((record) => record.id === id);
    if (gone === undefined) return false;
    this.records = this.records.filter((record) => record !== gone);
    this.save();
    for (const name of [gone.name, gone.drawn?.under ?? gone.name]) {
      const file: string = path.join(this.dependencies.dir, name);
      if (!this.isUsed(name) && isFile(file)) unlinkSync(file);
    }
    return true;
  }

  change(id: number, edit: FigureEdit): FigureEdited | string | null {
    const record = this.records.find((candidate) => candidate.id === id);
    if (record === undefined) return null;
    const editor = EDITORS[kindOf(record.name) ?? "page"];
    if (editor === undefined) return "only a picture, a chart or a diagram can be changed here";
    const edited: EditedFigure | string = editor({
      subject: record,
      change: edit,
      pathOf: (name: string): string | null => this.path(name),
    });
    if (typeof edited === "string") return edited;
    if (edited.bytes.length > MAX_FIGURE_BYTES) return "it is larger than 20 MB";
    const added: Version = this.add(record.channel, {
      ...edited,
      file: record.file,
      title: record.title,
    });
    return { figure: this.figure(added.record), version: added.version };
  }

  async collect(channel: string, cwd: string, files: readonly string[]): Promise<void> {
    for (const file of files.filter(isPicture).slice(0, MAX_FILES_TAKEN)) {
      await this.collectFile(channel, cwd, file);
    }
  }

  draw(channel: string, title: string, source: string, data: string): string {
    const { record } = this.add(channel, {
      file: null,
      title,
      bytes: Buffer.from(source, "utf-8"),
      from: "drawn.mmd",
      data: [data],
    });
    return `/api/canvas/${record.name}`;
  }

  tool(channel: string, cwd: string): HarnessTool {
    return showFigureTool(
      { keep: (figure: ShownFigure): KeptFigure => this.keepShown(channel, figure) },
      cwd,
    );
  }

  private keepShown(channel: string, figure: ShownFigure): KeptFigure {
    const key: string = figure.file ?? figure.title;
    const last = this.records.findLast(
      (kept) => kept.channel === channel && figureKey(kept) === key,
    );
    const { record, version } = this.add(channel, figure);
    return { version, name: record.name, lostHand: last?.hand };
  }

  private async collectFile(channel: string, cwd: string, file: string): Promise<void> {
    const full: string = path.join(cwd, file);
    const stats: Stats | undefined = statSync(full, { throwIfNoEntry: false });
    if (!stats?.isFile() || stats.size > MAX_FIGURE_BYTES) return;
    const key: string = `${channel}\n${full}`;
    const signature: string = `${stats.size}:${stats.mtimeMs}`;
    const last: Collected | undefined = this.collected.get(key);
    if (last?.signature === signature && this.records.some((kept) => kept.id === last.id)) {
      return;
    }
    const bytes: Buffer = await readFile(full);
    if (contentProblem(file, bytes) !== null) return;
    const { record } = this.add(channel, { file, title: null, bytes, from: file });
    this.collected.set(key, { signature, id: record.id });
  }

  private add(channel: string, next: NewVersion): Version {
    const hash: string = sha256Hex(next.bytes).slice(0, NAME_HASH_LENGTH);
    const name = `${hash}${path.extname(next.from).toLowerCase()}`;
    const key: string | null = next.file ?? next.title;
    const versions: FigureRecord[] = this.records.filter(
      (kept) => kept.channel === channel && figureKey(kept) === key,
    );
    const last: FigureRecord | undefined = versions.at(-1);
    const script: string | undefined = next.script ?? last?.script;
    const data: string[] | undefined = next.data ?? last?.data;
    const comparable: FigureRecord | undefined =
      next.hand === undefined ? versions.findLast((kept) => kept.hand === undefined) : last;
    if (comparable?.name === name) {
      Object.assign(comparable, { title: next.title ?? comparable.title, script, data });
      this.save();
      return { record: comparable, version: versions.indexOf(comparable) + 1 };
    }
    mkdirSync(this.dependencies.dir, { recursive: true });
    writeFileSync(path.join(this.dependencies.dir, name), next.bytes);
    const record: FigureRecord = {
      id: this.nextId,
      channel,
      title: next.title ?? last?.title ?? path.basename(next.from),
      file: next.file,
      script,
      data,
      name,
      hand: next.hand,
      drawn: next.drawn,
      at: unixNow(),
    };
    this.nextId += 1;
    this.records.push(record);
    this.save();
    return { record, version: versions.length + 1 };
  }

  private figure(record: FigureRecord): FigureVersion {
    const { drawn } = record;
    return {
      id: record.id,
      chat: this.chatOf(record.channel),
      title: record.title,
      figureKey: figureKey(record),
      file: record.file,
      kind: kindOf(record.name) ?? "image",
      script: record.script ?? null,
      data: record.data ?? [],
      url: `/api/canvas/${record.name}`,
      hand: record.hand ?? null,
      drawn: drawn ? { marks: drawn.marks, under: `/api/canvas/${drawn.under}` } : null,
      at: record.at,
    };
  }

  private chatOf(channel: string): string | null {
    return channel === "" || channel.includes(":") ? channel : this.dependencies.chatOf(channel);
  }

  private screenshots(): FigureVersion[] {
    const root: string | null = this.dependencies.shots;
    if (root === null || !isDir(root)) return [];
    return readdirSync(root, { recursive: true, encoding: "utf-8" }).flatMap((relative) =>
      this.screenshot(root, relative),
    );
  }

  private screenshot(root: string, relative: string): FigureVersion[] {
    const [feature, name, deeper] = relative.split(path.sep);
    if (!name?.endsWith(".png") || deeper !== undefined) return [];
    return [
      {
        id: null,
        chat: this.dependencies.chatOf(feature),
        title: path.basename(name, ".png").replaceAll("-", " "),
        figureKey: `${feature}/${name}`,
        file: null,
        kind: "image",
        script: null,
        data: [],
        url: `/api/features/${feature}/shots/${name}`,
        hand: null,
        drawn: null,
        at: statSync(path.join(root, relative)).mtimeMs / 1000,
      },
    ];
  }

  private isUsed(name: string): boolean {
    return this.records.some((record) => record.name === name || record.drawn?.under === name);
  }

  private save(): void {
    writeJson(this.indexFile, this.records);
  }
}
