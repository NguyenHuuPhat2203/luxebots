// The questions a human asked in a PDF and their answers, read out of the chat's own lines, and the search in a PDF's words:
// pure, node checks it (tests/ui/pdftalk.test.ts).
import type { ChannelMsg, PdfSpot, QueueView } from "../../src/core/wire.ts";
import type { Box, Piece } from "./pdfparts.ts";

/** One question. `queued`: another turn of the chat runs first; `note`: what the chat said when no answer came. */
export type Asked = {
  id: string;
  ask: string;
  answer: string;
  state: "queued" | "works" | "done";
  note: string;
};
/** What was asked about one part, oldest first. */
export type Thread = { spot: PdfSpot; asked: Asked[] };

/** The threads of `file` in `chat`, the oldest first. `runs`: the chat's turn runs. An answer is what the agent wrote after
 *  its last tool call or the app's last note: what it says on the way there is for the chat. */
export function threadsOf(
  msgs: readonly ChannelMsg[],
  queue: QueueView | undefined,
  chat: string,
  file: string,
  runs: boolean,
): Thread[] {
  const out = new Map<string, Thread>();
  const put = (spot: PdfSpot, asked: Asked) => {
    const has = out.get(spot.thread);
    if (has) has.asked.push(asked);
    else out.set(spot.thread, { spot, asked: [asked] });
  };
  let now: Asked | null = null;
  let kept = ""; // what it wrote before the last tool call: the answer when nothing comes after it
  const end = () => {
    if (now) {
      now.answer ||= kept;
      now.state = "done";
    }
    now = null;
    kept = "";
  };
  for (const m of msgs) {
    if (m.channel !== chat) continue;
    if (m.type === "human") {
      if (m.told && !m.about) continue; // a word to the turn that runs
      end();
      if (m.about?.file !== file) continue;
      now = { id: m.client ?? "", ask: m.text, answer: "", state: "works", note: "" };
      put(m.about, now);
    } else if (!now) continue;
    else if (m.type === "notify") {
      now.note = m.text;
      kept = now.answer || kept;
      now.answer = "";
    } else if (m.type === "trace" && !m.parent) {
      if (m.kind === "tool_use" || (m.kind === "delta" && m.tool)) {
        kept = now.answer || kept;
        now.answer = "";
      } else if (
        (m.kind === "text" || m.kind === "delta") &&
        !(m.input as { thinking?: boolean } | null)?.thinking
      )
        now.answer = [now.answer, m.text.trim()].filter(Boolean).join("\n\n");
      else if (m.kind === "result" && m.role !== "router") end();
    }
  }
  if (!runs) end();
  for (const c of queue?.cards ?? [])
    if (c.about?.file === file)
      put(c.about, { id: c.id, ask: c.text, answer: "", state: "queued", note: "" });
  return [...out.values()];
}

const bare = (s: string) => s.toLowerCase().replace(/[\s\u00ad-]/g, "");

/** Where `words` stand among a page's runs, each place as the boxes that cover it. Spaces, line ends and hyphens do not count. */
export function findIn(pieces: readonly Piece[], words: string): Box[][] {
  const wanted = bare(words);
  if (wanted === "") return [];
  let all = "";
  const at: { piece: Piece; from: number; to: number }[] = [];
  for (const piece of pieces) {
    const from = all.length;
    all += bare(piece.text);
    at.push({ piece, from, to: all.length });
  }
  const out: Box[][] = [];
  for (let i = all.indexOf(wanted); i >= 0; i = all.indexOf(wanted, i + wanted.length)) {
    const end = i + wanted.length;
    out.push(
      at
        .filter((a) => a.to > i && a.from < end)
        .map(({ piece: p, from, to }) => {
          if (!p.flat) return p;
          // its letters are taken as equally wide
          const [s, e] = [
            Math.max(0, i - from) / (to - from),
            Math.min(1, (end - from) / (to - from)),
          ];
          return { x: p.x + p.w * s, y: p.y, w: p.w * (e - s), h: p.h };
        }),
    );
  }
  return out;
}

const LABEL = 60;
/** What a part is called: the document's own name for it, or its first words. */
export const labelOf = (label: string, text: string, page: number): string =>
  label ||
  (text.length > LABEL ? `${text.slice(0, LABEL).trimEnd()}…` : text.trim()) ||
  `Part of page ${page}`;
