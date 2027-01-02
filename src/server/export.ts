import { clipText } from "../brains/brain.ts";
import type { ChannelMessage } from "../core/wire.ts";
import { isoDate, isoSeconds } from "../std/dates.ts";
import type { RedactionCounts, Redactor } from "../std/redact.ts";
import { decimals } from "../std/text.ts";

export const FORMATS = ["md", "html"] as const;
export type Format = (typeof FORMATS)[number];

export function asFormat(format: string): Format | null {
  return FORMATS.find((known) => known === format) ?? null;
}

export interface Exported {
  name: string;
  type: string;
  body: string;
}

export interface ExportOpts {
  format: Format;
  channel: string;
  repo: string;
  now: Date;
  redactor: Redactor | null;
}

const MAX_OUTPUT_LINES: number = 30;
const MAX_OUTPUT_CHARS: number = 3000;
const MAX_TITLE_CHARS: number = 120;
const MAX_SLUG_CHARS: number = 40;

const CAVEAT: string =
  "Redaction lowers the risk of a leak and is no guarantee: a name the machine does not know, a postal address and anything said in free words stay. Read the file before you share it.";

const RAW_CAVEAT: string =
  "This file is not redacted: it may hold secrets and personal data. Keep it to yourself.";

type Block =
  | { kind: "human"; text: string; sentAt: string; note: string }
  | { kind: "reply"; role: string; text: string; isSubagent: boolean }
  | { kind: "tool"; tool: string; summary: string; output: string | null; hasFailed: boolean }
  | { kind: "diff"; file: string; stat: string; text: string }
  | { kind: "slip"; slip: string; text: string }
  | { kind: "answer"; text: string }
  | { kind: "note"; text: string; sentAt: string }
  | { kind: "result"; role: string; text: string };

type BlockOf<Kind extends Block["kind"]> = Extract<Block, { kind: Kind }>;
type ToolBlock = BlockOf<"tool">;

type Renderers<Shown> = {
  readonly [Kind in Block["kind"]]: (block: BlockOf<Kind>) => Shown;
};

function rendered<Shown>(renderers: Renderers<Shown>, block: Block): Shown {
  const render = renderers[block.kind] as (shown: Block) => Shown;
  return render(block);
}

interface Facts {
  roles: Set<string>;
  models: Set<string>;
  costUsd: number;
}

type Scrub = (text: string) => string;

type Trace = Extract<ChannelMessage, { type: "trace" }>;
type StepTrace = Exclude<Trace, { kind: "rate_limit" }>;
type MessageOf<Type extends ChannelMessage["type"]> = Extract<ChannelMessage, { type: Type }>;

const stamp = (at: number | undefined): string =>
  at === undefined
    ? ""
    : isoSeconds(new Date(at * 1000))
        .replace("T", " ")
        .slice(0, 16);

function answerWord(decision: MessageOf<"decision">): string {
  if (decision.withdrawn) return "withdrawn";
  return decision.approved ? "approved" : "rejected";
}

class TranscriptReader {
  readonly blocks: Block[] = [];
  readonly facts: Facts = { roles: new Set(), models: new Set(), costUsd: 0 };
  private readonly calls = new Map<string, ToolBlock>();
  private readonly scrub: Scrub;

  constructor(scrub: Scrub) {
    this.scrub = scrub;
  }

  read(message: ChannelMessage): void {
    if (message.type === "human") this.human(message);
    else if (message.type === "notify") {
      this.blocks.push({ kind: "note", text: this.scrub(message.text), sentAt: stamp(message.at) });
    } else if (message.type === "ask") {
      const slip: string = message.gate
        ? `${message.kind}: ${this.scrub(message.gate)}`
        : message.kind;
      this.blocks.push({ kind: "slip", slip, text: this.scrub(message.text) });
    } else if (message.type === "decision") {
      this.blocks.push({ kind: "answer", text: `${message.kind} slip ${answerWord(message)}` });
    } else if (message.type === "trace" && message.kind !== "rate_limit") this.step(message);
  }

  private human(message: MessageOf<"human">): void {
    const how: string[] = [
      message.told ? "steered" : "",
      message.seat ?? "",
      message.images ? `${message.images} image(s)` : "",
      ...(message.pdfs ?? []).map(this.scrub),
    ];
    this.blocks.push({
      kind: "human",
      text: this.scrub(message.text ?? ""),
      sentAt: stamp(message.at),
      note: how.filter(Boolean).join(", "),
    });
  }

  private step(message: StepTrace): void {
    const role: string = this.scrub(message.role);
    if (message.role !== "") this.facts.roles.add(role);
    const model: unknown = message.input?.model;
    if (typeof model === "string") this.facts.models.add(this.scrub(model));
    if (message.kind === "text") this.reply(message, role);
    else if (message.kind === "tool_use") this.toolUse(message);
    else if (message.kind === "tool_result") this.toolResult(message);
    else if (message.kind === "diff") this.diff(message);
    else if (message.kind === "result") this.result(message, role);
  }

  private reply(message: StepTrace, role: string): void {
    if (message.input?.thinking || message.text.trim() === "") return;
    this.blocks.push({
      kind: "reply",
      role,
      text: this.scrub(message.text),
      isSubagent: Boolean(message.parent),
    });
  }

  private newTool(message: StepTrace, summary: string): ToolBlock {
    const block: ToolBlock = {
      kind: "tool",
      tool: this.scrub(message.tool ?? "tool"),
      summary,
      output: null,
      hasFailed: false,
    };
    this.blocks.push(block);
    return block;
  }

  private toolUse(message: StepTrace): void {
    const block: ToolBlock = this.newTool(message, "");
    block.summary = this.scrub(message.text);
    if (message.call) this.calls.set(message.call, block);
  }

  private toolResult(message: StepTrace): void {
    const started: ToolBlock | undefined = message.call ? this.calls.get(message.call) : undefined;
    const block: ToolBlock = started ?? this.newTool(message, "");
    const output: string = this.scrub(message.text);
    const kept = clipText(output, "head", MAX_OUTPUT_LINES, MAX_OUTPUT_CHARS);
    const more: string = kept.totalLines
      ? `\n… ${kept.totalLines} lines, the rest is left out`
      : "";
    block.output = output === "" ? "" : kept.text + more;
    block.hasFailed = Boolean(message.input?.isError);
  }

  private diff(message: StepTrace): void {
    this.blocks.push({
      kind: "diff",
      file: this.scrub(message.input?.file ?? ""),
      stat: `+${message.input?.add ?? 0} -${message.input?.del ?? 0}`,
      text: this.scrub(message.text),
    });
  }

  private result(message: StepTrace, role: string): void {
    if (message.role !== "router") this.facts.costUsd += message.input?.costUsd ?? 0;
    if (message.text.trim() !== "") {
      this.blocks.push({ kind: "result", role, text: this.scrub(message.text) });
    }
  }
}

const oneLine = (text: string): string =>
  text.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_CHARS);

function slug(title: string): string {
  const plain: string = title
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replaceAll("đ", "d")
    .replaceAll("Đ", "D")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_CHARS)
    .replace(/-+$/, "");
  return plain === "" ? "chat" : plain;
}

function countsLine(counts: RedactionCounts, options: { isRaw: boolean }): string {
  if (options.isRaw) return "off";
  const parts: string[] = Object.entries(counts).map(([kind, count]) => `${kind}=${count}`);
  return parts.length === 0 ? "nothing found" : parts.join(" ");
}

interface Head {
  title: string;
  repo: string;
  when: string;
  roles: string;
  models: string;
  cost: string;
  redacted: string;
  caveat: string;
}

export function exportLog(messages: readonly ChannelMessage[], options: ExportOpts): Exported {
  const { redactor, now, format } = options;
  const scrub: Scrub = (text: string): string => (redactor ? redactor.redact(text) : text);
  const first = messages.find((message) => message.type === "human");
  const named: string = first?.type === "human" ? oneLine(first.text ?? "") : "";
  const title: string = scrub(named || options.channel || "chat");
  const repo: string = scrub(options.repo);
  const reader: TranscriptReader = new TranscriptReader(scrub);
  for (const message of messages) reader.read(message);
  const { facts, blocks } = reader;
  const head: Head = {
    title,
    repo,
    when: `${isoDate(now)} ${isoSeconds(now).slice(11, 16)}`,
    roles: [...facts.roles].join(", ") || "none",
    models: [...facts.models].join(", ") || "none",
    cost: `$${decimals(facts.costUsd, 2)}`,
    redacted: countsLine(redactor?.counts ?? {}, { isRaw: redactor === null }),
    caveat: redactor === null ? RAW_CAVEAT : CAVEAT,
  };
  const name: string = `luxebots-${slug(title)}-${isoDate(now)}.${format}`;
  return format === "md"
    ? { name, type: "text/markdown; charset=utf-8", body: markdown(head, blocks) }
    : { name, type: "text/html; charset=utf-8", body: html(head, blocks) };
}

function longestBacktickRun(text: string): number {
  return Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
}

function fence(text: string, info: string): string {
  const ticks: string = "`".repeat(Math.max(3, longestBacktickRun(text) + 1));
  return `${ticks}${info}\n${text}\n${ticks}`;
}

function span(text: string): string {
  const flat: string = text.replace(/\s+/g, " ");
  const ticks: string = "`".repeat(longestBacktickRun(flat) + 1);
  const pad: string = flat.startsWith("`") || flat.endsWith("`") ? " " : "";
  return `${ticks}${pad}${flat}${pad}${ticks}`;
}

const quote = (text: string): string =>
  text
    .split("\n")
    .map((line) => `> ${line}`.trimEnd())
    .join("\n");

function outputMarkdown(output: string, options: { hasFailed: boolean }): string {
  if (output === "") return "_no output_";
  return fence(output, options.hasFailed ? "text error" : "text");
}

const MARKDOWN: Renderers<string[]> = {
  human: (block: BlockOf<"human">): string[] => {
    const how: string = [block.sentAt, block.note].filter(Boolean).join(", ");
    return [`### You${how ? ` (${how})` : ""}`, "", block.text];
  },
  reply: (block: BlockOf<"reply">): string[] => [
    `### ${block.role}${block.isSubagent ? " (subagent)" : ""}`,
    "",
    block.text,
  ],
  tool: (block: ToolBlock): string[] => {
    const head: string = `**${block.tool}** ${span(block.summary)}`;
    if (block.output === null) return [head];
    return [head, "", outputMarkdown(block.output, { hasFailed: block.hasFailed })];
  },
  diff: (block: BlockOf<"diff">): string[] => [
    `**${block.file}** (${block.stat})`,
    "",
    fence(block.text, "diff"),
  ],
  slip: (block: BlockOf<"slip">): string[] => [`### Slip (${block.slip})`, "", block.text],
  answer: (block: BlockOf<"answer">): string[] => [`**Answer:** ${block.text}`],
  note: (block: BlockOf<"note">): string[] => [
    quote(`${block.sentAt ? `${block.sentAt} ` : ""}${block.text}`),
  ],
  result: (block: BlockOf<"result">): string[] => [`**${block.role}:** ${block.text}`],
};

function markdown(head: Head, blocks: readonly Block[]): string {
  const lines: string[] = [
    `# ${head.title.replace(/^#+\s*/, "")}`,
    "",
    `- Project: ${span(head.repo)}`,
    `- Exported: ${head.when}`,
    `- Roles: ${head.roles}`,
    `- Models: ${head.models}`,
    `- Cost: ${head.cost}`,
    `- Redacted: ${head.redacted}`,
    "",
    quote(head.caveat),
    "",
    "---",
  ];
  for (const block of blocks) lines.push("", ...rendered(MARKDOWN, block));
  return `${lines.join("\n")}\n`;
}

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export const esc = (text: string): string =>
  text.replace(/[&<>"']/g, (character) => ESCAPES[character] ?? character);

const OPENING_FENCE: RegExp = /^\s*```/;
const CLOSING_FENCE: RegExp = /^\s*```\s*$/;

function prose(text: string): string {
  const parts: string[] = [];
  let code: string[] | null = null;
  let plain: string[] = [];
  const flush = (): void => {
    if (plain.length > 0) parts.push(`<div class="text">${esc(plain.join("\n"))}</div>`);
    plain = [];
  };
  for (const line of text.split("\n")) {
    if (code === null && OPENING_FENCE.test(line)) {
      flush();
      code = [];
    } else if (code !== null && CLOSING_FENCE.test(line)) {
      parts.push(`<pre>${esc(code.join("\n"))}</pre>`);
      code = null;
    } else (code ?? plain).push(line);
  }
  if (code !== null) parts.push(`<pre>${esc(code.join("\n"))}</pre>`);
  flush();
  return parts.join("");
}

const DIFF_CLASSES: readonly { prefix: string; name: string }[] = [
  { prefix: "+", name: "add" },
  { prefix: "-", name: "del" },
  { prefix: "@@", name: "hunk" },
];

function diffLines(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      const found = DIFF_CLASSES.find((entry) => line.startsWith(entry.prefix));
      return `<span class="${found?.name ?? ""}">${esc(line)}</span>`;
    })
    .join("");
}

function toolHtml(block: ToolBlock): string {
  const head: string = `<p class="tool"><b>${esc(block.tool)}</b> <code>${esc(block.summary)}</code></p>`;
  if (block.output === null) return head;
  const lines: number = block.output === "" ? 0 : block.output.split("\n").length;
  const label: string = block.hasFailed
    ? `error output (${lines} lines)`
    : `output (${lines} lines)`;
  return `${head}<details${block.hasFailed ? ' class="error"' : ""}><summary>${label}</summary><pre>${esc(block.output)}</pre></details>`;
}

const HTML: Renderers<string> = {
  human: (block: BlockOf<"human">): string => {
    const how: string = [block.sentAt, block.note].filter(Boolean).join(", ");
    return `<section class="human"><h3>You${how ? ` <small>${esc(how)}</small>` : ""}</h3>${prose(block.text)}</section>`;
  },
  reply: (block: BlockOf<"reply">): string =>
    `<section class="reply"><h3>${esc(block.role)}${block.isSubagent ? " <small>subagent</small>" : ""}</h3>${prose(block.text)}</section>`,
  tool: toolHtml,
  diff: (block: BlockOf<"diff">): string =>
    `<p class="tool"><b>${esc(block.file)}</b> <small>${esc(block.stat)}</small></p><pre class="diff">${diffLines(block.text)}</pre>`,
  slip: (block: BlockOf<"slip">): string =>
    `<section class="slip"><h3>Slip <small>${esc(block.slip)}</small></h3>${prose(block.text)}</section>`,
  answer: (block: BlockOf<"answer">): string =>
    `<p class="answer"><b>Answer:</b> ${esc(block.text)}</p>`,
  note: (block: BlockOf<"note">): string =>
    `<p class="note">${block.sentAt ? `<small>${esc(block.sentAt)}</small> ` : ""}${esc(block.text)}</p>`,
  result: (block: BlockOf<"result">): string =>
    `<p class="result"><b>${esc(block.role)}:</b> ${esc(block.text)}</p>`,
};

const STYLE: string = `
:root{color-scheme:light dark;--bg:#fbfaf7;--fg:#1d1b17;--muted:#6f6a5f;--line:#ddd8cc;--card:#f2efe7;--accent:#9a7410;--add:#e3f3e1;--del:#f7e2e0}
@media (prefers-color-scheme:dark){:root{--bg:#16150f;--fg:#ece8dc;--muted:#9b9584;--line:#33302a;--card:#1f1d16;--accent:#d4a72c;--add:#17301a;--del:#3a1b19}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,sans-serif}
main{max-width:860px;margin:0 auto;padding:32px 20px 64px}
h1{font-size:22px;margin:0 0 12px}
h3{font-size:13px;margin:0 0 4px;color:var(--muted);text-transform:none}
small{color:var(--muted);font-weight:400}
dl{display:grid;grid-template-columns:max-content 1fr;gap:2px 16px;margin:0 0 12px;font-size:13px}
dt{color:var(--muted)}dd{margin:0;overflow-wrap:anywhere}
.caveat{border-left:3px solid var(--accent);padding:4px 12px;color:var(--muted);font-size:13px;margin:0 0 24px}
section{margin:20px 0;padding-left:12px;border-left:3px solid var(--line)}
section.human{border-left-color:var(--accent)}
.text{white-space:pre-wrap;overflow-wrap:anywhere}
pre{background:var(--card);border:1px solid var(--line);border-radius:6px;padding:8px 12px;overflow-x:auto;font:12.5px/1.45 ui-monospace,Consolas,monospace;white-space:pre}
.tool,.answer,.note,.result{margin:8px 0;font-size:13px}
.tool code{overflow-wrap:anywhere}
details{margin:4px 0 8px;font-size:13px}summary{cursor:pointer;color:var(--muted)}
details.error summary{color:var(--accent)}
.diff span{display:block;min-height:1.45em}.diff .add{background:var(--add)}.diff .del{background:var(--del)}.diff .hunk{color:var(--muted)}
`;

function html(head: Head, blocks: readonly Block[]): string {
  const rows: readonly { label: string; value: string }[] = [
    { label: "Project", value: head.repo },
    { label: "Exported", value: head.when },
    { label: "Roles", value: head.roles },
    { label: "Models", value: head.models },
    { label: "Cost", value: head.cost },
    { label: "Redacted", value: head.redacted },
  ];
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(head.title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<header>
<h1>${esc(head.title)}</h1>
<dl>${rows.map(({ label, value }) => `<dt>${label}</dt><dd>${esc(value)}</dd>`).join("")}</dl>
<p class="caveat">${esc(head.caveat)}</p>
</header>
${blocks.map((block) => rendered(HTML, block)).join("\n")}
</main>
</body>
</html>
`;
}
