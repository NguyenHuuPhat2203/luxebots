/**
 * What the process may still use of its provider, read in one place: `Meter` keeps the last
 * quota reading and what the day has cost, and `Metered` is the brain every agent runs on,
 * whoever built it (a feature, a chat, a routine, the inbox): a limit one of them hits is known
 * to all of them, and no run starts over the day's budget.
 */
import type { BrainRequest, BrainResult, TraceListener } from "../core/domain.ts";
import type { RateLimit } from "../core/wire.ts";
import { decimals, isoDate, readJson, writeJson } from "../std/compat.ts";
import { Brain, UnsupportedRequestError } from "./brain.ts";

interface MeterOptions {
  /** keeps what the day has cost over a restart; null: this process only */
  file?: string | null;
  /** what a day may cost in USD, read each time; null: no limit */
  daily?: () => number | null;
  /** ms since the epoch; a test passes one it steers */
  now?: () => number;
}

export class Meter {
  private readonly file: string | null;
  private readonly daily: () => number | null;
  private readonly now: () => number;
  private reading: RateLimit | null = null;
  private working = 0;
  /** the day (`2026-12-25`, the machine's zone) and what it has cost */
  private day: { date: string; usd: number };

  constructor({ file = null, daily = () => null, now = Date.now }: MeterOptions = {}) {
    this.file = file;
    this.daily = daily;
    this.now = now;
    this.day = { date: "", usd: 0 };
    if (file === null) return;
    const kept = readJson<Partial<typeof this.day>>(file, {});
    if (typeof kept.date === "string" && Number.isFinite(kept.usd)) {
      this.day = { date: kept.date, usd: Number(kept.usd) };
    }
  }

  /** The last quota reading any agent of the process reported, or null. */
  quota(): RateLimit | null {
    return this.reading;
  }

  heard(reading: RateLimit): void {
    this.reading = reading;
  }

  /** How many runs of the process are under way. */
  running(): number {
    return this.working;
  }

  /** `run` counted as under way until it ends. */
  async during<T>(run: Promise<T>): Promise<T> {
    this.working++;
    try {
      return await run;
    } finally {
      this.working--;
    }
  }

  /** What today's runs have cost so far, in USD. */
  spent(): number {
    return this.day.date === this.today() ? this.day.usd : 0;
  }

  /** ponytail: only a run that ended is paid for here; one that was stopped reports no cost. */
  paid(usd: number): void {
    if (usd <= 0) return;
    this.day = { date: this.today(), usd: this.spent() + usd };
    if (this.file !== null) writeJson(this.file, this.day);
  }

  /** Why no run may start now: the day's budget is used up; null: one may. */
  over(): string | null {
    const most = this.daily();
    const spent = this.spent();
    if (most === null || spent < most) return null;
    return `today's budget is used ($${decimals(spent, 2)} of $${decimals(most, 2)})`;
  }

  private today(): string {
    return isoDate(new Date(this.now()));
  }
}

/** A brain that tells `meter` what its runs cost and say of the quota, and starts none over the day's budget. */
export class Metered extends Brain {
  private readonly inner: Brain;
  private readonly meter: Meter;

  constructor(inner: Brain, meter: Meter) {
    super();
    this.inner = inner;
    this.meter = meter;
  }

  /** A run nobody traces stays untraced: its quota reading is not heard. */
  override async run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    const over = this.meter.over();
    if (over !== null) throw new UnsupportedRequestError("over_budget", over);
    const heard: TraceListener | undefined =
      trace &&
      ((ev) => {
        if (ev.kind === "rate_limit") this.meter.heard(ev.input);
        trace(ev);
      });
    const result = await this.meter.during(this.inner.run(request, heard, signal));
    this.meter.paid(result.costUsd);
    return result;
  }
}
