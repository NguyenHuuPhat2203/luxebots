import { randomBytes } from "node:crypto";
import type { ChannelMessage, SlipMessage } from "../../core/wire.ts";
import { isAbort, type Queue } from "../../std/aio.ts";
import type { ChatTranscriber } from "../lines.ts";
import type { Project } from "../project.ts";
import { ASK_TOOL, slipQuestion } from "./picker.ts";
import type { EditorCallRelay, OutCall } from "./tools.ts";

const TURN_SILENCE_LIMIT_MS = 900_000;
const TOOL_POLL_MS = 100;
const TEXT_POLL_MS = 500;
const STILL_RUNNING_NOTE = "\n*still running; send a message here to pick it up again*\n";

export type TurnStep = string | OutCall[];

export interface TurnJob {
  readonly promise: Promise<unknown>;
  readonly done: boolean;
  abort(): void;
}

export function allOf(jobs: TurnJob[]): TurnJob {
  if (jobs.length === 1) return jobs[0];
  return {
    promise: Promise.allSettled(jobs.map((job: TurnJob): Promise<unknown> => job.promise)),
    get done(): boolean {
      return jobs.every((job: TurnJob): boolean => job.done);
    },
    abort: (): void => {
      for (const job of jobs) job.abort();
    },
  };
}

interface EditorTurnOptions {
  bridge: EditorCallRelay;
  lines: ChatTranscriber;
  task: TurnJob;
  project: Project;
  chat: string;
  queue: Queue<ChannelMessage>;
  offersTools: boolean;
}

export class EditorTurn {
  readonly steps: AsyncGenerator<TurnStep, void, undefined>;
  readonly bridge: EditorCallRelay;
  readonly lines: ChatTranscriber;
  readonly task: TurnJob;
  readonly project: Project;
  readonly chat: string;
  readonly slips: Map<string, SlipMessage> = new Map();
  private awaitedCallIds: Set<string> = new Set();
  private readonly stopped: AbortController = new AbortController();
  private readonly queue: Queue<ChannelMessage>;
  private readonly offersTools: boolean;

  constructor(options: EditorTurnOptions) {
    this.bridge = options.bridge;
    this.lines = options.lines;
    this.task = options.task;
    this.project = options.project;
    this.chat = options.chat;
    this.queue = options.queue;
    this.offersTools = options.offersTools;
    this.steps = this.watch();
  }

  stop(): void {
    this.task.abort();
    this.stopped.abort();
    this.close();
  }

  close(): void {
    this.steps.return(undefined).catch((): void => {});
  }

  awaitCalls(callIds: string[]): void {
    this.awaitedCallIds = new Set(callIds);
  }

  waitsOn(callIds: Iterable<string>): boolean {
    return [...callIds].some((callId: string): boolean => this.awaitedCallIds.has(callId));
  }

  release(): string[] {
    const callIds: string[] = [...this.awaitedCallIds];
    this.awaitedCallIds = new Set();
    return callIds;
  }

  private isAFeatureRunning(): boolean {
    return [...this.lines.featureIds].some((featureId: string): boolean =>
      this.project.orch.running(featureId),
    );
  }

  private isUnfinished(): boolean {
    if (this.lines.asks.length > 0) return true;
    return !(this.task.done && this.queue.empty() && !this.isAFeatureRunning());
  }

  private async nextMessage(): Promise<ChannelMessage | null> {
    const pollMs: number = this.offersTools ? TOOL_POLL_MS : TEXT_POLL_MS;
    const wake: AbortSignal = AbortSignal.any([AbortSignal.timeout(pollMs), this.stopped.signal]);
    try {
      return await this.queue.get(wake);
    } catch (error) {
      if (!isAbort(error)) throw error;
      return null;
    }
  }

  private slipCall(ask: SlipMessage): OutCall {
    const callId: string = `slip_${randomBytes(8).toString("hex")}`;
    this.slips.set(callId, ask);
    return { id: callId, name: ASK_TOOL, arguments: JSON.stringify(slipQuestion(ask)) };
  }

  private dueCalls(): OutCall[] {
    const calls: OutCall[] = this.offersTools ? this.bridge.takeSettled() : [];
    for (const ask of this.lines.takeAsks()) calls.push(this.slipCall(ask));
    return calls;
  }

  private async *watch(): AsyncGenerator<TurnStep, void, undefined> {
    let deadlineMs: number = performance.now() + TURN_SILENCE_LIMIT_MS;
    try {
      while (this.isUnfinished()) {
        if (performance.now() > deadlineMs) {
          yield STILL_RUNNING_NOTE;
          break;
        }
        const message: ChannelMessage | null = await this.nextMessage();
        if (this.stopped.signal.aborted) return;
        const line: string | null = message === null ? null : this.lines.textOf(message);
        if (line !== null) yield line;
        const calls: OutCall[] = this.dueCalls();
        if (calls.length > 0) {
          yield calls;
          deadlineMs = performance.now() + TURN_SILENCE_LIMIT_MS;
        }
      }
    } finally {
      this.project.channels.unsubscribe(this.queue);
    }
  }
}
