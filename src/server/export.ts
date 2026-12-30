/**
 * A channel's log as one file a human can keep or send on: Markdown, or one self-contained HTML
 * page (inline CSS, no script, no address that loads). The transcript is read once into blocks
 * and drawn in the format asked for; every string of it goes through the `Redactor` first, in
 * the order it is read, so a value is one placeholder in the whole file.
 */
import { clipText } from "../brains/brain.ts";
import type { ChannelMessage } from "../core/wire.ts";
import { decimals, isoDate, isoSeconds } from "../std/compat.ts";
import type { Counts, Redactor } from "../std/redact.ts";

export const FORMATS = ["md", "html"] as const;
export type Format = (typeof FORMATS)[number];

/** `format` as a `Format`, or null. */
export function asFormat(format: string): Format | null {
  return FORMATS.find((f) => f === format) ?? null;
}

/** The file an export is: its name, its content type and its text. */
export interface Exported {
  name: string;
  type: string;
  body: string;
}

/** What an export is made of besides the log. `redactor` null: nothing is taken out (`raw`). */
export interface ExportOpts {
  format: Format;
  /** the chat or the feature the log is of */
  channel: string;
  /** the project's folder */
  repo: string;
  now: Date;
  redactor: Redactor | null;
}

/** The lines of a tool's output an export keeps, and the characters. */
const OUTPUT_LINES = 30;
const OUTPUT_CHARS = 3000;

/** What the header says of the redaction: it lowers the risk and is no guarantee. */
const CAVEAT =
  "Redaction lowers the risk of a leak and is no guarantee: a name the machine does not know, a postal address and anything said in free words stay. Read the file before you share it.";

const RAW_CAVEAT =
  "This file is not redacted: it may hold secrets and personal data. Keep it to yourself.";

type Block =
  | { t: "human"; text: string; at: string; note: string }
  | { t: "reply"; role: string; text: string; sub: boolean }
  | { t: "tool"; tool: string; summary: string; output: string | null; failed: boolean }
  | { t: "diff"; file: string; stat: string; text: string }
  | { t: "slip"; kind: string; text: string }
  | { t: "answer"; text: string }
  | { t: "note"; text: string; at: string }
  | { t: "result"; role: string; text: string };

/** Everything the transcript says of itself that the header sums up. */
interface Facts {
  roles: Set<string>;
  models: Set<string>;
  cost: number;
}

const stamp = (at: number | undefined): string =>
  at === undefined
    ? ""
    : isoSeconds(new Date(at * 1000))
        .replace("T", " ")
        .slice(0, 16);

/** The blocks of a log, every string redacted as it is read. */
function read(
  msgs: readonly ChannelMessage[],
  scrub: (s: string) => string,
  facts: Facts,
): Block[] {
  const blocks: Block[] = [];
  const calls = new Map<string, Extract<Block, { t: "tool" }>>();
  for (const m of msgs) {
    if (m.type === "human") {
      const how = [
        m.told ? "steered" : "",
        m.seat ?? "",
        m.images ? `${m.images} image(s)` : "",
        ...(m.pdfs ?? []).map(scrub),
      ];
      blocks.push({
        t: "human",
        text: scrub(m.text ?? ""),
        at: stamp(m.at),
        note: how.filter(Boolean).join(", "),
      });
    } else if (m.type === "notify") {
      blocks.push({ t: "note", text: scrub(m.text), at: stamp(m.at) });
    } else if (m.type === "ask") {
      blocks.push({
        t: "slip",
        kind: m.gate ? `${m.kind}: ${scrub(m.gate)}` : m.kind,
        text: scrub(m.text),
      });
    } else if (m.type === "decision") {
      const word = m.withdrawn ? "withdrawn" : m.approved ? "approved" : "rejected";
      blocks.push({ t: "answer", text: `${m.kind} slip ${word}` });
    } else if (m.type === "trace") {
      traced(m, blocks, calls, scrub, facts);
    }
  }
  return blocks;
}

function traced(
  m: Extract<ChannelMessage, { type: "trace" }>,
  blocks: Block[],
  calls: Map<string, Extract<Block, { t: "tool" }>>,
  scrub: (s: string) => string,
  facts: Facts,
): void {
  if (m.kind === "rate_limit") return;
  const input = m.input as { thinking?: boolean; model?: string; costUsd?: number } | null;
  if (m.role !== "") facts.roles.add(scrub(m.role));
  if (typeof input?.model === "string") facts.models.add(scrub(input.model));
  const role = scrub(m.role);
  if (m.kind === "text" && !input?.thinking && m.text.trim() !== "") {
    blocks.push({ t: "reply", role, text: scrub(m.text), sub: Boolean(m.parent) });
  } else if (m.kind === "tool_use") {
    const block: Extract<Block, { t: "tool" }> = {
      t: "tool",
      tool: scrub(m.tool ?? "tool"),
      summary: scrub(m.text),
      output: null,
      failed: false,
    };
    blocks.push(block);
    if (m.call) calls.set(m.call, block);
  } else if (m.kind === "tool_result") {
    let block = m.call ? calls.get(m.call) : undefined;
    if (block === undefined) {
      block = {
        t: "tool",
        tool: scrub(m.tool ?? "tool"),
        summary: "",
        output: null,
        failed: false,
      };
      blocks.push(block);
    }
    const out = scrub(m.text);
    const kept = clipText(out, "head", OUTPUT_LINES, OUTPUT_CHARS);
    const more = kept.totalLines ? `\n… ${kept.totalLines} lines, the rest is left out` : "";
    block.output = out === "" ? "" : kept.text + more;
    block.failed = Boolean((m.input as { isError?: boolean } | null)?.isError);
  } else if (m.kind === "diff") {
    const d = m.input as { file?: string; add?: number; del?: number } | null;
    blocks.push({
      t: "diff",
      file: scrub(d?.file ?? ""),
      stat: `+${d?.add ?? 0} -${d?.del ?? 0}`,
      text: scrub(m.text),
    });
  } else if (m.kind === "result") {
    if (m.role !== "router") facts.cost += input?.costUsd ?? 0;
    if (m.text.trim() !== "") blocks.push({ t: "result", role, text: scrub(m.text) });
  }
}

/** The first line of `text`, as a title: spaces for line breaks, at most 120 characters. */
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, 120);

/** What the file is named by: letters, digits and dashes of the title, at most 40. */
function slug(title: string): string {
  const plain = title
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replaceAll("đ", "d")
    .replaceAll("Đ", "D")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return plain === "" ? "chat" : plain;
}

function countsLine(counts: Counts, raw: boolean): string {
  if (raw) return "off";
  const parts = Object.entries(counts).map(([kind, n]) => `${kind}=${n}`);
  return parts.length === 0 ? "nothing found" : parts.join(" ");
}

/**
 * The export of `msgs`: the log of one channel, in the order it was said. Everything in it
 * passes `opts.redactor` (title, folder and file name too), except what the harness itself
 * wrote (the header's words).
 */
export function exportLog(msgs: readonly ChannelMessage[], opts: ExportOpts): Exported {
  const scrub = (s: string): string => (opts.redactor ? opts.redactor.redact(s) : s);
  const first = msgs.find((m) => m.type === "human");
  const named = first?.type === "human" ? oneLine(first.text ?? "") : "";
  const title = scrub(named || opts.channel || "chat");
  const repo = scrub(opts.repo);
  const facts: Facts = { roles: new Set(), models: new Set(), cost: 0 };
  const blocks = read(msgs, scrub, facts);
  const head = {
    title,
    repo,
    when: `${isoDate(opts.now)} ${isoSeconds(opts.now).slice(11, 16)}`,
    roles: [...facts.roles].join(", ") || "none",
    models: [...facts.models].join(", ") || "none",
    cost: `$${decimals(facts.cost, 2)}`,
    redacted: countsLine(opts.redactor?.counts ?? {}, opts.redactor === null),
    caveat: opts.redactor === null ? RAW_CAVEAT : CAVEAT,
  };
  const name = `luxebots-${slug(title)}-${isoDate(opts.now)}.${opts.format}`;
  return opts.format === "md"
    ? { name, type: "text/markdown; charset=utf-8", body: markdown(head, blocks) }
    : { name, type: "text/html; charset=utf-8", body: html(head, blocks) };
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

// ---------------------------------------------------------------------------------------------
// Markdown

/** A fence longer than any run of backticks in `text`, so that the text cannot close it. */
function fence(text: string, info = ""): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length));
  const ticks = "`".repeat(Math.max(3, longest + 1));
  return `${ticks}${info}\n${text}\n${ticks}`;
}

/** `text` as an inline code span, whatever backticks it holds (a line break is a space). */
function span(text: string): string {
  const flat = text.replace(/\s+/g, " ");
  const longest = Math.max(0, ...(flat.match(/`+/g) ?? []).map((r) => r.length));
  const ticks = "`".repeat(longest + 1);
  const pad = flat.startsWith("`") || flat.endsWith("`") ? " " : "";
  return `${ticks}${pad}${flat}${pad}${ticks}`;
}

const quote = (text: string): string =>
  text
    .split("\n")
    .map((l) => `> ${l}`.trimEnd())
    .join("\n");

function markdown(h: Head, blocks: readonly Block[]): string {
  const out: string[] = [
    `# ${h.title.replace(/^#+\s*/, "")}`,
    "",
    `- Project: ${span(h.repo)}`,
    `- Exported: ${h.when}`,
    `- Roles: ${h.roles}`,
    `- Models: ${h.models}`,
    `- Cost: ${h.cost}`,
    `- Redacted: ${h.redacted}`,
    "",
    quote(h.caveat),
    "",
    "---",
  ];
  for (const b of blocks) {
    out.push("");
    if (b.t === "human") {
      const how = [b.at, b.note].filter(Boolean).join(", ");
      out.push(`### You${how ? ` (${how})` : ""}`, "", b.text);
    } else if (b.t === "reply") {
      out.push(`### ${b.role}${b.sub ? " (subagent)" : ""}`, "", b.text);
    } else if (b.t === "tool") {
      out.push(`**${b.tool}** ${span(b.summary)}`);
      if (b.output !== null) {
        out.push(
          "",
          b.output === "" ? "_no output_" : fence(b.output, b.failed ? "text error" : "text"),
        );
      }
    } else if (b.t === "diff") {
      out.push(`**${b.file}** (${b.stat})`, "", fence(b.text, "diff"));
    } else if (b.t === "slip") {
      out.push(`### Slip (${b.kind})`, "", b.text);
    } else if (b.t === "answer") {
      out.push(`**Answer:** ${b.text}`);
    } else if (b.t === "note") {
      out.push(quote(`${b.at ? `${b.at} ` : ""}${b.text}`));
    } else {
      out.push(`**${b.role}:** ${b.text}`);
    }
  }
  return `${out.join("\n")}\n`;
}

// ---------------------------------------------------------------------------------------------
// HTML

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** `text` as HTML text or attribute content: the only way a string of the transcript gets into the page. */
export const esc = (text: string): string => text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

/** A reply as HTML: its fenced code in `pre`, the rest as text with its line breaks. */
function prose(text: string): string {
  const parts: string[] = [];
  let code: string[] | null = null;
  let text_: string[] = [];
  const flush = (): void => {
    if (text_.length > 0) parts.push(`<div class="text">${esc(text_.join("\n"))}</div>`);
    text_ = [];
  };
  for (const line of text.split("\n")) {
    if (code === null && /^\s*```/.test(line)) {
      flush();
      code = [];
    } else if (code !== null && /^\s*```\s*$/.test(line)) {
      parts.push(`<pre>${esc(code.join("\n"))}</pre>`);
      code = null;
    } else (code ?? text_).push(line);
  }
  if (code !== null) parts.push(`<pre>${esc(code.join("\n"))}</pre>`);
  flush();
  return parts.join("");
}

/** The lines of a diff, each in its own colour class. */
function diffLines(text: string): string {
  return text
    .split("\n")
    .map((l) => {
      const cls = l.startsWith("+")
        ? "add"
        : l.startsWith("-")
          ? "del"
          : l.startsWith("@@")
            ? "hunk"
            : "";
      return `<span class="${cls}">${esc(l)}</span>`;
    })
    .join("");
}

function section(b: Block): string {
  if (b.t === "human") {
    const how = [b.at, b.note].filter(Boolean).join(", ");
    return `<section class="human"><h3>You${how ? ` <small>${esc(how)}</small>` : ""}</h3>${prose(b.text)}</section>`;
  }
  if (b.t === "reply") {
    return `<section class="reply"><h3>${esc(b.role)}${b.sub ? " <small>subagent</small>" : ""}</h3>${prose(b.text)}</section>`;
  }
  if (b.t === "tool") {
    const head = `<p class="tool"><b>${esc(b.tool)}</b> <code>${esc(b.summary)}</code></p>`;
    if (b.output === null) return head;
    const lines = b.output === "" ? 0 : b.output.split("\n").length;
    const label = b.failed ? `error output (${lines} lines)` : `output (${lines} lines)`;
    return `${head}<details${b.failed ? ' class="error"' : ""}><summary>${label}</summary><pre>${esc(b.output)}</pre></details>`;
  }
  if (b.t === "diff") {
    return `<p class="tool"><b>${esc(b.file)}</b> <small>${esc(b.stat)}</small></p><pre class="diff">${diffLines(b.text)}</pre>`;
  }
  if (b.t === "slip") {
    return `<section class="slip"><h3>Slip <small>${esc(b.kind)}</small></h3>${prose(b.text)}</section>`;
  }
  if (b.t === "answer") return `<p class="answer"><b>Answer:</b> ${esc(b.text)}</p>`;
  if (b.t === "note") {
    return `<p class="note">${b.at ? `<small>${esc(b.at)}</small> ` : ""}${esc(b.text)}</p>`;
  }
  return `<p class="result"><b>${esc(b.role)}:</b> ${esc(b.text)}</p>`;
}

const STYLE = `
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

function html(h: Head, blocks: readonly Block[]): string {
  const rows: [string, string][] = [
    ["Project", h.repo],
    ["Exported", h.when],
    ["Roles", h.roles],
    ["Models", h.models],
    ["Cost", h.cost],
    ["Redacted", h.redacted],
  ];
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(h.title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<header>
<h1>${esc(h.title)}</h1>
<dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
<p class="caveat">${esc(h.caveat)}</p>
</header>
${blocks.map(section).join("\n")}
</main>
</body>
</html>
`;
}
