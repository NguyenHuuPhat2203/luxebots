import assert from "node:assert/strict";
import { test } from "node:test";
import { GoogleError } from "../src/mail/google.ts";
import { GmailSource, utcIso } from "../src/mail/source.ts";
import type { Json } from "../src/std/compat.ts";

const NOW = new Date("2026-11-24T10:00:00Z");
const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64url");
const header = (name: string, value: string) => ({ name, value });

interface Opts {
  threadId?: string;
  labels?: string[];
  headers?: { name: string; value: string }[];
  payload?: Record<string, unknown>;
}

/** A Gmail message as `format=full` answers it. */
const msg = (id: string, o: Opts = {}) => ({
  id,
  threadId: o.threadId ?? `t-${id}`,
  labelIds: o.labels ?? ["INBOX"],
  internalDate: String(Date.parse("2026-11-23T01:02:03Z")),
  payload: o.payload ?? {
    mimeType: "text/plain",
    headers: o.headers ?? [header("Subject", `S${id}`), header("From", "a@x.com")],
    body: { data: b64(`body ${id}`) },
  },
});

/** A source whose Gmail is `answer`, and the URLs it was asked. */
function source(answer: (url: URL) => Json) {
  const calls: URL[] = [];
  const gmail = new GmailSource(
    async (u) => {
      const url = new URL(u);
      calls.push(url);
      return answer(url);
    },
    () => NOW,
  );
  return { gmail, calls };
}

const path = (u: URL) => u.pathname.replace("/gmail/v1/users/me", "");

test("test_the_first_fetch_reads_the_profile_the_pages_and_each_mail_in_full_with_plain_fallbacks", async () => {
  // the first fetch reads the profile then pages of the inbox then each mail in full
  const full = msg("m1", {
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
        { mimeType: "text/html", body: { data: b64("<p>html</p>") } },
        { mimeType: "text/plain", body: { data: b64("plain Hà") } },
      ],
    },
  });
  const { gmail, calls } = source((u) => {
    const p = path(u);
    if (p === "/profile") return { historyId: "500" };
    if (p === "/messages" && !u.searchParams.has("pageToken"))
      return { messages: [{ id: "m1" }], nextPageToken: "pg2" };
    if (p === "/messages") return { messages: [{ id: "m2" }] };
    return p === "/messages/m1" ? full : msg("m2");
  });
  const [mails, cursor] = await gmail.changes(null);
  assert.equal(cursor, "500");
  assert.deepEqual(
    calls.map((u) => path(u)),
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
    to: "to: j@x.com, b@y.org; cc: c@z.io",
  });
  assert.equal(mails[1]?.id, "m2");
  assert.equal(mails[1]?.to, "");
  // a mail without subject gets the plain fallback
  {
    const { gmail } = source((u) =>
      path(u) === "/profile"
        ? { historyId: "1" }
        : path(u) === "/messages"
          ? { messages: [{ id: "m" }] }
          : msg("m", { headers: [header("From", "a@x.com")] }),
    );
    const [[mail]] = await gmail.changes(null);
    assert.equal(mail?.subject, "(no subject)");
  }
  // a mail without internal date takes the date header then now
  const bare = (headers: { name: string; value: string }[]) => {
    const { internalDate: _, ...m } = msg("m", { headers });
    return { ...m, payload: { ...m.payload, headers } };
  };
  const read = async (m: object) => {
    const { gmail } = source((u) =>
      path(u) === "/profile"
        ? { historyId: "1" }
        : path(u) === "/messages"
          ? { messages: [{ id: "m" }] }
          : (m as Json),
    );
    return (await gmail.changes(null))[0][0]?.received;
  };
  const dated = bare([header("Date", "Mon, 23 Nov 2026 08:09:10 +0700")]);
  assert.equal(await read(dated), "2026-11-23T01:09:10Z");
  assert.equal(await read(bare([header("Date", "garbage")])), "2026-11-24T10:00:00Z");
  assert.equal(await read(bare([])), "2026-11-24T10:00:00Z");
  // a quoted display name in from reads as graph writes a sender
  const from = async (value: string) => {
    const { gmail } = source((u) =>
      path(u) === "/profile"
        ? { historyId: "1" }
        : path(u) === "/messages"
          ? { messages: [{ id: "m" }] }
          : msg("m", { headers: [header("From", value)] }),
    );
    return (await gmail.changes(null))[0][0]?.sender;
  };
  assert.equal(await from('"Nguyễn An" <an@gmail.example>'), "Nguyễn An <an@gmail.example>");
  assert.equal(await from('"Doe, \\"JD\\" J" <j@x.com>'), 'Doe, "JD" J <j@x.com>');
  assert.equal(await from("Ann <a@x.com>"), "Ann <a@x.com>");
  assert.equal(await from("=?UTF-8?B?IkjDoCBO4buZaSIgPGhhQHguY29tPg==?="), "Hà Nội <ha@x.com>");
  assert.equal(await from("<b@x.com>"), "b@x.com");
  assert.equal(await from("b@x.com"), "b@x.com");
});

const withBody = (payload: Record<string, unknown>) =>
  source((u) =>
    path(u) === "/profile"
      ? { historyId: "1" }
      : path(u) === "/messages"
        ? { messages: [{ id: "m" }] }
        : msg("m", { payload }),
  ).gmail.changes(null);

test("test_a_mail_reads_as_text_without_its_attachment_in_the_charset_of_its_part", async () => {
  // a mail with only html reads as text
  {
    const [[mail]] = await withBody({
      mimeType: "text/html",
      headers: [],
      body: { data: b64("<p>Hello&nbsp;<b>you</b></p><style>x{}</style>") },
    });
    assert.equal(mail?.body, "Hello you");
  }
  // an attachment is left out of a multipart mixed body
  {
    const [[mail]] = await withBody({
      mimeType: "multipart/mixed",
      headers: [],
      parts: [
        { mimeType: "text/plain", filename: "notes.txt", body: { data: b64("attached") } },
        {
          mimeType: "multipart/alternative",
          parts: [
            { mimeType: "text/html", body: { data: b64("<p>html</p>") } },
            { mimeType: "text/plain", body: { data: b64("the text") } },
          ],
        },
      ],
    });
    assert.equal(mail?.body, "the text");
  }
  // the charset of the part decodes its bytes
  {
    const [[mail]] = await withBody({
      mimeType: "text/plain",
      headers: [header("Content-Type", 'text/plain; charset="windows-1252"')],
      body: { data: b64(Buffer.from([0x63, 0x61, 0x66, 0xe9])) },
    });
    assert.equal(mail?.body, "café");
    const [[odd]] = await withBody({
      mimeType: "text/plain",
      headers: [header("Content-Type", "text/plain; charset=x-nope")],
      body: { data: b64("café") },
    });
    assert.equal(odd?.body, "café");
  }
});

/** History pages and mails for the cursor tests. */
const history = (u: URL): Json => {
  const p = path(u);
  if (p === "/history") {
    if (!u.searchParams.has("pageToken"))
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
  if (p === "/messages/gone") throw new GoogleError("not found", 404);
  if (p === "/messages/b") return msg("b", { labels: ["TRASH"] });
  return msg(p.slice("/messages/".length));
};

test("test_a_cursor_reads_the_history_and_a_quiet_history_keeps_it", async () => {
  // a cursor reads the history pages once per mail and returns the last history id
  const { gmail, calls } = source(history);
  const [mails, cursor] = await gmail.changes("600");
  assert.equal(cursor, "800");
  assert.deepEqual(
    mails.map((m) => m.id),
    ["a", "c"],
  );
  const first = calls[0];
  assert.equal(path(first as URL), "/history");
  assert.equal(first?.searchParams.get("startHistoryId"), "600");
  assert.equal(first?.searchParams.get("historyTypes"), "messageAdded");
  assert.equal(first?.searchParams.get("labelId"), "INBOX");
  assert.equal(calls[1]?.searchParams.get("pageToken"), "p2");
  assert.equal(calls[1]?.searchParams.get("startHistoryId"), "600");
  const reads = calls.filter((u) => path(u).startsWith("/messages/"));
  assert.deepEqual(
    reads.map((u) => path(u)),
    ["/messages/a", "/messages/gone", "/messages/b", "/messages/c"],
  );
  assert.ok(reads.every((u) => u.searchParams.get("format") === "full"));
  // a history with nothing new keeps the cursor it was given
  {
    const { gmail } = source(() => ({ historyId: "650" }));
    assert.deepEqual(await gmail.changes("600"), [[], "650"]);
    const none = source(() => ({}));
    assert.deepEqual(await none.gmail.changes("600"), [[], "600"]);
  }
});

test("test_a_cursor_too_old_starts_again_and_another_history_error_is_not_one", async () => {
  // a cursor too old starts again as a first fetch
  const { gmail, calls } = source((u) => {
    const p = path(u);
    if (p === "/history") throw new GoogleError("start history id too old", 404);
    if (p === "/profile") return { historyId: "900" };
    if (p === "/messages") return { messages: [{ id: "m1" }] };
    return msg("m1");
  });
  const [mails, cursor] = await gmail.changes("1");
  assert.equal(cursor, "900");
  assert.deepEqual(
    mails.map((m) => m.id),
    ["m1"],
  );
  assert.deepEqual(
    calls.map((u) => path(u)),
    ["/history", "/profile", "/messages", "/messages/m1"],
  );
  // another error of history is not taken for an old cursor
  {
    const { gmail } = source(() => {
      throw new GoogleError("denied", 403);
    });
    await assert.rejects(gmail.changes("1"), { status: 403 });
  }
});

test("test_a_thread_is_read_without_drafts_and_events_leave_out_the_cancelled", async () => {
  // a thread is read in full without its drafts
  const { gmail, calls } = source(() => ({
    messages: [msg("m1"), msg("m2", { labels: ["DRAFT"] }), msg("m3", { labels: ["SENT"] })],
  }));
  const mails = await gmail.thread("th9");
  assert.deepEqual(
    mails.map((m) => m.id),
    ["m1", "m3"],
  );
  assert.equal(path(calls[0] as URL), "/threads/th9");
  assert.equal(calls[0]?.searchParams.get("format"), "full");
  // events read the primary calendar and leave out the cancelled
  {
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
});
