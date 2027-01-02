import { randomUUID } from "node:crypto";
import { type Attachment, INSTRUCTION_READ, type Steer } from "../core/domain.ts";
import { Queue } from "../std/aio.ts";

export interface Reports {
  delivered(chat: string, id: string): void;
}

export interface WaitingCalls {
  denyForText(chat: string, text: string): void;
}

export interface Unread {
  id: string;
  text: string;
  images: Attachment[];
}

export class RunInbox {
  private readonly queue = new Queue<Steer>();
  private readonly noteIds = new Set<string>();
  private readonly pending: Map<string, Steer>;
  private readonly chat: string;
  private readonly carried: readonly Steer[];
  private readonly reports: Reports;

  constructor(chat: string, carried: readonly Steer[], reports: Reports) {
    this.chat = chat;
    this.carried = carried;
    this.reports = reports;
    this.pending = new Map(carried.map((steer) => [steer.id, steer]));
  }

  next(signal?: AbortSignal): Promise<Steer> {
    return this.queue.get(signal);
  }

  put(steer: Steer): void {
    this.pending.set(steer.id, steer);
    this.queue.put(steer);
  }

  note(text: string): void {
    const steer: Steer = { id: randomUUID(), text, images: [] };
    this.noteIds.add(steer.id);
    this.queue.put(steer);
  }

  withdraw(id: string): boolean {
    if (this.queue.remove((steer) => steer.id === id) === undefined) return false;
    this.pending.delete(id);
    return true;
  }

  unread(): Steer[] {
    const back = [...this.pending.values()];
    for (const { id } of back) this.queue.remove((steer) => steer.id === id);
    this.pending.clear();
    return back;
  }

  async drain(): Promise<Steer[]> {
    const left: Steer[] = [];
    for (let remaining = this.queue.size; remaining > 0; remaining--) {
      const steer = await this.queue.get();
      if (!this.noteIds.has(steer.id)) left.push(steer);
    }
    return left;
  }

  delivered(id: string | typeof INSTRUCTION_READ): void {
    if (id === INSTRUCTION_READ) this.instructionRead();
    else if (this.pending.delete(id)) this.reports.delivered(this.chat, id);
  }

  instructionRead(): void {
    for (const steer of this.carried) {
      if (this.pending.delete(steer.id)) this.reports.delivered(this.chat, steer.id);
    }
  }
}

export class Steering {
  private readonly reports: Reports;
  private readonly waiting: WaitingCalls;
  private readonly listening = new Map<string, RunInbox>();
  private readonly seats = new Map<string, string | null>();
  private readonly carriedNotYetRun = new Map<string, Steer[]>();
  private readonly owedNotes = new Map<string, string[]>();

  constructor(reports: Reports, waiting: WaitingCalls) {
    this.reports = reports;
    this.waiting = waiting;
  }

  listen(chat: string, seat: string | null = null): RunInbox {
    const carried = this.carriedNotYetRun.get(chat) ?? [];
    this.carriedNotYetRun.delete(chat);
    const inbox = new RunInbox(chat, carried, this.reports);
    this.listening.set(chat, inbox);
    this.seats.set(chat, seat);
    return inbox;
  }

  leave(chat: string, inbox: RunInbox, { stopped }: { stopped: boolean }): void {
    this.listening.delete(chat);
    this.seats.delete(chat);
    if (!stopped) inbox.instructionRead();
  }

  async carry(chat: string, inbox: RunInbox): Promise<Steer[]> {
    const left = await inbox.drain();
    if (left.length > 0) this.carriedNotYetRun.set(chat, left);
    return left;
  }

  settle(chat: string, left: Steer[], { stopped }: { stopped: boolean }): void {
    if (this.carriedNotYetRun.get(chat) !== left) return;
    this.carriedNotYetRun.delete(chat);
    if (!stopped) for (const steer of left) this.reports.delivered(chat, steer.id);
  }

  serves(chat: string, seat: string | null): boolean {
    return this.listening.has(chat) && this.seats.get(chat) === seat;
  }

  tell(
    chat: string,
    text: string,
    options: { id?: string; images?: readonly Attachment[]; seat?: string } = {},
  ): boolean {
    const inbox = this.listening.get(chat);
    if (inbox === undefined || !this.serves(chat, options.seat ?? null)) return false;
    inbox.put({ id: options.id ?? randomUUID(), text, images: options.images ?? [] });
    this.waiting.denyForText(chat, text);
    return true;
  }

  note(chat: string, text: string): boolean {
    const inbox = this.listening.get(chat);
    if (inbox === undefined) return false;
    inbox.note(text);
    return true;
  }

  noteOrOwe(chat: string, text: string): void {
    if (!this.note(chat, text)) {
      this.owedNotes.set(chat, [...(this.owedNotes.get(chat) ?? []), text]);
    }
  }

  takeOwedNotes(chat: string): string {
    const notes = this.owedNotes.get(chat) ?? [];
    this.owedNotes.delete(chat);
    return notes.join("\n");
  }

  withdraw(chat: string, id: string): boolean {
    return this.listening.get(chat)?.withdraw(id) ?? false;
  }

  unread(chat: string): Unread[] {
    const held = this.carriedNotYetRun.get(chat) ?? [];
    this.carriedNotYetRun.delete(chat);
    const back = [...(this.listening.get(chat)?.unread() ?? []), ...held];
    return back.map(({ id, text, images }) => ({ id, text, images: [...images] }));
  }
}
