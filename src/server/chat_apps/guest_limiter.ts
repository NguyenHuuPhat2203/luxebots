/** The rate limits of the read-only guests of a chat app's server channels. */

const ONE_AT_A_TIME = "luxebots: one question at a time: wait for my answer in your other thread";
const BUSY = "luxebots: busy with other questions: ask again in a minute";
const ALL_TODAY = "luxebots: that is all for today here; the owner of this bot can do more";
const GUEST_DAY = 20; // messages a guest may send a day
const GUESTS_DAY = 200; // messages all guests may send a day
const GUEST_TURNS = 3; // guest turns that run at once

/**
 * Per-guest and workspace-wide rate limits for read-only guest threads in Discord and Slack:
 * 20 messages/day per guest, 200/day total (UTC), one running thread per guest, 3 at once.
 */
export class GuestLimiter {
  // ponytail: in memory, so a restart gives the guests a new day; a file if it matters
  private day = 0;
  private readonly spent = new Map<string, number>();
  private spentAll = 0;
  private readonly told = new Set<string>();
  private readonly active = new Map<string, string>(); // chat -> guest user id
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  /** Null when the message may go on; "" to ignore silently; a notice to post otherwise. */
  check(user: string, chat: string, running: (chat: string) => boolean): string | null {
    const day = Math.floor(this.now() / 86_400_000);
    if (day !== this.day) {
      this.day = day;
      this.spent.clear();
      this.spentAll = 0;
      this.told.clear();
    }
    const mine = this.spent.get(user) ?? 0;
    if (mine >= GUEST_DAY || this.spentAll >= GUESTS_DAY) {
      if (this.told.has(user)) return "";
      this.told.add(user);
      return ALL_TODAY;
    }
    this.spent.set(user, mine + 1);
    this.spentAll++;
    if (running(chat)) return null;
    let turns = 0;
    for (const [other, who] of [...this.active]) {
      if (!running(other)) {
        this.active.delete(other);
        continue;
      }
      turns++;
      if (who === user) return ONE_AT_A_TIME;
    }
    if (turns >= GUEST_TURNS) return BUSY;
    this.active.set(chat, user);
    return null;
  }
}
