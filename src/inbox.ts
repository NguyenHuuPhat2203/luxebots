/**
 * The inbox: the team's first link to a system around the code. It reads the owner's Outlook
 * Inbox (read-only: nothing is sent, deleted or marked), keeps what it saw in <home>/inbox.db,
 * has a model sum up each new mail and tie a reply to the earlier mails of its conversation,
 * and tells the human: a note for every fetch that brought mail, a digest once a day with the
 * day's meetings (in a Slack channel too, when one is set). Anything else is asked of the
 * inbox's agent in words (`desk`): what a mail says, who waits for an answer, a reply to draft
 * (shown, never sent).
 *
 * Fetching is a poll: every `interval_s`, and on /inbox, the source is asked what changed since
 * last time. Nothing changed = nothing downloaded and no model call.
 *
 * Sources: `GraphSource` (Microsoft Graph delta query; `GraphAuth` signs the owner in) and
 * `MockSource` (a folder of JSON files standing in for a mailbox until one is connected).
 * Mail is untrusted text. The model that sums it up has no tools and keeps no session; the
 * inbox's agent has three tools that read mail and nothing else (no file, no shell). Each of
 * those reads through an MCP server when inbox.json names one (`mcp`: Microsoft's Work IQ MCP)
 * and it answers; else through what the fetch reads and stored. The agent sees the same three
 * tools either way: the server's own tools never reach a model. A sender on the skip list is
 * never stored nor shown to the model; a mail is forgotten `keep_days` after it was fetched.
 *
 * <home>/inbox.json   source, Microsoft app ids, on/off, `interval_s`, `digest_at`, `skip`,
 *                     `keep_days`, `mcp`, `slack` (edit to tune)
 * <home>/inbox.db     mails, summaries, the source's cursor, the last digest
 * <home>/inbox.token  Microsoft token cache, sealed for this Windows user (DPAPI)
 * <home>/inbox-mock/  the mock mailbox
 */
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { COMMON, loadPersona, PERSONAS } from "./agents.ts";
import { Lock, timeout } from "./aio.ts";
import type { Brain } from "./brain.ts";
import { comparePaths, isOSError, KeyError, OSError, pyRound, ValueError } from "./compat.ts";
import {
  type BrainResult,
  type Function as Fn,
  fenced,
  newBrainRequest,
  newFunction,
} from "./domain.ts";
import { ALIASES } from "./settings.ts";
import * as slack from "./slack.ts";

export const INBOX_CHAT = "web:inbox"; // the lobby chat its notes and digests go to
export const MOCK_OWNER = "you@hrst.example"; // whose mailbox the mock one plays
export const DESK = "inbox"; // the inbox's agent, and the department the router sends mail questions to
export const DESK_FOR =
  "the human's own e-mail and calendar: what came in, what a mail says, who is waiting for" +
  " an answer, a reply to draft, today's meetings";
export const USAGE =
  "usage: /inbox (fetch now, show what came in since the last digest) | /inbox mock (a" +
  " stand-in mailbox) | /inbox setup <client-id> <tenant-id>, then /inbox login (Outlook" +
  " through Microsoft Graph) | /inbox on | /inbox off (the scheduled fetch) | /inbox skip" +
  " [<sender text>] | /inbox unskip <sender text> (senders never stored nor read by the" +
  " model) | /inbox keep <days> | /inbox slack <webhook url> | /inbox slack off (the daily" +
  " digest in a Slack channel too). Anything else, ask in words in the Inbox chat: read a" +
  " mail, draft a reply, today's meetings.";
const FIRST_DAYS = 3; // how far back the first fetch of a real mailbox goes
const CHUNK = 15; // mails per model call
const BODY = 3000; // characters of a mail the model reads
const EARLIER = 8; // earlier mails of a conversation shown to the model
const LINES = 15; // mails listed in one note or digest
const THREADS = 20; // conversations whose history one fetch looks up
const WAIT = 20; // seconds an MCP server has for one answer
const DAY_MS = 86_400_000;

// biome-ignore lint/suspicious/noExplicitAny: Graph and MCP answers are JSON read at the boundary
type Json = Record<string, any>;

export class InboxError extends Error {
  override name = "InboxError";
}

export interface Mail {
  readonly id: string;
  /** the conversation it belongs to (Graph `conversationId`) */
  readonly thread: string;
  readonly subject: string;
  readonly sender: string;
  /** UTC, ISO 8601: 2026-11-15T02:03:04Z */
  readonly received: string;
  /** plain text */
  readonly body: string;
  /** who it went to, as read: "to: a@x, b@x; cc: c@x" */
  readonly to: string;
}

export interface Meeting {
  /** UTC, ISO 8601 */
  readonly start: string;
  readonly end: string;
  readonly subject: string;
  readonly where: string;
  readonly all_day: boolean;
}

function utc(at: Date): string {
  return `${at.toISOString().slice(0, 19)}Z`;
}

const p2 = (n: number): string => String(n).padStart(2, "0");

/** `%d/%m %H:%M` of an ISO time, in the machine's zone. */
function local(at: string): string {
  const d = new Date(at);
  return `${p2(d.getDate())}/${p2(d.getMonth() + 1)} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

/** Python's `urllib.parse.quote`: everything but letters, digits, `_.-~` and `safe`. */
function quote(s: string, safe = "/"): string {
  const out = encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return safe === "/" ? out.replaceAll("%2F", "/") : out;
}

const quotePlus = (s: string): string => quote(s, "").replaceAll("%20", "+");

export abstract class MailSource {
  /**
   * Inbox mails that arrived since `cursor` (null: the first fetch), and the cursor for next
   * time. May repeat a mail it gave before: the inbox keeps the first.
   */
  abstract changes(cursor: string | null): Promise<[Mail[], string]>;

  /** Every mail of one conversation, in any folder (the owner's own replies too). */
  abstract thread(thread: string): Promise<Mail[]>;

  /** The owner's meetings between two local times; none where there is no calendar. */
  async events(_start: Date, _end: Date): Promise<Meeting[]> {
    return [];
  }
}

/**
 * A folder of JSON files standing in for a mailbox: one file is one mail (`thread`,
 * `subject`, `sender`, `received`, `body`; the file name is its id). Dropping a file in is a
 * mail arriving. `calendar/day.json` is its calendar: the same meetings every day, as
 * `start` and `end` times of day.
 */
export class MockSource extends MailSource {
  readonly folder: string;

  constructor(folder: string) {
    super();
    this.folder = folder;
  }

  private files(): string[] {
    if (!existsSync(this.folder)) return [];
    return readdirSync(this.folder)
      .filter((n) => n.endsWith(".json"))
      .sort(comparePaths);
  }

  async changes(_cursor: string | null): Promise<[Mail[], string]> {
    const mails = this.files().map((n) => {
      const m = JSON.parse(readFileSync(path.join(this.folder, n), "utf-8")) as Json;
      return {
        id: n.slice(0, -".json".length),
        thread: m.thread,
        subject: m.subject,
        sender: m.sender,
        received: m.received,
        body: m.body,
        to: m.to ?? "",
      } satisfies Mail;
    });
    return [mails, ""];
  }

  async thread(_thread: string): Promise<Mail[]> {
    return []; // everything it has already comes through `changes`
  }

  async events(start: Date, _end: Date): Promise<Meeting[]> {
    const file = path.join(this.folder, "calendar", "day.json");
    const at = (hm: string): string => {
      const d = new Date(start);
      d.setHours(Number(hm.slice(0, 2)), Number(hm.slice(3)));
      return utc(d);
    };
    const day: Json[] = existsSync(file) ? JSON.parse(readFileSync(file, "utf-8")) : [];
    return day.map((e) => ({
      start: at(e.start),
      end: at(e.end),
      subject: e.subject,
      where: e.where ?? "",
      all_day: false,
    }));
  }

  /**
   * Four sample mails, once: a quote and a colleague's answer to it, a notice, a bug. And two
   * meetings a day.
   */
  seed(now: Date): void {
    mkdirSync(this.folder, { recursive: true });
    if (this.files().length > 0) return;
    const day = [
      { start: "09:30", end: "10:00", subject: "Họp đầu ngày của nhóm", where: "Teams" },
      {
        start: "14:00",
        end: "15:00",
        subject: "Gọi khách hàng về lỗi xuất PDF",
        where: "Phòng họp 2",
      },
    ];
    mkdirSync(path.join(this.folder, "calendar"), { recursive: true });
    writeFileSync(
      path.join(this.folder, "calendar", "day.json"),
      JSON.stringify(day, null, 1),
      "utf-8",
    );
    const quoteSubject = "Báo giá 3 máy chủ Dell R760 cho HRST";
    const samples: [string, string, string, string, number, string][] = [
      [
        "quote",
        quoteSubject,
        "Lê Minh (Sao Việt) <minh@saoviet.example>",
        `to: ${MOCK_OWNER}`,
        72,
        "Chào anh,\n\nEm gửi báo giá 3 máy chủ Dell R760 theo cấu hình anh yêu cầu:" +
          " 285.000.000đ một máy, chưa gồm VAT, giao hàng trong 3 tuần kể từ ngày đặt." +
          " Báo giá có hiệu lực 14 ngày.\n\nAnh có cần thêm gói bảo hành 5 năm không ạ?",
      ],
      [
        "quote",
        `RE: ${quoteSubject}`,
        "Phạm Thu Hà <ha.pham@hrst.example>",
        `to: minh@saoviet.example; cc: ${MOCK_OWNER}`,
        48,
        "Chào anh Minh,\n\nBên em cần giao trong 2 tuần vì kịp đợt triển khai. Anh xem" +
          " giảm được 5% cho đơn 3 máy không? Bảo hành 5 năm thì bên em chưa cần.\n\n" +
          "Em cc anh trưởng nhóm để nắm thông tin.",
      ],
      [
        "tet",
        "Thông báo lịch nghỉ Tết Dương lịch",
        "Phòng Nhân sự <hr@hrst.example>",
        "to: all@hrst.example",
        26,
        "Toàn thể nhân viên nghỉ Tết Dương lịch 01 ngày theo quy định. Các nhóm có lịch" +
          " trực gửi danh sách trực về phòng Nhân sự trước thứ Sáu tuần này.",
      ],
      [
        "pdf",
        "Lỗi xuất báo cáo PDF trên bản 2.4.1",
        "Trần Quốc Bảo <bao.tran@khachhang.example>",
        `to: ${MOCK_OWNER}`,
        5,
        "Chào anh,\n\nTừ khi lên bản 2.4.1, nút Xuất PDF ở màn Báo cáo tháng trả về file" +
          " trắng với báo cáo trên 50 trang. Bản 2.4.0 không bị. Bên tôi cần gửi báo cáo" +
          " cho ban giám đốc vào thứ Hai. Khi nào bên anh có bản sửa?",
      ],
    ];
    samples.forEach(([thread, subject, sender, to, hours, body], i) => {
      const mail = {
        thread,
        subject,
        sender,
        to,
        received: utc(new Date(now.getTime() - hours * 3_600_000)),
        body,
      };
      writeFileSync(
        path.join(this.folder, `${String(i + 1).padStart(3, "0")}.json`),
        JSON.stringify(mail, null, 1),
        "utf-8",
      );
    });
  }
}

const GRAPH = "https://graph.microsoft.com/v1.0";
const FIELDS =
  "$select=subject,from,toRecipients,ccRecipients,receivedDateTime,conversationId,body";

/**
 * The owner's Outlook mailbox through Microsoft Graph, read with the delegated `Mail.Read`
 * permission. `changes` is Graph's delta query on the Inbox: the cursor is the delta link of
 * the last round, so a round with nothing new costs one small request. `events` needs
 * `Calendars.Read` as well.
 */
export class GraphSource extends MailSource {
  private readonly tokenOf: () => Promise<string>;
  private readonly getJson: (url: string) => Promise<Json>;
  private readonly now: () => Date;

  /** `get(url) -> JSON` replaces the HTTP call (tests). */
  constructor(
    token: () => Promise<string>,
    get?: (url: string) => Promise<Json>,
    now: () => Date = () => new Date(),
  ) {
    super();
    this.tokenOf = token;
    this.getJson = get ?? ((url) => this.http(url));
    this.now = now;
  }

  async changes(cursor: string | null): Promise<[Mail[], string]> {
    const since = utc(new Date(this.now().getTime() - FIRST_DAYS * DAY_MS));
    const first = `${GRAPH}/me/mailFolders/inbox/messages/delta?${FIELDS}`;
    let url = cursor || `${first}&$filter=receivedDateTime+ge+${since}`;
    const mails: Mail[] = [];
    while (true) {
      const page = await this.getJson(url);
      for (const m of (page.value ?? []) as Json[]) if (!("@removed" in m)) mails.push(toMail(m));
      const link = page["@odata.deltaLink"];
      if (link) return [mails, link];
      if (!("@odata.nextLink" in page)) throw new KeyError("'@odata.nextLink'");
      url = page["@odata.nextLink"];
    }
  }

  async thread(thread: string): Promise<Mail[]> {
    const which = quote(`conversationId eq '${thread}'`);
    const page = await this.getJson(`${GRAPH}/me/messages?$filter=${which}&${FIELDS}&$top=25`);
    return ((page.value ?? []) as Json[]).map(toMail);
  }

  /** One mail by the id the mailbox knows it by. */
  async mail(id: string): Promise<Mail> {
    return toMail(await this.getJson(`${GRAPH}/me/messages/${quote(id, "")}?${FIELDS}`));
  }

  override async events(start: Date, end: Date): Promise<Meeting[]> {
    // ponytail: the first 50 of the span, no paging; follow @odata.nextLink if a day has more.
    const span = `startDateTime=${quotePlus(utc(start))}&endDateTime=${quotePlus(utc(end))}`;
    const fields =
      "$select=subject,start,end,location,isAllDay,isCancelled&$orderby=start/dateTime";
    const page = await this.getJson(`${GRAPH}/me/calendarView?${span}&${fields}&$top=50`);
    return ((page.value ?? []) as Json[])
      .filter((e) => !e.isCancelled)
      .map((e) => ({
        start: `${String(e.start.dateTime).slice(0, 19)}Z`, // Graph answers in UTC unless asked otherwise
        end: `${String(e.end.dateTime).slice(0, 19)}Z`,
        subject: e.subject || "(no subject)",
        where: e.location?.displayName ?? "",
        all_day: Boolean(e.isAllDay),
      }));
  }

  private async http(url: string): Promise<Json> {
    const headers = {
      Authorization: `Bearer ${await this.tokenOf()}`,
      Prefer: 'outlook.body-content-type="text", odata.maxpagesize=50',
    };
    let res: Response;
    try {
      res = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      throw new OSError(`<urlopen error ${(e as Error).message}>`);
    }
    if (res.status === 401) {
      throw new InboxError("Microsoft no longer accepts the sign-in: /inbox login");
    }
    if (!res.ok) throw new InboxError(`Microsoft Graph answered HTTP ${res.status}`);
    return (await res.json()) as Json;
  }
}

function toMail(m: Json): Mail {
  const who = m.from?.emailAddress ?? {};
  const sender = `${who.name ?? ""} <${who.address ?? ""}>`.trim();
  const to = (
    [
      ["to", "toRecipients"],
      ["cc", "ccRecipients"],
    ] as const
  )
    .filter(([, key]) => Array.isArray(m[key]) && m[key].length > 0)
    .map(
      ([kind, key]) =>
        `${kind}: ${(m[key] as Json[]).map((r) => r.emailAddress.address ?? "").join(", ")}`,
    )
    .join("; ");
  return {
    id: m.id,
    thread: "conversationId" in m ? m.conversationId : m.id,
    subject: m.subject || "(no subject)",
    sender,
    received: m.receivedDateTime,
    body: m.body?.content ?? "",
    to,
  };
}

const DPAPI =
  "Add-Type -AssemblyName System.Security;" +
  "$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());" +
  "$s=[Security.Cryptography.DataProtectionScope]::CurrentUser;" +
  "$o=[Security.Cryptography.ProtectedData]::#(#b,$null,$s);" +
  "[Console]::Out.Write([Convert]::ToBase64String($o))";

/** DPAPI through PowerShell, CurrentUser scope; the bytes go in and out as base64 on stdio. */
function dpapi(op: "Protect" | "Unprotect", data: Buffer): Promise<Buffer> {
  const script = DPAPI.replace("#(#b", `${op}($b`);
  return new Promise((resolve, reject) => {
    const child = execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, encoding: "utf-8" },
      (err, out) => (err ? reject(err) : resolve(Buffer.from(out.trim(), "base64"))),
    );
    child.stdin?.end(data.toString("base64"));
  });
}

/** Readable only by this Windows user (DPAPI); elsewhere the file mode protects it. */
async function seal(data: Buffer): Promise<Buffer> {
  return process.platform === "win32" ? dpapi("Protect", data) : data;
}

async function unseal(blob: Buffer): Promise<Buffer> {
  return process.platform === "win32" ? dpapi("Unprotect", blob) : blob;
}

/** The system browser, as Python's `webbrowser.open` does it. */
async function openBrowser(url: string): Promise<void> {
  const [cmd, args] =
    process.platform === "win32"
      ? ["explorer.exe", [url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  const child = spawn(cmd as string, args as string[], {
    stdio: "ignore",
    windowsHide: true,
    detached: true,
  });
  child.on("error", () => {}); // no browser: the owner can paste the link, see `login`
  child.unref();
}

interface TokenCache {
  access_token: string;
  refresh_token: string;
  /** seconds since the epoch */
  expires_at: number;
  username: string;
}

const DONE_PAGE =
  "<!doctype html><meta charset=utf-8><title>luxebots</title>" +
  "<p>Sign-in is done. You can close this window.</p>";

/**
 * Microsoft sign-in as the mailbox owner, in the system browser (authorization code with
 * PKCE to http://localhost on a free port). The tokens are kept in `file`, sealed for this
 * user. The app registration is the owner's: `clientId`, `tenantId` (not secrets).
 */
export class GraphAuth {
  static readonly SCOPES = ["Mail.Read"];
  /** asked for at sign-in; the mail works without it */
  static readonly CALENDAR = ["Calendars.Read"];

  private readonly file: string;
  private readonly clientId: string;
  private readonly authority: string;
  private readonly http: typeof fetch;
  private readonly open: (url: string) => Promise<void>;
  private cache: TokenCache | null = null;
  private loaded: Promise<void> | null = null;

  /** `http` and `open` (the browser) are replaced in tests. */
  constructor(
    file: string,
    clientId: string,
    tenantId: string,
    http: typeof fetch = fetch,
    open: (url: string) => Promise<void> = openBrowser,
  ) {
    this.file = file;
    this.clientId = clientId;
    this.authority = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0`;
    this.http = http;
    this.open = open;
  }

  private load(): Promise<void> {
    this.loaded ??= (async () => {
      if (existsSync(this.file)) {
        this.cache = JSON.parse((await unseal(readFileSync(this.file))).toString("utf-8"));
      }
    })();
    return this.loaded;
  }

  private async form(url: string, body: Record<string, string>): Promise<Json> {
    let res: Response;
    try {
      res = await this.http(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(body),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (e) {
      throw new OSError(`<urlopen error ${(e as Error).message}>`);
    }
    try {
      return (await res.json()) as Json;
    } catch {
      throw new InboxError(`Microsoft sign-in answered HTTP ${res.status}`);
    }
  }

  private async keep(result: Json | null, username = ""): Promise<Json> {
    if (!result || !("access_token" in result)) {
      const why = result?.error_description || "sign in with /inbox login";
      throw new InboxError(`not signed in to Microsoft: ${why}`);
    }
    this.cache = {
      access_token: result.access_token,
      refresh_token: result.refresh_token ?? this.cache?.refresh_token ?? "",
      expires_at: Date.now() / 1000 + Number(result.expires_in ?? 3600),
      username: username || this.cache?.username || "",
    };
    writeFileSync(this.file, await seal(Buffer.from(JSON.stringify(this.cache), "utf-8")));
    chmodSync(this.file, 0o600);
    return result;
  }

  /**
   * What msal sends: `openid profile offline_access Mail.Read` to /token, and the calendar
   * only on /authorize as an extra scope to consent to (declining it must not stop sign-in).
   */
  private scope(consent = false): string {
    const scopes = ["openid", "profile", "offline_access", ...GraphAuth.SCOPES];
    return (consent ? [...scopes, ...GraphAuth.CALENDAR] : scopes).join(" ");
  }

  /**
   * Opens the browser and waits for the owner (5 minutes; `signal` aborts). Returns who
   * signed in.
   */
  async login(signal?: AbortSignal): Promise<string> {
    await this.load();
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = randomBytes(16).toString("base64url");
    let arrived!: (q: URLSearchParams) => void;
    const redirect = new Promise<URLSearchParams>((resolve) => {
      arrived = resolve;
    });
    const server = createServer((req, res) => {
      const q = new URL(req.url ?? "/", "http://localhost").searchParams;
      if (q.get("state") !== state) {
        res.writeHead(404).end(); // not the redirect (a favicon, a stray request)
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(DONE_PAGE);
      arrived(q);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const timer = setTimeout(() => arrived(new URLSearchParams()), 300_000);
    const onAbort = () => arrived(new URLSearchParams());
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const redirectUri = `http://localhost:${(server.address() as AddressInfo).port}`;
      const query = new URLSearchParams({
        client_id: this.clientId,
        response_type: "code",
        redirect_uri: redirectUri,
        scope: this.scope(true),
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
      await this.open(`${this.authority}/authorize?${query}`);
      const q = await redirect;
      if (signal?.aborted) throw signal.reason ?? new DOMException("aborted", "AbortError");
      if (!q.get("code")) await this.keep({ error_description: q.get("error_description") ?? "" });
      const result = await this.form(`${this.authority}/token`, {
        grant_type: "authorization_code",
        client_id: this.clientId,
        code: q.get("code") as string,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        scope: this.scope(),
      });
      const name = idClaims(result.id_token).preferred_username || "this account";
      await this.keep(result, name === "this account" ? "" : name);
      return name;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      server.close();
      server.closeAllConnections();
    }
  }

  async token(): Promise<string> {
    await this.load();
    const c = this.cache;
    if (c && c.expires_at - 60 > Date.now() / 1000) return c.access_token;
    if (!c?.refresh_token) await this.keep(null);
    const result = await this.form(`${this.authority}/token`, {
      grant_type: "refresh_token",
      client_id: this.clientId,
      refresh_token: (c as TokenCache).refresh_token,
      scope: this.scope(),
    });
    return (await this.keep(result)).access_token;
  }
}

/** The claims of an id token (not verified: it only names who signed in). */
function idClaims(idToken: unknown): Json {
  if (typeof idToken !== "string") return {};
  try {
    return JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf-8"));
  } catch {
    return {};
  }
}

type Row = Record<string, string | number | null>;

/**
 * `pending`: arrived and not yet summed up. A mail with no summary and not pending was only
 * looked up as the history of a conversation.
 */
class Store {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS mail (id TEXT PRIMARY KEY, thread TEXT NOT NULL," +
        " subject TEXT NOT NULL, sender TEXT NOT NULL, received TEXT NOT NULL," +
        " body TEXT NOT NULL, sent_to TEXT NOT NULL, seen TEXT NOT NULL," +
        " pending INTEGER NOT NULL," +
        " summary TEXT, needs_reply INTEGER NOT NULL DEFAULT 0, story TEXT NOT NULL DEFAULT '')",
    );
    this.db.exec("CREATE INDEX IF NOT EXISTS mail_thread ON mail(thread, received)");
    this.db.exec("CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT)");
  }

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  get(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM state WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row ? row.value : null;
  }

  set(key: string, value: string): void {
    this.tx(() => this.db.prepare("INSERT OR REPLACE INTO state VALUES (?, ?)").run(key, value));
  }

  clear(): void {
    this.tx(() => {
      this.db.exec("DELETE FROM mail");
      this.db.exec("DELETE FROM state");
    });
  }

  /** Drops the mails fetched before `before`. */
  forget(before: string): void {
    this.tx(() => this.db.prepare("DELETE FROM mail WHERE seen < ?").run(before));
  }

  drop(ids: Iterable<string>): void {
    this.tx(() => {
      const del = this.db.prepare("DELETE FROM mail WHERE id = ?");
      for (const i of ids) del.run(i);
    });
  }

  /** Keeps the mails it has not seen; returns those. */
  add(mails: Iterable<Mail>, seen: string, pending: boolean): Mail[] {
    const fresh: Mail[] = [];
    this.tx(() => {
      const sql =
        "INSERT OR IGNORE INTO mail" +
        " (id, thread, subject, sender, received, body, sent_to, seen, pending)" +
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)";
      const ins = this.db.prepare(sql);
      for (const m of mails) {
        const r = ins.run(
          m.id, m.thread, m.subject, m.sender, m.received, m.body, m.to, seen, pending ? 1 : 0,
        ); // biome-ignore format: one row of columns
        if (Number(r.changes)) fresh.push(m);
      }
    });
    return fresh;
  }

  done(id: string, summary: string, needsReply: boolean, story: string): void {
    this.tx(() =>
      this.db
        .prepare(
          "UPDATE mail SET pending = 0, summary = ?, needs_reply = ?, story = ? WHERE id = ?",
        )
        .run(summary, needsReply ? 1 : 0, story, id),
    );
  }

  rows(where: string, ...args: (string | number)[]): Row[] {
    // `n` (the rowid) is the number a human names a mail by.
    const sql = `SELECT rowid AS n, * FROM mail WHERE ${where} ORDER BY received, id`;
    return this.db.prepare(sql).all(...args) as Row[];
  }

  threads(): Set<string> {
    const rows = this.db.prepare("SELECT DISTINCT thread FROM mail").all() as { thread: string }[];
    return new Set(rows.map((r) => r.thread));
  }

  /** The mails of its conversation that came before it, oldest first. */
  earlier(row: Row): Row[] {
    return this.rows("thread = ? AND received < ?", row.thread as string, row.received as string);
  }
}

export interface Config {
  /** "graph" | "mock"; "" = not set up */
  source: string;
  client_id: string;
  tenant_id: string;
  /** the scheduled fetch */
  on: boolean;
  interval_s: number;
  /** local time; posted by the first fetch at or after it */
  digest_at: string;
  /** the mailbox owner's address: whether a mail is theirs to answer */
  owner: string;
  /** senders (text in "Name <address>") left out */
  skip: string[];
  /** a mail is forgotten this long after it was fetched */
  keep_days: number;
  /**
   * An MCP server the inbox's agent reads the mailbox through (Microsoft's Work IQ MCP):
   * {"type": "http", "url": ..., "headers": {...}}, or {"command": ..., "args": [...]} for one
   * started on this machine. {} = none: it reads what the fetch reads and stored.
   */
  mcp: Json;
  /**
   * A Slack incoming webhook the daily digest also goes to ("" = none). Mail summaries: a
   * channel only the owner reads.
   */
  slack: string;
}

function newConfig(init: Partial<Config> = {}): Config {
  return {
    source: "",
    client_id: "",
    tenant_id: "",
    on: true,
    interval_s: 300,
    digest_at: "09:00",
    owner: "",
    skip: [],
    keep_days: 30,
    mcp: {},
    slack: "",
    ...init,
  };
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
          needs_reply: { type: "boolean" },
          story: { type: "string" },
        },
        required: ["n", "summary", "needs_reply", "story"],
        additionalProperties: false,
      },
    },
  },
  required: ["mails"],
  additionalProperties: false,
};

/**
 * One Graph path read through an MCP server's `fetch` tool, as Microsoft's Work IQ MCP shapes
 * it: relative paths in `entityUrls`, `{"results": [{"data", "statusCode"}]}` out.
 * ponytail: a connection per call, and Work IQ MCP's tool only; keep the connection open when
 * calls come in rows, map the names when another server is used.
 */
async function _fetch(config: Json, pathOf: string, signal: AbortSignal): Promise<Json> {
  const transport =
    "command" in config
      ? new StdioClientTransport({
          command: config.command,
          args: [...(config.args ?? [])],
          env: config.env,
        })
      : new StreamableHTTPClientTransport(new URL(config.url), {
          requestInit: { headers: config.headers },
        });
  const client = new Client({ name: "luxebots-inbox", version: "1.0.0" });
  let result: Json;
  try {
    await client.connect(transport, { signal });
    result = (await client.callTool(
      { name: "fetch", arguments: { entityUrls: [pathOf] } },
      undefined,
      { signal },
    )) as Json;
  } finally {
    await client.close().catch(() => {});
  }
  let data: Json = result.structuredContent ?? {};
  if (!("results" in data)) {
    // a server that answers in text
    const text = (result.content as Json[]).find((c) => "text" in c);
    data = JSON.parse(text?.text);
  }
  const first = data.results[0];
  if (result.isError || (first.statusCode ?? 200) >= 400) {
    throw new InboxError(`the MCP server answered ${first.statusCode} for ${pathOf}`);
  }
  return first.data;
}

/** `GraphSource`'s `get`, answered by an MCP server in place of an HTTP call to Graph. */
function via(config: Json): (url: string) => Promise<Json> {
  return async (url) => {
    const stop = new AbortController();
    try {
      const rel = url.startsWith(GRAPH) ? url.slice(GRAPH.length) : url;
      return await timeout(_fetch(config, rel, stop.signal), WAIT * 1000);
    } catch (e) {
      stop.abort(); // closes the connection and the server process it started
      throw e;
    }
  };
}

const ymd = (d: Date): string => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const hm = (d: Date): string => `${p2(d.getHours())}:${p2(d.getMinutes())}`;

/** Python's `casefold` as far as mail senders need it. */
const fold = (s: string): string => s.toLowerCase();

export class Inbox {
  config: Config;
  private readonly root: string;
  private readonly brain: Brain;
  private readonly notify: (text: string) => void;
  private readonly fixed: MailSource | null;
  private readonly now: () => Date;
  private readonly post: (url: string, text: string) => Promise<void>;
  private readonly store: Store;
  private readonly file: string;
  private readonly busy = new Lock(); // the scheduled fetch and /inbox never overlap
  private failed = ""; // the last scheduled failure, said once
  private mcpFailed = ""; // the last reason the MCP server did not answer, said once
  private next = 0; // `performance.now() / 1000` of the next scheduled round

  /**
   * `notify(text)` posts to the inbox chat; `source` overrides the configured one (tests);
   * `now` is local time; `post` sends to Slack (tests replace it).
   */
  constructor(
    root: string,
    brain: Brain,
    notify: (text: string) => void,
    source: MailSource | null = null,
    now: () => Date = () => new Date(),
    post: (url: string, text: string) => Promise<void> = slack.post,
  ) {
    mkdirSync(root, { recursive: true });
    this.root = root;
    this.brain = brain;
    this.notify = notify;
    this.fixed = source;
    this.now = now;
    this.post = post;
    this.store = new Store(path.join(root, "inbox.db"));
    this.file = path.join(root, "inbox.json");
    const saved = existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf-8")) : {};
    this.config = newConfig(saved);
  }

  private save(): void {
    writeFileSync(this.file, JSON.stringify(this.config, null, 1), "utf-8");
  }

  /** What the settings sheet shows: no Slack webhook URL, no MCP URL or headers. */
  status(): {
    source: "graph" | "mock" | "";
    owner: string;
    on: boolean;
    digest_at: string;
    interval_s: number;
    keep_days: number;
    skip: string[];
    slack: boolean;
    cost_usd: number;
  } {
    const c = this.config;
    return {
      source: c.source as "graph" | "mock" | "",
      owner: c.owner,
      on: c.on,
      digest_at: c.digest_at,
      interval_s: c.interval_s,
      keep_days: c.keep_days,
      skip: [...c.skip],
      slack: Boolean(c.slack),
      cost_usd: Number(this.store.get("cost_usd") || 0),
    };
  }

  private auth(): GraphAuth {
    const c = this.config;
    return new GraphAuth(path.join(this.root, "inbox.token"), c.client_id, c.tenant_id);
  }

  private source(): MailSource {
    if (this.fixed) return this.fixed;
    if (this.config.source === "mock") return new MockSource(path.join(this.root, "inbox-mock"));
    if (this.config.source === "graph") {
      const auth = this.auth();
      return new GraphSource(() => auth.token());
    }
    throw new InboxError(`no mailbox yet. ${USAGE}`);
  }

  /**
   * One fetch: ask the source what changed, keep and sum up what is new, look up the earlier
   * mails of a conversation seen for the first time, and post a note. Returns how many mails
   * were new. A failed summary leaves them pending for the next fetch.
   */
  async sync(): Promise<number> {
    return this.busy.run(async () => {
      const source = this.source();
      this.store.forget(utc(new Date(this.now().getTime() - this.config.keep_days * DAY_MS)));
      const [mails, cursor] = await source.changes(this.store.get("cursor"));
      const known = this.store.threads();
      const seen = utc(this.now());
      const fresh = this.store.add(
        mails.filter((m) => this.wanted(m)),
        seen,
        true,
      );
      this.store.set("cursor", cursor);
      const first = new Map<string, string>(); // a conversation new to us -> when its first new mail arrived
      const byNewest = [...fresh].sort((a, b) =>
        a.received < b.received ? 1 : a.received > b.received ? -1 : 0,
      );
      for (const m of byNewest) if (!known.has(m.thread)) first.set(m.thread, m.received);
      for (const [thread, at] of [...first].slice(0, THREADS)) {
        // Only what came before: a later mail must still arrive as new.
        const history = await source.thread(thread);
        const before = history.filter((h) => h.received < at && this.wanted(h));
        this.store.add(before, seen, false);
      }
      const pending = this.store.rows("pending = 1");
      for (let i = 0; i < pending.length; i += CHUNK) await this.sumUp(pending.slice(i, i + CHUNK));
      if (pending.length > 0) {
        const ids = pending.map((r) => r.id as string);
        const marks = ids.map(() => "?").join(",");
        this.notify(this.list("inbox, new", `id IN (${marks})`, ids));
      }
      return pending.length;
    });
  }

  /** Not from a sender on the skip list. */
  private wanted(m: Mail): boolean {
    const who = fold(m.sender);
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
        system_prompt: `${loadPersona(path.join(PERSONAS, persona))}\n\n${COMMON}`,
        instruction: `Mailbox owner: ${this.config.owner || "unknown"}\n\n${mails}`,
        cwd: this.root,
        model: ALIASES.haiku as string,
        effort: "low",
        output_schema: schema,
        max_turns: 2,
        max_budget_usd: 0.2,
        claude_code: false,
      }),
    );
    if (result.is_error) throw new InboxError(result.error || result.text);
    const spent = Number(this.store.get("cost_usd") || 0) + result.cost_usd;
    this.store.set("cost_usd", spent.toFixed(4));
    return result;
  }

  /** A mail as the model reads it, with the mails before it in its conversation. */
  private quote(n: number, r: Row): string {
    let out =
      `<mail n="${n}">\nFrom: ${r.sender}\nRecipients: ${r.sent_to}\n` +
      `Received: ${r.received}\nSubject: ${r.subject}\n\n` +
      `${(r.body as string).slice(0, BODY)}\n</mail>`;
    const earlier = this.store.earlier(r).slice(-EARLIER);
    if (earlier.length > 0) {
      const lines = earlier.map(
        (e) => `- ${e.received} ${e.sender}: ${e.summary || (e.body as string).slice(0, 300)}`,
      );
      out += `\n\n<earlier of="${n}">\n${lines.join("\n")}\n</earlier>`;
    }
    return out;
  }

  private async sumUp(rows: Row[]): Promise<void> {
    const mails = rows.map((r, i) => this.quote(i + 1, r)).join("\n\n");
    const result = await this.ask("inbox", mails, SCHEMA);
    const list = (result.structured as Json | null)?.mails ?? [];
    const got = new Map<number, Json>((list as Json[]).map((x) => [x.n, x]));
    rows.forEach((r, i) => {
      // a mail the model skipped is not asked again
      const x = got.get(i + 1) ?? {};
      this.store.done(
        r.id as string,
        x.summary || "(no summary)",
        Boolean(x.needs_reply),
        x.story ?? "",
      );
    });
  }

  /**
   * `head`, then the summed-up mails matching `where`: one entry per conversation (its latest
   * mail), the ones that need a reply first, each with the mails before it. `waiting`: only the
   * conversations whose latest mail needs a reply.
   */
  private list(head: string, where: string, args: (string | number)[], waiting = false): string {
    const rows = this.store.rows(`summary IS NOT NULL AND (${where})`, ...args);
    const latest = new Map<string, Row>();
    for (const r of rows) latest.set(r.thread as string, r);
    let ordered = [...latest.values()].sort((a, b) =>
      (a.received as string) < (b.received as string)
        ? 1
        : (a.received as string) > (b.received as string)
          ? -1
          : 0,
    );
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
      const who = (r.sender as string).split(" <")[0];
      out.push(`• #${r.n} · ${flag}${who} · ${r.subject} · ${local(r.received as string)}`);
      out.push(`  ${r.summary}`);
      const earlier = this.store.earlier(r);
      if (earlier.length > 0) {
        const since = local(earlier[0]?.received as string);
        out.push(`  ↳ ${earlier.length} earlier in this conversation, since ${since}:`);
        out.push(`    ${r.story}`);
        for (const e of earlier.slice(-3)) {
          let said = (e.summary || e.subject) as string;
          said = said.length <= 140 ? said : `${said.slice(0, 139)}…`;
          const by = (e.sender as string).split(" <")[0];
          out.push(`    - ${local(e.received as string)} ${by}: ${said}`);
        }
      }
    }
    if (ordered.length > LINES) out.push(`… and ${ordered.length - LINES} more conversations`);
    return out.join("\n");
  }

  /** What came in since the last daily digest. */
  digest(): string {
    const since = this.store.get("digest_since") || "";
    return this.list(`inbox since ${since ? local(since) : "the start"}`, "seen > ?", [since]);
  }

  /**
   * One round of the schedule: fetch; then, once a day at the first round at or after
   * `digest_at` (so a late start still gets it), post the digest: the day's meetings and the
   * mail since the digest before.
   */
  async tick(): Promise<void> {
    const fresh = await this.sync();
    const now = this.now();
    const today = ymd(now);
    if (hm(now) >= this.config.digest_at && this.store.get("digest_day") !== today) {
      const since = this.store.get("digest_since") || "";
      const parts = [await this.agenda(now)];
      // The mail too, unless the note this very fetch posted already says all of it.
      if (this.store.rows("summary IS NOT NULL AND seen > ?", since).length > fresh) {
        parts.push(this.digest());
      }
      this.store.set("digest_day", today); // first: a failed post never brings a twin
      this.store.set("digest_since", utc(now));
      const text = parts.filter((p) => p).join("\n");
      if (text) {
        this.notify(`daily digest · ${text}`);
        await this.slackNote(`daily digest · ${text}`);
      }
    }
  }

  /** The digest in Slack too, when inbox.json names a webhook. A failure is a note. */
  private async slackNote(text: string): Promise<void> {
    if (this.config.slack) {
      try {
        await this.post(this.config.slack, text);
      } catch (e) {
        if (!(isOSError(e) || e instanceof ValueError)) throw e;
        this.notify(`inbox: the digest did not reach Slack: ${(e as Error).message}`);
      }
    }
  }

  /**
   * Today's meetings, as the digest lists them; '' on a day without any. `server`: read
   * through the MCP server when there is one (the inbox's agent asks).
   */
  private async agenda(now: Date, server = false): Promise<string> {
    const day = new Date(now);
    day.setHours(0, 0, 0, 0);
    const end = new Date(day);
    end.setDate(end.getDate() + 1);
    let meetings = server ? await this.server((s) => s.events(day, end)) : null;
    try {
      if (meetings === null) meetings = await this.source().events(day, end);
    } catch (e) {
      // the mail still gets its digest
      if (!(e instanceof InboxError)) throw e;
      return `today's calendar: not available (${e.message})`;
    }
    if (meetings.length === 0) return "";
    const out = [`today's calendar: ${meetings.length} meeting${meetings.length === 1 ? "" : "s"}`];
    for (const m of meetings) {
      const when = m.all_day ? "all day" : `${local(m.start).slice(-5)}-${local(m.end).slice(-5)}`;
      out.push(`• ${when} · ${m.subject}${m.where ? ` · ${m.where}` : ""}`);
    }
    return out.join("\n");
  }

  private mail(n: string): Row {
    const rows = /^[0-9]+$/.test(n) ? this.store.rows("rowid = ?", n) : [];
    if (rows.length === 0)
      throw new InboxError(`no mail #${n}: the numbers are in the /inbox list`);
    return rows[0] as Row;
  }

  /**
   * The tools of the inbox's agent, the same three whatever is behind them: `inbox_list` (what
   * the human was shown, by number, from what the fetch stored), `inbox_read` and
   * `inbox_calendar` (the mailbox itself: through the MCP server of inbox.json when it
   * answers, else through what the fetch reads and stored).
   */
  desk(): Fn[] {
    const listed = async (args: Json): Promise<string> => {
      let failed = "";
      try {
        await this.sync();
      } catch (e) {
        // what is already here still answers
        failed = `(could not fetch new mail: ${(e as Error).message})\n`;
      }
      const days = args.days || 0;
      let head: string;
      let where: string;
      let since: string;
      if (Number.isInteger(days) && days > 0) {
        head = `inbox, last ${days} day${days === 1 ? "" : "s"}`;
        where = "received > ?";
        since = utc(new Date(this.now().getTime() - days * DAY_MS));
      } else {
        since = this.store.get("digest_since") || "";
        head = `inbox since ${since ? local(since) : "the start"}`;
        where = "seen > ?";
      }
      const listing = this.list(head, where, [since], Boolean(args.needs_reply));
      return failed + fenced("mail list, data from outside the team", listing);
    };

    const read = async (args: Json): Promise<string> => {
      let r: Row;
      try {
        const n = args.n === undefined ? "" : args.n === null ? "None" : String(args.n);
        r = this.mail(n);
      } catch (e) {
        if (e instanceof InboxError) return `error: ${e.message}`;
        throw e;
      }
      const shown: Row = { ...r };
      const now = await this.server((s) => s.mail(r.id as string)); // as the mailbox has it
      if (now) {
        Object.assign(shown, { sender: now.sender, sent_to: now.to, subject: now.subject });
        shown.body = now.body;
      }
      return fenced("mail, data from outside the team", this.quote(r.n as number, shown));
    };

    const calendar = async (_: Json): Promise<string> => {
      const agenda = (await this.agenda(this.now(), true)) || "today's calendar: no meetings";
      return fenced("calendar, data from outside the team", agenda);
    };

    const number = { type: "integer", description: "the #n of the mail in inbox_list" };
    return [
      newFunction({
        name: "inbox_list",
        description:
          "Fetch new mail, then list the mail the human was shown: one entry per" +
          " conversation with its number (#n), sender, subject, a summary and whether" +
          " it needs a reply. Without `days`: what came in since the last daily digest.",
        schema: {
          type: "object",
          properties: {
            days: { type: "integer", description: "mail of the last N days" },
            needs_reply: {
              type: "boolean",
              description: "only the conversations waiting for a reply",
            },
          },
          additionalProperties: false,
        },
        handler: listed,
      }),
      newFunction({
        name: "inbox_read",
        description:
          "The whole mail #n: sender, recipients, body, and the mails before it in its conversation.",
        schema: { type: "object", properties: { n: number }, required: ["n"] },
        handler: read,
        read_only: true,
      }),
      newFunction({
        name: "inbox_calendar",
        description: "The owner's meetings today.",
        schema: { type: "object", properties: {} },
        handler: calendar,
        read_only: true,
      }),
    ];
  }

  /** The system prompt of the inbox's agent. */
  persona(): string {
    const owner = this.config.owner || "unknown";
    return `${loadPersona(path.join(PERSONAS, "inbox-desk"))}\n\nMailbox owner: ${owner}`;
  }

  /**
   * `read` on the mailbox through the MCP server of inbox.json. null without one, or when it
   * does not answer: said once, and the caller reads what the fetch has.
   */
  private async server<T>(read: (s: GraphSource) => Promise<T>): Promise<T | null> {
    if (Object.keys(this.config.mcp).length === 0) return null;
    let got: T;
    try {
      got = await read(new GraphSource(async () => "", via(this.config.mcp)));
    } catch (err) {
      // whatever went wrong, the answer is our own source
      let e = err;
      while (e instanceof AggregateError && e.errors.length > 0) e = e.errors[0]; // what a group wraps
      const name = e instanceof Error ? e.name : typeof e;
      const why = `${name}: ${e instanceof Error ? e.message : String(e)}`.replace(/[: ]+$/, "");
      if (why !== this.mcpFailed) {
        this.mcpFailed = why;
        this.notify(`inbox: the MCP server did not answer (${why}); reading without it`);
      }
      return null;
    }
    this.mcpFailed = "";
    return got;
  }

  /**
   * Called by the server's clock every few seconds: one round of the schedule once
   * `interval_s` has passed since the last. A failure is said once, not every round.
   */
  async round(): Promise<void> {
    const t = performance.now() / 1000;
    if (!(this.config.on && this.config.source) || t < this.next) return;
    this.next = t + this.config.interval_s;
    try {
      await this.tick();
      this.failed = "";
    } catch (e) {
      // the schedule outlives one bad round
      const why = e instanceof Error ? e.message : String(e);
      if (why !== this.failed) {
        this.failed = why;
        this.notify(`inbox: could not fetch: ${why}`);
      }
    }
  }

  /** Another mailbox: what the old one left (mails, cursor) must not mix with it. */
  private use(source: string, clientId = "", tenantId = "", who = ""): void {
    const c = this.config;
    c.source = source;
    c.client_id = clientId;
    c.tenant_id = tenantId;
    c.owner = who;
    this.save();
    this.store.clear();
  }

  /** `/inbox <arg>` -> the reply for the chat it was typed in. */
  async command(arg: string): Promise<string> {
    const parts = arg.split(/\s+/).filter(Boolean);
    const [head, ...rest] = parts;
    if (parts.length === 0) {
      await this.sync();
      const spent = Number(this.store.get("cost_usd") || 0);
      return `${this.digest()}\n(model cost of the inbox so far: $${pyRound(spent, 3).toFixed(3)})`;
    }
    if (head === "mock" && parts.length === 1) {
      this.use("mock", "", "", MOCK_OWNER);
      const mock = new MockSource(path.join(this.root, "inbox-mock"));
      mock.seed(this.now());
      return (
        `inbox: using the mock mailbox ${mock.folder} (a JSON file there is a` +
        " mail; add one to see it arrive). Fetch now in Settings › Connections (or /inbox from VS Code)."
      );
    }
    if (head === "setup" && parts.length === 3) {
      this.use("graph", rest[0], rest[1]);
      return "inbox: Microsoft app saved. Now /inbox login (opens your browser).";
    }
    if (head === "login" && parts.length === 1 && this.config.source === "graph") {
      this.config.owner = await this.auth().login();
      this.save();
      return `inbox: signed in to Microsoft as ${this.config.owner}. Fetch now in Settings › Connections (or /inbox from VS Code).`;
    }
    if ((head === "on" || head === "off") && parts.length === 1) {
      this.config.on = head === "on";
      this.save();
      return `inbox: scheduled fetch ${head}`;
    }
    if (head === "skip" && parts.length === 1) {
      return `inbox: skipping senders containing: ${this.config.skip.join(", ") || "-"}`;
    }
    if (head === "skip") {
      const text = fold(rest.join(" "));
      this.config.skip = [...new Set([...this.config.skip, text])].sort();
      this.save();
      const gone = this.store
        .rows("1")
        .filter((r) => fold(r.sender as string).includes(text))
        .map((r) => r.id as string);
      this.store.drop(gone);
      return `inbox: skipping senders containing '${text}'; ${gone.length} mail forgotten`;
    }
    if (head === "unskip") {
      this.config.skip = this.config.skip.filter((s) => s !== fold(rest.join(" ")));
      this.save();
      return `inbox: skipping senders containing: ${this.config.skip.join(", ") || "-"}`;
    }
    if (
      head === "keep" &&
      parts.length === 2 &&
      /^[0-9]+$/.test(rest[0] as string) &&
      Number(rest[0]) > 0
    ) {
      this.config.keep_days = Number(rest[0]);
      this.save();
      return `inbox: a mail is forgotten ${rest[0]} days after it was fetched`;
    }
    if (head === "slack" && parts.length === 1) {
      const where = this.config.slack ? "a Slack channel too" : "the Inbox chat only";
      return `inbox: the daily digest (${this.config.digest_at}) goes to ${where}`;
    }
    if (head === "slack" && parts.length === 2 && rest[0] === "off") {
      this.config.slack = "";
      this.save();
      return "inbox: the daily digest goes to the Inbox chat only";
    }
    if (head === "slack" && parts.length === 2) {
      const url = rest[0] as string;
      const hello = `luxebots: the inbox's daily digest (${this.config.digest_at}) comes here.`;
      await this.post(slack.check(url), hello);
      this.config.slack = url;
      this.save();
      return (
        `inbox: the daily digest (${this.config.digest_at}) also goes to that Slack` +
        " channel; a test message is there now"
      );
    }
    return USAGE;
  }
}
