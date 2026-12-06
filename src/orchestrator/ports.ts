/**
 * The port the orchestrator needs from the outside world, plus its in-memory fake.
 *
 * Humans answer through the adapter by emitting APPROVED/REJECTED events.
 */

import type { JobUpdate } from "../repo/checks.ts";
import type { Json } from "../std/compat.ts";
import type { Gate } from "./state.ts";

/**
 * The humans of a project, as the orchestrator reaches them: it asks, notifies and reports
 * a job, in a channel (a feature's id or a chat's). What a chat says beyond that (a slip, a
 * side answer, the watchdog) is declared by the chat modules that say it. `Channels` of
 * `ui/project.ts` is the real one.
 */
export abstract class Humans {
  /** Present a decision to the right human; the answer arrives later as an event. */
  abstract ask(
    feature_id: string,
    gate: Gate,
    text: string,
    task_id: string | null,
    data?: Json | null,
  ): Promise<void>;

  /** Say `text` in `channel`: a feature's, or a lobby chat's. */
  abstract notify(channel: string, text: string): Promise<void>;

  /** A job the harness runs for `channel` (a declared check, for a feature or a chat's change) says how it goes; nothing by default. */
  job(_channel: string, _job: JobUpdate): void {}
}

/** In-memory `Humans`. */
export class FakeHumans extends Humans {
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

  override async notify(channel: string, text: string): Promise<void> {
    this.notices.push([channel, text]);
  }
}
