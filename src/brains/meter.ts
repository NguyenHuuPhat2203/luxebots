import type { BrainRequest, BrainResult, TraceEvent, TraceListener } from "../core/domain.ts";
import type { RateLimit } from "../core/wire.ts";
import { isoDate } from "../std/dates.ts";
import { readJson, writeJson } from "../std/files.ts";
import { decimals } from "../std/text.ts";
import { Brain, UnsupportedRequestError } from "./brain.ts";

interface MeterOptions {
  file?: string | null;
  daily?: () => number | null;
  now?: () => number;
}

interface DaySpend {
  date: string;
  usd: number;
}

const NOTHING_SPENT: DaySpend = { date: "", usd: 0 };

function readDaySpend(file: string): DaySpend {
  const kept: unknown = readJson<unknown>(file, {});
  if (typeof kept !== "object" || kept === null || !("date" in kept) || !("usd" in kept))
    return NOTHING_SPENT;
  const { date, usd } = kept;
  return typeof date === "string" && typeof usd === "number" && Number.isFinite(usd)
    ? { date, usd }
    : NOTHING_SPENT;
}

export class Meter {
  private readonly file: string | null;
  private readonly daily: () => number | null;
  private readonly now: () => number;
  private reading: RateLimit | null = null;
  private working: number = 0;
  private day: DaySpend;

  constructor({ file = null, daily = (): null => null, now = Date.now }: MeterOptions = {}) {
    this.file = file;
    this.daily = daily;
    this.now = now;
    this.day = file === null ? NOTHING_SPENT : readDaySpend(file);
  }

  quota(): RateLimit | null {
    return this.reading;
  }

  recordQuota(reading: RateLimit): void {
    this.reading = reading;
  }

  running(): number {
    return this.working;
  }

  async during<T>(run: Promise<T>): Promise<T> {
    this.working++;
    try {
      return await run;
    } finally {
      this.working--;
    }
  }

  spent(): number {
    return this.day.date === this.today() ? this.day.usd : 0;
  }

  addSpend(usd: number): void {
    if (usd <= 0) return;
    this.day = { date: this.today(), usd: this.spent() + usd };
    if (this.file !== null) writeJson(this.file, this.day);
  }

  budgetRefusal(): string | null {
    const limit: number | null = this.daily();
    const spent: number = this.spent();
    if (limit === null || spent < limit) return null;
    return `today's budget is used ($${decimals(spent, 2)} of $${decimals(limit, 2)})`;
  }

  private today(): string {
    return isoDate(new Date(this.now()));
  }
}

export class Metered extends Brain {
  private readonly inner: Brain;
  private readonly meter: Meter;

  constructor(inner: Brain, meter: Meter) {
    super();
    this.inner = inner;
    this.meter = meter;
  }

  override async run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    const over: string | null = this.meter.budgetRefusal();
    if (over !== null) throw new UnsupportedRequestError("over_budget", over);
    let seenUsd: number = 0;
    const listening: TraceListener = (event: TraceEvent): void => {
      if (event.kind === "rate_limit") this.meter.recordQuota(event.input);
      if (event.kind === "result" && event.parent === null) {
        seenUsd += Number(event.input?.costUsd) || 0;
      }
      trace?.(event);
    };
    let result: BrainResult | null = null;
    try {
      result = await this.meter.during(this.inner.run(request, listening, signal));
      return result;
    } finally {
      this.meter.addSpend(result?.costUsd ?? seenUsd);
    }
  }
}
