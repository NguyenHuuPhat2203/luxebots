import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { cleartextRefusal } from "../core/mcp.ts";
import { Slots, withTimeout } from "../std/aio.ts";
import { comparePaths } from "../std/text.ts";
import type { Json } from "../std/values.ts";
import { isRecord } from "../std/values.ts";
import { CALENDAR_API, GMAIL_API, GoogleError } from "./google.ts";
import { GRAPH_API, type GraphPage } from "./microsoft_graph.ts";
import { addresses, bytesText, decodeWords, htmlText } from "./mime.ts";

const FIRST_FETCH_DAYS: number = 3;
const MCP_ANSWER_TIMEOUT_MS: number = 20_000;
const CALENDAR_PAGE_LIMIT: number = 50;
const THREAD_PAGE_LIMIT: number = 25;
const GMAIL_PAGE_LIMIT: number = 100;
const GMAIL_PARALLEL_READS: number = 4;
const MS_PER_HOUR: number = 3_600_000;
const MS_PER_SECOND: number = 1000;
export const DAY_MS: number = 86_400_000;
export const MOCK_OWNER: string = "you@hrst.example";

interface GraphAddress {
  emailAddress?: { name?: string; address?: string };
}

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

interface GraphEvent {
  subject?: string;
  start: { dateTime: string };
  end: { dateTime: string };
  location?: { displayName?: string };
  isAllDay?: boolean;
  isCancelled?: boolean;
}

export class InboxError extends Error {
  override name: string = "InboxError";
}

export interface Mail {
  readonly id: string;
  readonly thread: string;
  readonly subject: string;
  readonly sender: string;
  readonly received: string;
  readonly body: string;
  readonly recipients: string;
}

export interface Meeting {
  readonly start: string;
  readonly end: string;
  readonly subject: string;
  readonly where: string;
  readonly allDay: boolean;
}

export function utcIso(moment: Date): string {
  return `${moment.toISOString().slice(0, 19)}Z`;
}

function encodeComponent(text: string): string {
  return encodeURIComponent(text).replace(
    /[!'()*]/g,
    (character: string): string => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodePath(text: string): string {
  return encodeComponent(text).replaceAll("%2F", "/");
}

const quotePlus = (text: string): string => encodeComponent(text).replaceAll("%20", "+");

export interface MailChanges {
  readonly mails: Mail[];
  readonly cursor: string;
}

export abstract class MailSource {
  abstract changes(cursor: string | null): Promise<MailChanges>;

  abstract thread(thread: string): Promise<Mail[]>;

  async events(_start: Date, _end: Date): Promise<Meeting[]> {
    return [];
  }
}

function recordIn(file: string): Record<string, unknown> {
  const value: unknown = JSON.parse(readFileSync(file, "utf-8"));
  if (!isRecord(value)) throw new InboxError(`${file}: not a JSON object`);
  return value;
}

function textField(record: Record<string, unknown>, key: string): string {
  return String(record[key] ?? "");
}

interface SampleMail {
  readonly thread: string;
  readonly subject: string;
  readonly sender: string;
  readonly recipients: string;
  readonly hoursAgo: number;
  readonly body: string;
}

const QUOTE_SUBJECT: string = "Báo giá 3 máy chủ Dell R760 cho HRST";

const SAMPLE_MAILS: readonly SampleMail[] = [
  {
    thread: "quote",
    subject: QUOTE_SUBJECT,
    sender: "Lê Minh (Sao Việt) <minh@saoviet.example>",
    recipients: `to: ${MOCK_OWNER}`,
    hoursAgo: 72,
    body:
      "Chào anh,\n\nEm gửi báo giá 3 máy chủ Dell R760 theo cấu hình anh yêu cầu:" +
      " 285.000.000đ một máy, chưa gồm VAT, giao hàng trong 3 tuần kể từ ngày đặt." +
      " Báo giá có hiệu lực 14 ngày.\n\nAnh có cần thêm gói bảo hành 5 năm không ạ?",
  },
  {
    thread: "quote",
    subject: `RE: ${QUOTE_SUBJECT}`,
    sender: "Phạm Thu Hà <ha.pham@hrst.example>",
    recipients: `to: minh@saoviet.example; cc: ${MOCK_OWNER}`,
    hoursAgo: 48,
    body:
      "Chào anh Minh,\n\nBên em cần giao trong 2 tuần vì kịp đợt triển khai. Anh xem" +
      " giảm được 5% cho đơn 3 máy không? Bảo hành 5 năm thì bên em chưa cần.\n\n" +
      "Em cc anh trưởng nhóm để nắm thông tin.",
  },
  {
    thread: "tet",
    subject: "Thông báo lịch nghỉ Tết Dương lịch",
    sender: "Phòng Nhân sự <hr@hrst.example>",
    recipients: "to: all@hrst.example",
    hoursAgo: 26,
    body:
      "Toàn thể nhân viên nghỉ Tết Dương lịch 01 ngày theo quy định. Các nhóm có lịch" +
      " trực gửi danh sách trực về phòng Nhân sự trước thứ Sáu tuần này.",
  },
  {
    thread: "pdf",
    subject: "Lỗi xuất báo cáo PDF trên bản 2.4.1",
    sender: "Trần Quốc Bảo <bao.tran@khachhang.example>",
    recipients: `to: ${MOCK_OWNER}`,
    hoursAgo: 5,
    body:
      "Chào anh,\n\nTừ khi lên bản 2.4.1, nút Xuất PDF ở màn Báo cáo tháng trả về file" +
      " trắng với báo cáo trên 50 trang. Bản 2.4.0 không bị. Bên tôi cần gửi báo cáo" +
      " cho ban giám đốc vào thứ Hai. Khi nào bên anh có bản sửa?",
  },
];

interface MockMeeting {
  readonly start: string;
  readonly end: string;
  readonly subject: string;
  readonly where?: string;
}

const SAMPLE_MEETINGS: readonly MockMeeting[] = [
  { start: "09:30", end: "10:00", subject: "Họp đầu ngày của nhóm", where: "Teams" },
  { start: "14:00", end: "15:00", subject: "Gọi khách hàng về lỗi xuất PDF", where: "Phòng họp 2" },
];

function mockMeetingsIn(file: string): MockMeeting[] {
  if (!existsSync(file)) return [];
  const entries: unknown = JSON.parse(readFileSync(file, "utf-8"));
  if (!Array.isArray(entries)) throw new InboxError(`${file}: not a JSON list`);
  return entries.filter(isRecord).map((entry) => ({
    start: textField(entry, "start"),
    end: textField(entry, "end"),
    subject: textField(entry, "subject"),
    where: textField(entry, "where"),
  }));
}

export class MockSource extends MailSource {
  readonly folder: string;

  constructor(folder: string) {
    super();
    this.folder = folder;
  }

  private files(): string[] {
    if (!existsSync(this.folder)) return [];
    return readdirSync(this.folder)
      .filter((name) => name.endsWith(".json"))
      .sort(comparePaths);
  }

  async changes(_cursor: string | null): Promise<MailChanges> {
    const mails: Mail[] = this.files().map((name) => {
      const record: Record<string, unknown> = recordIn(path.join(this.folder, name));
      return {
        id: name.slice(0, -".json".length),
        thread: textField(record, "thread"),
        subject: textField(record, "subject"),
        sender: textField(record, "sender"),
        received: textField(record, "received"),
        body: textField(record, "body"),
        recipients: textField(record, "to"),
      };
    });
    return { mails, cursor: "" };
  }

  async thread(_thread: string): Promise<Mail[]> {
    return [];
  }

  async events(start: Date, _end: Date): Promise<Meeting[]> {
    const momentAt = (timeOfDay: string): string => {
      const moment: Date = new Date(start);
      moment.setHours(Number(timeOfDay.slice(0, 2)), Number(timeOfDay.slice(3)));
      return utcIso(moment);
    };
    return mockMeetingsIn(path.join(this.folder, "calendar", "day.json")).map((entry) => ({
      start: momentAt(entry.start),
      end: momentAt(entry.end),
      subject: entry.subject,
      where: entry.where ?? "",
      allDay: false,
    }));
  }

  seed(now: Date): void {
    mkdirSync(path.join(this.folder, "calendar"), { recursive: true });
    if (this.files().length > 0) return;
    writeFileSync(
      path.join(this.folder, "calendar", "day.json"),
      JSON.stringify(SAMPLE_MEETINGS, null, 1),
      "utf-8",
    );
    SAMPLE_MAILS.forEach(({ thread, subject, sender, recipients, hoursAgo, body }, index) => {
      const received: string = utcIso(new Date(now.getTime() - hoursAgo * MS_PER_HOUR));
      writeFileSync(
        path.join(this.folder, `${String(index + 1).padStart(3, "0")}.json`),
        JSON.stringify({ thread, subject, sender, to: recipients, received, body }, null, 1),
        "utf-8",
      );
    });
  }
}

export abstract class ApiMailSource extends MailSource {
  private readonly getJson: (url: string) => Promise<Json>;
  protected readonly now: () => Date;

  constructor(getJson: (url: string) => Promise<Json>, now: () => Date = (): Date => new Date()) {
    super();
    this.getJson = getJson;
    this.now = now;
  }

  protected async answerOf<T>(url: string): Promise<T> {
    return (await this.getJson(url)) as T;
  }

  protected firstFetchStart(): Date {
    return new Date(this.now().getTime() - FIRST_FETCH_DAYS * DAY_MS);
  }
}

const GRAPH_MAIL_FIELDS: string =
  "$select=subject,from,toRecipients,ccRecipients,receivedDateTime,conversationId,body";

export class OutlookSource extends ApiMailSource {
  async changes(cursor: string | null): Promise<MailChanges> {
    const since: string = utcIso(this.firstFetchStart());
    const first: string = `${GRAPH_API}/me/mailFolders/inbox/messages/delta?${GRAPH_MAIL_FIELDS}`;
    let url: string = cursor || `${first}&$filter=receivedDateTime+ge+${since}`;
    const mails: Mail[] = [];
    while (true) {
      const page: GraphPage<GraphMessage> = await this.answerOf<GraphPage<GraphMessage>>(url);
      for (const message of page.value ?? []) {
        if (!("@removed" in message)) mails.push(graphMail(message));
      }
      const delta: string | undefined = page["@odata.deltaLink"];
      if (delta) return { mails, cursor: delta };
      const next: string | undefined = page["@odata.nextLink"];
      if (next === undefined)
        throw new InboxError("Microsoft Graph sent a page without @odata.nextLink");
      url = next;
    }
  }

  async thread(thread: string): Promise<Mail[]> {
    const filter: string = encodePath(`conversationId eq '${thread}'`);
    const page: GraphPage<GraphMessage> = await this.answerOf<GraphPage<GraphMessage>>(
      `${GRAPH_API}/me/messages?$filter=${filter}&${GRAPH_MAIL_FIELDS}&$top=${THREAD_PAGE_LIMIT}`,
    );
    return (page.value ?? []).map(graphMail);
  }

  async mail(id: string): Promise<Mail> {
    const url: string = `${GRAPH_API}/me/messages/${encodeComponent(id)}?${GRAPH_MAIL_FIELDS}`;
    return graphMail(await this.answerOf<GraphMessage>(url));
  }

  override async events(start: Date, end: Date): Promise<Meeting[]> {
    const span: string = `startDateTime=${quotePlus(utcIso(start))}&endDateTime=${quotePlus(utcIso(end))}`;
    const fields: string =
      "$select=subject,start,end,location,isAllDay,isCancelled&$orderby=start/dateTime";
    const page: GraphPage<GraphEvent> = await this.answerOf<GraphPage<GraphEvent>>(
      `${GRAPH_API}/me/calendarView?${span}&${fields}&$top=${CALENDAR_PAGE_LIMIT}`,
    );
    return (page.value ?? []).filter((event) => !event.isCancelled).map(graphMeeting);
  }
}

function graphUtc(dateTime: string): string {
  return `${dateTime.slice(0, 19)}Z`;
}

function graphMeeting(event: GraphEvent): Meeting {
  return {
    start: graphUtc(event.start.dateTime),
    end: graphUtc(event.end.dateTime),
    subject: event.subject || "(no subject)",
    where: event.location?.displayName ?? "",
    allDay: Boolean(event.isAllDay),
  };
}

function senderText(name: string, address: string): string {
  return name ? `${name} <${address}>` : address;
}

function recipientsText(lists: { to: string[]; cc: string[] }): string {
  return Object.entries(lists)
    .filter(([, list]) => list.length > 0)
    .map(([kind, list]) => `${kind}: ${list.join(", ")}`)
    .join("; ");
}

function graphAddresses(recipients: GraphAddress[] | undefined): string[] {
  return (recipients ?? []).map((recipient) => recipient.emailAddress?.address ?? "");
}

function graphMail(message: GraphMessage): Mail {
  const from: { name?: string; address?: string } = message.from?.emailAddress ?? {};
  return {
    id: message.id,
    thread: message.conversationId ?? message.id,
    subject: message.subject || "(no subject)",
    sender: senderText(from.name ?? "", from.address ?? ""),
    received: message.receivedDateTime,
    body: message.body?.content ?? "",
    recipients: recipientsText({
      to: graphAddresses(message.toRecipients),
      cc: graphAddresses(message.ccRecipients),
    }),
  };
}

interface GmailPart {
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string };
  parts?: GmailPart[];
}

interface GmailMessage {
  id: string;
  threadId?: string;
  labelIds?: string[];
  internalDate?: string;
  payload?: GmailPart;
}

interface GmailListPage {
  messages?: { id: string }[];
  history?: { messagesAdded?: { message: { id: string } }[] }[];
  historyId?: string;
  nextPageToken?: string;
}

interface GoogleEvent {
  summary?: string;
  location?: string;
  status?: string;
  start: { dateTime?: string; date?: string };
  end: { dateTime?: string; date?: string };
}

const headerOf = (part: GmailPart | undefined, name: string): string =>
  part?.headers?.find((header) => header.name.toLowerCase() === name.toLowerCase())?.value ?? "";

function partText(part: GmailPart, mimeType: string): string | null {
  if (part.filename) return null;
  if (part.mimeType === mimeType && part.body?.data !== undefined) {
    const charset: string | undefined = /charset="?([^";\s]+)/i.exec(
      headerOf(part, "Content-Type"),
    )?.[1];
    return bytesText(Buffer.from(part.body.data, "base64url"), charset);
  }
  for (const child of part.parts ?? []) {
    const text: string | null = partText(child, mimeType);
    if (text !== null) return text;
  }
  return null;
}

function gmailSender(header: string): string {
  const from: string = decodeWords(header).trim();
  const open: number = from.lastIndexOf("<");
  if (open < 0) return from;
  let name: string = from.slice(0, open).trim();
  if (name.length > 1 && name.startsWith('"') && name.endsWith('"')) {
    name = name.slice(1, -1).replace(/\\(.)/g, "$1");
  }
  const address: string = (from.slice(open + 1).split(">", 1)[0] ?? "").trim();
  return senderText(name, address);
}

function gmailReceived(message: GmailMessage, now: Date): string {
  const candidates: Date[] = [
    new Date(Number(message.internalDate)),
    new Date(headerOf(message.payload, "Date")),
  ];
  return utcIso(candidates.find((date) => !Number.isNaN(date.getTime())) ?? now);
}

function gmailBody(top: GmailPart | undefined): string {
  if (!top) return "";
  const plain: string | null = partText(top, "text/plain");
  if (plain !== null) return plain;
  const html: string | null = partText(top, "text/html");
  return html ? htmlText(html) : "";
}

function gmailMail(message: GmailMessage, now: Date): Mail {
  const top: GmailPart | undefined = message.payload;
  return {
    id: message.id,
    thread: message.threadId ?? message.id,
    subject: decodeWords(headerOf(top, "Subject")) || "(no subject)",
    sender: gmailSender(headerOf(top, "From")),
    received: gmailReceived(message, now),
    body: gmailBody(top),
    recipients: recipientsText({
      to: addresses(headerOf(top, "To")),
      cc: addresses(headerOf(top, "Cc")),
    }),
  };
}

function googleUtc(time: { dateTime?: string; date?: string }): string {
  if (time.dateTime) return utcIso(new Date(time.dateTime));
  const [year = 0, month = 1, day = 1] = (time.date ?? "").split("-").map(Number);
  return utcIso(new Date(year, month - 1, day));
}

function isGone(error: unknown): boolean {
  return error instanceof GoogleError && error.status === 404;
}

export class GmailSource extends ApiMailSource {
  private readonly reads: Slots = new Slots(() => GMAIL_PARALLEL_READS);

  private async mail(id: string, { inboxOnly }: { inboxOnly: boolean }): Promise<Mail | null> {
    try {
      const message: GmailMessage = await this.answerOf<GmailMessage>(
        `${GMAIL_API}/messages/${encodeComponent(id)}?format=full`,
      );
      if (inboxOnly && !message.labelIds?.includes("INBOX")) return null;
      return gmailMail(message, this.now());
    } catch (error) {
      if (!isGone(error)) throw error;
      return null;
    }
  }

  private async mails(ids: Set<string>, options: { inboxOnly: boolean }): Promise<Mail[]> {
    const found: (Mail | null)[] = await Promise.all(
      [...ids].map((id) => this.reads.run(() => this.mail(id, options))),
    );
    return found.filter((mail) => mail !== null);
  }

  private async pages(url: string): Promise<GmailListPage[]> {
    const pages: GmailListPage[] = [];
    let token: string | undefined;
    do {
      const page: GmailListPage = await this.answerOf<GmailListPage>(
        token ? `${url}&pageToken=${encodeComponent(token)}` : url,
      );
      pages.push(page);
      token = page.nextPageToken;
    } while (token);
    return pages;
  }

  async changes(cursor: string | null): Promise<MailChanges> {
    if (cursor) {
      try {
        return await this.changesSince(cursor);
      } catch (error) {
        if (!isGone(error)) throw error;
      }
    }
    return this.firstFetch();
  }

  private async changesSince(cursor: string): Promise<MailChanges> {
    const url: string = `${GMAIL_API}/history?startHistoryId=${encodeComponent(cursor)}&historyTypes=messageAdded&labelId=INBOX&maxResults=${GMAIL_PAGE_LIMIT}`;
    const pages: GmailListPage[] = await this.pages(url);
    const ids: Set<string> = new Set(
      pages
        .flatMap((page) => (page.history ?? []).flatMap((entry) => entry.messagesAdded ?? []))
        .map((added) => added.message.id),
    );
    return {
      mails: await this.mails(ids, { inboxOnly: true }),
      cursor: pages.at(-1)?.historyId ?? cursor,
    };
  }

  private async firstFetch(): Promise<MailChanges> {
    const profile: { historyId: string } = await this.answerOf<{ historyId: string }>(
      `${GMAIL_API}/profile`,
    );
    const since: number = Math.floor(this.firstFetchStart().getTime() / MS_PER_SECOND);
    const list: string = `${GMAIL_API}/messages?labelIds=INBOX&q=after:${since}&maxResults=${GMAIL_PAGE_LIMIT}`;
    const ids: string[] = (await this.pages(list)).flatMap((page) =>
      (page.messages ?? []).map((message) => message.id),
    );
    return {
      mails: await this.mails(new Set(ids), { inboxOnly: false }),
      cursor: profile.historyId,
    };
  }

  async thread(thread: string): Promise<Mail[]> {
    const answer: { messages?: GmailMessage[] } = await this.answerOf<{
      messages?: GmailMessage[];
    }>(`${GMAIL_API}/threads/${encodeComponent(thread)}?format=full`);
    const now: Date = this.now();
    return (answer.messages ?? [])
      .filter((message) => !message.labelIds?.includes("DRAFT"))
      .map((message) => gmailMail(message, now));
  }

  override async events(start: Date, end: Date): Promise<Meeting[]> {
    const span: string = `timeMin=${encodeComponent(utcIso(start))}&timeMax=${encodeComponent(utcIso(end))}`;
    const url: string = `${CALENDAR_API}/calendars/primary/events?${span}&singleEvents=true&orderBy=startTime&maxResults=${CALENDAR_PAGE_LIMIT}`;
    const page: { items?: GoogleEvent[] } = await this.answerOf<{ items?: GoogleEvent[] }>(url);
    return (page.items ?? [])
      .filter((event) => event.status !== "cancelled")
      .map((event) => ({
        start: googleUtc(event.start),
        end: googleUtc(event.end),
        subject: event.summary || "(no subject)",
        where: event.location ?? "",
        allDay: !event.start.dateTime,
      }));
  }
}

export interface McpServer {
  type?: string;
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
}

interface McpResults {
  results?: { data: Json; statusCode?: number }[];
}

interface McpAnswer {
  structuredContent?: McpResults;
  content?: { text?: string }[];
  isError?: boolean;
}

function mcpTransport(config: McpServer): StdioClientTransport | StreamableHTTPClientTransport {
  if (config.command !== undefined) {
    return new StdioClientTransport({
      command: config.command,
      args: [...(config.args ?? [])],
      env: config.env,
    });
  }
  const address: URL = new URL(config.url ?? "");
  const refusal: string | null = cleartextRefusal(address);
  if (refusal !== null) throw new InboxError(refusal);
  return new StreamableHTTPClientTransport(address, {
    requestInit: { headers: config.headers },
  });
}

async function closeIfPossible(client: Client): Promise<void> {
  await client.close().catch((): void => {});
}

interface McpRead {
  readonly config: McpServer;
  readonly graphPath: string;
  readonly signal: AbortSignal;
}

async function callFetchTool({ config, graphPath, signal }: McpRead): Promise<McpAnswer> {
  const transport: StdioClientTransport | StreamableHTTPClientTransport = mcpTransport(config);
  const client: Client = new Client({ name: "luxebots-inbox", version: "1.0.0" });
  try {
    await client.connect(transport, { signal });
    return (await client.callTool(
      { name: "fetch", arguments: { entityUrls: [graphPath] } },
      undefined,
      { signal },
    )) as McpAnswer;
  } finally {
    await closeIfPossible(client);
  }
}

function resultsOf(answer: McpAnswer): McpResults {
  const structured: McpResults = answer.structuredContent ?? {};
  if ("results" in structured) return structured;
  const text: string = answer.content?.find((part) => "text" in part)?.text ?? "";
  const parsed: unknown = JSON.parse(text);
  return isRecord(parsed) ? parsed : {};
}

async function fetchThroughMcp(read: McpRead): Promise<Json> {
  const answer: McpAnswer = await callFetchTool(read);
  const first: { data: Json; statusCode?: number } | undefined = resultsOf(answer).results?.[0];
  if (!first) {
    throw new InboxError(`the MCP server answered without a result for ${read.graphPath}`);
  }
  if (answer.isError || (first.statusCode ?? 200) >= 400) {
    throw new InboxError(`the MCP server answered ${first.statusCode} for ${read.graphPath}`);
  }
  return first.data;
}

export function graphThroughMcp(config: McpServer): (url: string) => Promise<Json> {
  return async (url: string): Promise<Json> => {
    const stop: AbortController = new AbortController();
    try {
      const graphPath: string = url.startsWith(GRAPH_API) ? url.slice(GRAPH_API.length) : url;
      return await withTimeout(
        fetchThroughMcp({ config, graphPath, signal: stop.signal }),
        MCP_ANSWER_TIMEOUT_MS,
      );
    } catch (error) {
      stop.abort();
      throw error;
    }
  };
}
