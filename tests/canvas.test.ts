import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Canvas } from "../src/chat/canvas.ts";
import { SEATS } from "../src/chat/seats.ts";
import type { BrainRequest, BrainResult, HarnessTool } from "../src/core/domain.ts";
import type { CanvasBody } from "../src/core/wire.ts";
import { personalApp, startServer, tmpDir } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";
import { CHAT, Writer } from "./support/writer.ts";

const SVG = '<svg viewBox="0 0 4 3"><path d="M0 0h4"/></svg>';

/** A developer that keeps the tools it was lent, and shows `shows` in its next turn. */
class Artist extends Writer {
  tools: string[] = [];
  shows: Record<string, string>[] = [];
  answers: string[] = [];

  override async run(
    request: BrainRequest,
    trace?: Parameters<Writer["run"]>[1],
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (request.claude_code) {
      this.tools = request.functions.map((f) => f.name);
      const show = request.functions.find((f) => f.name === "show_figure");
      for (const a of this.shows.splice(0))
        this.answers.push((await show?.handler(a)) ?? "no tool");
    }
    return super.run(request, trace, signal);
  }
}

test("test_what_the_developer_shows_or_leaves_in_its_change_is_on_the_canvas_version_by_version", async () => {
  freshHome();
  const dir = tmpDir();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const brain = new Artist(repo);
  const { app, project } = personalApp(dir, brain, { repo });
  const server = await startServer(app);
  const list = async () =>
    ((await (await fetch(`${server.url}/api/canvas`)).json()) as CanvasBody).figures;
  const say = async (opts: { seat?: "guest" } = {}) => {
    await project.lobby.say("draw", { chat: CHAT, ...opts }).promise;
    await project.orch.waitIdle();
  };
  try {
    assert.deepEqual(await list(), []);
    brain.script = { "out/loss.png": "one", "index.html": "<p>the app</p>", "a.txt": "x" };
    brain.shows = [{ title: "The flow", svg: SVG }];
    await say();
    const first = await list();
    assert.deepEqual(
      first.map((f) => [f.title, f.file, f.kind, f.chat]).sort(),
      [
        ["The flow", null, "image", CHAT],
        ["loss.png", "out/loss.png", "image", CHAT], // taken from the change; the app's own page is not
      ].sort(),
    );

    const drawn = first.find((f) => f.file === null);
    const got = await fetch(`${server.url}${drawn?.url}`);
    assert.equal(got.headers.get("content-type"), "image/svg+xml");
    assert.match(
      got.headers.get("content-security-policy") ?? "",
      /^sandbox allow-scripts; default-src 'none'/,
    );
    assert.match(
      await got.text(),
      /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="4" height="3" viewBox/,
    ); // a browser needs it
    const png = first.find((f) => f.file !== null);
    assert.equal(
      (await fetch(`${server.url}${png?.url}`)).headers.get("content-security-policy"),
      null,
    );

    // the picture written again is version 2, the untouched one is not kept twice, and version 1 keeps its bytes
    brain.script = { "out/loss.png": "two" };
    brain.shows = [
      { title: "Loss by epoch", file: "out/loss.png" },
      { title: "The flow", svg: SVG },
    ];
    await say();
    const second = await list();
    assert.equal(second.length, 3);
    const loss = second.filter((f) => f.of === "out/loss.png");
    assert.deepEqual(
      loss.map((f) => f.title),
      ["Loss by epoch", "Loss by epoch"].slice(0, loss.length),
    );
    const bytes = await Promise.all(
      loss.map(async (f) => (await fetch(`${server.url}${f.url}`)).text()),
    );
    assert.deepEqual(bytes, ["two", "one"]);

    // a guest is lent no such tool
    await say({ seat: "guest" });
    assert.ok(!brain.tools.includes("show_figure"));
    assert.ok(SEATS.guest.kit);

    // a version taken off is gone, the file it came from is not; an address that is no figure's is refused
    const gone = await fetch(`${server.url}/api/canvas/${loss[0].id}`, { method: "DELETE" });
    assert.equal(gone.status, 200);
    assert.equal(
      (await fetch(`${server.url}/api/canvas/${loss[0].id}`, { method: "DELETE" })).status,
      404,
    );
    assert.equal((await fetch(`${server.url}${loss[0].url}`)).status, 404);
    assert.equal(readFileSync(path.join(repo, "out/loss.png"), "utf-8"), "two");
    assert.equal((await fetch(`${server.url}/api/canvas/canvas.json`)).status, 404);
  } finally {
    await server.close();
  }
});

test("test_a_figure_is_a_file_of_the_repo_or_a_drawing_and_qas_screenshots_are_listed_with_them", async () => {
  const dir = tmpDir();
  const repo = path.join(dir, "repo");
  const shots = path.join(dir, "shots");
  mkdirSync(path.join(shots, "f1"), { recursive: true });
  mkdirSync(repo);
  writeFileSync(path.join(shots, "f1", "bell-open.png"), "shot");
  writeFileSync(path.join(dir, "secret.svg"), SVG);
  writeFileSync(path.join(repo, "notes.txt"), "x");
  writeFileSync(path.join(repo, "bad.mmd"), "%%{init: {}}%%\ngraph TD");
  writeFileSync(path.join(repo, "flow.mmd"), "%% how it goes\ngraph TD\n  a --> b");
  writeFileSync(path.join(repo, "report.pdf"), "pdf");
  writeFileSync(path.join(repo, "settings.json"), '{"data": 1}');
  writeFileSync(path.join(repo, "plot.py"), "x");
  writeFileSync(path.join(dir, "raw.csv"), "a\n1\n");
  const make = () =>
    new Canvas({ dir: path.join(dir, "canvas"), shots, chatOf: (f) => (f === "f1" ? CHAT : null) });
  const canvas = make();
  const tool: HarnessTool = canvas.tool("f1", repo);
  const refused: [Record<string, unknown>, RegExp][] = [
    [{ svg: SVG }, /title is empty/],
    [{ title: "x" }, /exactly one of/],
    [{ title: "x", svg: SVG, html: "<p>" }, /exactly one of/],
    [{ title: "x", svg: "a circle" }, /not an SVG/],
    [{ title: "x", diagram: "%%{init: {}}%%\nclassDiagram" }, /takes no settings/],
    [{ title: "x", diagram: "---\ntitle: x\n---\nclassDiagram" }, /takes no settings/],
    [{ title: "x", diagram: "%% only a remark\n{}" }, /is not Mermaid/],
    [{ title: "x", file: "bad.mmd" }, /bad\.mmd takes no settings/],
    [{ title: "x", file: "../secret.svg" }, /outside the repo/],
    [{ title: "x", file: "notes.txt" }, /not one of \.png/],
    [{ title: "x", file: "gone.png" }, /no such file/],
    [{ title: "x", file: "settings.json" }, /settings\.json is not a Plotly figure/],
    [{ title: "x", chart: '{"data": [NaN]}' }, /not a Plotly figure/],
    [{ title: "x", chart: { data: [] }, script: "gone.py" }, /no such file: gone\.py/],
    [{ title: "x", chart: { data: [] }, data_files: ["gone.csv"] }, /no such file: gone\.csv/],
  ];
  for (const [args, why] of refused)
    assert.match(await tool.handler(args), why, JSON.stringify(args));
  assert.match(
    await tool.handler({ title: "Report", file: "report.pdf" }),
    /"Report", version 1 \([0-9a-f]+\.pdf\)$/,
  );
  // a chart is its values, and knows its script and its data, in the repo or outside it
  const made = { script: "plot.py", data_files: ["../raw.csv", path.join(repo, "notes.txt")] };
  const loss = { title: "Loss", chart: { data: [{ y: [3, 1] }], layout: {} } };
  assert.match(await tool.handler({ ...loss, ...made }), /version 1 \([0-9a-f]+\.json\)$/);
  const chart = () => canvas.list().filter((f) => f.title === "Loss");
  const outside = realpathSync(path.join(dir, "raw.csv")).replaceAll("\\", "/");
  assert.deepEqual(
    [chart()[0].kind, chart()[0].script, chart()[0].data],
    ["chart", "plot.py", [outside, "notes.txt"]],
  );
  const next = { title: "Loss", chart: JSON.stringify({ data: [{ y: [3, 2] }] }) }; // a model may send it as text
  assert.match(await tool.handler(next), /version 2/);
  assert.deepEqual(chart()[0].script, "plot.py"); // nothing said: made as the version before
  for (const f of chart()) canvas.remove(f.id ?? 0);
  // of a change's JSON only a file named as a chart is one, and only when it is
  writeFileSync(path.join(repo, "a.plotly.json"), '{"data": []}');
  writeFileSync(path.join(repo, "b.plotly.json"), "{}");
  const change = ["a.plotly.json", "b.plotly.json", "settings.json", "bad.mmd", "flow.mmd"];
  canvas.collect("f1", repo, change);
  assert.deepEqual(
    canvas.list().flatMap((f) => (f.kind === "chart" ? [f.file] : [])),
    ["a.plotly.json"],
  );
  const diagrams = () => canvas.list().filter((f) => f.kind === "diagram");
  assert.deepEqual(
    diagrams().map((f) => f.file),
    ["flow.mmd"],
  );
  const classes = { title: "Classes", diagram: "classDiagram\n  A <|-- B" };
  assert.match(await tool.handler(classes), /version 1 \([0-9a-f]+\.mmd\)$/);
  for (const f of [...diagrams(), ...chart(), ...canvas.list().filter((f) => f.kind === "chart")])
    canvas.remove(f.id ?? 0);
  assert.match(await tool.handler({ title: "Board", html: "<h1>1</h1>" }), /version 1/);
  assert.match(await tool.handler({ title: "Board", html: "<h1>2</h1>" }), /version 2/);
  assert.match(await tool.handler({ title: "Board", html: "<h1>2</h1>" }), /version 2/); // the same again

  const after = make(); // a restart
  assert.deepEqual(
    after
      .list()
      .map((f) => [f.title, f.kind, f.chat, f.id !== null])
      .sort(),
    [
      ["Board", "page", CHAT, true],
      ["Board", "page", CHAT, true],
      ["Report", "pdf", CHAT, true],
      ["bell open", "image", CHAT, false], // it stays with its feature
    ],
  );
  after.collect(CHAT, repo, ["deleted.png"]); // a change may delete a picture
  assert.equal(after.list().length, 4);
  rmSync(shots, { recursive: true });
  assert.equal(after.list().length, 3);
});
