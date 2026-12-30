import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { BrainRequest, BrainResult } from "../src/core/domain.ts";
import type { ChannelMessage, PdfSpot, QueueView } from "../src/core/wire.ts";
import { pagesOf, pdfTool } from "../src/repo/pdf.ts";
import {
  eventually,
  freshHome,
  personalApp,
  startServer,
  temporaryFolder,
} from "./support/helpers.ts";
import { CHAT, ScriptedWriter } from "./support/writer.ts";

function pdfWithoutObjectTable(pages: readonly (readonly string[])[]): string {
  const kids = pages.map((_, i) => `${4 + 2 * i} 0 R`).join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...pages.flatMap((lines, i) => {
      const words = lines.map((l) => `(${l}) Tj T*`).join("\n");
      const stream = `BT /F1 12 Tf 14 TL 72 700 Td\n${words}\nET`;
      return [
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]" +
          ` /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + 2 * i} 0 R >>`,
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
      ];
    }),
  ];
  const body = objects.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join("");
  return `%PDF-1.4\n${body}trailer << /Root 1 0 R >>\n`;
}

test("test_an_agent_reads_the_pages_of_a_pdf_and_finds_words_in_it_and_only_in_the_repo", async () => {
  const dir = temporaryFolder();
  const repo = path.join(dir, "repo");
  mkdirSync(repo);
  writeFileSync(path.join(dir, "out.pdf"), pdfWithoutObjectTable([["secret"]]));
  writeFileSync(path.join(repo, "broken.pdf"), "no pdf at all");
  const pages = [["Attention is", "all you need"], [], ["The decoder attends", "to the encoder"]];
  writeFileSync(path.join(repo, "a.pdf"), pdfWithoutObjectTable(pages));
  const read = (input: Record<string, string>): Promise<string> => pdfTool(repo).handler(input);

  const all = await read({ file: "a.pdf" });
  assert.match(all, /^3 pages\n\n--- page 1 ---\nAttention is\nall you need\n/);
  assert.match(all, /--- page 2 ---\n\(no words: a scan or a picture\)/);
  assert.doesNotMatch(await read({ file: "./a.pdf", pages: "3" }), /Attention/);
  assert.equal(
    await read({ file: "a.pdf", find: "Attends to" }),
    "page 3: …The decoder attends to the encoder…",
    "words are found across the end of a line",
  );
  assert.equal(await read({ file: "a.pdf", find: "banana" }), '"banana" is on none of its 3 pages');
  assert.match(await read({ file: "a.pdf", pages: "9" }), /^error: it has pages 1 to 3/);
  assert.match(await read({ file: "broken.pdf" }), /^error: this PDF could not be read/);
  for (const file of ["../out.pdf", path.join(dir, "out.pdf"), "none.pdf", "a.txt"])
    assert.match(await read({ file }), /^error: no such PDF in the repo/, file);
});

test("test_the_pages_an_agent_asks_for", () => {
  for (const [said, last, pages] of [
    ["", 3, [1, 2, 3]],
    ["2", 3, [2]],
    ["9, 1-2,2", 20, [1, 2, 9]],
    ["4 – 90", 5, [4, 5]],
    ["6", 5, null],
    ["3-1", 5, null],
    ["all", 5, null],
  ] as const)
    assert.deepEqual(pagesOf(said, last), pages, said);
  assert.equal(
    pagesOf("1-900", 900)?.length,
    13,
    "one page more than it reads, so that it can say where it stopped",
  );
});

class HeldDeveloper extends ScriptedWriter {
  readonly runs: BrainRequest[] = [];
  readonly release = Promise.withResolvers<void>();

  override async run(
    request: BrainRequest,
    trace?: Parameters<ScriptedWriter["run"]>[1],
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (request.claudeCode && this.runs.push(request) === 1) await this.release.promise;
    return super.run(request, trace, signal);
  }
}

test("test_a_question_asked_in_a_pdf_reaches_the_agent_with_its_part_and_the_chat_keeps_where", async () => {
  freshHome();
  const dir = temporaryFolder();
  const brain = new HeldDeveloper(path.join(dir, "repo"));
  const { app, project } = personalApp(dir, brain);
  const server = await startServer(app);
  const spot: PdfSpot = {
    thread: "t1",
    file: "docs/a.pdf",
    page: 3,
    box: [0.1, 0.2, 0.5, 0.25],
    label: "Figure 1",
    quote: "Figure 1: The model.\nTwo stacks.",
  };
  const send = (body: object): Promise<Response> =>
    fetch(`${server.url}/api/lobby`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat: CHAT, model: "sonnet", mode: "one", ...body }),
    });
  const humanLines = (): (string | undefined)[][] =>
    (project.log.load(CHAT) as ChannelMessage[]).flatMap((m) =>
      m.type === "human" ? [[m.text, m.about?.thread, m.about?.quote]] : [],
    );
  try {
    assert.equal((await send({ text: "Why two?", about: spot, id: "q1" })).status, 200);
    await eventually("the first run starts", () => brain.runs.length === 1);
    const asked = brain.runs[0].instruction;
    assert.match(asked, /page 3 of the PDF "docs\/a\.pdf"/);
    assert.match(
      asked,
      /> Figure 1: The model\.\n> Two stacks\.\n\nTheir question, .*:\n\nWhy two\?$/,
    );

    const more = { ...spot, quote: "" };
    assert.equal(
      (await send({ text: "And the left?", about: more, id: "q2", kind: "follow_up" })).status,
      200,
      "asked while the agent works: it waits for a turn of its own",
    );
    const queues = (await (await fetch(`${server.url}/api/queues`)).json()) as Record<
      string,
      QueueView
    >;
    assert.deepEqual(queues[CHAT].cards[0].about, more, "the queue says where it belongs");
    brain.release.resolve();
    await eventually("the second run starts", () => brain.runs.length === 2);
    assert.match(
      brain.runs[1].instruction,
      /the same place as before: "Figure 1"[^>]*\n\nAnd the left\?$/,
    );
    const chosen: PdfSpot = {
      ...{ ...spot, thread: "t2", label: "of the values", quote: "of the values" },
      marks: [
        [3, 0.1, 0.9, 0.5, 0.01],
        [4, 0.1, 0.1, 0.2, 0.01],
      ],
      around: "A weighted sum\n\nof the values.",
    };
    assert.equal((await send({ text: "Which?", about: chosen, id: "q3" })).status, 200);
    await eventually("the third run starts", () => brain.runs.length === 3);
    const third = brain.runs[2].instruction;
    assert.match(third, /pages 3 to 4 of .* words they chose: "of the values"/);
    assert.match(
      third,
      /> of the values\n\nThey stand in:\n> A weighted sum\n> \n> of the values\.\n\nTheir question, .*:\n\nWhich\?$/,
    );
    const kept = project.log.load(CHAT).findLast((m) => m.type === "human") as { about?: PdfSpot };
    assert.deepEqual(kept.about, chosen);

    const explain = "Explain this in plain words.";
    for (const [i, id] of ["q4", "q5"].entries()) {
      assert.equal((await send({ text: explain, about: chosen, id })).status, 200);
      await eventually("the next run starts", () => brain.runs.length === 4 + i);
      assert.match(
        brain.runs[3 + i].instruction,
        /typed before, which was: "Which\?"$/,
        "the button's words are English: the answer is in the language typed before",
      );
    }

    assert.deepEqual(
      humanLines(),
      [
        ["Why two?", "t1", spot.quote],
        ["And the left?", "t1", ""],
        ["Which?", "t2", "of the values"],
        [explain, "t2", "of the values"],
        [explain, "t2", "of the values"],
      ],
      "the chat shows the human's own words",
    );

    for (const wrong of [
      "here",
      { ...spot, page: 0 },
      { ...spot, box: [0, 0, 2, 1] },
      { ...spot, box: [0, 0, 1] },
      { ...spot, thread: "" },
      { ...spot, quote: undefined },
      { ...spot, marks: [[3, 0, 0, 1]] },
      { ...spot, marks: [[0, 0, 0, 1, 1]] },
      { ...spot, around: 5 },
    ])
      assert.equal((await send({ text: "x", about: wrong })).status, 400, JSON.stringify(wrong));
  } finally {
    await server.close();
    await app.stop();
  }
});
