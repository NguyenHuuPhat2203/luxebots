const ONE_AT_A_TIME = "luxebots: one question at a time: wait for my answer in your other thread";
const BUSY = "luxebots: busy with other questions: ask again in a minute";
const ALL_TODAY = "luxebots: that is all for today here; the owner of this bot can do more";
const MAX_MESSAGES_PER_GUEST_PER_DAY = 20;
const MAX_MESSAGES_ALL_GUESTS_PER_DAY = 200;
const MAX_GUEST_TURNS_AT_ONCE = 3;
const MS_PER_DAY = 86_400_000;

export interface GuestMessage {
  readonly user: string;
  readonly chat: string;
  readonly running: (chat: string) => boolean;
  readonly post: (notice: string) => Promise<unknown>;
}

export class GuestLimiter {
  private day = 0;
  private readonly messagesByGuest = new Map<string, number>();
  private messagesAllGuests = 0;
  private readonly guestsToldLimit = new Set<string>();
  private readonly guestByRunningChat = new Map<string, string>();
  private readonly now: () => number;

  constructor(now: () => number = (): number => Date.now()) {
    this.now = now;
  }

  async admit({ user, chat, running, post }: GuestMessage): Promise<boolean> {
    const refusal: string | null = this.refusalFor(user, chat, running);
    if (refusal === null) return true;
    if (refusal) await post(refusal);
    return false;
  }

  private refusalFor(user: string, chat: string, running: GuestMessage["running"]): string | null {
    this.startNewDay();
    const sent: number = this.messagesByGuest.get(user) ?? 0;
    if (
      sent >= MAX_MESSAGES_PER_GUEST_PER_DAY ||
      this.messagesAllGuests >= MAX_MESSAGES_ALL_GUESTS_PER_DAY
    ) {
      if (this.guestsToldLimit.has(user)) return "";
      this.guestsToldLimit.add(user);
      return ALL_TODAY;
    }
    this.messagesByGuest.set(user, sent + 1);
    this.messagesAllGuests++;
    return running(chat) ? null : this.startTurn(user, chat, running);
  }

  private startNewDay(): void {
    const day: number = Math.floor(this.now() / MS_PER_DAY);
    if (day === this.day) return;
    this.day = day;
    this.messagesByGuest.clear();
    this.messagesAllGuests = 0;
    this.guestsToldLimit.clear();
  }

  private startTurn(user: string, chat: string, running: GuestMessage["running"]): string | null {
    let turns = 0;
    for (const [other, guest] of this.guestByRunningChat) {
      if (!running(other)) {
        this.guestByRunningChat.delete(other);
        continue;
      }
      turns++;
      if (guest === user) return ONE_AT_A_TIME;
    }
    if (turns >= MAX_GUEST_TURNS_AT_ONCE) return BUSY;
    this.guestByRunningChat.set(chat, user);
    return null;
  }
}
