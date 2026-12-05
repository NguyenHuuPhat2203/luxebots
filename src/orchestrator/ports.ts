/**
 * The port the orchestrator needs from the outside world, plus its in-memory fake.
 *
 * Humans answer through the adapter by emitting APPROVED/REJECTED events.
 */

import type { SlipKind } from "../core/wire.ts";
import type { JobUpdate } from "../repo/checks.ts";
import type { Json } from "../std/compat.ts";
import type { Gate } from "./state.ts";

/** A slip that is not a feature's gate (`change`, `tool`). */
export type ChatSlipKind = Exclude<SlipKind, "gate">;

/**
 * The humans of a project, as the harness reaches them: it asks, notifies, puts a slip up and
 * settles it, in a channel (a feature's id or a chat's). `Channels` of `ui/project.ts` is the
 * real one.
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

  /**
   * Say `text` in `chat` as the answer to a side question (`/btw`): the chat's developer never saw it,
   * so a surface may set it apart. Said as a note by default.
   */
  async aside(chat: string, text: string): Promise<void> {
    await this.notify(chat, text);
  }

  /**
   * A slip that is not a feature's gate waits for a human in `chat`: `key` names it in the chat
   * (`change:<id>`, `tool:<call>`); the answer arrives through the answer funnel. Nothing by
   * default.
   */
  slip(_chat: string, _kind: ChatSlipKind, _key: string, _text: string, _data: Json | null): void {}

  /** The slip `key` is over: answered (`approved`), or gone unanswered (null). Nothing by default. */
  settle(_chat: string, _key: string, _approved: boolean | null): void {}

  /** A job the harness runs for `channel` (a declared check, for a feature or a chat's change) says how it goes; nothing by default. */
  job(_channel: string, _job: JobUpdate): void {}

  /** The developer read the message `id` typed in `chat` while it worked (`BrainRequest.on_delivered`); nothing by default. */
  delivered(_chat: string, _id: string): void {}
}

export class FakeHumans extends Humans {
  readonly asked: [string, Gate, string | null][] = [];
  readonly notices: [string, string][] = [];
  readonly texts: string[] = [];
  /** `[chat, kind, key]` of each slip put to a human, and `[chat, key, approved]` of each one settled */
  readonly slips: [string, ChatSlipKind, string][] = [];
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

  override async notify(channel: string, text: string): Promise<void> {
    this.notices.push([channel, text]);
  }

  override slip(chat: string, kind: ChatSlipKind, key: string, text: string): void {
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
