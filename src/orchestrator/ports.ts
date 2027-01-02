import type { JobUpdate } from "../repo/checks.ts";
import type { Json } from "../std/values.ts";
import type { Gate } from "./state.ts";

export abstract class Humans {
  abstract ask(
    featureId: string,
    gate: Gate,
    text: string,
    taskId: string | null,
    data?: Json | null,
  ): Promise<void>;

  abstract notify(channel: string, text: string): Promise<void>;

  job(_channel: string, _job: JobUpdate): void {}
}

export interface AskedGate {
  readonly featureId: string;
  readonly gate: Gate;
  readonly taskId: string | null;
}

export interface Notice {
  readonly channel: string;
  readonly text: string;
}

export class FakeHumans extends Humans {
  readonly asked: AskedGate[] = [];
  readonly notices: Notice[] = [];
  readonly texts: string[] = [];

  override async ask(
    featureId: string,
    gate: Gate,
    text: string,
    taskId: string | null,
    _data: Json | null = null,
  ): Promise<void> {
    this.asked.push({ featureId, gate, taskId });
    this.texts.push(text);
  }

  override async notify(channel: string, text: string): Promise<void> {
    this.notices.push({ channel, text });
  }
}
