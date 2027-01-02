import { mkdirSync } from "node:fs";
import path from "node:path";
import { personaPrompt, promptFor } from "../agents/agents.ts";
import type { Brain } from "../brains/brain.ts";
import {
  type BrainResult,
  type Effort,
  fenceUntrusted,
  type HarnessTool,
  newBrainRequest,
  newHarnessTool,
} from "../core/domain.ts";
import { Secrets } from "../core/secrets.ts";
import type { InboxStatus, MailboxKind } from "../core/wire.ts";
import * as slack from "../integrations/slack.ts";
import { Lock } from "../std/aio.ts";
import { hourMinute, isoDate } from "../std/dates.ts";
import { errorText } from "../std/errors.ts";
import { decimals } from "../std/text.ts";
import type { Json } from "../std/values.ts";
import { isRecord } from "../std/values.ts";
import { type InboxConfig, readInboxConfig, writeInboxConfig } from "./inbox_config.ts";
import { mailForModel, mailListing, mailSinceDigest } from "./mail_listing.ts";
import { type MailArrival, type MailRow, MailStore, type MailSummary } from "./mail_store.ts";
import {
  MAILBOX_LABEL,
  type MailboxConfig,
  Mailboxes,
  type RealMailboxKind,
  readsThroughMcp,
  type SignInFactory,
} from "./mailboxes.ts";
import {
  DAY_MS,
  graphThroughMcp,
  InboxError,
  type Mail,
  type MailSource,
  type McpServer,
  type Meeting,
  MOCK_OWNER,
  MockSource,
  OutlookSource,
  utcIso,
} from "./source.ts";

const SLACK_WEBHOOK_SECRET: string = "inbox.slack_webhook";
const GMAIL_CLIENT_SECRET: string = "gmail.client_secret";

export const INBOX_CHAT: string = "web:inbox";
export const DESK: string = "inbox";
export const DESK_FOR: string =
  "the human's own e-mail and calendar: what came in, what a mail says, who is waiting for" +
  " an answer, a reply to draft, today's meetings";

export class NoMailboxError extends InboxError {}

const MAILS_PER_SUMMARY_CALL: number = 15;
const HISTORY_THREADS_PER_FETCH: number = 20;
const SUMMARY_MODEL: string = "haiku";
const SUMMARY_EFFORT: Effort = "low";
const SUMMARY_MAX_CALLS: number = 2;
const SUMMARY_BUDGET_USD: number = 0.2;
const COST_DECIMALS: number = 4;
const NO_SUMMARY: string = "(no summary)";
const MS_PER_SECOND: number = 1000;

const SUMMARY_SCHEMA: Json = {
  type: "object",
  properties: {
    mails: {
      type: "array",
      items: {
        type: "object",
        properties: {
          n: { type: "integer" },
          summary: { type: "string" },
          needsReply: { type: "boolean" },
          story: { type: "string" },
        },
        required: ["n", "summary", "needsReply", "story"],
        additionalProperties: false,
      },
    },
  },
  required: ["mails"],
  additionalProperties: false,
};

type ModelSummary = Omit<MailSummary, "id">;

const textOrEmpty = (value: unknown): string => (typeof value === "string" ? value : "");

function summariesByNumber(structured: unknown): Map<number, ModelSummary> {
  const mails: unknown = isRecord(structured) ? structured.mails : undefined;
  const summaries: Map<number, ModelSummary> = new Map();
  for (const answered of Array.isArray(mails) ? mails.filter(isRecord) : []) {
    summaries.set(Number(answered.n), {
      summary: textOrEmpty(answered.summary),
      needsReply: Boolean(answered.needsReply),
      story: textOrEmpty(answered.story),
    });
  }
  return summaries;
}

const lowerCase = (text: string): string => text.toLowerCase();

class ReasonSaidOnce {
  private reason: string = "";

  isNews(reason: string): boolean {
    if (reason === this.reason) return false;
    this.reason = reason;
    return true;
  }

  clear(): void {
    this.reason = "";
  }
}

function stringsOf(text: string): Record<string, string> {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value) || Object.values(value).some((entry) => typeof entry !== "string")) {
    throw new InboxError("the MCP secret is not a JSON object of strings");
  }
  return value as Record<string, string>;
}

function withSecrets(named: McpServer, secrets: Secrets): McpServer {
  const headers: string | null = secrets.get("inbox.mcp_headers");
  const env: string | null = secrets.get("inbox.mcp_env");
  return {
    ...named,
    ...(headers !== null ? { headers: stringsOf(headers) } : {}),
    ...(env !== null ? { env: stringsOf(env) } : {}),
  };
}

function mcpFailureText(failure: unknown): string {
  let error: unknown = failure;
  while (error instanceof AggregateError && error.errors.length > 0) error = error.errors[0];
  const name: string = error instanceof Error ? error.name : typeof error;
  return `${name}: ${errorText(error)}`.replace(/[: ]+$/, "");
}

interface TimeSpan {
  readonly start: Date;
  readonly end: Date;
}

function daySpan(now: Date): TimeSpan {
  const start: Date = new Date(now);
  start.setHours(0, 0, 0, 0);
  const end: Date = new Date(start);
  end.setDate(end.getDate() + 1);
  return { start, end };
}

interface CalendarEntry {
  readonly meeting: Meeting;
  readonly kind: MailboxKind;
}

interface Calendar {
  readonly entries: CalendarEntry[];
  readonly failures: string[];
}

const byStart = (left: CalendarEntry, right: CalendarEntry): number => {
  if (left.meeting.start === right.meeting.start) return 0;
  return left.meeting.start < right.meeting.start ? -1 : 1;
};

function meetingLine({ meeting, kind }: CalendarEntry, nameMailbox: boolean): string {
  const when: string = meeting.allDay
    ? "all day"
    : `${hourMinute(new Date(meeting.start))}-${hourMinute(new Date(meeting.end))}`;
  const place: string = nameMailbox ? ` · ${MAILBOX_LABEL[kind]}` : "";
  const where: string = meeting.where ? ` · ${meeting.where}` : "";
  return `• ${when} · ${meeting.subject}${where}${place}`;
}

interface InboxDeskDependencies {
  readonly mcp: () => McpServer;
  readonly secrets: Secrets;
  readonly mailboxes: Mailboxes;
  readonly store: MailStore;
  readonly notify: (text: string) => void;
  readonly now: () => Date;
  readonly sync: () => Promise<number>;
  readonly failures: () => string[];
}

export class InboxDesk {
  private readonly dependencies: InboxDeskDependencies;
  private readonly mcpFailure: ReasonSaidOnce = new ReasonSaidOnce();

  constructor(dependencies: InboxDeskDependencies) {
    this.dependencies = dependencies;
  }

  ready(): boolean {
    return this.dependencies.mailboxes.kinds().length > 0;
  }

  async agenda(now: Date, { throughMcp = false }: { throughMcp?: boolean } = {}): Promise<string> {
    const nameMailbox: boolean = this.dependencies.mailboxes.hasSeveral();
    const { entries, failures } = await this.calendarOf(daySpan(now), throughMcp);
    if (nameMailbox) entries.sort(byStart);
    const lines: string[] = [];
    if (entries.length > 0) {
      lines.push(`today's calendar: ${entries.length} meeting${entries.length === 1 ? "" : "s"}`);
    }
    lines.push(...entries.map((entry) => meetingLine(entry, nameMailbox)));
    return [...lines, ...failures].join("\n");
  }

  private async calendarOf(span: TimeSpan, throughMcp: boolean): Promise<Calendar> {
    const nameMailbox: boolean = this.dependencies.mailboxes.hasSeveral();
    const calendar: Calendar = { entries: [], failures: [] };
    for (const kind of this.dependencies.mailboxes.kinds()) {
      try {
        const meetings: Meeting[] = await this.meetingsOf(kind, span, throughMcp);
        calendar.entries.push(...meetings.map((meeting) => ({ meeting, kind })));
      } catch (error) {
        const what: string = nameMailbox ? `${MAILBOX_LABEL[kind]} calendar` : "today's calendar";
        calendar.failures.push(`${what}: not available (${errorText(error)})`);
      }
    }
    return calendar;
  }

  private async meetingsOf(
    kind: MailboxKind,
    { start, end }: TimeSpan,
    throughMcp: boolean,
  ): Promise<Meeting[]> {
    const served: Meeting[] | null =
      throughMcp && readsThroughMcp(kind)
        ? await this.throughMcp((source) => source.events(start, end))
        : null;
    return served ?? this.dependencies.mailboxes.source(kind).events(start, end);
  }

  private mailByNumber(typed: string): MailRow {
    const row: MailRow | null = this.dependencies.store.byNumber(typed);
    if (!row) throw new InboxError(`no mail #${typed}: the numbers are in the /inbox list`);
    return row;
  }

  private async fetchFailureLines(): Promise<string> {
    let failed: string = "";
    try {
      await this.dependencies.sync();
    } catch (error) {
      failed = `(could not fetch new mail: ${errorText(error)})\n`;
    }
    return (
      failed +
      this.dependencies
        .failures()
        .map((line) => `${line}\n`)
        .join("")
    );
  }

  private listedMail(days: unknown): { head: string; rows: MailRow[] } {
    const { store, now } = this.dependencies;
    if (typeof days !== "number" || !Number.isInteger(days) || days <= 0) {
      return mailSinceDigest(store);
    }
    return {
      head: `inbox, last ${days} day${days === 1 ? "" : "s"}`,
      rows: store.receivedSince(utcIso(new Date(now().getTime() - days * DAY_MS))),
    };
  }

  private async listMail(input: Json): Promise<string> {
    const failed: string = await this.fetchFailureLines();
    const listing: string = mailListing(this.dependencies.store, {
      ...this.listedMail(input.days),
      nameMailbox: this.dependencies.mailboxes.hasSeveral(),
      onlyWaiting: Boolean(input.needsReply),
    });
    return failed + fenceUntrusted("mail list, data from outside the team", listing);
  }

  private async readMail(input: Json): Promise<string> {
    let row: MailRow;
    try {
      row = this.mailByNumber(String(input.n ?? ""));
    } catch (error) {
      if (error instanceof InboxError) return `error: ${error.message}`;
      throw error;
    }
    const shown: MailRow = await this.asTheMailboxHasIt(row);
    const text: string = mailForModel(shown, {
      number: row.number,
      nameMailbox: this.dependencies.mailboxes.hasSeveral(),
      earlier: this.dependencies.store.earlierThan([row])(row),
    });
    return fenceUntrusted("mail, data from outside the team", text);
  }

  private async asTheMailboxHasIt(row: MailRow): Promise<MailRow> {
    if (!readsThroughMcp(row.kind)) return row;
    const served: Mail | null = await this.throughMcp((source) => source.mail(row.id));
    if (!served) return row;
    const { sender, recipients: sentTo, subject, body } = served;
    return { ...row, sender, sentTo, subject, body };
  }

  private async readCalendar(): Promise<string> {
    const agenda: string =
      (await this.agenda(this.dependencies.now(), { throughMcp: true })) ||
      "today's calendar: no meetings";
    return fenceUntrusted("calendar, data from outside the team", agenda);
  }

  tools(): HarnessTool[] {
    return [this.listTool(), this.readTool(), this.calendarTool()];
  }

  private listTool(): HarnessTool {
    return newHarnessTool({
      name: "inbox_list",
      description:
        "Fetch new mail, then list the mail the human was shown: one entry per" +
        " conversation with its number (#n), sender, subject, a summary and whether" +
        " it needs a reply. Without `days`: what came in since the last daily digest.",
      schema: {
        type: "object",
        properties: {
          days: { type: "integer", description: "mail of the last N days" },
          needsReply: {
            type: "boolean",
            description: "only the conversations waiting for a reply",
          },
        },
        additionalProperties: false,
      },
      handler: (input: Json): Promise<string> => this.listMail(input),
    });
  }

  private readTool(): HarnessTool {
    return newHarnessTool({
      name: "inbox_read",
      description:
        "The whole mail #n: sender, recipients, body, and the mails before it in its conversation.",
      schema: {
        type: "object",
        properties: { n: { type: "integer", description: "the #n of the mail in inbox_list" } },
        required: ["n"],
      },
      handler: (input: Json): Promise<string> => this.readMail(input),
      readOnly: true,
    });
  }

  private calendarTool(): HarnessTool {
    return newHarnessTool({
      name: "inbox_calendar",
      description: "The owner's meetings today.",
      schema: { type: "object", properties: {} },
      handler: (): Promise<string> => this.readCalendar(),
      readOnly: true,
    });
  }

  persona(): string {
    return `${promptFor("inbox-desk")}\n\nMailbox owner: ${this.dependencies.mailboxes.owners()}`;
  }

  private async throughMcp<T>(read: (source: OutlookSource) => Promise<T>): Promise<T | null> {
    const named: McpServer = this.dependencies.mcp();
    if (Object.keys(named).length === 0) return null;
    try {
      const server: McpServer = withSecrets(named, this.dependencies.secrets);
      const answer: T = await read(new OutlookSource(graphThroughMcp(server)));
      this.mcpFailure.clear();
      return answer;
    } catch (error) {
      const why: string = mcpFailureText(error);
      if (this.mcpFailure.isNews(why)) {
        this.dependencies.notify(
          `inbox: the MCP server did not answer (${why}); reading without it`,
        );
      }
      return null;
    }
  }
}

interface InboxOptions {
  sources?: Partial<Record<MailboxKind, MailSource>>;
  now?: () => Date;
  post?: slack.Post;
  signIn?: SignInFactory;
  secrets?: Secrets;
}

class MailboxUnreachableError extends Error {}

async function reach<T>(call: () => T | Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw new MailboxUnreachableError(errorText(error));
  }
}

interface ThreadHistory {
  readonly mails: Mail[];
  readonly unreadThreads: Set<string>;
  readonly failure: unknown;
}

export class Inbox {
  readonly desk: InboxDesk;
  private readonly config: InboxConfig;
  private readonly mailboxes: Mailboxes;
  private readonly root: string;
  private readonly brain: Brain;
  private readonly notify: (text: string) => void;
  private readonly now: () => Date;
  private readonly post: slack.Post;
  private readonly secrets: Secrets;
  private readonly store: MailStore;
  private readonly configFile: string;
  private readonly fetchLock: Lock = new Lock();
  private readonly fetchFailures: Map<MailboxKind, string> = new Map();
  private readonly roundFailure: ReasonSaidOnce = new ReasonSaidOnce();
  private nextRoundAtMs: number = 0;

  constructor(
    root: string,
    brain: Brain,
    notify: (text: string) => void,
    options: InboxOptions = {},
  ) {
    mkdirSync(root, { recursive: true });
    this.root = root;
    this.brain = brain;
    this.notify = notify;
    this.now = options.now ?? ((): Date => new Date());
    this.post = options.post ?? slack.postNote;
    this.secrets = options.secrets ?? Secrets.inHome(root);
    this.store = new MailStore(path.join(root, "inbox.db"));
    this.configFile = path.join(root, "inbox.json");
    const { config, isLegacy } = readInboxConfig(this.configFile);
    this.config = config;
    this.mailboxes = new Mailboxes(config.mailboxes, {
      root,
      secrets: this.secrets,
      sources: options.sources,
      signIn: options.signIn,
    });
    if (isLegacy) this.save();
    this.store.adoptSingleMailboxRows(this.mailboxes.kinds());
    this.desk = new InboxDesk({
      mcp: (): McpServer => this.config.mcp,
      secrets: this.secrets,
      mailboxes: this.mailboxes,
      store: this.store,
      notify,
      now: this.now,
      sync: (): Promise<number> => this.sync(),
      failures: (): string[] => this.failures(),
    });
  }

  private save(): void {
    writeInboxConfig(this.configFile, { ...this.config, mailboxes: this.mailboxes.snapshot() });
  }

  status(): InboxStatus {
    const { digestAt, intervalS, keepDays, skip } = this.config;
    return {
      mailboxes: this.mailboxes.kinds().map((kind) => ({
        kind,
        owner: this.mailboxes.owner(kind),
        error: this.fetchFailures.get(kind) ?? "",
      })),
      on: this.config.on,
      digestAt,
      intervalS,
      keepDays,
      skip: [...skip],
      slack: this.secrets.has(SLACK_WEBHOOK_SECRET),
      costUsd: this.spent(),
    };
  }

  ready(): boolean {
    return this.desk.ready();
  }

  private spent(): number {
    return Number(this.store.getState("cost_usd") || 0);
  }

  private failures(): string[] {
    return this.mailboxes.kinds().flatMap((kind) => {
      const why: string | undefined = this.fetchFailures.get(kind);
      return why ? [`(could not fetch ${MAILBOX_LABEL[kind]}: ${why})`] : [];
    });
  }

  async sync(): Promise<number> {
    return this.fetchLock.run(async () => {
      const kinds: MailboxKind[] = this.mailboxes.kinds();
      if (kinds.length === 0) throw new NoMailboxError("no mailbox yet");
      const keptSince: Date = new Date(this.now().getTime() - this.config.keepDays * DAY_MS);
      this.store.deleteFetchedBefore(utcIso(keptSince));
      const seen: string = utcIso(this.now());
      for (const kind of kinds) await this.fetchMailbox(kind, seen);
      return this.sumUpPending();
    });
  }

  private async fetchMailbox(kind: MailboxKind, seen: string): Promise<void> {
    try {
      await this.fetch(kind, seen);
      this.fetchFailures.delete(kind);
    } catch (error) {
      if (!(error instanceof MailboxUnreachableError)) throw error;
      if (this.fetchFailures.get(kind) === error.message) return;
      this.fetchFailures.set(kind, error.message);
      this.notify(`inbox: could not fetch ${MAILBOX_LABEL[kind]}: ${error.message}`);
    }
  }

  private async sumUpPending(): Promise<number> {
    const pending: MailRow[] = this.store.pending();
    for (let i: number = 0; i < pending.length; i += MAILS_PER_SUMMARY_CALL) {
      await this.sumUp(pending.slice(i, i + MAILS_PER_SUMMARY_CALL));
    }
    if (pending.length > 0) {
      const rows: MailRow[] = this.store.summedByIds(pending.map((row) => row.id));
      this.notify(this.listing("inbox, new", rows));
    }
    return pending.length;
  }

  private listing(head: string, rows: MailRow[]): string {
    return mailListing(this.store, { head, rows, nameMailbox: this.mailboxes.hasSeveral() });
  }

  private async fetch(kind: MailboxKind, seen: string): Promise<void> {
    const source: MailSource = await reach(() => this.mailboxes.source(kind));
    const since: string | null = this.store.getState(`cursor:${kind}`);
    const { mails, cursor } = await reach(() => source.changes(since));
    const wanted: Mail[] = mails.filter((mail) => this.isWanted(mail));
    const history: ThreadHistory = await this.historyOfNewThreads(source, kind, wanted);
    const arrival: Omit<MailArrival, "isPending"> = { seen, kind };
    this.store.keepNew(
      wanted.filter((mail) => !history.unreadThreads.has(mail.thread)),
      { ...arrival, isPending: true },
    );
    this.store.keepNew(history.mails, { ...arrival, isPending: false });
    if (history.failure) throw history.failure;
    this.store.setState(`cursor:${kind}`, cursor);
  }

  private async historyOfNewThreads(
    source: MailSource,
    kind: MailboxKind,
    arrived: readonly Mail[],
  ): Promise<ThreadHistory> {
    const known: Set<string> = this.store.threads(kind);
    const firstArrivals: Map<string, string> = new Map();
    for (const mail of arrived.toSorted((left, right) =>
      right.received.localeCompare(left.received),
    )) {
      if (!known.has(mail.thread)) firstArrivals.set(mail.thread, mail.received);
    }
    const mails: Mail[] = [];
    const unreadThreads: Set<string> = new Set();
    let failure: unknown = null;
    for (const [thread, firstArrivedAt] of [...firstArrivals].slice(0, HISTORY_THREADS_PER_FETCH)) {
      try {
        const conversation: Mail[] = await reach(() => source.thread(thread));
        mails.push(
          ...conversation.filter((mail) => mail.received < firstArrivedAt && this.isWanted(mail)),
        );
      } catch (error) {
        unreadThreads.add(thread);
        failure ??= error;
      }
    }
    return { mails, unreadThreads, failure };
  }

  private isWanted(mail: Mail): boolean {
    const sender: string = lowerCase(mail.sender);
    return !this.config.skip.some((skipped) => sender.includes(skipped));
  }

  private async ask(mails: string): Promise<BrainResult> {
    const result: BrainResult = await this.brain.run(
      newBrainRequest({
        systemPrompt: personaPrompt("inbox"),
        instruction: `Mailbox owner: ${this.mailboxes.owners()}\n\n${mails}`,
        cwd: this.root,
        model: SUMMARY_MODEL,
        effort: SUMMARY_EFFORT,
        outputSchema: SUMMARY_SCHEMA,
        maxCalls: SUMMARY_MAX_CALLS,
        maxBudgetUsd: SUMMARY_BUDGET_USD,
        claudeCode: false,
        stateless: true,
      }),
    );
    if (result.isError) throw new InboxError(result.error || result.text);
    this.store.setState("cost_usd", decimals(this.spent() + result.costUsd, COST_DECIMALS));
    return result;
  }

  private async sumUp(rows: MailRow[]): Promise<void> {
    const nameMailbox: boolean = this.mailboxes.hasSeveral();
    const earlierOf: (mail: MailRow) => MailRow[] = this.store.earlierThan(rows);
    const mails: string = rows
      .map((row, index) =>
        fenceUntrusted(
          "mail, data from outside the team",
          mailForModel(row, { number: index + 1, nameMailbox, earlier: earlierOf(row) }),
        ),
      )
      .join("\n\n");
    const result: BrainResult = await this.ask(mails);
    const summaries: Map<number, ModelSummary> = summariesByNumber(result.structured);
    this.store.saveSummaries(
      rows.map((row, index) => {
        const answered: ModelSummary | undefined = summaries.get(index + 1);
        return {
          id: row.id,
          summary: answered?.summary || NO_SUMMARY,
          needsReply: answered?.needsReply ?? false,
          story: answered?.story ?? "",
        };
      }),
    );
  }

  digest(): string {
    const { head, rows } = mailSinceDigest(this.store);
    return [this.listing(head, rows), ...this.failures()].join("\n");
  }

  async tick(): Promise<void> {
    const fresh: number = await this.sync();
    const now: Date = this.now();
    if (this.isDigestDue(now)) await this.postDigest(now, fresh);
  }

  private isDigestDue(now: Date): boolean {
    const kinds: MailboxKind[] = this.mailboxes.kinds();
    const isBlind: boolean =
      kinds.length > 0 && kinds.every((kind) => this.fetchFailures.has(kind));
    return (
      !isBlind &&
      hourMinute(now) >= this.config.digestAt &&
      this.store.getState("digest_day") !== isoDate(now)
    );
  }

  private async postDigest(now: Date, fresh: number): Promise<void> {
    const since: string = this.store.getState("digest_since") || "";
    const agenda: string = await this.desk.agenda(now);
    const mail: string =
      this.store.countSeenSince(since) > fresh ? this.digest() : this.failures().join("\n");
    this.store.setState("digest_day", isoDate(now));
    this.store.setState("digest_since", utcIso(now));
    const text: string = [agenda, mail].filter((part) => part).join("\n");
    if (!text) return;
    this.notify(`daily digest · ${text}`);
    await this.slackNote(`daily digest · ${text}`);
  }

  private async slackNote(text: string): Promise<void> {
    const webhook: string | null = this.secrets.get(SLACK_WEBHOOK_SECRET);
    if (webhook === null) return;
    await slack.deliver({
      send: this.post,
      url: webhook,
      text,
      onFailure: (why: string): void =>
        this.notify(`inbox: the digest did not reach Slack: ${why}`),
    });
  }

  async round(): Promise<void> {
    const nowMs: number = this.now().getTime();
    if (!(this.config.on && this.ready()) || nowMs < this.nextRoundAtMs) return;
    this.nextRoundAtMs = nowMs + this.config.intervalS * MS_PER_SECOND;
    try {
      await this.tick();
      this.roundFailure.clear();
    } catch (error) {
      const why: string = errorText(error);
      if (this.roundFailure.isNews(why)) this.notify(`inbox: could not fetch: ${why}`);
    }
  }

  private async change(kind: MailboxKind, config: MailboxConfig | null): Promise<void> {
    await this.fetchLock.run(async () => {
      const gone: MailboxKind[] = config
        ? this.mailboxes.set(kind, config)
        : this.mailboxes.remove(kind);
      for (const other of gone) {
        this.fetchFailures.delete(other);
        this.store.clearMailbox(other);
      }
      if (gone.includes("gmail")) this.secrets.drop(GMAIL_CLIENT_SECRET);
      this.save();
    });
  }

  async fetchNow(): Promise<{ digest: string; spent: number }> {
    await this.sync();
    return { digest: this.digest(), spent: this.spent() };
  }

  async useMock(): Promise<string> {
    await this.change("mock", { clientId: "", tenantId: "", owner: MOCK_OWNER });
    const mock: MockSource = new MockSource(path.join(this.root, "inbox-mock"));
    mock.seed(this.now());
    return mock.folder;
  }

  async connectOutlook(clientId: string, tenantId: string): Promise<void> {
    await this.change("outlook", { clientId, tenantId, owner: "" });
  }

  async connectGmail(clientId: string, clientSecret: string): Promise<void> {
    await this.change("gmail", { clientId, tenantId: "", owner: "" });
    this.secrets.set(GMAIL_CLIENT_SECRET, clientSecret);
  }

  realMailboxes(): RealMailboxKind[] {
    return this.mailboxes.real();
  }

  async login(kind: RealMailboxKind): Promise<{ who: string; provider: string } | null> {
    const signed: { who: string; provider: string } | null = await this.mailboxes.signIn(kind);
    if (signed === null) return null;
    this.fetchFailures.delete(kind);
    this.save();
    return signed;
  }

  async remove(kind: MailboxKind): Promise<boolean> {
    if (!this.mailboxes.has(kind)) return false;
    await this.change(kind, null);
    return true;
  }

  setScheduled(isScheduled: boolean): void {
    this.config.on = isScheduled;
    this.save();
  }

  skip(sender: string): { text: string; forgotten: number } {
    const text: string = lowerCase(sender);
    this.config.skip = [...new Set([...this.config.skip, text])].sort();
    this.save();
    const gone: string[] = this.store
      .senders()
      .filter((mail) => lowerCase(mail.sender).includes(text))
      .map((mail) => mail.id);
    this.store.deleteMails(gone);
    return { text, forgotten: gone.length };
  }

  unskip(sender: string): void {
    this.config.skip = this.config.skip.filter((skipped) => skipped !== lowerCase(sender));
    this.save();
  }

  setKeepDays(days: number): void {
    this.config.keepDays = days;
    this.save();
  }

  async slackTo(url: string | null): Promise<void> {
    if (url === null) {
      this.secrets.drop(SLACK_WEBHOOK_SECRET);
      return;
    }
    const when: string = `daily digest (${this.config.digestAt})`;
    const checked: string = await slack.connect({
      send: this.post,
      url,
      hello: `luxebots: the inbox's ${when} comes here.`,
    });
    this.secrets.set(SLACK_WEBHOOK_SECRET, checked, { verified: true });
  }
}
