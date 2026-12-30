import assert from "node:assert/strict";
import { test } from "node:test";
import { GoogleError } from "../src/mail/google.ts";
import { GmailSource, type Mail, utcIso } from "../src/mail/source.ts";
import type { Json } from "../src/std/values.ts";

const NOW = new Date("2026-11-24T10:00:00Z");
const base64 = (s: string | Buffer): string => Buffer.from(s).toString("base64url");
interface Header {
  name: string;
  value: string;
}

const header = (name: string, value: string): Header => ({ name, value });

interface MessageOptions {
  threadId?: string;
  labels?: string[];
  headers?: Header[];
  payload?: Record<string, unknown>;
}

const gmailMessage = (id: string, options: MessageOptions = {}): Json & { payload: object } => ({
  id,
  threadId: options.threadId ?? `t-${id}`,
  labelIds: options.labels ?? ["INBOX"],
  internalDate: String(Date.parse("2026-11-23T01:02:03Z")),
  payload: options.payload ?? {
    mimeType: "text/plain",
    headers: options.headers ?? [header("Subject", `S${id}`), header("From", "a@x.com")],
    body: { data: base64(`body ${id}`) },
  },
});

interface Scripted {
  gmail: GmailSource;
  calls: URL[];
}

function source(answer: (url: URL) => Json): Scripted {
  const calls: URL[] = [];
  const gmail = new GmailSource(
    async (requested: string): Promise<Json> => {
      const url = new URL(requested);
      calls.push(url);
      return answer(url);
    },
    (): Date => NOW,
  );
  return { gmail, calls };
}

const path = (requested: URL): string => requested.pathname.replace("/gmail/v1/users/me", "");

test("test_the_first_fetch_reads_the_profile_the_pages_and_each_mail_in_full_with_plain_fallbacks", async () => {
  const full = gmailMessage("m1", {
    threadId: "th1",
    headers: [
      header("subject", "=?UTF-8?B?SMOgIE7hu5lp?="),
      header("FROM", `=?UTF-8?Q?Ann_=C3=89?= <ann@x.com>`),
      header("To", `"Doe, J" <j@x.com>, b@y.org`),
      header("Cc", "Zed <c@z.io>"),
    ],
    payload: {
      mimeType: "multipart/alternative",
      headers: [
        header("subject", "=?UTF-8?B?SMOgIE7hu5lp?="),
        header("FROM", `=?UTF-8?Q?Ann_=C3=89?= <ann@x.com>`),
        header("To", `"Doe, J" <j@x.com>, b@y.org`),
        header("Cc", "Zed <c@z.io>"),
      ],
      parts: [
        { mimeType: "text/html", body: { data: base64("<p>html</p>") } },
        { mimeType: "text/plain", body: { data: base64("plain Hà") } },
      ],
    },
  });
  const { gmail, calls } = source((requested) => {
    const route = path(requested);
    if (route === "/profile") return { historyId: "500" };
    if (route === "/messages" && !requested.searchParams.has("pageToken"))
      return { messages: [{ id: "m1" }], nextPageToken: "pg2" };
    if (route === "/messages") return { messages: [{ id: "m2" }] };
    return route === "/messages/m1" ? full : gmailMessage("m2");
  });
  const { mails, cursor } = await gmail.changes(null);
  assert.equal(cursor, "500");
  assert.deepEqual(
    calls.map((requested) => path(requested)),
    ["/profile", "/messages", "/messages", "/messages/m1", "/messages/m2"],
  );
  const since = String(NOW.getTime() / 1000 - 3 * 86_400);
  assert.equal(calls[1]?.searchParams.get("labelIds"), "INBOX");
  assert.equal(calls[1]?.searchParams.get("q"), `after:${since}`);
  assert.equal(calls[1]?.searchParams.get("maxResults"), "100");
  assert.equal(calls[2]?.searchParams.get("pageToken"), "pg2");
  assert.equal(calls[2]?.searchParams.get("q"), `after:${since}`);
  assert.equal(calls[3]?.searchParams.get("format"), "full");
  assert.equal(calls[4]?.searchParams.get("format"), "full");
  assert.deepEqual(mails[0], {
    id: "m1",
    thread: "th1",
    subject: "Hà Nội",
    sender: "Ann É <ann@x.com>",
    received: "2026-11-23T01:02:03Z",
    body: "plain Hà",
    recipients: "to: j@x.com, b@y.org; cc: c@z.io",
  });
  assert.equal(mails[1]?.id, "m2");
  assert.equal(mails[1]?.recipients, "");
  await aMailWithoutSubjectGetsThePlainFallback();
  const dated = [header("Date", "Mon, 23 Nov 2026 08:09:10 +0700")];
  assert.equal(await receivedOf(dated), "2026-11-23T01:09:10Z");
  assert.equal(await receivedOf([header("Date", "garbage")]), "2026-11-24T10:00:00Z");
  assert.equal(await receivedOf([]), "2026-11-24T10:00:00Z");
  assert.equal(await senderOf('"Nguyễn An" <an@gmail.example>'), "Nguyễn An <an@gmail.example>");
  assert.equal(await senderOf('"Doe, \\"JD\\" J" <j@x.com>'), 'Doe, "JD" J <j@x.com>');
  assert.equal(await senderOf("Ann <a@x.com>"), "Ann <a@x.com>");
  assert.equal(await senderOf("=?UTF-8?B?IkjDoCBO4buZaSIgPGhhQHguY29tPg==?="), "Hà Nội <ha@x.com>");
  assert.equal(await senderOf("<b@x.com>"), "b@x.com");
  assert.equal(await senderOf("b@x.com"), "b@x.com");
});

function mailboxOfOne(mail: Json): (requested: URL) => Json {
  return (requested: URL): Json => {
    const route: string = path(requested);
    if (route === "/profile") return { historyId: "1" };
    if (route === "/messages") return { messages: [{ id: "m" }] };
    return mail;
  };
}

async function onlyMailOf(mail: Json): Promise<Mail | undefined> {
  const {
    mails: [read],
  } = await source(mailboxOfOne(mail)).gmail.changes(null);
  return read;
}

function undated(headers: Header[]): Json {
  const { internalDate: _, ...message } = gmailMessage("m", { headers });
  return { ...message, payload: { ...message.payload, headers } };
}

const receivedOf = async (headers: Header[]): Promise<string | undefined> =>
  (await onlyMailOf(undated(headers)))?.received;

const senderOf = async (from: string): Promise<string | undefined> =>
  (await onlyMailOf(gmailMessage("m", { headers: [header("From", from)] })))?.sender;

async function aMailWithoutSubjectGetsThePlainFallback(): Promise<void> {
  const mail = await onlyMailOf(gmailMessage("m", { headers: [header("From", "a@x.com")] }));
  assert.equal(mail?.subject, "(no subject)");
}

const withBody = (payload: Record<string, unknown>): Promise<Mail | undefined> =>
  onlyMailOf(gmailMessage("m", { payload }));

test("test_a_mail_reads_as_text_without_its_attachment_in_the_charset_of_its_part", async () => {
  await aMailWithOnlyHtmlReadsAsText();
  await anAttachmentIsLeftOutOfAMultipartMixedBody();
  await theCharsetOfThePartDecodesItsBytes();
});

async function aMailWithOnlyHtmlReadsAsText(): Promise<void> {
  const mail = await withBody({
    mimeType: "text/html",
    headers: [],
    body: { data: base64("<p>Hello&nbsp;<b>you</b></p><style>x{}</style>") },
  });
  assert.equal(mail?.body, "Hello you");
}

async function anAttachmentIsLeftOutOfAMultipartMixedBody(): Promise<void> {
  const mail = await withBody({
    mimeType: "multipart/mixed",
    headers: [],
    parts: [
      { mimeType: "text/plain", filename: "notes.txt", body: { data: base64("attached") } },
      {
        mimeType: "multipart/alternative",
        parts: [
          { mimeType: "text/html", body: { data: base64("<p>html</p>") } },
          { mimeType: "text/plain", body: { data: base64("the text") } },
        ],
      },
    ],
  });
  assert.equal(mail?.body, "the text");
}

async function theCharsetOfThePartDecodesItsBytes(): Promise<void> {
  const mail = await withBody({
    mimeType: "text/plain",
    headers: [header("Content-Type", 'text/plain; charset="windows-1252"')],
    body: { data: base64(Buffer.from([0x63, 0x61, 0x66, 0xe9])) },
  });
  assert.equal(mail?.body, "café");
  const odd = await withBody({
    mimeType: "text/plain",
    headers: [header("Content-Type", "text/plain; charset=x-nope")],
    body: { data: base64("café") },
  });
  assert.equal(odd?.body, "café");
}

const history = (requested: URL): Json => {
  const route = path(requested);
  if (route === "/history") {
    if (!requested.searchParams.has("pageToken"))
      return {
        history: [
          { messagesAdded: [{ message: { id: "a" } }, { message: { id: "gone" } }] },
          { messagesAdded: [{ message: { id: "b" } }] },
        ],
        nextPageToken: "p2",
        historyId: "700",
      };
    return {
      history: [{ messagesAdded: [{ message: { id: "a" } }, { message: { id: "c" } }] }],
      historyId: "800",
    };
  }
  if (route === "/messages/gone") throw new GoogleError("not found", 404);
  if (route === "/messages/b") return gmailMessage("b", { labels: ["TRASH"] });
  return gmailMessage(route.slice("/messages/".length));
};

test("test_a_cursor_reads_the_history_and_a_quiet_history_keeps_it", async () => {
  const { gmail, calls } = source(history);
  const { mails, cursor } = await gmail.changes("600");
  assert.equal(cursor, "800");
  assert.deepEqual(
    mails.map((mail) => mail.id),
    ["a", "c"],
  );
  const first = calls[0];
  assert.equal(path(first as URL), "/history");
  assert.equal(first?.searchParams.get("startHistoryId"), "600");
  assert.equal(first?.searchParams.get("historyTypes"), "messageAdded");
  assert.equal(first?.searchParams.get("labelId"), "INBOX");
  assert.equal(calls[1]?.searchParams.get("pageToken"), "p2");
  assert.equal(calls[1]?.searchParams.get("startHistoryId"), "600");
  const reads = calls.filter((requested) => path(requested).startsWith("/messages/"));
  assert.deepEqual(
    reads.map((requested) => path(requested)),
    ["/messages/a", "/messages/gone", "/messages/b", "/messages/c"],
  );
  assert.ok(reads.every((requested) => requested.searchParams.get("format") === "full"));
  await aHistoryWithNothingNewKeepsTheCursorItWasGiven();
});

async function aHistoryWithNothingNewKeepsTheCursorItWasGiven(): Promise<void> {
  const { gmail } = source(() => ({ historyId: "650" }));
  assert.deepEqual(await gmail.changes("600"), { mails: [], cursor: "650" });
  const none = source(() => ({}));
  assert.deepEqual(await none.gmail.changes("600"), { mails: [], cursor: "600" });
}

test("test_a_cursor_too_old_starts_again_and_another_history_error_is_not_one", async () => {
  const { gmail, calls } = source((requested) => {
    const route = path(requested);
    if (route === "/history") throw new GoogleError("start history id too old", 404);
    if (route === "/profile") return { historyId: "900" };
    if (route === "/messages") return { messages: [{ id: "m1" }] };
    return gmailMessage("m1");
  });
  const { mails, cursor } = await gmail.changes("1");
  assert.equal(cursor, "900");
  assert.deepEqual(
    mails.map((mail) => mail.id),
    ["m1"],
  );
  assert.deepEqual(
    calls.map((requested) => path(requested)),
    ["/history", "/profile", "/messages", "/messages/m1"],
  );
  await anotherErrorOfHistoryIsNotTakenForAnOldCursor();
});

async function anotherErrorOfHistoryIsNotTakenForAnOldCursor(): Promise<void> {
  const { gmail } = source(() => {
    throw new GoogleError("denied", 403);
  });
  await assert.rejects(gmail.changes("1"), { status: 403 });
}

test("test_a_thread_is_read_without_drafts_and_events_leave_out_the_cancelled", async () => {
  const { gmail, calls } = source(() => ({
    messages: [
      gmailMessage("m1"),
      gmailMessage("m2", { labels: ["DRAFT"] }),
      gmailMessage("m3", { labels: ["SENT"] }),
    ],
  }));
  const mails = await gmail.thread("th9");
  assert.deepEqual(
    mails.map((mail) => mail.id),
    ["m1", "m3"],
  );
  assert.equal(path(calls[0] as URL), "/threads/th9");
  assert.equal(calls[0]?.searchParams.get("format"), "full");
  await eventsReadThePrimaryCalendarAndLeaveOutTheCancelled();
});

async function eventsReadThePrimaryCalendarAndLeaveOutTheCancelled(): Promise<void> {
  const start = new Date("2026-11-24T00:00:00Z");
  const end = new Date("2026-11-25T00:00:00Z");
  const { gmail, calls } = source(() => ({
    items: [
      {
        summary: "Standup",
        location: "Room 1",
        start: { dateTime: "2026-11-24T09:30:00+07:00" },
        end: { dateTime: "2026-11-24T10:00:00-05:00" },
      },
      { summary: "Off", status: "cancelled", start: { dateTime: "2026-11-24T11:00:00Z" } },
      { start: { date: "2026-11-24" }, end: { date: "2026-11-25" } },
    ],
  }));
  const meetings = await gmail.events(start, end);
  const url = calls[0] as URL;
  assert.equal(url.pathname, "/calendar/v3/calendars/primary/events");
  assert.equal(url.searchParams.get("timeMin"), "2026-11-24T00:00:00Z");
  assert.equal(url.searchParams.get("timeMax"), "2026-11-25T00:00:00Z");
  assert.equal(url.searchParams.get("singleEvents"), "true");
  assert.equal(url.searchParams.get("orderBy"), "startTime");
  assert.deepEqual(meetings, [
    {
      start: "2026-11-24T02:30:00Z",
      end: "2026-11-24T15:00:00Z",
      subject: "Standup",
      where: "Room 1",
      allDay: false,
    },
    {
      start: utcIso(new Date(2026, 10, 24)),
      end: utcIso(new Date(2026, 10, 25)),
      subject: "(no subject)",
      where: "",
      allDay: true,
    },
  ]);
}

test("test_mails_are_read_a_few_at_a_time_and_stay_in_the_order_of_the_list", async () => {
  const ids: string[] = ["m1", "m2", "m3", "m4", "m5", "m6", "m7"];
  let inFlight: number = 0;
  let most: number = 0;
  const gmail = new GmailSource(async (requested: string): Promise<Json> => {
    const route: string = path(new URL(requested));
    if (route === "/profile") return { historyId: "1" };
    if (route === "/messages") return { messages: ids.map((id) => ({ id })) };
    inFlight += 1;
    most = Math.max(most, inFlight);
    const id: string = route.slice("/messages/".length);
    for (let i: number = Number(id.slice(1)); i < ids.length; i += 1) await null;
    inFlight -= 1;
    return gmailMessage(id);
  });
  const { mails } = await gmail.changes(null);
  assert.equal(most, 4);
  assert.deepEqual(
    mails.map((mail) => mail.id),
    ids,
  );
});
