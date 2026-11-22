/**
 * Where the inbox's mail comes from: a `MailSource` is a mailbox read-only (`changes`, `thread`,
 * `events`). `GraphSource` is Outlook through Microsoft Graph (sign-in and the GET are
 * `graph.ts`; the shapes of Graph's mail and calendar entries are read here), `MockSource` a
 * folder of JSON files standing in for a mailbox, and `via` answers a `GraphSource`'s GETs
 * through an MCP server. Nothing here knows the `Inbox`; the inbox builds on this module.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { timeout } from "./aio.ts";
import { comparePaths, type Json, KeyError } from "./compat.ts";
import { GRAPH, type GraphPage, graphGet } from "./graph.ts";

const FIRST_DAYS = 3; // how far back the first fetch of a real mailbox goes
const WAIT = 20; // seconds an MCP server has for one answer
export const DAY_MS = 86_400_000;
export const MOCK_OWNER = "you@hrst.example"; // whose mailbox the mock one plays

interface GraphAddress {
  emailAddress?: { name?: string; address?: string };
}

/** The fields of a mail that the inbox selects. */
interface GraphMessage {
  id: string;
  conversationId?: string;
  subject?: string;
  from?: GraphAddress;
  toRecipients?: GraphAddress[];
  ccRecipients?: GraphAddress[];
  receivedDateTime: string;
  body?: { content?: string };
  "@removed"?: unknown;
}

/** The fields of a calendar entry that the inbox selects. */
interface GraphEvent {
  subject?: string;
  start: { dateTime: string };
  end: { dateTime: string };
  location?: { displayName?: string };
  isAllDay?: boolean;
  isCancelled?: boolean;
}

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

/** One file of the mock mailbox, as read. */
interface MockMail {
  thread: string;
  subject: string;
  sender: string;
  received: string;
  body: string;
  to?: string;
}

/** One entry of the mock calendar: times of day, as read. */
interface MockMeeting {
  start: string;
  end: string;
  subject: string;
  where?: string;
}

export function utc(at: Date): string {
  return `${at.toISOString().slice(0, 19)}Z`;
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
      const m: MockMail = JSON.parse(readFileSync(path.join(this.folder, n), "utf-8"));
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
    const day: MockMeeting[] = existsSync(file) ? JSON.parse(readFileSync(file, "utf-8")) : [];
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

const FIELDS =
  "$select=subject,from,toRecipients,ccRecipients,receivedDateTime,conversationId,body";

/**
 * The owner's Outlook mailbox through Microsoft Graph, read with the delegated `Mail.Read`
 * permission. `changes` is Graph's delta query on the Inbox: the cursor is the delta link of
 * the last round, so a round with nothing new costs one small request. `events` needs
 * `Calendars.Read` as well.
 */
export class GraphSource extends MailSource {
  private readonly getJson: (url: string) => Promise<Json>;
  private readonly now: () => Date;

  /** `get(url) -> JSON` replaces the HTTP call (tests). */
  constructor(
    token: () => Promise<string>,
    get?: (url: string) => Promise<Json>,
    now: () => Date = () => new Date(),
  ) {
    super();
    this.getJson = get ?? (async (url) => graphGet(url, await token()));
    this.now = now;
  }

  /** The one place an answer of Graph is taken for the shape that was asked for. */
  private async read<T>(url: string): Promise<T> {
    return (await this.getJson(url)) as T;
  }

  async changes(cursor: string | null): Promise<[Mail[], string]> {
    const since = utc(new Date(this.now().getTime() - FIRST_DAYS * DAY_MS));
    const first = `${GRAPH}/me/mailFolders/inbox/messages/delta?${FIELDS}`;
    let url = cursor || `${first}&$filter=receivedDateTime+ge+${since}`;
    const mails: Mail[] = [];
    while (true) {
      const page = await this.read<GraphPage<GraphMessage>>(url);
      for (const m of page.value ?? []) if (!("@removed" in m)) mails.push(toMail(m));
      const link = page["@odata.deltaLink"];
      if (link) return [mails, link];
      const next = page["@odata.nextLink"];
      if (next === undefined) throw new KeyError("'@odata.nextLink'");
      url = next;
    }
  }

  async thread(thread: string): Promise<Mail[]> {
    const which = quote(`conversationId eq '${thread}'`);
    const page = await this.read<GraphPage<GraphMessage>>(
      `${GRAPH}/me/messages?$filter=${which}&${FIELDS}&$top=25`,
    );
    return (page.value ?? []).map((m) => toMail(m));
  }

  /** One mail by the id the mailbox knows it by. */
  async mail(id: string): Promise<Mail> {
    return toMail(await this.read<GraphMessage>(`${GRAPH}/me/messages/${quote(id, "")}?${FIELDS}`));
  }

  override async events(start: Date, end: Date): Promise<Meeting[]> {
    // ponytail: the first 50 of the span, no paging; follow @odata.nextLink if a day has more.
    const span = `startDateTime=${quotePlus(utc(start))}&endDateTime=${quotePlus(utc(end))}`;
    const fields =
      "$select=subject,start,end,location,isAllDay,isCancelled&$orderby=start/dateTime";
    const page = await this.read<GraphPage<GraphEvent>>(
      `${GRAPH}/me/calendarView?${span}&${fields}&$top=50`,
    );
    return (page.value ?? [])
      .filter((e) => !e.isCancelled)
      .map((e) => ({
        start: `${e.start.dateTime.slice(0, 19)}Z`, // Graph answers in UTC unless asked otherwise
        end: `${e.end.dateTime.slice(0, 19)}Z`,
        subject: e.subject || "(no subject)",
        where: e.location?.displayName ?? "",
        all_day: Boolean(e.isAllDay),
      }));
  }
}

function toMail(m: GraphMessage): Mail {
  const who = m.from?.emailAddress ?? {};
  const sender = `${who.name ?? ""} <${who.address ?? ""}>`.trim();
  const to = (
    [
      ["to", m.toRecipients],
      ["cc", m.ccRecipients],
    ] as const
  )
    .filter(([, list]) => list && list.length > 0)
    .map(
      ([kind, list]) =>
        `${kind}: ${(list ?? []).map((r) => r.emailAddress?.address ?? "").join(", ")}`,
    )
    .join("; ");
  return {
    id: m.id,
    thread: m.conversationId ?? m.id,
    subject: m.subject || "(no subject)",
    sender,
    received: m.receivedDateTime,
    body: m.body?.content ?? "",
    to,
  };
}

/**
 * An MCP server the inbox's agent reads the mailbox through: `type`, `url` and `headers` for
 * one over HTTP, `command`, `args` and `env` for one started on this machine.
 */
export interface McpServer {
  type?: string;
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
}

/** What an MCP server's `fetch` tool answers, as far as it is read. */
interface McpAnswer {
  structuredContent?: McpResults;
  content?: { text?: string }[];
  isError?: boolean;
}

interface McpResults {
  results?: { data: Json; statusCode?: number }[];
}

/**
 * One Graph path read through an MCP server's `fetch` tool, as Microsoft's Work IQ MCP shapes
 * it: relative paths in `entityUrls`, `{"results": [{"data", "statusCode"}]}` out.
 * ponytail: a connection per call, and Work IQ MCP's tool only; keep the connection open when
 * calls come in rows, map the names when another server is used.
 */
async function _fetch(config: McpServer, pathOf: string, signal: AbortSignal): Promise<Json> {
  const transport =
    config.command !== undefined
      ? new StdioClientTransport({
          command: config.command,
          args: [...(config.args ?? [])],
          env: config.env,
        })
      : new StreamableHTTPClientTransport(new URL(config.url as string), {
          requestInit: { headers: config.headers },
        });
  const client = new Client({ name: "luxebots-inbox", version: "1.0.0" });
  let result: McpAnswer;
  try {
    await client.connect(transport, { signal });
    result = (await client.callTool(
      { name: "fetch", arguments: { entityUrls: [pathOf] } },
      undefined,
      { signal },
    )) as McpAnswer;
  } finally {
    await client.close().catch(() => {});
  }
  let data: McpResults = result.structuredContent ?? {};
  if (!("results" in data)) {
    // a server that answers in text
    const text = result.content?.find((c) => "text" in c);
    data = JSON.parse(text?.text as string);
  }
  const first = data.results?.[0];
  if (!first) throw new InboxError(`the MCP server answered without a result for ${pathOf}`);
  if (result.isError || (first.statusCode ?? 200) >= 400) {
    throw new InboxError(`the MCP server answered ${first.statusCode} for ${pathOf}`);
  }
  return first.data;
}

/** `GraphSource`'s `get`, answered by an MCP server in place of an HTTP call to Graph. */
export function via(config: McpServer): (url: string) => Promise<Json> {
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
