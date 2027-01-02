import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { FakeBrain } from "../../src/brains/brain.ts";
import {
  type BrainRequest,
  type BrainResult,
  newTraceEvent,
  type TraceListener,
} from "../../src/core/domain.ts";

interface Measure {
  readonly name: string;
  readonly unit: string;
  readonly value: number;
}

const DELTAS_PER_TURN: number = 2000;
const DELTAS_PER_TOOL_CALL: number = 50;
const SEED_TURNS: number = 12;
const REQUEST_ROUNDS: number = 60;
const LOAD_ROUNDS: number = 5;
const PAGE_READS_MS: number = 100;
const ROOT: string = path.resolve(import.meta.dirname, "..", "..");
const REQUEST_PATHS: readonly string[] = [
  "/api/status",
  "/api/chats",
  "/api/log?channel=web%3Abench",
  "/api/slips",
  "/api/features",
  "/api/jobs",
  "/api/projects",
];

function median(samples: readonly number[]): number {
  const sorted: number[] = [...samples].sort((left: number, right: number) => left - right);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

class StreamingBrain extends FakeBrain {
  enteredAt: number = 0;

  override async run(request: BrainRequest, trace?: TraceListener): Promise<BrainResult> {
    this.enteredAt = performance.now();
    this.requests.push(request);
    for (let index: number = 0; index < DELTAS_PER_TURN; index += 1) {
      trace?.(newTraceEvent({ kind: "delta", text: `word ${index} of the answer ` }));
      if (index % DELTAS_PER_TOOL_CALL === 0) this.traceToolCall(trace, index);
    }
    const text: string = `The answer has ${DELTAS_PER_TURN} parts.\n\n- one\n- two\n\n\`\`\`ts\nconst x = 1;\n\`\`\``;
    trace?.(newTraceEvent({ kind: "result", text }));
    return {
      sessionId: "bench-session",
      text,
      structured: null,
      costUsd: 0.01,
      isError: false,
    } as BrainResult;
  }

  private traceToolCall(trace: TraceListener | undefined, index: number): void {
    const call: string = `call-${this.requests.length}-${index}`;
    const input: Record<string, unknown> = { file_path: `src/file_${index}.ts` };
    trace?.(newTraceEvent({ kind: "tool_use", text: "Read", tool: "Read", call, input }));
    trace?.(newTraceEvent({ kind: "tool_result", text: "line\n".repeat(40), tool: "Read", call }));
  }
}

function moduleLoadMs(): number {
  const samples: number[] = [];
  for (let round: number = 0; round < LOAD_ROUNDS; round += 1) {
    const startedAt: number = performance.now();
    execFileSync(process.execPath, ["-e", "await import('./src/cli.ts')"], {
      cwd: ROOT,
      env: { ...process.env, NODE_COMPILE_CACHE: "" },
      stdio: "ignore",
    });
    samples.push(performance.now() - startedAt);
  }
  return median(samples);
}

async function countStreamedBytes(stream: Response): Promise<number> {
  let bytes: number = 0;
  try {
    for await (const chunk of stream.body as unknown as AsyncIterable<Uint8Array>) {
      bytes += chunk.byteLength;
    }
  } catch {
    return bytes;
  }
  return bytes;
}

async function requestMedians(url: string): Promise<Measure[]> {
  const measures: Measure[] = [];
  for (const requestPath of REQUEST_PATHS) {
    const samples: number[] = [];
    let bytes: number = 0;
    for (let round: number = 0; round < REQUEST_ROUNDS; round += 1) {
      const startedAt: number = performance.now();
      const response: Response = await fetch(url + requestPath);
      bytes = (await response.arrayBuffer()).byteLength;
      samples.push(performance.now() - startedAt);
    }
    const name: string = `GET ${requestPath.split("?")[0]} (${Math.round(bytes / 1024)} KB)`;
    measures.push({ name, unit: "ms", value: median(samples) });
  }
  return measures;
}

async function main(): Promise<void> {
  const measures: Measure[] = [
    { name: "load src/cli.ts in a new process", unit: "ms", value: moduleLoadMs() },
  ];
  const importedAt: number = performance.now();
  const { personalApp, startServer, temporaryFolder } = await import("./helpers.ts");
  const home: string = temporaryFolder();
  process.env.LUXEBOTS_HOME = path.join(home, "home");
  const repo: string = path.join(home, "repo");
  mkdirSync(repo, { recursive: true });
  writeFileSync(path.join(repo, "README.md"), "# bench\n");
  const brain: StreamingBrain = new StreamingBrain();
  const { app, project } = personalApp(home, brain, { repo });
  const server: { url: string; close(): Promise<void> } = await startServer(app);
  await fetch(`${server.url}/api/status`);
  measures.push({
    name: "build the app and answer the first request",
    unit: "ms",
    value: performance.now() - importedAt,
  });
  const streamEnd: AbortController = new AbortController();
  const stream: Response = await fetch(`${server.url}/api/stream`, { signal: streamEnd.signal });
  const streamed: Promise<number> = countStreamedBytes(stream);
  const beforeModel: number[] = [];
  const wholeTurn: number[] = [];
  for (let turn: number = 0; turn < SEED_TURNS; turn += 1) {
    const saidAt: number = performance.now();
    await project.lobby.say(`question ${turn}`, { chat: "web:bench", mode: "one" }).promise;
    await project.orch.waitIdle();
    beforeModel.push(brain.enteredAt - saidAt);
    wholeTurn.push(performance.now() - saidAt);
    await sleep(PAGE_READS_MS);
  }
  measures.push({
    name: "message received until the model is asked",
    unit: "ms",
    value: median(beforeModel),
  });
  measures.push({
    name: `turn of ${DELTAS_PER_TURN} deltas, first`,
    unit: "ms",
    value: wholeTurn[0] ?? 0,
  });
  measures.push({
    name: `turn of ${DELTAS_PER_TURN} deltas, after ${SEED_TURNS - 1} turns`,
    unit: "ms",
    value: wholeTurn.at(-1) ?? 0,
  });
  measures.push(...(await requestMedians(server.url)));
  streamEnd.abort();
  measures.push({ name: "stream sent to one page", unit: "KB", value: (await streamed) / 1024 });
  await server.close();
  for (const measure of measures) {
    console.log(
      `${measure.value.toFixed(1).padStart(10)} ${measure.unit.padEnd(3)} ${measure.name}`,
    );
  }
}

await main();
