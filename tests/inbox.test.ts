import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { BrainError, FakeBrain } from "../src/brains/brain.ts";
import { type BrainResult, newBrainResult } from "../src/core/domain.ts";
import { Secrets } from "../src/core/secrets.ts";
import type { MailboxKind } from "../src/core/wire.ts";
import { Inbox } from "../src/mail/inbox.ts";
import type { MailboxConfig } from "../src/mail/mailboxes.ts";
import { GraphAuth } from "../src/mail/microsoft_graph.ts";
import {
  InboxError,
  type Mail,
  type MailChanges,
  type McpServer,
  type Meeting,
  MOCK_OWNER,
  MockSource,
  OutlookSource,
} from "../src/mail/source.ts";
import { inboxCommand } from "../src/server/commands/inbox.ts";
import { InvalidValueError, SystemFailureError } from "../src/std/errors.ts";
import { homeWith, ScriptedMailSource, temporaryFolder, tmpSecrets } from "./support/helpers.ts";

function summed(...mails: [string, boolean, string][]): BrainResult {
  const out = mails.map(([summary, needsReply, story], i) => ({
    n: i + 1,
    summary,
    needsReply: needsReply,
    story,
  }));
  return newBrainResult({ sessionId: "s", text: "", structured: { mails: out } });
}

function mail(
  id: string,
  thread: string,
  subject: string,
  sender: string,
  received: string,
  body: string,
  recipients = "",
): Mail {
  return { id, thread, subject, sender, received, body, recipients: recipients };
}

const QUOTE = mail("old", "q", "Quote", "Minh <m@x>", "2026-11-10T03:00:00Z", "285m per server");
const OFFER = mail(
  "a",
  "q",
  "RE: Quote",
  "Minh <m@x>",
  "2026-11-15T03:00:00Z",
  "3% off if you confirm",
);
const CHASE = mail("z", "q", "RE: Quote", "Minh <m@x>", "2026-11-16T03:00:00Z", "can you confirm?");
const NOTICE = mail("n", "hr", "Holiday", "HR <hr@x>", "2026-11-15T04:00:00Z", "office closed");

test("test_a_fetch_sums_up_mail_retries_a_failed_summary_and_the_digest_comes_once_a_day", async () => {
  const box = new ScriptedMailSource();
  const notes: string[] = [];
  box.inbox = [OFFER, NOTICE];
  box.history = { q: [QUOTE, OFFER, CHASE] };
  const brain = new FakeBrain(
    summed(["Minh offers 3% off", true, "Answers the 285m quote"], ["Office closed", false, ""]),
  );
  const inbox = new Inbox(homeWith(["mock"]), brain, (t) => notes.push(t), {
    sources: { mock: box },
    now: () => new Date(2026, 10, 16, 8),
  });

  assert.equal(await inbox.sync(), 2);
  const asked = brain.requests[0];
  assert.deepEqual(asked?.access.tools, []);
  assert.equal(asked?.claudeCode, false);
  assert.ok(asked?.instruction.includes('<earlier of="1">'));
  assert.ok(asked?.instruction.includes("285m per server"));
  assert.ok(!asked?.instruction.includes("can you confirm?"));
  assert.equal(notes.length, 1);
  const note = notes[0] as string;
  assert.ok(note.startsWith("inbox, new: 2 mail in 2 conversations, 1 needs a reply"));
  assert.ok(note.indexOf("needs reply · Minh · RE: Quote") < note.indexOf("HR · Holiday"));
  assert.ok(
    note.includes("1 earlier in this conversation") && note.includes("Answers the 285m quote"),
  );

  assert.equal(await inbox.sync(), 0);
  assert.equal(brain.requests.length, 1);
  assert.equal(notes.length, 1);
  assert.deepEqual(box.cursors, [null, "c1"]);

  box.inbox = [CHASE];
  brain.queue(summed(["Minh asks to confirm", true, "Chases his 3% offer"]));
  assert.equal(await inbox.sync(), 1);
  const last = notes.at(-1) as string;
  assert.ok(last.includes("2 earlier in this conversation"));
  assert.ok(last.includes("Minh: Minh offers 3% off") && last.includes("Minh: Quote"));
  await aFailedSummaryIsRetriedAndTheDigestComesOnceADay();
});

async function aFailedSummaryIsRetriedAndTheDigestComesOnceADay(): Promise<void> {
  const box = new ScriptedMailSource();
  const notes: string[] = [];
  let clock = new Date(2026, 10, 16, 8, 0);
  box.inbox = [NOTICE];
  const brain = new FakeBrain();
  const inbox = new Inbox(homeWith(["mock"]), brain, (t) => notes.push(t), {
    sources: { mock: box },
    now: (): Date => clock,
  });

  await assert.rejects(inbox.tick(), BrainError);
  assert.equal(notes.length, 0);
  brain.queue(summed(["Office closed", false, ""]));
  await inbox.tick();
  assert.equal(notes.length, 1);
  assert.ok(notes[0]?.startsWith("inbox, new: 1 mail"));
  clock = new Date(2026, 10, 16, 9, 2);
  await inbox.tick();
  await inbox.tick();
  assert.equal(notes.length, 2);
  assert.ok(notes[1]?.startsWith("daily digest · inbox since the start: 1 mail"));
  clock = new Date(2026, 10, 17, 8, 0);
  box.inbox = [OFFER];
  brain.queue(summed(["Minh offers 3% off", true, ""]));
  await inbox.tick();
  clock = new Date(2026, 10, 17, 9, 0);
  await inbox.tick();
  assert.ok((notes.at(-1) as string).startsWith("daily digest · inbox since 16/11 09:02: 1 mail"));
  assert.ok(
    (notes.at(-1) as string).includes("3% off") &&
      !(notes.at(-1) as string).includes("Office closed"),
  );
  clock = new Date(2026, 10, 18, 9, 0);
  box.inbox = [CHASE];
  brain.queue(summed(["Minh asks to confirm", true, ""]));
  await inbox.tick();
  assert.equal(notes.length, 5);
  assert.ok((notes.at(-1) as string).startsWith("inbox, new: 1 mail"));
}

test("test_the_digest_goes_to_slack_and_a_skipped_sender_is_never_kept", async () => {
  const [live, gone] = ["live", "gone"].map(
    (x) => `https://hooks.slack.com/services/T0/B0/${x}`,
  ) as [string, string];
  const posted: [string, string][] = [];
  const post = async (url: string, text: string): Promise<void> => {
    if (url === gone) throw new SystemFailureError("Slack answered 404 no_service");
    posted.push([url, text]);
  };
  const box = new ScriptedMailSource();
  const notes: string[] = [];
  let clock = new Date(2026, 10, 16, 8, 0);
  box.inbox = [NOTICE];
  const brain = new FakeBrain(summed(["Office closed", false, ""]));
  const root = homeWith(["mock"]);
  const file = path.join(root, "inbox.json");
  const secrets = Secrets.inHome(root);
  const inbox = new Inbox(root, brain, (t) => notes.push(t), {
    sources: { mock: box },
    now: (): Date => clock,
    post,
  });

  await assert.rejects(inboxCommand(inbox, "slack https://example.com/hook"), (error) => {
    assert.ok(error instanceof InvalidValueError);
    assert.match(error.message, /not a Slack incoming webhook/);
    return true;
  });
  assert.ok((await inboxCommand(inbox, `slack ${live}`)).includes("a test message is there now"));
  assert.equal(secrets.get("inbox.slack_webhook"), live);
  assert.ok(!readFileSync(file, "utf-8").includes("hooks.slack.com"));
  assert.deepEqual(posted, [[live, "luxebots: the inbox's daily digest (09:00) comes here."]]);
  await inbox.tick();
  clock = new Date(2026, 10, 16, 9, 1);
  await inbox.tick();
  await inbox.tick();
  assert.ok((notes.at(-1) as string).startsWith("daily digest · "));
  assert.deepEqual(posted.slice(1), [[live, notes.at(-1) as string]]);
  Secrets.inHome(root).set("inbox.slack_webhook", gone);
  clock = new Date(2026, 10, 17, 8, 0);
  box.inbox = [OFFER];
  brain.queue(summed(["Minh offers 3% off", true, ""]));
  await inbox.tick();
  clock = new Date(2026, 10, 17, 9, 0);
  await inbox.tick();
  await inbox.tick();
  assert.equal(
    notes.at(-1),
    "inbox: the digest did not reach Slack: Slack answered 404 no_service",
  );
  assert.equal(notes.filter((n) => n.startsWith("daily digest")).length, 2);
  assert.equal(Secrets.inHome(root).get("inbox.slack_webhook"), gone);
  await aSkippedSenderIsNeverKeptAndAMailIsForgottenAfterItsDays();
});

async function aSkippedSenderIsNeverKeptAndAMailIsForgottenAfterItsDays(): Promise<void> {
  const box = new ScriptedMailSource();
  const notes: string[] = [];
  let clock = new Date(2026, 10, 16, 8);
  box.inbox = [OFFER, NOTICE];
  box.history = { q: [QUOTE, OFFER] };
  const brain = new FakeBrain(summed(["Minh offers 3% off", true, ""]));
  const inbox = new Inbox(homeWith(["mock"]), brain, (t) => notes.push(t), {
    sources: { mock: box },
    now: (): Date => clock,
  });

  await inboxCommand(inbox, "skip HR <hr@");
  assert.equal(await inbox.sync(), 1);
  assert.ok(!brain.requests[0]?.instruction.includes("office closed"));
  assert.ok(!(notes.at(-1) as string).includes("Holiday"));
  assert.ok((await inboxCommand(inbox, "skip m@x")).includes("2 mail forgotten"));
  assert.ok(inbox.digest().endsWith("no mail"));
  assert.ok((await inboxCommand(inbox, "unskip m@x")).endsWith(": hr <hr@"));
  box.inbox = [CHASE];
  brain.queue(summed(["Minh asks to confirm", true, ""]));
  await inboxCommand(inbox, "keep 7");
  assert.equal(await inbox.sync(), 1);
  assert.ok(inbox.digest().includes("Minh asks to confirm"));
  clock = new Date(2026, 10, 24, 8);
  assert.equal(await inbox.sync(), 0);
  assert.ok(inbox.digest().endsWith("no mail"));
}

test("test_the_mock_stands_in_and_graph_pages_through_the_delta_and_the_meetings", async () => {
  const notes: string[] = [];
  const brain = new FakeBrain(
    summed(
      ["Báo giá 285tr/máy", true, ""],
      ["Hà xin giảm 5%", false, "Trả lời báo giá"],
      ["Lịch nghỉ Tết", false, ""],
      ["Lỗi xuất PDF", true, ""],
    ),
  );
  const now = (): Date => new Date(2026, 10, 16, 8);
  const root = temporaryFolder();
  const inbox = new Inbox(root, brain, (t) => notes.push(t), { now });
  await assert.rejects(inboxCommand(inbox, ""), InboxError);
  assert.ok((await inboxCommand(inbox, "mock")).includes("mock mailbox"));
  assert.ok((await inboxCommand(inbox, "")).startsWith("inbox since the start: 4 mail in 3 conv"));
  const again = new Inbox(root, brain, (t) => notes.push(t), { now });
  const reply = {
    thread: "quote",
    subject: "RE: Báo giá",
    sender: "Lê Minh <minh@x>",
    received: "2026-11-16T00:30:00Z",
    body: "Giảm 3% nếu xác nhận.",
  };
  writeFileSync(path.join(root, "inbox-mock", "005.json"), JSON.stringify(reply), "utf-8");
  brain.queue(summed(["Minh giảm 3%", true, "Trả lời đề nghị giảm 5%"]));
  await inboxCommand(again, "");
  const last = notes.at(-1) as string;
  assert.ok(last.includes("2 earlier in this conversation") && last.includes("Hà xin giảm 5%"));
  assert.ok((await inboxCommand(again, "outlook client-1 tenant-1")).includes("saved"));
  assert.ok(again.digest().endsWith("no mail"));
  assert.ok((await inboxCommand(again, "off")).includes("off"));
  const saved = JSON.parse(readFileSync(path.join(root, "inbox.json"), "utf-8"));
  assert.deepEqual(
    [saved.mailboxes.outlook.clientId, saved.mailboxes.mock, saved.on],
    ["client-1", undefined, false],
  );
  const graphMessage = (i: string): Record<string, unknown> => ({
    id: i,
    conversationId: "AAQ=",
    subject: "Hi",
    receivedDateTime: "2026-11-15T03:00:00Z",
    from: { emailAddress: { name: "Minh", address: "m@x" } },
    toRecipients: [{ emailAddress: { address: "me@x" } }],
    ccRecipients: [{ emailAddress: { address: "boss@x" } }],
    body: { contentType: "text", content: `body ${i}` },
  });
  const pages: Record<string, unknown>[] = [
    {
      value: [graphMessage("1"), { id: "gone", "@removed": { reason: "deleted" } }],
      "@odata.nextLink": "next",
    },
    { value: [graphMessage("2")], "@odata.deltaLink": "delta-1" },
    { value: [], "@odata.deltaLink": "delta-2" },
    { value: [graphMessage("1")] },
  ];
  const calls: string[] = [];
  const get = async (url: string): Promise<Record<string, unknown>> => {
    calls.push(url);
    return pages.shift() as Record<string, unknown>;
  };
  const outlookSource = new OutlookSource(get, () => new Date(Date.UTC(2026, 10, 16, 9)));
  const { mails, cursor } = await outlookSource.changes(null);
  assert.deepEqual(
    mails.map((served) => served.id),
    ["1", "2"],
  );
  assert.equal(cursor, "delta-1");
  assert.deepEqual(
    mails[0],
    mail("1", "AAQ=", "Hi", "Minh <m@x>", "2026-11-15T03:00:00Z", "body 1", "to: me@x; cc: boss@x"),
  );
  assert.ok(calls[0]?.includes("/me/mailFolders/inbox/messages/delta?") && calls[1] === "next");
  assert.ok(calls[0]?.includes("$filter=receivedDateTime+ge+2026-11-13T09:00:00Z"));
  assert.deepEqual(await outlookSource.changes("delta-1"), { mails: [], cursor: "delta-2" });
  assert.equal(calls[2], "delta-1");
  assert.deepEqual(
    (await outlookSource.thread("AAQ=")).map((served) => served.id),
    ["1"],
  );
  assert.ok(calls[3]?.includes("/me/messages?$filter=conversationId%20eq%20%27AAQ%3D%27"));
  await graphSourceReadsTheMeetingsOfADay();
});

async function graphSourceReadsTheMeetingsOfADay(): Promise<void> {
  const calls: string[] = [];
  const times = {
    start: { dateTime: "2026-11-16T02:30:00.0000000", timeZone: "UTC" },
    end: { dateTime: "2026-11-16T03:00:00.0000000", timeZone: "UTC" },
  };
  const get = async (url: string): Promise<Record<string, unknown>> => {
    calls.push(url);
    return {
      value: [
        { subject: "Standup", location: { displayName: "Teams" }, isAllDay: false, ...times },
        { subject: "Dropped", isCancelled: true, ...times },
      ],
    };
  };
  const day = new Date(Date.UTC(2026, 10, 16));
  const meetings = await new OutlookSource(get).events(day, new Date(day.getTime() + 86_400_000));
  assert.deepEqual(meetings, [
    {
      start: "2026-11-16T02:30:00Z",
      end: "2026-11-16T03:00:00Z",
      subject: "Standup",
      where: "Teams",
      allDay: false,
    },
  ]);
  assert.ok(
    calls[0]?.includes(
      "/me/calendarView?startDateTime=2026-11-16T00%3A00%3A00Z&endDateTime=2026-11-17",
    ),
  );
}

test("test_the_inbox_tools_read_through_an_mcp_server_and_the_digest_opens_with_the_meetings", async () => {
  const tmp = temporaryFolder();
  const notes: string[] = [];
  const brain = new FakeBrain(
    summed(...Array.from({ length: 4 }, () => ["s", false, ""] as [string, boolean, string])),
  );
  const home = path.join(tmp, "home");
  mkdirSync(home);
  const outlook = { clientId: "c", tenantId: "t", owner: MOCK_OWNER };
  writeFileSync(path.join(home, "inbox.json"), JSON.stringify({ mailboxes: { outlook } }), "utf-8");
  const folder = path.join(home, "inbox-mock");
  const open = (): Inbox =>
    new Inbox(home, brain, (t) => notes.push(t), {
      now: () => new Date(2026, 10, 16, 8),
      sources: { outlook: new MockSource(folder) },
    });
  const withMcp = (mcp: McpServer): Inbox => {
    const file = path.join(home, "inbox.json");
    writeFileSync(
      file,
      JSON.stringify({ ...JSON.parse(readFileSync(file, "utf-8")), mcp }),
      "utf-8",
    );
    return open();
  };
  let inbox = open();
  const script = path.join(import.meta.dirname, "support", "mailbox_server.ts");

  new MockSource(folder).seed(new Date(2026, 10, 16, 8));
  await inbox.sync();
  let handlers = Object.fromEntries(inbox.desk.tools().map((f) => [f.name, f.handler]));
  const names = Object.keys(handlers);
  assert.deepEqual(names, ["inbox_list", "inbox_read", "inbox_calendar"]);
  assert.ok((await handlers.inbox_read?.({ n: 4 }))?.includes("file trắng"));
  assert.ok((await handlers.inbox_calendar?.({}))?.includes("09:30-10:00 · Họp đầu ngày"));

  const there = path.join(tmp, "server");
  cpSync(path.join(tmp, "home", "inbox-mock"), there, { recursive: true });
  const served = JSON.parse(readFileSync(path.join(there, "004.json"), "utf-8"));
  writeFileSync(
    path.join(there, "004.json"),
    JSON.stringify({ ...served, body: "as the server has it" }),
    "utf-8",
  );
  const day = [{ start: "11:00", end: "11:30", subject: "Server standup" }];
  writeFileSync(path.join(there, "calendar", "day.json"), JSON.stringify(day), "utf-8");
  inbox = withMcp({ command: process.execPath, args: [script, there] });
  handlers = Object.fromEntries(inbox.desk.tools().map((f) => [f.name, f.handler]));
  assert.deepEqual(
    inbox.desk.tools().map((f) => f.name),
    names,
  );
  const read = (await handlers.inbox_read?.({ n: 4 })) as string;
  assert.ok(read.includes("as the server has it") && !read.includes("file trắng"));
  assert.ok(read.includes("bao.tran@khachhang.example") && read.includes("to: you@hrst.example"));
  assert.ok((await handlers.inbox_calendar?.({}))?.includes("11:00-11:30 · Server standup"));
  assert.ok(!notes.some((n) => n.includes("MCP")));

  inbox = withMcp({ command: process.execPath, args: ["-e", "process.exit(1)"] });
  handlers = Object.fromEntries(inbox.desk.tools().map((f) => [f.name, f.handler]));
  assert.ok((await handlers.inbox_read?.({ n: 4 }))?.includes("file trắng"));
  assert.ok((await handlers.inbox_calendar?.({}))?.includes("09:30-10:00 · Họp đầu ngày"));
  assert.equal(notes.filter((n) => n.includes("the MCP server did not answer")).length, 1);
  await theDigestOpensWithTheDaysMeetings();
});

async function theDigestOpensWithTheDaysMeetings(): Promise<void> {
  class Calendar extends ScriptedMailSource {
    broken = false;

    override async events(start: Date, end: Date): Promise<Meeting[]> {
      if (this.broken) throw new InboxError("HTTP 403");
      assert.equal(end.getTime() - start.getTime(), 86_400_000);
      assert.equal(start.getHours(), 0);
      return [
        {
          start: "2026-11-16T02:30:00Z",
          end: "2026-11-16T03:00:00Z",
          subject: "Standup",
          where: "Teams",
          allDay: false,
        },
        {
          start: "2026-11-16T00:00:00Z",
          end: "2026-11-17T00:00:00Z",
          subject: "Company day",
          where: "",
          allDay: true,
        },
      ];
    }
  }
  const localTime = (instant: string): string => {
    const moment = new Date(instant);
    return `${String(moment.getHours()).padStart(2, "0")}:${String(moment.getMinutes()).padStart(2, "0")}`;
  };
  const box = new Calendar();
  const notes: string[] = [];
  let clock = new Date(2026, 10, 16, 9, 5);
  const brain = new FakeBrain(summed(["Office closed", false, ""]));
  const inbox = new Inbox(homeWith(["mock"]), brain, (t) => notes.push(t), {
    sources: { mock: box },
    now: (): Date => clock,
  });

  await inbox.tick();
  const standup = `${localTime("2026-11-16T02:30:00Z")}-${localTime("2026-11-16T03:00:00Z")} · Standup · Teams`;
  assert.deepEqual(notes, [
    `daily digest · today's calendar: 2 meetings\n• ${standup}\n• all day · Company day`,
  ]);
  clock = new Date(2026, 10, 17, 8);
  box.inbox = [NOTICE];
  box.broken = true;
  await inbox.tick();
  clock = new Date(2026, 10, 17, 9, 5);
  await inbox.tick();
  assert.ok(
    (notes.at(-1) as string).startsWith(
      "daily digest · today's calendar: not available (HTTP 403)\ninbox since 16/11 09:05: 1 mail",
    ),
  );
}

test("test_graph_auth_signs_in_with_pkce_refreshes_and_ends_with_the_mailbox_changed", async () => {
  const secrets = tmpSecrets();
  const claims = Buffer.from(JSON.stringify({ preferred_username: "me@x" })).toString("base64url");
  const sent: [string, string][] = [];
  const answers = [
    { access_token: "at1", refresh_token: "rt1", expires_in: 0, id_token: `h.${claims}.s` },
    { access_token: "at2", expires_in: 3600 },
  ];
  const http = (async (url: string, init: RequestInit) => {
    sent.push([url, String(init.body)]);
    return new Response(JSON.stringify(answers.shift()));
  }) as unknown as typeof fetch;
  let opened = "";
  const open = async (url: string): Promise<void> => {
    opened = url;
    const query = new URL(url).searchParams;
    const port = new URL(query.get("redirect_uri") as string).port;
    setTimeout(() => {
      fetch(`http://127.0.0.1:${port}/?code=x&state=${query.get("state")}`).catch(() => {});
    }, 10);
  };
  const auth = new GraphAuth(secrets, "client-1", "tenant-1", { fetchFn: http, openUrl: open });
  assert.equal(await auth.login(), "me@x");
  const query = new URL(opened).searchParams;
  assert.ok(opened.startsWith("https://login.microsoftonline.com/tenant-1/oauth2/v2.0/authorize?"));
  assert.ok(/^http:\/\/localhost:\d+$/.test(query.get("redirect_uri") as string));
  assert.equal(query.get("client_id"), "client-1");
  assert.equal(query.get("response_type"), "code");
  assert.equal(query.get("code_challenge_method"), "S256");
  assert.equal(query.get("scope"), "openid profile offline_access Mail.Read Calendars.Read");
  const body = new URLSearchParams(sent[0]?.[1]);
  assert.ok(sent[0]?.[0].endsWith("/tenant-1/oauth2/v2.0/token"));
  assert.equal(body.get("grant_type"), "authorization_code");
  assert.equal(body.get("code"), "x");
  assert.equal(body.get("redirect_uri"), query.get("redirect_uri"));
  const verifier = body.get("code_verifier") as string;
  assert.equal(
    createHash("sha256").update(verifier).digest("base64url"),
    query.get("code_challenge"),
  );
  assert.equal(body.get("scope"), "openid profile offline_access Mail.Read");
  assert.equal(JSON.parse(secrets.get("outlook.oauth") as string).refresh_token, "rt1");
  const later = new GraphAuth(secrets, "client-1", "tenant-1", { fetchFn: http, openUrl: open });
  assert.equal(await later.token(), "at2");
  assert.ok(sent[1]?.[1].includes("refresh_token=rt1"));
  assert.equal(
    new URLSearchParams(sent[1]?.[1]).get("scope"),
    "openid profile offline_access Mail.Read",
  );
  await graphAuthSaysWhenMicrosoftAnswersWithSomethingThatIsNotJson();
  const provider = microsoft();
  const root = temporaryFolder();
  const inbox = new Inbox(root, new FakeBrain(summedWithCost()), () => {}, {
    signIn: provider.signIn,
  });
  await inboxCommand(inbox, "outlook a t");
  const login = inboxCommand(inbox, "login");
  await provider.opened;
  provider.arrive();
  assert.match(await login, /signed in to Microsoft as me@x/);
  assert.equal(await provider.auths.at(-1)?.token(), "at");
  await inboxCommand(inbox, "outlook b c");
  await assert.rejects(provider.auths.at(-1)?.token() as Promise<string>, /not signed in/);
  await aSignInThatEndsAfterTheMailboxChangedSavesNothing();
});

async function graphAuthSaysWhenMicrosoftAnswersWithSomethingThatIsNotJson(): Promise<void> {
  const http = (async () =>
    new Response("<html>bad gateway</html>", { status: 502 })) as unknown as typeof fetch;
  const open = async (url: string): Promise<void> => {
    const query = new URL(url).searchParams;
    const port = new URL(query.get("redirect_uri") as string).port;
    setTimeout(
      () => fetch(`http://127.0.0.1:${port}/?code=x&state=${query.get("state")}`).catch(() => {}),
      10,
    );
  };
  const auth = new GraphAuth(tmpSecrets(), "c", "t", { fetchFn: http, openUrl: open });
  await assert.rejects(auth.login(), /Microsoft sign-in answered HTTP 502/);
}

async function aSignInThatEndsAfterTheMailboxChangedSavesNothing(): Promise<void> {
  const provider = microsoft();
  const root = temporaryFolder();
  const inbox = new Inbox(root, new FakeBrain(summedWithCost()), () => {}, {
    signIn: provider.signIn,
  });
  await inboxCommand(inbox, "outlook a t");
  const login = inboxCommand(inbox, "login");
  await provider.opened;
  await inboxCommand(inbox, "mock");
  provider.arrive();
  assert.match(await login, /changed during the sign-in/);
  assert.deepEqual(inbox.status().mailboxes, [{ kind: "mock", owner: MOCK_OWNER, error: "" }]);
  assert.equal(Secrets.inHome(root).get("outlook.oauth"), null);
}

const MAIL: Mail = {
  id: "a",
  thread: "t",
  subject: "Hello",
  sender: "Minh <m@x>",
  received: "2026-11-15T03:00:00Z",
  body: "hi",
  recipients: "",
};

function summedWithCost(costUsd = 0): BrainResult {
  const mails = [{ n: 1, summary: "A hello", needsReply: false, story: "" }];
  return newBrainResult({ sessionId: "s", text: "", structured: { mails }, costUsd });
}

interface Scheduled {
  inbox: Inbox;
  notes: string[];
  after: (seconds: number) => void;
  root: string;
}

function scheduled(
  settings: object,
  box: ScriptedMailSource,
  brain = new FakeBrain(summedWithCost()),
  kind: MailboxKind | null = "mock",
): Scheduled {
  const root = homeWith(kind ? [kind] : [], settings);
  const notes: string[] = [];
  const clock = { at: new Date(2026, 10, 16, 8) };
  const inbox = new Inbox(root, brain, (t) => notes.push(t), {
    sources: { [kind ?? "mock"]: box },
    now: (): Date => clock.at,
  });
  const after = (seconds: number): void => {
    clock.at = new Date(clock.at.getTime() + seconds * 1000);
  };
  return { inbox, notes, after, root };
}

test("test_round_runs_once_per_interval_waits_and_says_a_failure_once", async () => {
  const box = new ScriptedMailSource();
  const { inbox, after } = scheduled({ intervalS: 60, digestAt: "23:59" }, box);
  await inbox.round();
  assert.equal(box.fetches, 1);
  after(59);
  await inbox.round();
  assert.equal(box.fetches, 1);
  after(1);
  await inbox.round();
  assert.equal(box.fetches, 2);
  await inbox.round();
  assert.equal(box.fetches, 2);
  const none = new ScriptedMailSource();
  await scheduled({ intervalS: 60 }, none, undefined, null).inbox.round();
  assert.equal(none.fetches, 0);
  const off = new ScriptedMailSource();
  await scheduled({ on: false }, off).inbox.round();
  assert.equal(off.fetches, 0);
  await roundSaysAFailureOnceUntilARoundWorks();
});

async function roundSaysAFailureOnceUntilARoundWorks(): Promise<void> {
  const box = new ScriptedMailSource();
  box.failureText = "Microsoft is down";
  const { inbox, notes, after } = scheduled({ intervalS: 60, digestAt: "23:59" }, box);
  await inbox.round();
  assert.deepEqual(notes, ["inbox: could not fetch mock: Microsoft is down"]);
  after(60);
  await inbox.round();
  assert.equal(box.fetches, 2);
  assert.equal(notes.length, 1);
  box.failureText = "the token expired";
  after(60);
  await inbox.round();
  assert.equal(notes.length, 2);
  assert.equal(notes[1], "inbox: could not fetch mock: the token expired");
  box.failureText = "";
  box.inbox = [MAIL];
  after(60);
  await inbox.round();
  assert.equal(notes.length, 3);
  box.failureText = "the token expired";
  after(60);
  await inbox.round();
  assert.equal(notes.length, 4);
}

test("test_ready_the_cost_line_and_switching_mailboxes", async () => {
  const root = temporaryFolder();
  const make = (): Inbox =>
    new Inbox(root, new FakeBrain(), () => {}, { now: () => new Date(2026, 10, 16) });
  const inbox = make();
  assert.equal(inbox.ready(), false);
  await inboxCommand(inbox, "mock");
  assert.equal(inbox.ready(), true);
  assert.equal(make().ready(), true);
  await theCostLineRoundsHalfToEven();
  await switchingMailboxesWaitsForTheFetchInFlight();
});

async function theCostLineRoundsHalfToEven(): Promise<void> {
  const box = new ScriptedMailSource();
  box.inbox = [MAIL];
  const { inbox } = scheduled({}, box, new FakeBrain(summedWithCost(0.0625)));
  const reply = await inboxCommand(inbox, "");
  assert.ok(reply.endsWith("(model cost of the inbox so far: $0.062)"), reply);
  assert.equal(inbox.status().costUsd, 0.0625);
}

async function switchingMailboxesWaitsForTheFetchInFlight(): Promise<void> {
  const box = new Slow();
  box.inbox = [MAIL];
  const { inbox } = scheduled({}, box, undefined, "outlook");
  const fetching = inbox.sync();
  await box.entered.promise;
  const switching = inboxCommand(inbox, "outlook c t");
  box.release.resolve();
  await fetching;
  await switching;
  assert.ok(inbox.digest().endsWith("no mail"), inbox.digest());
  await inbox.sync();
  assert.equal(box.cursors.at(-1), null);
}

class Slow extends ScriptedMailSource {
  readonly entered = Promise.withResolvers<void>();
  readonly release = Promise.withResolvers<void>();

  override async changes(cursor: string | null): Promise<MailChanges> {
    this.entered.resolve();
    await this.release.promise;
    return super.changes(cursor);
  }
}

interface PretendMicrosoft {
  signIn: (kind: "outlook" | "gmail", secrets: Secrets, box: MailboxConfig) => GraphAuth;
  opened: Promise<void>;
  arrive: () => void;
  auths: GraphAuth[];
}

function microsoft(): PretendMicrosoft {
  const claims = Buffer.from(JSON.stringify({ preferred_username: "me@x" })).toString("base64url");
  const answer = {
    access_token: "at",
    refresh_token: "rt",
    expires_in: 3600,
    id_token: `h.${claims}.s`,
  };
  const http = (async () => new Response(JSON.stringify(answer))) as unknown as typeof fetch;
  const opened = Promise.withResolvers<void>();
  const arrive = Promise.withResolvers<void>();
  const open = async (url: string): Promise<void> => {
    const query = new URL(url).searchParams;
    const port = new URL(query.get("redirect_uri") as string).port;
    opened.resolve();
    void arrive.promise.then(() =>
      fetch(`http://127.0.0.1:${port}/?code=x&state=${query.get("state")}`).catch(() => {}),
    );
  };
  const auths: GraphAuth[] = [];
  const signIn = (_kind: "outlook" | "gmail", secrets: Secrets, box: MailboxConfig): GraphAuth => {
    const auth = new GraphAuth(secrets, box.clientId, box.tenantId, {
      fetchFn: http,
      openUrl: open,
    });
    auths.push(auth);
    return auth;
  };
  return { signIn, opened: opened.promise, arrive: arrive.resolve, auths };
}

class FlakyHistory extends ScriptedMailSource {
  isDown: boolean = true;

  override async changes(cursor: string | null): Promise<MailChanges> {
    this.cursors.push(cursor);
    return { mails: this.inbox, cursor: "c1" };
  }

  override async thread(thread: string): Promise<Mail[]> {
    if (this.isDown && thread === "q") throw new InboxError("HTTP 503");
    return super.thread(thread);
  }
}

test("test_the_cursor_waits_for_the_history_of_a_new_conversation", async () => {
  const box = new FlakyHistory();
  box.inbox = [OFFER, NOTICE];
  box.history = { q: [QUOTE, OFFER] };
  const notes: string[] = [];
  const brain = new FakeBrain(summed(["Office closed", false, ""]));
  const inbox = new Inbox(homeWith(["mock"]), brain, (t) => notes.push(t), {
    sources: { mock: box },
    now: (): Date => new Date(2026, 10, 16, 8),
  });

  assert.equal(await inbox.sync(), 1, "the other conversation is not held back");
  assert.equal(notes[0], "inbox: could not fetch mock: HTTP 503");
  box.isDown = false;
  brain.queue(summed(["Minh offers 3% off", true, "Answers the 285m quote"]));
  assert.equal(await inbox.sync(), 1);
  assert.deepEqual(box.cursors, [null, null]);
  assert.ok(notes.at(-1)?.includes("1 earlier in this conversation"), notes.at(-1));
  await inbox.sync();
  assert.equal(box.cursors.at(-1), "c1");
});

test("test_a_broken_mcp_secret_is_said_and_the_stored_mail_is_read", async () => {
  const box = new ScriptedMailSource();
  box.inbox = [NOTICE];
  const root = homeWith(["outlook"], { mcp: { url: "http://127.0.0.1:1/" } });
  Secrets.inHome(root).set("inbox.mcp_headers", "not json");
  const notes: string[] = [];
  const brain = new FakeBrain(summed(["Office closed", false, ""]));
  const inbox = new Inbox(root, brain, (t) => notes.push(t), { sources: { outlook: box } });
  await inbox.sync();

  const read: string | undefined = await inbox.desk.tools()[1]?.handler({ n: 1 });
  assert.ok(read?.includes("office closed"), read);
  assert.ok(notes.at(-1)?.startsWith("inbox: the MCP server did not answer (SyntaxError"));
});

test("test_two_calls_that_find_the_token_expired_refresh_it_once", async () => {
  const secrets = tmpSecrets({
    "outlook.oauth": JSON.stringify({ access_token: "old", refresh_token: "rt", expires_at: 0 }),
  });
  let calls: number = 0;
  const http = (async () => {
    calls += 1;
    return new Response(JSON.stringify({ access_token: "new", expires_in: 3600 }));
  }) as unknown as typeof fetch;
  const auth = new GraphAuth(secrets, "c", "t", { fetchFn: http });
  assert.deepEqual(await Promise.all([auth.token(), auth.token()]), ["new", "new"]);
  assert.equal(calls, 1);
});
