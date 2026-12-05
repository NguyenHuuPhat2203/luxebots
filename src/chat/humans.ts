/** What the lobby says to the humans of a chat: the port the chat modules declare piece by piece, put together, and its in-memory fake. */
import type { SlipKind, WatchSeverity } from "../core/wire.ts";
import { FakeHumans, type Humans } from "../orchestrator/ports.ts";
import type { Slips as ToolSlips } from "./approvals.ts";
import type { Slips as ChangeSlips } from "./changes.ts";
import type { DeveloperHumans } from "./developer.ts";
import type { Reports } from "./steering.ts";

/** A slip that is not a feature's gate (`change`, `tool`). */
export type ChatSlipKind = Exclude<SlipKind, "gate">;

/** A watchdog's note as a line of the chat. */
export const watchdogLine = (severity: WatchSeverity, note: string): string =>
  `watchdog (${severity}): ${note}`;

/**
 * The humans of a lobby chat: `Humans` plus the slips of a tool call (`approvals.Slips`) and of a
 * change (`changes.Slips`), the delivered reports, the watchdog's notes and
 * the side answers its parts need. `Channels` of `ui/project.ts` is the real one.
 */
export type ChatHumans = Humans &
  ToolSlips &
  ChangeSlips &
  Reports &
  DeveloperHumans & { aside(chat: string, text: string): Promise<void> };

/** In-memory `ChatHumans`: `FakeHumans` that also records what a chat says. */
export class FakeChatHumans extends FakeHumans {
  /** `[chat, kind, key]` of each slip put to a human, and `[chat, kind, key, approved]` of each one settled */
  readonly slips: [string, ChatSlipKind, string][] = [];
  readonly settled: [string, ChatSlipKind, string, boolean | null][] = [];
  /** `[chat, id]` of each message typed meanwhile that the developer has read */
  readonly read: [string, string][] = [];
  /** `[chat, severity, note]` of each note the watchdog put to the human */
  readonly watchdogs: [string, WatchSeverity, string][] = [];

  async aside(chat: string, text: string): Promise<void> {
    await this.notify(chat, text);
  }

  slip(chat: string, kind: ChatSlipKind, key: string, text: string): void {
    this.slips.push([chat, kind, key]);
    this.texts.push(text);
  }

  settle(chat: string, kind: ChatSlipKind, key: string, approved: boolean | null): void {
    this.settled.push([chat, kind, key, approved]);
  }

  delivered(chat: string, id: string): void {
    this.read.push([chat, id]);
  }

  watchdog(chat: string, severity: WatchSeverity, note: string): void {
    this.watchdogs.push([chat, severity, note]);
  }
}
