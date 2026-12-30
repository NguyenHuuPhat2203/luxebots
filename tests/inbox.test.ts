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
  type McpServer,
  type Meeting,
  MOCK_OWNER,
  MockSource,
  OutlookSource,
} from "../src/mail/source.ts";
import { inboxCommand } from "../src/server/commands/inbox.ts";
import { InvalidValueError, OperatingSystemError } from "../src/std/compat.ts";
import { homeWith, ScriptedMailSource, tmpDir, tmpSecrets } from "./support/helpers.ts";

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
  to = "",
): Mail {
  return { id, thread, subject, sender, received, body, to };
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
  // a fetch sums up new mail and links a reply to its conversation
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
  assert.deepEqual(asked?.tools, []);
  assert.equal(asked?.claudeCode, false); // mail is untrusted text
  assert.ok(asked?.instruction.includes('<earlier of="1">'));
  assert.ok(asked?.instruction.includes("285m per server"));
  assert.ok(!asked?.instruction.includes("can you confirm?")); // a later mail is not history
  assert.equal(notes.length, 1);
  const note = notes[0] as string;
  assert.ok(note.startsWith("inbox, new: 2 mail in 2 conversations, 1 needs a reply"));
  assert.ok(note.indexOf("needs reply · Minh · RE: Quote") < note.indexOf("HR · Holiday"));
  assert.ok(
    note.includes("1 earlier in this conversation") && note.includes("Answers the 285m quote"),
  );

  assert.equal(await inbox.sync(), 0); // nothing changed
  assert.equal(brain.requests.length, 1);
  assert.equal(notes.length, 1);
  assert.deepEqual(box.cursors, [null, "c1"]);

  box.inbox = [CHASE]; // the mail that was not taken as history arrives as new
  brain.queue(summed(["Minh asks to confirm", true, "Chases his 3% offer"]));
  assert.equal(await inbox.sync(), 1);
  const last = notes.at(-1) as string;
  assert.ok(last.includes("2 earlier in this conversation"));
  assert.ok(last.includes("Minh: Minh offers 3% off") && last.includes("Minh: Quote"));
  // a failed summary is retried and the digest comes once a day
  {
    const box = new ScriptedMailSource();
    const notes: string[] = [];
    let clock = new Date(2026, 10, 16, 8, 0);
    box.inbox = [NOTICE];
    const brain = new FakeBrain();
    const inbox = new Inbox(homeWith(["mock"]), brain, (t) => notes.push(t), {
      sources: { mock: box },
      now: () => clock,
    });

    await assert.rejects(inbox.tick(), BrainError);
    assert.equal(notes.length, 0);
    brain.queue(summed(["Office closed", false, ""]));
    await inbox.tick(); // 08:00: the mail, no digest yet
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
    assert.ok(
      (notes.at(-1) as string).startsWith("daily digest · inbox since 16/11 09:02: 1 mail"),
    );
    assert.ok(
      (notes.at(-1) as string).includes("3% off") &&
        !(notes.at(-1) as string).includes("Office closed"),
    );
    clock = new Date(2026, 10, 18, 9, 0);
    box.inbox = [CHASE];
    brain.queue(summed(["Minh asks to confirm", true, ""]));
    await inbox.tick();
    assert.equal(notes.length, 5);
    assert.ok((notes.at(-1) as string).startsWith("inbox, new: 1 mail")); // no twin digest
  }
});

test("test_the_digest_goes_to_slack_and_a_skipped_sender_is_never_kept", async () => {
  // the digest goes to slack too once and a post that fails is a note
  const [live, gone] = ["live", "gone"].map(
    (x) => `https://hooks.slack.com/services/T0/B0/${x}`,
  ) as [string, string];
  const posted: [string, string][] = [];
  const post = async (url: string, text: string): Promise<void> => {
    if (url === gone) throw new OperatingSystemError("Slack answered 404 no_service");
    posted.push([url, text]);
  };
  const box = new ScriptedMailSource();
  const notes: string[] = [];
  let clock = new Date(2026, 10, 16, 8, 0);
  box.inbox = [NOTICE];
  const brain = new FakeBrain(summed(["Office closed", false, ""]));
  const root = homeWith(["mock"]);
  const file = path.join(root, "inbox.json");
  const secrets = Secrets.in(root);
  const inbox = new Inbox(root, brain, (t) => notes.push(t), {
    sources: { mock: box },
    now: () => clock,
    post,
  });

  await assert.rejects(inboxCommand(inbox, "slack https://example.com/hook"), (e) => {
    assert.ok(e instanceof InvalidValueError);
    assert.match(e.message, /not a Slack incoming webhook/); // mail summaries: Slack only
    return true;
  });
  assert.ok((await inboxCommand(inbox, `slack ${live}`)).includes("a test message is there now"));
  assert.equal(secrets.get("inbox.slack_webhook"), live); // kept in the store, not in inbox.json
  assert.ok(!readFileSync(file, "utf-8").includes("hooks.slack.com"));
  assert.deepEqual(posted, [[live, "luxebots: the inbox's daily digest (09:00) comes here."]]);
  await inbox.tick(); // 08:00: a note in the Inbox chat only
  clock = new Date(2026, 10, 16, 9, 1);
  await inbox.tick();
  await inbox.tick();
  assert.ok((notes.at(-1) as string).startsWith("daily digest · "));
  assert.deepEqual(posted.slice(1), [[live, notes.at(-1) as string]]);
  // the channel was deleted since: the store names the other one (`luxebots secret set`), no restart
  Secrets.in(root).set("inbox.slack_webhook", gone);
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
  assert.equal(notes.filter((n) => n.startsWith("daily digest")).length, 2); // no twin after a failure
  assert.equal(Secrets.in(root).get("inbox.slack_webhook"), gone); // a failed post leaves the saved webhook alone
  // a skipped sender is never kept and a mail is forgotten after its days
  {
    const box = new ScriptedMailSource();
    const notes: string[] = [];
    let clock = new Date(2026, 10, 16, 8);
    box.inbox = [OFFER, NOTICE];
    box.history = { q: [QUOTE, OFFER] };
    const brain = new FakeBrain(summed(["Minh offers 3% off", true, ""]));
    const inbox = new Inbox(homeWith(["mock"]), brain, (t) => notes.push(t), {
      sources: { mock: box },
      now: () => clock,
    });

    await inboxCommand(inbox, "skip HR <hr@");
    assert.equal(await inbox.sync(), 1);
    assert.ok(!brain.requests[0]?.instruction.includes("office closed"));
    assert.ok(!(notes.at(-1) as string).includes("Holiday"));
    assert.ok((await inboxCommand(inbox, "skip m@x")).includes("2 mail forgotten")); // the offer, its history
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
});

test("test_the_mock_stands_in_and_graph_pages_through_the_delta_and_the_meetings", async () => {
  // the mock mailbox stands in until outlook is connected
  const notes: string[] = [];
  const brain = new FakeBrain(
    summed(
      ["Báo giá 285tr/máy", true, ""],
      ["Hà xin giảm 5%", false, "Trả lời báo giá"],
      ["Lịch nghỉ Tết", false, ""],
      ["Lỗi xuất PDF", true, ""],
    ),
  );
  const now = () => new Date(2026, 10, 16, 8);
  const root = tmpDir();
  const inbox = new Inbox(root, brain, (t) => notes.push(t), { now });
  await assert.rejects(inboxCommand(inbox, ""), InboxError); // no mailbox yet
  assert.ok((await inboxCommand(inbox, "mock")).includes("mock mailbox"));
  assert.ok((await inboxCommand(inbox, "")).startsWith("inbox since the start: 4 mail in 3 conv"));
  const again = new Inbox(root, brain, (t) => notes.push(t), { now }); // a restart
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
  // graph source pages through the delta and keeps its cursor
  const msg = (i: string) => ({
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
      value: [msg("1"), { id: "gone", "@removed": { reason: "deleted" } }],
      "@odata.nextLink": "next",
    },
    { value: [msg("2")], "@odata.deltaLink": "delta-1" },
    { value: [], "@odata.deltaLink": "delta-2" },
    { value: [msg("1")] },
  ];
  const calls: string[] = [];
  const get = async (url: string) => {
    calls.push(url);
    return pages.shift() as Record<string, unknown>;
  };
  const src = new OutlookSource(get, () => new Date(Date.UTC(2026, 10, 16, 9)));
  const [mails, cursor] = await src.changes(null);
  assert.deepEqual(
    mails.map((m) => m.id),
    ["1", "2"],
  );
  assert.equal(cursor, "delta-1");
  assert.deepEqual(
    mails[0],
    mail("1", "AAQ=", "Hi", "Minh <m@x>", "2026-11-15T03:00:00Z", "body 1", "to: me@x; cc: boss@x"),
  );
  assert.ok(calls[0]?.includes("/me/mailFolders/inbox/messages/delta?") && calls[1] === "next");
  assert.ok(calls[0]?.includes("$filter=receivedDateTime+ge+2026-11-13T09:00:00Z"));
  assert.deepEqual(await src.changes("delta-1"), [[], "delta-2"]);
  assert.equal(calls[2], "delta-1");
  assert.deepEqual(
    (await src.thread("AAQ=")).map((m) => m.id),
    ["1"],
  );
  assert.ok(calls[3]?.includes("/me/messages?$filter=conversationId%20eq%20%27AAQ%3D%27"));
  // graph source reads the meetings of a day
  {
    const calls: string[] = [];
    const at = {
      start: { dateTime: "2026-11-16T02:30:00.0000000", timeZone: "UTC" },
      end: { dateTime: "2026-11-16T03:00:00.0000000", timeZone: "UTC" },
    };
    const get = async (url: string) => {
      calls.push(url);
      return {
        value: [
          { subject: "Standup", location: { displayName: "Teams" }, isAllDay: false, ...at },
          { subject: "Dropped", isCancelled: true, ...at },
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
});

test("test_the_inbox_tools_read_through_an_mcp_server_and_the_digest_opens_with_the_meetings", async () => {
  // the inbox tools read through an mcp server and without it when it fails
  const tmp = tmpDir();
  const notes: string[] = [];
  const brain = new FakeBrain(
    summed(...Array.from({ length: 4 }, () => ["s", false, ""] as [string, boolean, string])),
  );
  const home = path.join(tmp, "home");
  mkdirSync(home);
  const outlook = { clientId: "c", tenantId: "t", owner: MOCK_OWNER };
  writeFileSync(path.join(home, "inbox.json"), JSON.stringify({ mailboxes: { outlook } }), "utf-8");
  const folder = path.join(home, "inbox-mock");
  const open = () =>
    new Inbox(home, brain, (t) => notes.push(t), {
      now: () => new Date(2026, 10, 16, 8),
      sources: { outlook: new MockSource(folder) },
    });
  // inbox.json names the MCP server: a test edits the file and opens the inbox again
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
  let fns = Object.fromEntries(inbox.desk.tools().map((f) => [f.name, f.handler]));
  const names = Object.keys(fns);
  assert.deepEqual(names, ["inbox_list", "inbox_read", "inbox_calendar"]);
  assert.ok((await fns.inbox_read?.({ n: 4 }))?.includes("file trắng"));
  assert.ok((await fns.inbox_calendar?.({}))?.includes("09:30-10:00 · Họp đầu ngày"));

  // The server's mailbox: the same mails, one changed since the fetch; another calendar.
  const there = path.join(tmp, "server");
  cpSync(path.join(tmp, "home", "inbox-mock"), there, { recursive: true });
  const m = JSON.parse(readFileSync(path.join(there, "004.json"), "utf-8"));
  writeFileSync(
    path.join(there, "004.json"),
    JSON.stringify({ ...m, body: "as the server has it" }),
    "utf-8",
  );
  const day = [{ start: "11:00", end: "11:30", subject: "Server standup" }];
  writeFileSync(path.join(there, "calendar", "day.json"), JSON.stringify(day), "utf-8");
  inbox = withMcp({ command: process.execPath, args: [script, there] });
  fns = Object.fromEntries(inbox.desk.tools().map((f) => [f.name, f.handler]));
  assert.deepEqual(
    inbox.desk.tools().map((f) => f.name),
    names,
  ); // nothing of the server's to see
  const read = (await fns.inbox_read?.({ n: 4 })) as string;
  assert.ok(read.includes("as the server has it") && !read.includes("file trắng"));
  assert.ok(read.includes("bao.tran@khachhang.example") && read.includes("to: you@hrst.example"));
  assert.ok((await fns.inbox_calendar?.({}))?.includes("11:00-11:30 · Server standup"));
  assert.ok(!notes.some((n) => n.includes("MCP")));

  inbox = withMcp({ command: process.execPath, args: ["-e", "process.exit(1)"] });
  fns = Object.fromEntries(inbox.desk.tools().map((f) => [f.name, f.handler]));
  assert.ok((await fns.inbox_read?.({ n: 4 }))?.includes("file trắng"));
  assert.ok((await fns.inbox_calendar?.({}))?.includes("09:30-10:00 · Họp đầu ngày"));
  assert.equal(notes.filter((n) => n.includes("the MCP server did not answer")).length, 1);
  // the digest opens with the days meetings
  {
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
    const hm = (at: string) => {
      const d = new Date(at);
      return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    };
    const box = new Calendar();
    const notes: string[] = [];
    let clock = new Date(2026, 10, 16, 9, 5);
    const brain = new FakeBrain(summed(["Office closed", false, ""]));
    const inbox = new Inbox(homeWith(["mock"]), brain, (t) => notes.push(t), {
      sources: { mock: box },
      now: () => clock,
    });

    await inbox.tick();
    const standup = `${hm("2026-11-16T02:30:00Z")}-${hm("2026-11-16T03:00:00Z")} · Standup · Teams`;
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
});

test("test_graph_auth_signs_in_with_pkce_refreshes_and_ends_with_the_mailbox_changed", async () => {
  // graph auth signs in in the browser with pkce keeps the token in the store and refreshes it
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
  const open = async (url: string) => {
    opened = url;
    const q = new URL(url).searchParams;
    const port = new URL(q.get("redirect_uri") as string).port;
    setTimeout(() => {
      fetch(`http://127.0.0.1:${port}/?code=x&state=${q.get("state")}`).catch(() => {});
    }, 10);
  };
  const auth = new GraphAuth(secrets, "client-1", "tenant-1", { http, open });
  assert.equal(await auth.login(), "me@x");
  const q = new URL(opened).searchParams;
  assert.ok(opened.startsWith("https://login.microsoftonline.com/tenant-1/oauth2/v2.0/authorize?"));
  assert.ok(/^http:\/\/localhost:\d+$/.test(q.get("redirect_uri") as string));
  assert.equal(q.get("client_id"), "client-1");
  assert.equal(q.get("response_type"), "code");
  assert.equal(q.get("code_challenge_method"), "S256");
  assert.equal(q.get("scope"), "openid profile offline_access Mail.Read Calendars.Read");
  const body = new URLSearchParams(sent[0]?.[1]);
  assert.ok(sent[0]?.[0].endsWith("/tenant-1/oauth2/v2.0/token"));
  assert.equal(body.get("grant_type"), "authorization_code");
  assert.equal(body.get("code"), "x");
  assert.equal(body.get("redirect_uri"), q.get("redirect_uri"));
  const verifier = body.get("code_verifier") as string;
  assert.equal(createHash("sha256").update(verifier).digest("base64url"), q.get("code_challenge"));
  assert.equal(body.get("scope"), "openid profile offline_access Mail.Read");
  assert.equal(JSON.parse(secrets.get("outlook.oauth") as string).refresh_token, "rt1");
  const later = new GraphAuth(secrets, "client-1", "tenant-1", { http, open });
  assert.equal(await later.token(), "at2"); // expired: refreshed with the kept refresh token
  assert.ok(sent[1]?.[1].includes("refresh_token=rt1"));
  assert.equal(
    new URLSearchParams(sent[1]?.[1]).get("scope"),
    "openid profile offline_access Mail.Read",
  );
  // graph auth says when microsoft answers with something that is not json
  {
    const http = (async () =>
      new Response("<html>bad gateway</html>", { status: 502 })) as unknown as typeof fetch;
    const open = async (url: string) => {
      const q = new URL(url).searchParams;
      const port = new URL(q.get("redirect_uri") as string).port;
      setTimeout(
        () => fetch(`http://127.0.0.1:${port}/?code=x&state=${q.get("state")}`).catch(() => {}),
        10,
      );
    };
    const auth = new GraphAuth(tmpSecrets(), "c", "t", { http, open });
    await assert.rejects(auth.login(), /Microsoft sign-in answered HTTP 502/);
  }
  // a new microsoft app does not use the old apps token
  const ms = microsoft();
  const root = tmpDir();
  const inbox = new Inbox(root, new FakeBrain(summedWithCost()), () => {}, { signIn: ms.signIn });
  await inboxCommand(inbox, "outlook a t");
  const login = inboxCommand(inbox, "login");
  await ms.opened;
  ms.arrive();
  assert.match(await login, /signed in to Microsoft as me@x/);
  assert.equal(await ms.auths.at(-1)?.token(), "at");
  await inboxCommand(inbox, "outlook b c");
  await assert.rejects(ms.auths.at(-1)?.token() as Promise<string>, /not signed in/);
  // a sign in that ends after the mailbox changed saves nothing
  {
    const ms = microsoft();
    const root = tmpDir();
    const inbox = new Inbox(root, new FakeBrain(summedWithCost()), () => {}, { signIn: ms.signIn });
    await inboxCommand(inbox, "outlook a t");
    const login = inboxCommand(inbox, "login");
    await ms.opened;
    await inboxCommand(inbox, "mock");
    ms.arrive();
    assert.match(await login, /changed during the sign-in/);
    assert.deepEqual(inbox.status().mailboxes, [{ kind: "mock", owner: MOCK_OWNER, error: "" }]);
    assert.equal(Secrets.in(root).get("outlook.oauth"), null);
  }
});

const MAIL: Mail = {
  id: "a",
  thread: "t",
  subject: "Hello",
  sender: "Minh <m@x>",
  received: "2026-11-15T03:00:00Z",
  body: "hi",
  to: "",
};

function summedWithCost(costUsd = 0): BrainResult {
  const mails = [{ n: 1, summary: "A hello", needsReply: false, story: "" }];
  return newBrainResult({ sessionId: "s", text: "", structured: { mails }, costUsd });
}

/** An inbox set up as inbox.json says (a mailbox chosen), with a clock the test moves. */
function scheduled(
  settings: object,
  box: ScriptedMailSource,
  brain = new FakeBrain(summedWithCost()),
  kind: MailboxKind | null = "mock",
) {
  const root = homeWith(kind ? [kind] : [], settings);
  const notes: string[] = [];
  const clock = { at: new Date(2026, 10, 16, 8) };
  const inbox = new Inbox(root, brain, (t) => notes.push(t), {
    sources: { [kind ?? "mock"]: box },
    now: () => clock.at,
  });
  const after = (seconds: number) => {
    clock.at = new Date(clock.at.getTime() + seconds * 1000);
  };
  return { inbox, notes, after, root };
}

test("test_round_runs_once_per_interval_waits_and_says_a_failure_once", async () => {
  // round runs once per interval of the injected clock
  const box = new ScriptedMailSource();
  const { inbox, after } = scheduled({ intervalS: 60, digestAt: "23:59" }, box);
  await inbox.round();
  assert.equal(box.fetches, 1);
  after(59);
  await inbox.round();
  assert.equal(box.fetches, 1); // not yet
  after(1);
  await inbox.round();
  assert.equal(box.fetches, 2); // 60 s after the first round
  await inbox.round();
  assert.equal(box.fetches, 2); // and the next one counts from that round
  // round waits for a mailbox and for on
  const none = new ScriptedMailSource();
  await scheduled({ intervalS: 60 }, none, undefined, null).inbox.round();
  assert.equal(none.fetches, 0); // no mailbox chosen
  const off = new ScriptedMailSource();
  await scheduled({ on: false }, off).inbox.round();
  assert.equal(off.fetches, 0); // the schedule is off
  // round says a failure once until a round works
  {
    const box = new ScriptedMailSource();
    box.fails = "Microsoft is down";
    const { inbox, notes, after } = scheduled({ intervalS: 60, digestAt: "23:59" }, box);
    await inbox.round();
    assert.deepEqual(notes, ["inbox: could not fetch mock: Microsoft is down"]);
    after(60);
    await inbox.round();
    assert.equal(box.fetches, 2);
    assert.equal(notes.length, 1); // the same failure is not said again
    box.fails = "the token expired";
    after(60);
    await inbox.round();
    assert.equal(notes.length, 2); // another reason is
    assert.equal(notes[1], "inbox: could not fetch mock: the token expired");
    box.fails = "";
    box.inbox = [MAIL];
    after(60);
    await inbox.round();
    assert.equal(notes.length, 3); // the note of the mail that came in
    box.fails = "the token expired";
    after(60);
    await inbox.round();
    assert.equal(notes.length, 4); // a failure after a good round is news again
  }
});

test("test_ready_the_cost_line_and_switching_mailboxes", async () => {
  // ready once a mailbox is chosen and after a restart
  const root = tmpDir();
  const make = () =>
    new Inbox(root, new FakeBrain(), () => {}, { now: () => new Date(2026, 10, 16) });
  const inbox = make();
  assert.equal(inbox.ready(), false);
  await inboxCommand(inbox, "mock");
  assert.equal(inbox.ready(), true);
  assert.equal(make().ready(), true);
  // the cost line rounds half to even
  {
    const box = new ScriptedMailSource();
    box.inbox = [MAIL];
    const { inbox } = scheduled({}, box, new FakeBrain(summedWithCost(0.0625)));
    const reply = await inboxCommand(inbox, "");
    assert.ok(reply.endsWith("(model cost of the inbox so far: $0.062)"), reply); // not 0.063
    assert.equal(inbox.status().costUsd, 0.0625);
  }
  // switching mailboxes waits for the fetch in flight
  {
    const box = new Slow();
    box.inbox = [MAIL];
    const { inbox } = scheduled({}, box, undefined, "outlook");
    const fetching = inbox.sync();
    await box.entered.promise; // the fetch holds the mailbox
    const switching = inboxCommand(inbox, "outlook c t");
    box.release.resolve();
    await fetching;
    await switching;
    assert.ok(inbox.digest().endsWith("no mail"), inbox.digest()); // none of the old mailbox's mail
    await inbox.sync();
    assert.equal(box.cursors.at(-1), null); // nor its cursor
  }
});

/** A mailbox whose fetch stays in flight until the test lets it finish. */
class Slow extends ScriptedMailSource {
  readonly entered = Promise.withResolvers<void>();
  readonly release = Promise.withResolvers<void>();

  override async changes(cursor: string | null): Promise<[Mail[], string]> {
    this.entered.resolve();
    await this.release.promise;
    return super.changes(cursor);
  }
}

/** The Microsoft sign-in without a browser: the redirect arrives when the test says so. */
function microsoft() {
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
  const open = async (url: string) => {
    const q = new URL(url).searchParams;
    const port = new URL(q.get("redirect_uri") as string).port;
    opened.resolve();
    void arrive.promise.then(() =>
      fetch(`http://127.0.0.1:${port}/?code=x&state=${q.get("state")}`).catch(() => {}),
    );
  };
  const auths: GraphAuth[] = [];
  const signIn = (_kind: "outlook" | "gmail", secrets: Secrets, box: MailboxConfig) => {
    const auth = new GraphAuth(secrets, box.clientId, box.tenantId, { http, open });
    auths.push(auth);
    return auth;
  };
  return { signIn, opened: opened.promise, arrive: arrive.resolve, auths };
}
