import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Canvas } from "../src/chat/canvas.ts";
import { diagramProblem } from "../src/chat/figure_formats.ts";
import { SEATS } from "../src/chat/seats.ts";
import type { BrainRequest, BrainResult, HarnessTool } from "../src/core/domain.ts";
import type { CanvasBody, FigureEdit, FigureEdited, FigureVersion } from "../src/core/wire.ts";
import { loadsFromElsewhere } from "../ui/src/mermaid_flowchart.ts";
import { freshHome, personalApp, startServer, temporaryFolder } from "./support/helpers.ts";
import { CHAT, ScriptedWriter } from "./support/writer.ts";

const SVG = '<svg viewBox="0 0 4 3"><path d="M0 0h4"/></svg>';

type CanvasReply = { status: number; body: FigureEdited & { error?: string } };
type PngPicture = { mediaType: "image/png"; data: string };

class Artist extends ScriptedWriter {
  tools: string[] = [];
  shows: Record<string, string>[] = [];
  answers: string[] = [];

  override async run(
    request: BrainRequest,
    trace?: Parameters<ScriptedWriter["run"]>[1],
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (request.claudeCode) {
      this.tools = request.access.functions.map((f) => f.name);
      const show = request.access.functions.find((f) => f.name === "show_figure");
      for (const shown of this.shows.splice(0))
        this.answers.push((await show?.handler(shown)) ?? "no tool");
    }
    return super.run(request, trace, signal);
  }
}

test("test_what_the_developer_shows_or_leaves_in_its_change_is_on_the_canvas_version_by_version", async () => {
  freshHome();
  const dir = temporaryFolder();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const brain = new Artist(repo);
  const { app, project } = personalApp(dir, brain, { repo });
  const server = await startServer(app);
  const list = async (): Promise<FigureVersion[]> =>
    ((await (await fetch(`${server.url}/api/canvas`)).json()) as CanvasBody).figures;
  const say = async (opts: { seat?: "guest" } = {}): Promise<void> => {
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
        ["loss.png", "out/loss.png", "image", CHAT],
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
      "a browser needs it",
    );
    const png = first.find((f) => f.file !== null);
    assert.equal(
      (await fetch(`${server.url}${png?.url}`)).headers.get("content-security-policy"),
      "frame-ancestors 'self'",
    );

    brain.script = { "out/loss.png": "two" };
    brain.shows = [
      { title: "Loss by epoch", file: "out/loss.png" },
      { title: "The flow", svg: SVG },
    ];
    await say();
    const second = await list();
    assert.equal(second.length, 3);
    const loss = second.filter((f) => f.figureKey === "out/loss.png");
    assert.deepEqual(
      loss.map((f) => f.title),
      ["Loss by epoch", "Loss by epoch"].slice(0, loss.length),
    );
    const bytes = await Promise.all(
      loss.map(async (f) => (await fetch(`${server.url}${f.url}`)).text()),
    );
    assert.deepEqual(bytes, ["two", "one"]);

    await say({ seat: "guest" });
    assert.ok(!brain.tools.includes("show_figure"));
    assert.ok(SEATS.guest.kit);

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
  const dir = temporaryFolder();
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
  const make = (): Canvas =>
    new Canvas({
      dir: path.join(dir, "canvas"),
      shots,
      chatOf: (featureId: string): string | null => (featureId === "f1" ? CHAT : null),
    });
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
    [{ title: "x", chart: { data: [] }, dataFiles: ["gone.csv"] }, /no such file: gone\.csv/],
  ];
  for (const [args, why] of refused)
    assert.match(await tool.handler(args), why, JSON.stringify(args));
  assert.match(
    await tool.handler({ title: "Report", file: "report.pdf" }),
    /"Report", version 1 \([0-9a-f]+\.pdf\)$/,
  );
  const made = { script: "plot.py", dataFiles: ["../raw.csv", path.join(repo, "notes.txt")] };
  const loss = { title: "Loss", chart: { data: [{ y: [3, 1] }], layout: {} } };
  assert.match(await tool.handler({ ...loss, ...made }), /version 1 \([0-9a-f]+\.json\)$/);
  const chart = (): FigureVersion[] => canvas.list().filter((f) => f.title === "Loss");
  const outside = realpathSync(path.join(dir, "raw.csv")).replaceAll("\\", "/");
  assert.deepEqual(
    [chart()[0].kind, chart()[0].script, chart()[0].data],
    ["chart", "plot.py", [outside, "notes.txt"]],
  );
  const next = { title: "Loss", chart: JSON.stringify({ data: [{ y: [3, 2] }] }) };
  assert.match(await tool.handler(next), /version 2/);
  assert.deepEqual(chart()[0].script, "plot.py", "nothing said: made as the version before");
  for (const figure of chart()) canvas.remove(figure.id ?? 0);
  writeFileSync(path.join(repo, "a.plotly.json"), '{"data": []}');
  writeFileSync(path.join(repo, "b.plotly.json"), "{}");
  const change = ["a.plotly.json", "b.plotly.json", "settings.json", "bad.mmd", "flow.mmd"];
  await canvas.collect("f1", repo, change);
  assert.deepEqual(
    canvas.list().flatMap((f) => (f.kind === "chart" ? [f.file] : [])),
    ["a.plotly.json"],
  );
  const diagrams = (): FigureVersion[] => canvas.list().filter((f) => f.kind === "diagram");
  assert.deepEqual(
    diagrams().map((f) => f.file),
    ["flow.mmd"],
  );
  const classes = { title: "Classes", diagram: "classDiagram\n  A <|-- B" };
  assert.match(await tool.handler(classes), /version 1 \([0-9a-f]+\.mmd\)$/);
  for (const figure of [
    ...diagrams(),
    ...chart(),
    ...canvas.list().filter((figure) => figure.kind === "chart"),
  ])
    canvas.remove(figure.id ?? 0);
  assert.match(await tool.handler({ title: "Board", html: "<h1>1</h1>" }), /version 1/);
  assert.match(await tool.handler({ title: "Board", html: "<h1>2</h1>" }), /version 2/);
  assert.match(
    await tool.handler({ title: "Board", html: "<h1>2</h1>" }),
    /version 2/,
    "the same again",
  );

  const after = make();
  assert.deepEqual(
    after
      .list()
      .map((f) => [f.title, f.kind, f.chat, f.id !== null])
      .sort(),
    [
      ["Board", "page", CHAT, true],
      ["Board", "page", CHAT, true],
      ["Report", "pdf", CHAT, true],
      ["bell open", "image", CHAT, false],
    ],
  );
  await after.collect(CHAT, repo, ["deleted.png"]);
  assert.equal(after.list().length, 4);
  rmSync(shots, { recursive: true });
  assert.equal(after.list().length, 3);
});

test("test_what_the_human_changes_by_hand_is_the_next_version_and_the_agent_is_told_of_it", async () => {
  freshHome();
  const dir = temporaryFolder();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const brain = new Artist(repo);
  const { app, project } = personalApp(dir, brain, { repo });
  const server = await startServer(app);
  const list = async (of: string): Promise<FigureVersion[]> =>
    ((await (await fetch(`${server.url}/api/canvas`)).json()) as CanvasBody).figures.filter(
      (f) => f.figureKey === of,
    );
  const read = async (url: string): Promise<string> => (await fetch(`${server.url}${url}`)).text();
  const change = async (id: number | null, body: FigureEdit): Promise<CanvasReply> => {
    const reply = await fetch(`${server.url}/api/canvas/${id}`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    return {
      status: reply.status,
      body: (await reply.json()) as FigureEdited & { error?: string },
    };
  };
  const say = async (): Promise<void> => {
    await project.lobby.say("draw", { chat: CHAT }).promise;
    await project.orch.waitIdle();
  };
  const png = (s: string): PngPicture => ({
    mediaType: "image/png" as const,
    data: Buffer.from(s).toString("base64"),
  });
  const chart = (title: string): string =>
    JSON.stringify({ data: [{ y: [1, 2] }], layout: { title } });
  try {
    brain.script = { "sales.plotly.json": chart("Sales"), "shot.png": "bytes" };
    brain.shows = [{ title: "Flow", diagram: "flowchart TD\n A --> B" }];
    await say();

    const [sales] = await list("sales.plotly.json");
    const second = await change(sales.id, { source: chart("Revenue"), said: '- title: "Revenue"' });
    assert.deepEqual(
      [second.status, second.body.version, second.body.figure.hand],
      [200, 2, '- title: "Revenue"'],
    );
    const third = await change(second.body.figure.id, {
      source: chart("Revenue, 2026"),
      said: "- more",
    });
    assert.equal(third.body.figure.hand, '- title: "Revenue"\n- more');
    assert.equal(readFileSync(path.join(repo, "sales.plotly.json"), "utf-8"), chart("Sales"));
    brain.script = { "other.txt": "x" };
    await say();
    assert.equal((await list("sales.plotly.json")).length, 3);
    assert.equal(await read((await list("sales.plotly.json"))[0].url), chart("Revenue, 2026"));

    brain.shows = [
      { title: "Sales", file: "sales.plotly.json" },
      { title: "Flow", diagram: "flowchart TD\n A --> B" },
    ];
    const [flow] = await list("Flow");
    assert.equal((await change(flow.id, { source: "flowchart TD\n A --> C" })).body.version, 2);
    brain.answers = [];
    brain.script = { "sales.plotly.json": chart("Sales again") };
    brain.shows.push({ title: "Flow", diagram: "flowchart TD\n A --> C --> D" });
    brain.shows.push({ title: "Flow", diagram: "flowchart TD\n A --> C --> E" });
    await say();
    const [same, old, next, last] = brain.answers;
    assert.match(
      same,
      /^The human had changed this figure by hand\..*\n- title: "Revenue"\n- more\n\non the Canvas: "Sales", version 1 \([0-9a-f]+\.json\)$/s,
    );
    assert.match(old, /A --> C\n\non the Canvas: "Flow", version 1 /);
    assert.match(next, /^The human had changed .*version 3 /s);
    assert.match(last, /^on the Canvas: "Flow", version 4 /);

    const [shot] = await list("shot.png");
    const mark = { k: "rect" as const, c: "#c23a2c", x: 0.1, y: 0.1, x2: 0.5, y2: 0.5 };
    const drawn = (await change(shot.id, { marks: [mark], picture: png("marked") })).body.figure;
    assert.deepEqual([drawn.drawn, drawn.hand], [{ marks: [mark], under: shot.url }, ""]);
    assert.equal(await read(drawn.url), "marked");
    const words = { k: "text" as const, c: "#2472e0", x: 0, y: 0, t: "here" };
    const more = (await change(drawn.id, { marks: [mark, words], picture: png("more") })).body
      .figure;
    assert.equal(more.drawn?.under, shot.url);
    await fetch(`${server.url}/api/canvas/${shot.id}`, { method: "DELETE" });
    assert.equal(await read(shot.url), "bytes", "the marked ones still need it");
    const clean = await change(more.id, { marks: [] });
    assert.deepEqual(
      [clean.body.figure.url, clean.body.figure.drawn, clean.body.version],
      [shot.url, null, 3],
    );

    const refused: [number | null, FigureEdit | Record<string, unknown>, number, RegExp][] = [
      [9999, { marks: [] }, 404, /no such figure/],
      [sales.id, { source: "{}" }, 400, /not a Plotly figure/],
      [flow.id, { source: "%%{init: {}}%%\nflowchart TD" }, 400, /takes no settings/],
      [flow.id, {}, 400, /is not Mermaid/],
      [more.id, { marks: [mark] }, 400, /picture is missing/],
      [
        more.id,
        { marks: [mark], picture: { mediaType: "text/html", data: "" } },
        400,
        /picture is missing/,
      ],
      [more.id, { marks: [{ ...mark, c: "url(x)" }], picture: png("x") }, 400, /cannot be read/],
      [more.id, { marks: [{ ...mark, x: "0" }], picture: png("x") }, 400, /cannot be read/],
      [
        more.id,
        { marks: [{ k: "pen", c: "#000000", p: [[0]] }], picture: png("x") },
        400,
        /cannot be read/,
      ],
    ];
    for (const [id, body, status, why] of refused) {
      const reply = await change(id, body);
      assert.equal(reply.status, status, JSON.stringify(body));
      assert.match(reply.body.error ?? "", why);
    }
  } finally {
    await server.close();
  }
});

test("test_both_diagram_checks_draw_the_word_url_in_a_label_and_stay_fast", () => {
  const cases: readonly (readonly [string, boolean])[] = [
    ["sequenceDiagram\n  Page->>Server: GET url (cached)", false],
    ['flowchart TD\n  A["Fetch url (retry)"]', false],
    ["flowchart TD\n  A\n  style A fill:url(https://evil.example/a.svg)", true],
    ["flowchart TD; A; style A fill:URL (https://evil.example/a.svg)", true],
    ["flowchart TD\n  classDef far fill:url(https://evil.example/a.svg)", true],
    ["flowchart TD\n  A-->B\n  linkStyle 0 stroke:url(https://evil.example/a.svg)", true],
    ["sequenceDiagram\n  rect url(https://evil.example/a.svg)\n  end", true],
    ['flowchart TD\n  A["<img src=x>"]', true],
    ['flowchart TD\n  A@{ label: "x",\n img: "https://evil.example/a.png" }', true],
    [`flowchart TD\n  ${"@{".repeat(200_000)}`, false],
    [`flowchart TD\n${";style ".repeat(60_000)}`, false],
    [`flowchart TD\n${"\n".repeat(400_000)}`, false],
    [`flowchart TD\n  <a${" src".repeat(100_000)}`, false],
  ];
  for (const [source, isLoading] of cases) {
    const started = performance.now();
    const name = source.slice(0, 80);
    assert.equal(loadsFromElsewhere(source), isLoading, name);
    assert.equal(/takes no pictures/.test(diagramProblem(source) ?? ""), isLoading, name);
    assert.ok(performance.now() - started < 1000, name);
  }
  assert.match(diagramProblem(`flowchart TD\n${"a".repeat(500_001)}`) ?? "", /too long/);
});

test("test_a_diagram_that_would_load_something_from_elsewhere_is_refused_by_the_server_and_the_page", () => {
  const loading = [
    'flowchart TD\n  A@{ img: "https://evil.example/?d=1", label: "x" }',
    'flowchart TD\n  A@{ "img" : "https://evil.example/a.png" }',
    'flowchart TD\n  A@{ "\\u0069mg": "https://evil.example/a.png" }',
    "flowchart TD\n  A[\"<img src='https://evil.example/a.png'>\"]",
    'flowchart TD\n  A["<image href=x>"]',
    "flowchart TD\n  A\n  style A fill:url(https://evil.example/a.svg)",
  ];
  for (const source of loading) {
    assert.match(diagramProblem(source) ?? "", /takes no pictures/, source);
    assert.ok(loadsFromElsewhere(source), source);
  }
  for (const source of [
    "classDiagram\n  class A {\n    <<interface>>\n  }\n  A <|-- B",
    'flowchart TD\n  A@{ shape: rect, label: "picture" } -->|"a<br/>b"| B',
  ]) {
    assert.equal(diagramProblem(source), null, source);
    assert.ok(!loadsFromElsewhere(source), source);
  }
});
