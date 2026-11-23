/**
 * The port the orchestrator needs from the outside world, plus its in-memory fake.
 *
 * Humans answer through the adapter by emitting APPROVED/REJECTED events.
 */
import type { JobUpdate } from "../checks.ts";
import type { Json } from "../compat.ts";
import type { AskKind } from "../wire.ts";
import type { Gate } from "./state.ts";

/** A slip that is not a feature's gate (`change`, `tool`). */
export type SlipKind = Exclude<AskKind, "gate">;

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

  /**
   * A slip that is not a feature's gate waits for a human in `chat`: `key` names it in the chat
   * (`change:<id>`, `tool:<call>`); the answer arrives through the answer funnel. Nothing by
   * default.
   */
  slip(_chat: string, _kind: SlipKind, _key: string, _text: string, _data: Json | null): void {}

  /** The slip `key` is over: answered (`approved`), or gone unanswered (null). Nothing by default. */
  settle(_chat: string, _key: string, _approved: boolean | null): void {}

  /** A job the harness runs for `feature_id` (a declared check) says how it goes; nothing by default. */
  job(_feature_id: string, _job: JobUpdate): void {}

  /** The developer read the message `id` typed in `chat` while it worked (`BrainRequest.on_delivered`); nothing by default. */
  delivered(_chat: string, _id: string): void {}
}

export class FakeHumanChannel extends HumanChannel {
  readonly asked: [string, Gate, string | null][] = [];
  readonly notices: [string, string][] = [];
  readonly texts: string[] = [];
  /** `[chat, kind, key]` of each slip put to a human, and `[chat, key, approved]` of each one settled */
  readonly slips: [string, SlipKind, string][] = [];
  readonly settled: [string, string, boolean | null][] = [];
  /** `[chat, id]` of each message typed meanwhile that the developer has read */
  readonly read: [string, string][] = [];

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

  override slip(chat: string, kind: SlipKind, key: string, text: string): void {
    this.slips.push([chat, kind, key]);
    this.texts.push(text);
  }

  override settle(chat: string, key: string, approved: boolean | null): void {
    this.settled.push([chat, key, approved]);
  }

  override delivered(chat: string, id: string): void {
    this.read.push([chat, id]);
  }
}
