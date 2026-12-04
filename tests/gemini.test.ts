import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Unsupported } from "../src/brains/brain.ts";
import { GeminiBrain, GeminiKey } from "../src/brains/gemini.ts";
import {
  type BrainRequest,
  newBrainRequest,
  newHarnessTool,
  type TraceEvent,
} from "../src/core/domain.ts";
import { tmpDir } from "./support/helpers.ts";
import { SEALER } from "./support/sealer.ts";

const KEY = "AIza-test-key-0001";

type Json = Record<string, unknown>;

/** A fake Gemini API: answers `replies` in order and keeps each request body. */
function fakeApi(...replies: (Json | { status: number; text: string })[]) {
  const bodies: Json[] = [];
  const urls: string[] = [];
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    urls.push(String(url));
    bodies.push(init?.body ? JSON.parse(String(init.body)) : {});
    const headers = (init?.headers ?? {}) as Record<string, string>;
    assert.equal(headers["x-goog-api-key"], KEY);
    const next = replies.shift();
    if (next === undefined) throw new Error("no reply left");
    if ("status" in next) return new Response(String(next.text), { status: Number(next.status) });
    return Response.json(next);
  }) as typeof fetch;
  return { fetchFn, bodies, urls };
}

/** One model answer: its parts, and its tokens. */
const answer = (parts: Json[], tokens = { prompt: 1000, out: 200 }): Json => ({
  candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }],
  usageMetadata: { promptTokenCount: tokens.prompt, candidatesTokenCount: tokens.out },
});

/** A home with a key, and a repo with a file, a dependency and git's folder. */
function setup() {
  const home = tmpDir();
  // the key as `SEALER` seals it: never the key itself
  const sealed = Buffer.from(Buffer.from(KEY).map((x) => x ^ 0x5a));
  writeFileSync(path.join(home, "gemini_api_key"), sealed.toString("base64"));
  const repo = tmpDir();
  writeFileSync(path.join(repo, "app.ts"), "export const answer = 42;\n// TODO: check the bell\n");
  mkdirSync(path.join(repo, "node_modules", "dep"), { recursive: true });
  writeFileSync(path.join(repo, "node_modules", "dep", "index.ts"), "// TODO: not ours\n");
  mkdirSync(path.join(repo, ".git"), { recursive: true });
  writeFileSync(path.join(repo, ".git", "config"), "[core]\n");
  return { home, repo };
}

const req = (repo: string, more: Partial<BrainRequest> = {}): BrainRequest => ({
  ...newBrainRequest({
    system_prompt: "You review code.",
    instruction: "Review app.ts",
    cwd: repo,
  }),
  model: "gemini:gemini-4-hydrogen",
  tools: ["Read", "Glob", "Grep"],
  ...more,
});

test("test_a_review_reads_with_its_own_tools_gives_back_thought_signatures_and_returns_the_structured_answer", async () => {
  const { home, repo } = setup();
  const api = fakeApi(
    answer([
      { functionCall: { name: "Read", args: { file_path: "app.ts" } }, thoughtSignature: "sig-1" },
    ]),
    answer([{ text: '{"findings":[],"summary":"fine"}' }], { prompt: 3000, out: 400 }),
  );
  const events: TraceEvent[] = [];
  const brain = new GeminiBrain(home, api.fetchFn, SEALER);
  const schema = { type: "object", properties: { summary: { type: "string" } } };
  const r = await brain.run(req(repo, { output_schema: schema, effort: "high" }), (e) => {
    events.push(e);
  });

  assert.equal(r.is_error, false);
  assert.deepEqual(r.structured, { findings: [], summary: "fine" });
  assert.match(r.session_id, /^gemini:[0-9a-f-]{36}$/);
  assert.ok(api.urls[0].endsWith("/models/gemini-4-hydrogen:generateContent"));
  const first = api.bodies[0] as Json & { generationConfig: Json; tools: Json[] };
  assert.deepEqual(first.systemInstruction, { parts: [{ text: "You review code." }] });
  assert.equal(first.generationConfig.responseMimeType, "application/json");
  assert.deepEqual(first.generationConfig.responseJsonSchema, schema);
  assert.deepEqual(first.generationConfig.thinkingConfig, {
    thinkingLevel: "high",
    includeThoughts: true,
  });
  // the second call carries the model's call as it came (its signature) and what Read gave
  const contents = (api.bodies[1] as { contents: Json[] }).contents;
  assert.deepEqual((contents[1].parts as Json[])[0].thoughtSignature, "sig-1");
  const response = (
    contents[2].parts as { functionResponse: { response: { output: string } } }[]
  )[0];
  assert.equal(
    response.functionResponse.response.output,
    "1\texport const answer = 42;\n2\t// TODO: check the bell\n3\t",
  );
  // 4000 in at $1.50/M and 600 out at $7.50/M
  assert.equal(r.cost_usd, (4000 * 1.5 + 600 * 7.5) / 1_000_000);
  assert.deepEqual(
    events.map((e) => [e.kind, e.tool]),
    [
      ["tool_use", "Read"],
      ["tool_result", "Read"],
      ["result", null],
    ],
  );
});

test("test_a_resumed_conversation_sends_the_turns_before_it", async () => {
  const { home, repo } = setup();
  const api = fakeApi(answer([{ text: "first answer" }]), answer([{ text: "second answer" }]));
  const brain = new GeminiBrain(home, api.fetchFn, SEALER);
  const one = await brain.run(req(repo, { tools: [] }));
  const two = await brain.run(
    req(repo, { tools: [], session_id: one.session_id, instruction: "and now?" }),
  );
  assert.equal(two.session_id, one.session_id);
  assert.equal(two.text, "second answer");
  const texts = (api.bodies[1] as { contents: { parts: { text?: string }[] }[] }).contents.map(
    (c) => c.parts[0].text,
  );
  assert.deepEqual(texts, ["Review app.ts", "first answer", "and now?"]);
});

test("test_its_reads_stay_inside_the_repo_and_skip_git_and_dependencies", async () => {
  const { home, repo } = setup();
  const outside = path.join(tmpDir(), "secret.txt");
  writeFileSync(outside, "secret\n");
  const call = (name: string, args: Json) => answer([{ functionCall: { name, args } }]);
  const api = fakeApi(
    call("Read", { file_path: outside }),
    call("Read", { file_path: ".git/config" }),
    call("Grep", { pattern: "TODO" }),
    call("Glob", { pattern: "**/*.ts" }),
    answer([{ text: "done" }]),
  );
  await new GeminiBrain(home, api.fetchFn, SEALER).run(req(repo));
  const said = (i: number) =>
    JSON.stringify(
      ((api.bodies[i] as { contents: Json[] }).contents.at(-1) as { parts: Json[] }).parts[0],
    );
  assert.match(said(1), /outside the repo/);
  assert.match(said(2), /outside the repo/);
  assert.match(said(3), /app\.ts:2:\/\/ TODO: check the bell/);
  assert.ok(!said(3).includes("not ours"));
  assert.match(said(4), /"output":"app\.ts"/);
});

test("test_a_lent_tool_runs_and_one_that_writes_or_runs_a_command_is_not_offered", async () => {
  const { home, repo } = setup();
  const seen: Json[] = [];
  const shot = newHarnessTool({
    name: "browser_shot",
    description: "screenshot",
    schema: { type: "object", properties: { name: { type: "string" } } },
    handler: async (input) => {
      seen.push(input);
      return "bell-open.png";
    },
    read_only: true,
  });
  const edit = newHarnessTool({
    name: "vscode_edit",
    description: "edit",
    schema: { type: "object" },
    handler: async () => "",
    writes: () => "a.ts",
  });
  const api = fakeApi(
    answer([{ functionCall: { name: "browser_shot", args: { name: "bell-open" } } }]),
    answer([{ text: "seen" }]),
  );
  await new GeminiBrain(home, api.fetchFn, SEALER).run(
    req(repo, { tools: [], functions: [shot, edit] }),
  );
  const declared = (
    api.bodies[0] as { tools: { functionDeclarations: { name: string }[] }[] }
  ).tools[0].functionDeclarations.map((d) => d.name);
  assert.deepEqual(declared, ["browser_shot"]);
  assert.deepEqual(seen, [{ name: "bell-open" }]);
});

test("test_a_run_without_a_key_or_with_a_tool_that_writes_is_unsupported_and_an_http_error_is_an_error_result", async () => {
  const { home, repo } = setup();
  const keyless = new GeminiBrain(tmpDir(), fakeApi().fetchFn, SEALER);
  await assert.rejects(
    () => keyless.run(req(repo)),
    (e) => e instanceof Unsupported && /no API key/.test(e.message),
  );
  const brain = new GeminiBrain(home, fakeApi().fetchFn, SEALER);
  await assert.rejects(
    () => brain.run(req(repo, { tools: ["Read", "Edit", "Bash"] })),
    (e) => e instanceof Unsupported && /needs Bash, Edit/.test(e.message),
  );
  const failing = new GeminiBrain(
    home,
    fakeApi({ status: 429, text: `quota for ${KEY}` }).fetchFn,
    SEALER,
  );
  const r = await failing.run(req(repo));
  assert.equal(r.is_error, true);
  assert.match(r.error ?? "", /^gemini HTTP 429: quota for \[key\]$/);
  assert.ok(!existsSync(path.join(home, "gemini", `${r.session_id.slice("gemini:".length)}.json`)));
});

test("test_a_key_is_kept_sealed_only_once_google_takes_it_and_one_that_cannot_be_unsealed_is_none", async () => {
  const file = path.join(tmpDir(), "gemini_api_key");
  const key = new GeminiKey(file, SEALER);
  const refused = (async () => new Response("", { status: 400 })) as typeof fetch;
  await assert.rejects(() => key.set("AIza-bad", refused), /Google rejected the key \(HTTP 400\)/);
  assert.equal(key.kept(), false);
  const taken = (async () => Response.json({ models: [] })) as typeof fetch;
  await key.set(" AIza-good ", taken);
  assert.ok(!readFileSync(file, "utf-8").includes("AIza"));
  assert.equal(await new GeminiKey(file, SEALER).get(), "AIza-good"); // a later start reads it back
  const foreign = { ...SEALER, unseal: async () => Promise.reject(new Error("another user")) };
  assert.equal(await new GeminiKey(file, foreign).get(), null);
  assert.equal(key.drop(), true);
  assert.equal(await key.get(), null);
});

test("test_a_key_in_the_home_env_file_is_used_when_none_is_sealed_and_a_sealed_one_wins", async () => {
  const dir = tmpDir();
  const env = path.join(dir, ".env");
  const key = new GeminiKey(path.join(dir, "gemini_api_key"), SEALER, env);
  assert.equal(key.source(), null);
  writeFileSync(env, '# mine\nOTHER=x\nGEMINI_API_KEY="AIza-from-env"\n');
  assert.equal(key.source(), "env");
  assert.equal(await key.get(), "AIza-from-env");
  assert.equal(process.env.GEMINI_API_KEY, undefined); // never loaded into what agents inherit
  await key.set("AIza-sealed", (async () => Response.json({})) as typeof fetch);
  assert.equal(key.source(), "sealed");
  assert.equal(await key.get(), "AIza-sealed");
  key.drop();
  assert.equal(await key.get(), "AIza-from-env");
});
