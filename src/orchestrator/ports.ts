/**
 * The port the orchestrator needs from the outside world, plus its in-memory fake.
 *
 * Humans answer through the adapter by emitting APPROVED/REJECTED events.
 */
import type { JobUpdate } from "../checks.ts";
import type { Json } from "../compat.ts";
import type { Gate } from "./state.ts";

export abstract class HumanChannel {
  /** Present a decision to the right human; the answer arrives later as an event. */
  abstract ask(
    feature_id: string,
    gate: Gate,
    text: string,
    task_id: string | null,
    data?: Json | null,
  ): Promise<void>;

  abstract notify(feature_id: string, text: string): Promise<void>;

  /** A job the harness runs for `feature_id` (a declared check) says how it goes; nothing by default. */
  job(_feature_id: string, _job: JobUpdate): void {}
}

export class FakeHumanChannel extends HumanChannel {
  readonly asked: [string, Gate, string | null][] = [];
  readonly notices: [string, string][] = [];
  readonly texts: string[] = [];

  override async ask(
    feature_id: string,
    gate: Gate,
    text: string,
    task_id: string | null,
    _data: Json | null = null,
  ): Promise<void> {
    this.asked.push([feature_id, gate, task_id]);
    this.texts.push(text);
  }

  override async notify(feature_id: string, text: string): Promise<void> {
    this.notices.push([feature_id, text]);
  }
}
