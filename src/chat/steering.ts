/**
 * What the human types while a chat's developer works: each chat's queue of messages (`queue`,
 * not yet taken by the model's stream), the ones told but not yet reported read (`pending`), the
 * ones drained at the end of a run into the chat's next turn (`carried`), and the `delivered`
 * report when the model has read one. The lobby keeps one `Steering` and calls it around each
 * developer run.
 */
import { randomUUID } from "node:crypto";
import { type Attachment, INSTRUCTION_READ, type Steer } from "../core/domain.ts";
import { Queue } from "../std/aio.ts";

/** Where `delivered` is said: `Humans` is one. */
export interface Reports {
  delivered(chat: string, id: string): void;
}

/** The tool calls that wait for a human: a message typed to the developer denies them (`Approvals` is one). */
export interface WaitingCalls {
  denyForText(chat: string, text: string): void;
}

/** A steer given back to the human before a Stop: the sender's id, its text and its images (as `QueuedMsg` of `wire.ts`). */
export interface Unread {
  id: string;
  text: string;
  images: Attachment[];
}

/** What one developer run of a chat hears. */
export class RunInbox {
  private readonly queue = new Queue<Steer>();
  /** ids of the harness's own notes in the queue: not the human's, so never `pending`, never carried on */
  private readonly notes = new Set<string>();
  private readonly pending: Map<string, Steer>;
  private readonly chat: string;
  private readonly carried: readonly Steer[];
  private readonly reports: Reports;

  /** `carried`: the steers that came in as the turn before ended, this run's instruction. */
  constructor(chat: string, carried: readonly Steer[], reports: Reports) {
    this.chat = chat;
    this.carried = carried;
    this.reports = reports;
    this.pending = new Map(carried.map((f) => [f.id, f]));
  }

  /** The model's stream asks for the next message, waiting for one (`signal`: the run's own). */
  next(signal?: AbortSignal): Promise<Steer> {
    return this.queue.get(signal);
  }

  /** A message told to the developer: queued for the stream, and `pending` until it is reported read. */
  put(f: Steer): void {
    this.pending.set(f.id, f);
    this.queue.put(f);
  }

  /** A note of the harness (the watchdog's) for the stream, not the human's words: no Stop gives it back and no next turn carries it. */
  note(text: string): void {
    const f = { id: randomUUID(), text, images: [] };
    this.notes.add(f.id);
    this.queue.put(f);
  }

  /** Take back message `id` if the stream has not taken it yet; false: too late, or no such message. */
  withdraw(id: string): boolean {
    if (this.queue.remove((f) => f.id === id) === undefined) return false;
    this.pending.delete(id);
    return true;
  }

  /** Every message not yet reported read, taken out of the queue and of `pending`. */
  unread(): Steer[] {
    const back = [...this.pending.values()];
    for (const { id } of back) this.queue.remove((f) => f.id === id);
    this.pending.clear();
    return back;
  }

  /** What the stream left in the queue once the run is over, but the harness's own notes: they were for this run only. */
  async drain(): Promise<Steer[]> {
    const left: Steer[] = [];
    for (let n = this.queue.size; n > 0; n--) {
      const f = await this.queue.get();
      if (!this.notes.has(f.id)) left.push(f);
    }
    return left;
  }

  /** The model's stream took message `id`, or (`INSTRUCTION`) answered the instruction itself. */
  delivered(id: string | typeof INSTRUCTION_READ): void {
    if (id === INSTRUCTION_READ) this.instructionRead();
    else if (this.pending.delete(id)) this.reports.delivered(this.chat, id);
  }

  /**
   * The carried steers are the run's instruction: the model has read them once it has answered,
   * and until then a Stop gives them back (`Steering.unread`).
   */
  instructionRead(): void {
    for (const f of this.carried) {
      if (this.pending.delete(f.id)) this.reports.delivered(this.chat, f.id);
    }
  }
}

export class Steering {
  private readonly reports: Reports;
  private readonly waiting: WaitingCalls;
  /** a chat's developer at work, listening: what the human types goes to it (`tell`) */
  private readonly listening = new Map<string, RunInbox>();
  /** steers drained at the end of a run into the chat's next turn, until its developer run has them in `pending` */
  private readonly carried = new Map<string, Steer[]>();
  /**
   * what the harness had to say while nobody listened, for the chat's next developer run (`owed`)
   * ponytail: in memory, a restart drops it; keep it in the project's folder if that hurts
   */
  private readonly words = new Map<string, string[]>();

  constructor(reports: Reports, waiting: WaitingCalls) {
    this.reports = reports;
    this.waiting = waiting;
  }

  /** A developer run of `chat` begins to listen; the steers carried over from its last run are its instruction. */
  listen(chat: string): RunInbox {
    const carried = this.carried.get(chat) ?? [];
    this.carried.delete(chat);
    const heard = new RunInbox(chat, carried, this.reports);
    this.listening.set(chat, heard);
    return heard;
  }

  /**
   * The run is over. A brain that never said the instruction was read (or a run that failed
   * before it started) has heard it all: the steers that were it were heard. Not after a Stop
   * (`stopped`), which has given them back.
   */
  leave(chat: string, heard: RunInbox, stopped: boolean): void {
    this.listening.delete(chat);
    if (!stopped) heard.instructionRead();
  }

  /**
   * What the run's stream left in the queue, told after it had read its last message: they go
   * to the chat's next turn, and are that turn's `pending` until its model has read them.
   */
  async carry(chat: string, heard: RunInbox): Promise<Steer[]> {
    const left = await heard.drain();
    if (left.length > 0) this.carried.set(chat, left);
    return left;
  }

  /**
   * The turn that was to take `left` is over. When no developer run took them (the router sent
   * the turn elsewhere) they were heard, unless a Stop (`stopped`) is giving them back.
   */
  settle(chat: string, left: Steer[], stopped: boolean): void {
    if (this.carried.get(chat) !== left) return;
    this.carried.delete(chat);
    if (!stopped) for (const f of left) this.reports.delivered(chat, f.id);
  }

  /**
   * `text` to the chat's developer if it is at work (`id`: the sender's own, default a new one);
   * false: nobody is listening. The tool calls that wait are denied with it: the human answered
   * in words, and the model learns why.
   */
  tell(
    chat: string,
    text: string,
    opts: { id?: string; images?: readonly Attachment[] } = {},
  ): boolean {
    const s = this.listening.get(chat);
    if (s === undefined) return false;
    s.put({ id: opts.id ?? randomUUID(), text, images: opts.images ?? [] });
    this.waiting.denyForText(chat, text);
    return true;
  }

  /** `text` as a note of the harness to the chat's developer if it is at work (see `Heard.note`); false: nobody is listening. */
  note(chat: string, text: string): boolean {
    const s = this.listening.get(chat);
    if (s === undefined) return false;
    s.note(text);
    return true;
  }

  /** `note`, and when nobody is listening the chat's next developer run reads it with the human's message (`owed`). */
  word(chat: string, text: string): void {
    if (!this.note(chat, text)) this.words.set(chat, [...(this.words.get(chat) ?? []), text]);
  }

  /** What `word` kept for the run of `chat` that starts now, given once; "": nothing. */
  owed(chat: string): string {
    const words = this.words.get(chat) ?? [];
    this.words.delete(chat);
    return words.join("\n");
  }

  /**
   * Take back what `tell` put under `id`, if the model's stream has not taken it yet; false:
   * too late (Claude Code has it, and will read it) or no such message.
   * ponytail: the stream takes a message the moment the developer waits for one, so this wins
   * only while the developer is busy elsewhere; to take back later, hold messages until a tool
   * batch ends.
   */
  withdraw(chat: string, id: string): boolean {
    return this.listening.get(chat)?.withdraw(id) ?? false;
  }

  /**
   * The messages told to the chat's developer that it has not been reported to read, taken out
   * so they go back to the human: call it before a Stop, whose abort would lose them.
   */
  unread(chat: string): Unread[] {
    const held = this.carried.get(chat) ?? []; // drained into the next turn, not yet in its run
    this.carried.delete(chat);
    const back = [...(this.listening.get(chat)?.unread() ?? []), ...held];
    return back.map(({ id, text, images }) => ({ id, text, images: [...images] }));
  }
}
