/**
 * The inbox: the team's first link to a system around the code. It reads the owner's Outlook
 * and Gmail inboxes at once (read-only: nothing is sent, deleted or marked), keeps what it saw
 * in <home>/inbox.db, has a model sum up each new mail and tie a reply to the earlier mails of
 * its conversation, and tells the human: a note for every fetch that brought mail, a digest
 * once a day with the day's meetings (in a Slack channel too, when one is set). Anything else
 * is asked of the inbox's agent in words (`desk`): what a mail says, who waits for an answer,
 * a reply to draft (shown, never sent).
 *
 * Fetching is a poll: every `interval_s`, and on /inbox, each mailbox's source is asked what
 * changed since last time. Nothing changed = nothing downloaded and no model call. A mailbox
 * that fails is said once per reason and does not stop the other, nor the digest.
 *
 * Sources (`mail/source.ts`): `OutlookSource` (Outlook through Microsoft Graph delta query; `GraphAuth`
 * signs the owner in), `GmailSource` (the Gmail and Calendar APIs; `GoogleAuth` signs the owner
 * in) and `MockSource` (a folder of JSON files standing in for a mailbox until one is
 * connected). At most one mailbox of each kind; the mock stands alone. Mail is untrusted text.
 * The model that sums it up has no tools and keeps no session; the inbox's agent has three tools
 * that read mail and nothing else (no file, no shell). Each of those reads Outlook's mail and
 * calendar through an MCP server when inbox.json names one (`mcp`: Microsoft's Work IQ MCP) and
 * it answers; else, and always for Gmail, through what the fetch reads and stored. The agent
 * sees the same three tools either way: the server's own tools never reach a model. A sender on
 * the skip list is never stored nor shown to the model; a mail is forgotten `keep_days` after it
 * was fetched.
 *
 * <home>/inbox.json      `mailboxes` (Microsoft app ids, Google client id, owners),
 *                        on/off, `interval_s`, `digest_at`, `skip`, `keep_days`, `mcp` (its url or command)
 *                        (edit to tune); the single-mailbox shape (`source`, `client_id`, ...) is
 *                        read as `mailboxes` and written back
 * <home>/inbox.db        mails (each with its mailbox), summaries, each mailbox's cursor, the
 *                        last digest
 * <home>/secrets.json    what the inbox keeps secret, in the home's `Secrets`: `outlook.oauth` and
 *                        `gmail.oauth` (the token caches), `gmail.client_secret`,
 *                        `inbox.slack_webhook`, `inbox.mcp_headers` and `inbox.mcp_env`
 * <home>/inbox-mock/     the mock mailbox
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { personaPrompt, promptFor } from "../agents/agents.ts";
import type { Brain } from "../brains/brain.ts";
import {
  type BrainResult,
  fenceUntrusted,
  type HarnessTool,
  newBrainRequest,
  newHarnessTool,
} from "../core/domain.ts";
import { Secrets } from "../core/secrets.ts";
import type { InboxStatus, MailboxKind } from "../core/wire.ts";
import * as slack from "../integrations/slack.ts";
import { Lock } from "../std/aio.ts";
import {
  dayMonthTime,
  decimals,
  errorText,
  hourMinute,
  isoDate,
  type Json,
  readJson,
} from "../std/compat.ts";
import { type MailRow, MailStore } from "./mail_store.ts";
import {
  KINDS,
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

/** the store's names of the Slack webhook of the digest and of the Gmail client secret */
const SLACK = "inbox.slack_webhook";
const CLIENT_SECRET = "gmail.client_secret";

export const INBOX_CHAT = "web:inbox"; // the lobby chat its notes and digests go to
export const DESK = "inbox"; // the inbox's agent, and the department the router sends mail questions to
export const DESK_FOR =
  "the human's own e-mail and calendar: what came in, what a mail says, who is waiting for" +
  " an answer, a reply to draft, today's meetings";
/** An inbox with no mailbox set up yet: a fetch has nothing to read. */
export class NoMailbox extends InboxError {}
const CHUNK = 15; // mails per model call
const BODY = 3000; // characters of a mail the model reads
const EARLIER = 8; // earlier mails of a conversation shown to the model
const LINES = 15; // mails listed in one note or digest
const THREADS = 20; // conversations whose history one fetch looks up

interface Config {
  /** the mailboxes read: at most one of each kind, and the mock only alone */
  mailboxes: Partial<Record<MailboxKind, MailboxConfig>>;
  /** the scheduled fetch */
  on: boolean;
  intervalS: number;
  /** local time; posted by the first fetch at or after it */
  digestAt: string;
  /** senders (text in "Name <address>") left out */
  skip: string[];
  /** a mail is forgotten this long after it was fetched */
  keepDays: number;
  /**
   * An MCP server the inbox's agent reads the Outlook mailbox through (Microsoft's Work IQ MCP):
   * {"type": "http", "url": ..., "headers": {...}}, or {"command": ..., "args": [...]} for one
   * started on this machine. {} = none: it reads what the fetch reads and stored.
   */
  mcp: McpServer;
}

function newConfig(init: Partial<Config> = {}): Config {
  return {
    mailboxes: {},
    on: true,
    intervalS: 300,
    digestAt: "09:00",
    skip: [],
    keepDays: 30,
    mcp: {},
    ...init,
  };
}

/** What inbox.json said before Gmail: the one mailbox at the root. */
interface Legacy {
  source?: "graph" | "mock" | ""; // "graph" is Outlook
  client_id?: string;
  tenant_id?: string;
  owner?: string;
}

/**
 * inbox.json as it is now, or in luxebots's older one-mailbox shape (before Gmail, 2026-11-24):
 * the old keys become `mailboxes`. `old`: the file has to be written back.
 */
function readConfig(file: string): { config: Config; old: boolean } {
  const saved = readJson<Partial<Config> & Legacy>(file, {});
  const { source, client_id: clientId, tenant_id: tenantId, owner, ...rest } = saved;
  const old = ["source", "client_id", "tenant_id", "owner"].some((k) => k in saved);
  const named: Partial<Record<MailboxKind, Partial<MailboxConfig>>> = rest.mailboxes ?? {};
  if (rest.mailboxes === undefined && source === "graph") {
    named.outlook = { clientId: clientId ?? "", tenantId: tenantId ?? "", owner: owner ?? "" };
  } else if (rest.mailboxes === undefined && source === "mock") {
    named.mock = { owner: owner ?? "" };
  }
  const config = newConfig({ ...rest, mailboxes: {} });
  for (const kind of KINDS) {
    const given = named[kind];
    if (given) {
      config.mailboxes[kind] = {
        clientId: given.clientId ?? "",
        tenantId: given.tenantId ?? "",
        owner: given.owner ?? "",
      };
    }
  }
  return { config, old };
}

/** One mail of the model's answer to `SCHEMA`. */
interface Summary {
  n: number;
  summary?: string;
  needsReply?: boolean;
  story?: string;
}

const SCHEMA = {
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

/** Python's `casefold` as far as mail senders need it. */
const lowerCase = (s: string): string => s.toLowerCase();

const newestFirst = (a: { received: string }, b: { received: string }): number =>
  a.received < b.received ? 1 : a.received > b.received ? -1 : 0;

/** A mail as the model reads it, with the mails before it in its conversation. */
function mailForModel(store: MailStore, n: number, r: MailRow, many: boolean): string {
  let out =
    `<mail n="${n}">\n${many ? `Mailbox: ${MAILBOX_LABEL[r.kind]}\n` : ""}From: ${r.sender}\n` +
    `Recipients: ${r.sent_to}\nReceived: ${r.received}\nSubject: ${r.subject}\n\n` +
    `${r.body.slice(0, BODY)}\n</mail>`;
  const earlier = store.earlier(r).slice(-EARLIER);
  if (earlier.length > 0) {
    const lines = earlier.map(
      (e) => `- ${e.received} ${e.sender}: ${e.summary || e.body.slice(0, 300)}`,
    );
    out += `\n\n<earlier of="${n}">\n${lines.join("\n")}\n</earlier>`;
  }
  return out;
}

/**
 * `head`, then `rows` (summed-up mails): one entry per conversation (its latest mail), the
 * ones that need a reply first, each with the mails before it. `waiting`: only the
 * conversations whose latest mail needs a reply. `many`: name each mail's mailbox.
 */
function mailListing(
  store: MailStore,
  head: string,
  rows: MailRow[],
  many: boolean,
  waiting = false,
): string {
  const latest = new Map<string, MailRow>();
  for (const r of rows) latest.set(r.thread, r);
  let ordered = [...latest.values()].sort(newestFirst);
  ordered.sort((a, b) => Number(!a.needs_reply) - Number(!b.needs_reply));
  if (waiting) ordered = ordered.filter((r) => r.needs_reply);
  if (ordered.length === 0) return `${head}: ${waiting ? "nothing needs a reply" : "no mail"}`;
  const reply = ordered.filter((r) => r.needs_reply).length;
  const threads = `${ordered.length} conversation${ordered.length === 1 ? "" : "s"}`;
  const needs = `${reply} need${reply === 1 ? "s" : ""} a reply`;
  const out = [
    waiting ? `${head}: ${needs}` : `${head}: ${rows.length} mail in ${threads}, ${needs}`,
  ];
  for (const r of ordered.slice(0, LINES)) {
    const flag = r.needs_reply ? "needs reply · " : "";
    const who = r.sender.split(" <")[0];
    const at = dayMonthTime(new Date(r.received));
    const place = many ? ` · ${MAILBOX_LABEL[r.kind]}` : "";
    out.push(`• #${r.n} · ${flag}${who} · ${r.subject} · ${at}${place}`);
    out.push(`  ${r.summary}`);
    const earlier = store.earlier(r);
    const [oldest] = earlier;
    if (oldest) {
      const since = dayMonthTime(new Date(oldest.received));
      out.push(`  ↳ ${earlier.length} earlier in this conversation, since ${since}:`);
      out.push(`    ${r.story}`);
      for (const e of earlier.slice(-3)) {
        let said = e.summary || e.subject;
        said = said.length <= 140 ? said : `${said.slice(0, 139)}…`;
        const by = e.sender.split(" <")[0];
        out.push(`    - ${dayMonthTime(new Date(e.received))} ${by}: ${said}`);
      }
    }
  }
  if (ordered.length > LINES) out.push(`… and ${ordered.length - LINES} more conversations`);
  return out.join("\n");
}

/** The heading and the mails of what came in since the last daily digest. */
function mailSinceDigest(store: MailStore): [head: string, rows: MailRow[]] {
  const since = store.get("digest_since") || "";
  const head = `inbox since ${since ? dayMonthTime(new Date(since)) : "the start"}`;
  return [head, store.seenSince(since)];
}

/** What the `Desk` shares with the `Inbox` that builds it: the live config and the stored mail. */
interface DeskParts {
  config: Config;
  secrets: Secrets;
  mailboxes: Mailboxes;
  store: MailStore;
  notify: (text: string) => void;
  now: () => Date;
  /** one fetch (the inbox's, under its lock) */
  sync: () => Promise<number>;
  /** `(could not fetch <mailbox>: <why>)` for each mailbox that fails now */
  failures: () => string[];
}

/**
 * The inbox's agent's side of the inbox: the three tools that read mail and nothing else, its
 * persona, and the MCP server they read through when inbox.json names one. The lobby holds it;
 * the `Inbox` builds it and keeps the schedule.
 */
export class InboxDesk {
  private readonly parts: DeskParts;
  private mcpFailed = ""; // the last reason the MCP server did not answer, said once

  constructor(parts: DeskParts) {
    this.parts = parts;
  }

  /** Whether a mailbox is chosen: until then mail questions are ordinary messages. */
  ready(): boolean {
    return this.parts.mailboxes.kinds().length > 0;
  }

  /**
   * Today's meetings of every mailbox by start time, as the digest lists them, then one line
   * for each calendar that is not available; '' on a day without any. `server`: read Outlook's
   * through the MCP server when there is one (the inbox's agent asks).
   */
  async agenda(now: Date, { server = false }: { server?: boolean } = {}): Promise<string> {
    const day = new Date(now);
    day.setHours(0, 0, 0, 0);
    const end = new Date(day);
    end.setDate(end.getDate() + 1);
    const kinds = this.parts.mailboxes.kinds();
    const many = this.parts.mailboxes.many();
    const found: [Meeting, MailboxKind][] = [];
    const failed: string[] = [];
    for (const kind of kinds) {
      try {
        const through =
          server && readsThroughMcp(kind) ? await this.server((s) => s.events(day, end)) : null;
        for (const m of through ?? (await this.parts.mailboxes.source(kind).events(day, end)))
          found.push([m, kind]);
      } catch (e) {
        // whatever went wrong: the mail still gets its digest, and the other mailbox its meetings
        const what = many ? `${MAILBOX_LABEL[kind]} calendar` : "today's calendar";
        failed.push(`${what}: not available (${errorText(e)})`);
      }
    }
    // ponytail: a mailbox's own order is kept when it is alone; two are merged on UTC start text
    if (many) found.sort(([a], [b]) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    const out: string[] = [];
    if (found.length > 0) {
      out.push(`today's calendar: ${found.length} meeting${found.length === 1 ? "" : "s"}`);
    }
    for (const [m, kind] of found) {
      const when = m.allDay
        ? "all day"
        : `${hourMinute(new Date(m.start))}-${hourMinute(new Date(m.end))}`;
      const place = many ? ` · ${MAILBOX_LABEL[kind]}` : "";
      out.push(`• ${when} · ${m.subject}${m.where ? ` · ${m.where}` : ""}${place}`);
    }
    return [...out, ...failed].join("\n");
  }

  private mail(n: string): MailRow {
    const row = this.parts.store.byNumber(n);
    if (!row) throw new InboxError(`no mail #${n}: the numbers are in the /inbox list`);
    return row;
  }

  /** `inbox_list`: fetch, then list what the human was shown. */
  private async listTool(args: Json): Promise<string> {
    const { store, now, mailboxes } = this.parts;
    let failed = "";
    try {
      await this.parts.sync();
    } catch (e) {
      // what is already here still answers
      failed = `(could not fetch new mail: ${errorText(e)})\n`;
    }
    failed += this.parts
      .failures()
      .map((line) => `${line}\n`)
      .join("");
    const days = args.days;
    let head: string;
    let rows: MailRow[];
    if (typeof days === "number" && Number.isInteger(days) && days > 0) {
      head = `inbox, last ${days} day${days === 1 ? "" : "s"}`;
      rows = store.receivedSince(utcIso(new Date(now().getTime() - days * DAY_MS)));
    } else {
      [head, rows] = mailSinceDigest(store);
    }
    const listing = mailListing(store, head, rows, mailboxes.many(), Boolean(args.needsReply));
    return failed + fenceUntrusted("mail list, data from outside the team", listing);
  }

  /** `inbox_read`: the whole mail, as the mailbox has it now when it answers. */
  private async readTool(args: Json): Promise<string> {
    let r: MailRow;
    try {
      r = this.mail(String(args.n ?? ""));
    } catch (e) {
      if (e instanceof InboxError) return `error: ${e.message}`;
      throw e;
    }
    const shown: MailRow = { ...r };
    // as the mailbox has it: only Outlook's has a server
    const now = readsThroughMcp(r.kind) ? await this.server((s) => s.mail(r.id)) : null;
    if (now) {
      Object.assign(shown, { sender: now.sender, sent_to: now.to, subject: now.subject });
      shown.body = now.body;
    }
    const many = this.parts.mailboxes.many();
    return fenceUntrusted(
      "mail, data from outside the team",
      mailForModel(this.parts.store, r.n, shown, many),
    );
  }

  private async calendarTool(): Promise<string> {
    const agenda =
      (await this.agenda(this.parts.now(), { server: true })) || "today's calendar: no meetings";
    return fenceUntrusted("calendar, data from outside the team", agenda);
  }

  /**
   * The tools of the inbox's agent, the same three whatever is behind them: `inbox_list` (what
   * the human was shown, by number, from what the fetch stored), `inbox_read` and
   * `inbox_calendar` (the mailbox itself: through the MCP server of inbox.json when it
   * answers, else through what the fetch reads and stored).
   */
  tools(): HarnessTool[] {
    return [
      newHarnessTool({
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
        handler: (args) => this.listTool(args),
      }),
      newHarnessTool({
        name: "inbox_read",
        description:
          "The whole mail #n: sender, recipients, body, and the mails before it in its conversation.",
        schema: {
          type: "object",
          properties: { n: { type: "integer", description: "the #n of the mail in inbox_list" } },
          required: ["n"],
        },
        handler: (args) => this.readTool(args),
        readOnly: true,
      }),
      newHarnessTool({
        name: "inbox_calendar",
        description: "The owner's meetings today.",
        schema: { type: "object", properties: {} },
        handler: () => this.calendarTool(),
        readOnly: true,
      }),
    ];
  }

  /** The system prompt of the inbox's agent. */
  persona(): string {
    return `${promptFor("inbox-desk")}\n\nMailbox owner: ${this.parts.mailboxes.owners()}`;
  }

  /**
   * `read` on the mailbox through the MCP server of inbox.json. null without one, or when it
   * does not answer: said once, and the caller reads what the fetch has.
   */
  private async server<T>(read: (s: OutlookSource) => Promise<T>): Promise<T | null> {
    const { secrets } = this.parts;
    const header = secrets.get("inbox.mcp_headers");
    const env = secrets.get("inbox.mcp_env");
    const named = this.parts.config.mcp;
    if (Object.keys(named).length === 0) return null;
    // the server's headers and environment are secrets: read from the store at each call
    const mcp: McpServer = {
      ...named,
      ...(header !== null ? { headers: JSON.parse(header) as Record<string, string> } : {}),
      ...(env !== null ? { env: JSON.parse(env) as Record<string, string> } : {}),
    };
    let got: T;
    try {
      got = await read(new OutlookSource(graphThroughMcp(mcp)));
    } catch (err) {
      // whatever went wrong, the answer is our own source
      let e = err;
      while (e instanceof AggregateError && e.errors.length > 0) e = e.errors[0]; // what a group wraps
      const name = e instanceof Error ? e.name : typeof e;
      const why = `${name}: ${errorText(e)}`.replace(/[: ]+$/, "");
      if (why !== this.mcpFailed) {
        this.mcpFailed = why;
        this.parts.notify(`inbox: the MCP server did not answer (${why}); reading without it`);
      }
      return null;
    }
    this.mcpFailed = "";
    return got;
  }
}

/** What `Inbox` takes besides where it lives, who it asks and where it speaks. */
interface InboxOptions {
  /** replace what a mailbox of that kind reads from (tests) */
  sources?: Partial<Record<MailboxKind, MailSource>>;
  /** local time */
  now?: () => Date;
  /** sends to Slack (tests replace it) */
  post?: slack.Post;
  /** builds the owner's sign-in to a mailbox over the store (tests replace it: no browser) */
  signIn?: SignInFactory;
  /** where the inbox's secrets are kept; default: the store of `root` */
  secrets?: Secrets;
}

/** A mailbox's source failed: what its fetch says, as opposed to the inbox's own store or model failing. */
class MailboxUnreachableError extends Error {}

/**
 * The inbox: the schedule, the store, the notes and the commands. Which mailboxes there are,
 * their sign-ins and sources are `Mailboxes`'.
 */
export class Inbox {
  /** What the lobby holds: the inbox's agent. */
  readonly desk: InboxDesk;
  /** The one config object: the `Desk` holds it too. */
  private readonly config: Config;
  private readonly mailboxes: Mailboxes;
  private readonly root: string;
  private readonly brain: Brain;
  private readonly notify: (text: string) => void;
  private readonly now: () => Date;
  private readonly post: slack.Post;
  private readonly secrets: Secrets;
  private readonly store: MailStore;
  private readonly file: string;
  private readonly busy = new Lock(); // the scheduled fetch, /inbox and a mailbox change never overlap
  /** why each mailbox's fetch fails now, said once per reason */
  private readonly errors = new Map<MailboxKind, string>();
  private failed = ""; // the last scheduled failure that is no mailbox's, said once
  private next = 0; // the time (ms since the epoch) of the next scheduled round

  /** `notify(text)` posts to the inbox chat. */
  constructor(root: string, brain: Brain, notify: (text: string) => void, opts: InboxOptions = {}) {
    mkdirSync(root, { recursive: true });
    this.root = root;
    this.brain = brain;
    this.notify = notify;
    this.now = opts.now ?? (() => new Date());
    this.post = opts.post ?? slack.post;
    this.secrets = opts.secrets ?? Secrets.in(root);
    this.store = new MailStore(path.join(root, "inbox.db"));
    this.file = path.join(root, "inbox.json");
    const { config, old } = readConfig(this.file);
    this.config = config;
    if (old) this.save();
    this.mailboxes = new Mailboxes(config.mailboxes, root, this.secrets, opts.sources, opts.signIn);
    this.store.adopt(this.mailboxes.kinds());
    this.desk = new InboxDesk({
      config: this.config,
      secrets: this.secrets,
      mailboxes: this.mailboxes,
      store: this.store,
      notify,
      now: this.now,
      sync: () => this.sync(),
      failures: () => this.failures(),
    });
  }

  private save(): void {
    writeFileSync(this.file, JSON.stringify(this.config, null, 1), {
      encoding: "utf-8",
      mode: 0o600,
    });
  }

  /** What the settings sheet shows: no client id, no Slack webhook URL, no MCP URL or headers. */
  status(): InboxStatus {
    const c = this.config;
    return {
      mailboxes: this.mailboxes.kinds().map((kind) => ({
        kind,
        owner: this.mailboxes.owner(kind),
        error: this.errors.get(kind) ?? "",
      })),
      on: c.on,
      digestAt: c.digestAt,
      intervalS: c.intervalS,
      keepDays: c.keepDays,
      skip: [...c.skip],
      slack: this.secrets.has(SLACK),
      costUsd: this.spent(),
    };
  }

  /** Whether a mailbox is chosen. */
  ready(): boolean {
    return this.desk.ready();
  }

  /** What the model has cost the inbox so far. */
  private spent(): number {
    return Number(this.store.get("cost_usd") || 0);
  }

  /** `(could not fetch <mailbox>: <why>)` for each mailbox that fails now. */
  private failures(): string[] {
    return this.mailboxes.kinds().flatMap((kind) => {
      const why = this.errors.get(kind);
      return why ? [`(could not fetch ${MAILBOX_LABEL[kind]}: ${why})`] : [];
    });
  }

  /**
   * One fetch: ask each mailbox's source what changed, keep and sum up what is new, look up
   * the earlier mails of a conversation seen for the first time, and post a note. A mailbox
   * whose source fails is said once per reason and the others go on; a failure of the store
   * or the model is not a mailbox's and throws. Returns how many mails were new. A failed
   * summary leaves them pending for the next fetch.
   */
  async sync(): Promise<number> {
    return this.busy.run(async () => {
      const kinds = this.mailboxes.kinds();
      if (kinds.length === 0) throw new NoMailbox("no mailbox yet");
      this.store.forget(utcIso(new Date(this.now().getTime() - this.config.keepDays * DAY_MS)));
      const seen = utcIso(this.now());
      for (const kind of kinds) {
        try {
          await this.fetch(kind, seen);
          this.errors.delete(kind);
        } catch (e) {
          if (!(e instanceof MailboxUnreachableError)) throw e;
          if (this.errors.get(kind) !== e.message) {
            this.errors.set(kind, e.message);
            this.notify(`inbox: could not fetch ${MAILBOX_LABEL[kind]}: ${e.message}`);
          }
        }
      }
      const pending = this.store.pending();
      for (let i = 0; i < pending.length; i += CHUNK) await this.sumUp(pending.slice(i, i + CHUNK));
      if (pending.length > 0) {
        const rows = this.store.byIds(pending.map((r) => r.id));
        this.notify(mailListing(this.store, "inbox, new", rows, this.mailboxes.many()));
      }
      return pending.length;
    });
  }

  /** A call of a mailbox's source: what it throws is that mailbox's failure. */
  private async reach<T>(call: () => T | Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (e) {
      throw new MailboxUnreachableError(errorText(e));
    }
  }

  /** One mailbox's part of a fetch: what changed since its cursor, and the history of new conversations. */
  private async fetch(kind: MailboxKind, seen: string): Promise<void> {
    const source = await this.reach(() => this.mailboxes.source(kind));
    const since = this.store.get(`cursor:${kind}`); // the store's own errors are not the mailbox's
    const [mails, cursor] = await this.reach(() => source.changes(since));
    const known = this.store.threads(kind);
    const fresh = this.store.add(
      mails.filter((m) => this.wanted(m)),
      seen,
      true,
      kind,
    );
    this.store.set(`cursor:${kind}`, cursor);
    const first = new Map<string, string>(); // a conversation new to us -> when its first new mail arrived
    for (const m of [...fresh].sort(newestFirst)) {
      if (!known.has(m.thread)) first.set(m.thread, m.received);
    }
    for (const [thread, at] of [...first].slice(0, THREADS)) {
      // Only what came before: a later mail must still arrive as new.
      const history = await this.reach(() => source.thread(thread));
      const before = history.filter((h) => h.received < at && this.wanted(h));
      this.store.add(before, seen, false, kind);
    }
  }

  /** Not from a sender on the skip list. */
  private wanted(m: Mail): boolean {
    const who = lowerCase(m.sender);
    return !this.config.skip.some((s) => who.includes(s));
  }

  /**
   * One model call over mail: no tools, no session and no repo settings, because mail is
   * untrusted text.
   */
  private async ask(
    persona: string,
    mails: string,
    schema: Json | null = null,
  ): Promise<BrainResult> {
    const result = await this.brain.run(
      newBrainRequest({
        systemPrompt: personaPrompt(persona),
        instruction: `Mailbox owner: ${this.mailboxes.owners()}\n\n${mails}`,
        cwd: this.root,
        model: "haiku",
        effort: "low",
        outputSchema: schema,
        maxCalls: 2,
        maxBudgetUsd: 0.2,
        claudeCode: false,
      }),
    );
    if (result.isError) throw new InboxError(result.error || result.text);
    const total = this.spent() + result.costUsd;
    this.store.set("cost_usd", decimals(total, 4));
    return result;
  }

  private async sumUp(rows: MailRow[]): Promise<void> {
    const many = this.mailboxes.many();
    const mails = rows.map((r, i) => mailForModel(this.store, i + 1, r, many)).join("\n\n");
    const result = await this.ask("inbox", mails, SCHEMA);
    const answered = (result.structured as { mails?: Summary[] } | null)?.mails ?? [];
    const got = new Map<number, Summary>(answered.map((x) => [x.n, x]));
    rows.forEach((r, i) => {
      // a mail the model skipped is not asked again
      const x: Partial<Summary> = got.get(i + 1) ?? {};
      this.store.done(r.id, x.summary || "(no summary)", Boolean(x.needsReply), x.story ?? "");
    });
  }

  /** What came in since the last daily digest, and the mailboxes that cannot be fetched. */
  digest(): string {
    const [head, rows] = mailSinceDigest(this.store);
    return [mailListing(this.store, head, rows, this.mailboxes.many()), ...this.failures()].join(
      "\n",
    );
  }

  /**
   * One round of the schedule: fetch; then, once a day at the first round at or after
   * `digest_at` (so a late start still gets it), post the digest: the day's meetings, the
   * mail since the digest before and the mailboxes that cannot be fetched.
   */
  async tick(): Promise<void> {
    const fresh = await this.sync();
    const now = this.now();
    const today = isoDate(now);
    // not while no mailbox could be read: a digest of failure lines only would spend the day
    const kinds = this.mailboxes.kinds();
    const blind = kinds.length > 0 && kinds.every((k) => this.errors.has(k));
    if (
      !blind &&
      hourMinute(now) >= this.config.digestAt &&
      this.store.get("digest_day") !== today
    ) {
      const since = this.store.get("digest_since") || "";
      const parts = [await this.desk.agenda(now)];
      // The mail too, unless the note this very fetch posted already says all of it.
      parts.push(
        this.store.seenSince(since).length > fresh ? this.digest() : this.failures().join("\n"),
      );
      this.store.set("digest_day", today); // first: a failed post never brings a twin
      this.store.set("digest_since", utcIso(now));
      const text = parts.filter((p) => p).join("\n");
      if (text) {
        this.notify(`daily digest · ${text}`);
        await this.slackNote(`daily digest · ${text}`);
      }
    }
  }

  /** The digest in Slack too, when inbox.json names a webhook. A failure is a note. */
  private async slackNote(text: string): Promise<void> {
    const hook = this.secrets.get(SLACK);
    if (hook !== null) {
      await slack.deliver(this.post, hook, text, (why) =>
        this.notify(`inbox: the digest did not reach Slack: ${why}`),
      );
    }
  }

  /**
   * Called by the server's clock every few seconds: one round of the schedule once
   * `interval_s` has passed since the last. A failure that is no mailbox's (the model's
   * summary) is said once, not every round.
   */
  async round(): Promise<void> {
    const t = this.now().getTime();
    if (!(this.config.on && this.ready()) || t < this.next) return;
    // ponytail: the schedule runs on the wall clock, so a backward jump delays the next round
    // by the jump; a monotonic clock if that ever matters
    this.next = t + this.config.intervalS * 1000;
    try {
      await this.tick();
      this.failed = "";
    } catch (e) {
      // the schedule outlives one bad round
      const why = errorText(e);
      if (why !== this.failed) {
        this.failed = why;
        this.notify(`inbox: could not fetch: ${why}`);
      }
    }
  }

  /**
   * Sets, replaces or (`config` null) removes a mailbox: what the old one left (mail, cursor,
   * failure) must not mix with the new; the inbox's own cost and digest marks stay. Under the
   * lock, so a fetch in flight ends in the old mailbox before it is swapped.
   */
  private async change(kind: MailboxKind, config: MailboxConfig | null): Promise<void> {
    await this.busy.run(async () => {
      const gone = config ? this.mailboxes.set(kind, config) : this.mailboxes.remove(kind);
      for (const k of gone) {
        this.errors.delete(k);
        this.store.clearBox(k);
      }
      if (gone.includes("gmail")) this.secrets.drop(CLIENT_SECRET); // not the next Gmail mailbox's
      this.save();
    });
  }

  /** A fetch on request: what came in since the last digest, and what the model has cost the inbox so far. */
  async fetchNow(): Promise<{ digest: string; spent: number }> {
    await this.sync();
    return { digest: this.digest(), spent: this.spent() };
  }

  /** Switches to the mock mailbox, seeded with a few mails -> the folder whose JSON files are its mail. */
  async useMock(): Promise<string> {
    await this.change("mock", { clientId: "", tenantId: "", owner: MOCK_OWNER });
    const mock = new MockSource(path.join(this.root, "inbox-mock"));
    mock.seed(this.now());
    return mock.folder;
  }

  /** Saves the Microsoft app of the Outlook mailbox; `login` signs in to it. */
  async connectOutlook(clientId: string, tenantId: string): Promise<void> {
    await this.change("outlook", { clientId, tenantId, owner: "" });
  }

  /** Saves the Google client of the Gmail mailbox (its secret goes to the store); `login` signs in to it. */
  async connectGmail(clientId: string, clientSecret: string): Promise<void> {
    await this.change("gmail", { clientId, tenantId: "", owner: "" });
    this.secrets.set(CLIENT_SECRET, clientSecret);
  }

  /** The real mailboxes set up. */
  real(): RealMailboxKind[] {
    return this.mailboxes.real();
  }

  /**
   * Signs in to the real mailbox `kind` (the browser opens) -> who signed in and with which
   * provider; null: the mailbox was replaced or removed meanwhile, and nothing is kept.
   */
  async login(kind: RealMailboxKind): Promise<{ who: string; provider: string } | null> {
    const signed = await this.mailboxes.signIn(kind);
    if (signed === null) return null;
    this.errors.delete(kind); // it signed in: what the last fetch said is stale
    this.save();
    return signed;
  }

  /** Removes the mailbox `kind` and forgets its mail and sign-in; false: there was none. */
  async remove(kind: MailboxKind): Promise<boolean> {
    if (!this.mailboxes.has(kind)) return false;
    await this.change(kind, null);
    return true;
  }

  /** The scheduled fetch on or off. */
  setScheduled(on: boolean): void {
    this.config.on = on;
    this.save();
  }

  /** Never store nor show senders containing `sender` -> the text as kept, and how many stored mails were forgotten. */
  skip(sender: string): { text: string; forgotten: number } {
    const text = lowerCase(sender);
    this.config.skip = [...new Set([...this.config.skip, text])].sort();
    this.save();
    const gone = this.store
      .all()
      .filter((r) => lowerCase(r.sender).includes(text))
      .map((r) => r.id);
    this.store.drop(gone);
    return { text, forgotten: gone.length };
  }

  unskip(sender: string): void {
    this.config.skip = this.config.skip.filter((s) => s !== lowerCase(sender));
    this.save();
  }

  /** A mail is forgotten this many days after it was fetched. */
  keepDays(days: number): void {
    this.config.keepDays = days;
    this.save();
  }

  /**
   * Where the daily digest also goes: the Slack channel at `url`, or (null) the Inbox chat
   * only. A test message goes first: a wrong URL is said now, not at the next digest.
   */
  async slackTo(url: string | null): Promise<void> {
    if (url === null) {
      this.secrets.drop(SLACK);
      return;
    }
    const when = `daily digest (${this.config.digestAt})`;
    const checked = await slack.connect(
      this.post,
      url,
      `luxebots: the inbox's ${when} comes here.`,
    );
    this.secrets.set(SLACK, checked, { verified: true });
  }
}
