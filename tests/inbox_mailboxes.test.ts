import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { BrainError, FakeBrain } from "../src/brains/brain.ts";
import { type BrainResult, newBrainResult } from "../src/core/domain.ts";
import { Secrets } from "../src/core/secrets.ts";
import { GoogleAuth } from "../src/mail/google.ts";
import { Inbox } from "../src/mail/inbox.ts";
import type { MailboxConfig } from "../src/mail/mailboxes.ts";
import type { OAuth } from "../src/mail/oauth.ts";
import { InboxError, type Mail, type Meeting, utcIso } from "../src/mail/source.ts";
import { inboxCommand } from "../src/server/commands/inbox.ts";
import { type Json, readJson } from "../src/std/compat.ts";
import { homeWith, ScriptedMailSource, tmpDir } from "./support/helpers.ts";

function summed(...mails: [string, boolean][]): BrainResult {
  const out = mails.map(([summary, needsReply], i) => ({
    n: i + 1,
    summary,
    needsReply: needsReply,
    story: "",
  }));
  return newBrainResult({ sessionId: "s", text: "", structured: { mails: out } });
}

const mail = (id: string, thread: string, sender: string, received: string, body = "hi"): Mail => ({
  id,
  thread,
  subject: `Subject of ${id}`,
  sender,
  received,
  body,
  to: "to: me@x",
});

const OUT = mail("o1", "to", "Minh <m@corp.example>", "2026-11-15T03:00:00Z", "quote please");
const GOO = mail("g1", "tg", "Ann <ann@gmail.example>", "2026-11-15T04:00:00Z", "lunch?");
const NOW = () => new Date(2026, 10, 16, 8);

/** The rows of the store, read straight from SQLite. */
function rows(root: string, sql: string): unknown[][] {
  const db = new DatabaseSync(path.join(root, "inbox.db"), { readOnly: true });
  try {
    return db
      .prepare(sql)
      .all()
      .map((r) => Object.values(r));
  } finally {
    db.close();
  }
}

/** inbox.json as it is saved. */
const saved = (root: string) =>
  readJson<{ mailboxes: Record<string, MailboxConfig> }>(path.join(root, "inbox.json"), {
    mailboxes: {},
  });

/** A sign-in that signs in as `who` and notes which mailboxes were retired. */
function pretend(who = "me@x") {
  const retired: string[] = [];
  const signIn = (kind: "outlook" | "gmail", _secrets: Secrets, _box: MailboxConfig): OAuth =>
    ({
      provider: kind === "outlook" ? "Microsoft" : "Google",
      login: async () => who,
      retire: () => retired.push(kind),
      token: async () => "t",
    }) as unknown as OAuth;
  return { signIn, retired };
}

test("test_an_old_inbox_json_and_db_are_read_as_mailboxes", async () => {
  // an old inbox json is read as mailboxes and written back
  const old = (settings: object): string => {
    const root = tmpDir();
    writeFileSync(path.join(root, "inbox.json"), JSON.stringify(settings), "utf-8");
    return root;
  };
  const read = (root: string): Json => readJson<Json>(path.join(root, "inbox.json"), {});

  const graph = old({
    source: "graph",
    client_id: "cid",
    tenant_id: "tid",
    owner: "me@corp.example",
    on: false,
    keepDays: 7,
  });
  const inbox = new Inbox(graph, new FakeBrain(), () => {});
  const saved = read(graph);
  assert.deepEqual(saved.mailboxes, {
    outlook: { clientId: "cid", tenantId: "tid", owner: "me@corp.example" },
  });
  for (const gone of ["source", "client_id", "tenant_id", "owner"]) {
    assert.equal(gone in saved, false, gone);
  }
  assert.deepEqual([saved.on, saved.keepDays], [false, 7]); // the rest is kept
  assert.deepEqual(inbox.status().mailboxes, [
    { kind: "outlook", owner: "me@corp.example", error: "" },
  ]);

  const mock = old({ source: "mock", owner: "you@hrst.example" });
  new Inbox(mock, new FakeBrain(), () => {});
  assert.deepEqual(read(mock).mailboxes, {
    mock: { clientId: "", tenantId: "", owner: "you@hrst.example" },
  });

  const none = old({ source: "", client_id: "", tenant_id: "", owner: "" });
  assert.equal(new Inbox(none, new FakeBrain(), () => {}).ready(), false);
  assert.deepEqual(read(none).mailboxes, {});
  // an old inbox db gets its box column and its rows and cursor go to the only mailbox
  {
    const root = homeWith({ outlook: "me@corp.example" });
    oldDb(root);
    const box = new ScriptedMailSource();
    const inbox = new Inbox(root, new FakeBrain(), () => {}, {
      sources: { outlook: box },
      now: NOW,
    });
    assert.deepEqual(rows(root, "SELECT id, box FROM mail"), [["old1", "outlook"]]);
    assert.ok(inbox.digest().includes("An old summary"));
    await inbox.sync();
    assert.deepEqual(box.cursors, ["delta-9"]); // the cursor of the old file, for that mailbox
    assert.deepEqual(
      rows(root, "SELECT key, value FROM state WHERE key LIKE 'cursor%' ORDER BY key"),
      [["cursor:outlook", "c1"]],
    );
    assert.equal(inbox.status().costUsd, 0.5);

    // two mailboxes: whose rows they were is not known, so they are dropped
    const two = homeWith({ outlook: "a@x", gmail: "b@x" });
    oldDb(two);
    const sources = { outlook: new ScriptedMailSource(), gmail: new ScriptedMailSource() };
    const both = new Inbox(two, new FakeBrain(), () => {}, { sources, now: NOW });
    assert.deepEqual(rows(two, "SELECT id FROM mail"), []);
    assert.ok(both.digest().endsWith("no mail"));
    await both.sync();
    assert.deepEqual([sources.outlook.cursors, sources.gmail.cursors], [[null], [null]]);
  }
});

/** An inbox.db as the single-mailbox inbox wrote it: no `box` column, a `cursor` key. */
function oldDb(root: string): void {
  const db = new DatabaseSync(path.join(root, "inbox.db"));
  db.exec(
    "CREATE TABLE mail (id TEXT PRIMARY KEY, thread TEXT NOT NULL, subject TEXT NOT NULL," +
      " sender TEXT NOT NULL, received TEXT NOT NULL, body TEXT NOT NULL, sent_to TEXT NOT NULL," +
      " seen TEXT NOT NULL, pending INTEGER NOT NULL, summary TEXT," +
      " needs_reply INTEGER NOT NULL DEFAULT 0, story TEXT NOT NULL DEFAULT '')",
  );
  db.exec("CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT)");
  db.exec(
    "INSERT INTO mail VALUES ('old1', 'told', 'Old subject', 'Minh <m@x>', '2026-11-14T03:00:00Z'," +
      " 'old body', '', '2026-11-15T00:00:00Z', 0, 'An old summary', 0, '')",
  );
  db.exec("INSERT INTO state VALUES ('cursor', 'delta-9'), ('cost_usd', '0.5')");
  db.close();
}

test("test_two_mailboxes_are_fetched_into_one_store_and_a_failing_one_does_not_stop_the_other", async () => {
  // two mailboxes are fetched into one store and every mail names its mailbox
  const outlook = new ScriptedMailSource();
  const gmail = new ScriptedMailSource();
  outlook.inbox = [OUT];
  gmail.inbox = [GOO];
  const root = homeWith({ outlook: "me@corp.example", gmail: "me@gmail.example" });
  const notes: string[] = [];
  const brain = new FakeBrain(summed(["Minh wants a quote", true], ["Ann asks for lunch", false]));
  const inbox = new Inbox(root, brain, (t) => notes.push(t), {
    sources: { outlook, gmail },
    now: NOW,
  });

  assert.equal(await inbox.sync(), 2);
  assert.deepEqual(rows(root, "SELECT id, box FROM mail ORDER BY rowid"), [
    ["o1", "outlook"],
    ["g1", "gmail"],
  ]);
  assert.deepEqual(rows(root, "SELECT key FROM state WHERE key LIKE 'cursor%' ORDER BY key"), [
    ["cursor:gmail"],
    ["cursor:outlook"],
  ]);
  const asked = brain.requests[0]?.instruction as string;
  assert.ok(
    asked.startsWith("Mailbox owner: me@corp.example (Outlook), me@gmail.example (Gmail)\n"),
    asked,
  );
  assert.ok(asked.includes('<mail n="1">\nMailbox: Outlook\nFrom: Minh'), asked);
  assert.ok(asked.includes('<mail n="2">\nMailbox: Gmail\nFrom: Ann'), asked);
  const note = notes[0] as string;
  assert.ok(note.includes("#1 · needs reply · Minh · Subject of o1 · "));
  assert.match(note, /#1 .* · Outlook\n/); // after the time
  assert.match(note, /#2 .* · Gmail\n/);
  assert.ok(inbox.digest().includes(" · Gmail\n"));

  // one mailbox: the text is as it was
  const alone = new ScriptedMailSource();
  alone.inbox = [OUT];
  const single = new FakeBrain(summed(["Minh wants a quote", true]));
  const lone = new Inbox(homeWith({ outlook: "me@corp.example" }), single, () => {}, {
    sources: { outlook: alone },
    now: NOW,
  });
  await lone.sync();
  const text = single.requests[0]?.instruction as string;
  assert.ok(text.startsWith("Mailbox owner: me@corp.example\n"), text);
  assert.ok(!text.includes("Mailbox: ") && !lone.digest().includes("Outlook"));
  // a mailbox that fails does not stop the other nor the digest
  {
    const outlook = new ScriptedMailSource();
    const gmail = new ScriptedMailSource();
    const why = "Google answered HTTP 403: Gmail API has not been used in project 1";
    gmail.fails = why;
    outlook.inbox = [OUT];
    const notes: string[] = [];
    let clock = new Date(2026, 10, 16, 8);
    const brain = new FakeBrain(summed(["Minh wants a quote", true]));
    const root = homeWith({ outlook: "a@x", gmail: "b@x" }, { digestAt: "09:00" });
    const inbox = new Inbox(root, brain, (t) => notes.push(t), {
      sources: { outlook, gmail },
      now: () => clock,
    });

    assert.equal(await inbox.sync(), 1); // Outlook's mail is stored and summed up
    assert.equal(notes[0], `inbox: could not fetch Gmail: ${why}`);
    assert.ok(notes[1]?.startsWith("inbox, new: 1 mail"));
    assert.deepEqual(rows(root, "SELECT id, summary IS NOT NULL FROM mail"), [["o1", 1]]);
    await inbox.sync();
    assert.equal(notes.length, 2); // the same reason is said once
    assert.equal(gmail.fetches, 2);
    assert.deepEqual(inbox.status().mailboxes, [
      { kind: "outlook", owner: "a@x", error: "" },
      { kind: "gmail", owner: "b@x", error: why },
    ]);

    const line = `(could not fetch Gmail: ${why})`;
    const listed = await inbox.desk.tools()[0]?.handler({});
    assert.ok(listed?.includes(line), listed);
    assert.ok((await inboxCommand(inbox, "")).includes(`\n${line}\n(model cost`));

    // the digest comes on time, with the mail since the start and the line
    clock = new Date(2026, 10, 16, 9, 5);
    await inbox.tick();
    const digest = notes.at(-1) as string;
    assert.ok(digest.startsWith("daily digest · inbox since the start: 1 mail"), digest);
    assert.ok(digest.endsWith(line), digest);

    gmail.fails = "the token expired"; // another reason is news
    await inbox.sync();
    assert.equal(notes.at(-1), "inbox: could not fetch Gmail: the token expired");
    gmail.fails = "";
    await inbox.sync();
    assert.equal(inbox.status().mailboxes[1]?.error, ""); // it ran again: forgotten
    gmail.fails = "the token expired";
    const before = notes.length;
    await inbox.sync();
    assert.equal(notes.length, before + 1); // and the same reason after a good fetch is news again

    // the next day's digest has no mail of its own (the note of that fetch said it): the line only
    clock = new Date(2026, 10, 17, 9, 5);
    outlook.inbox = [mail("o2", "to2", "Minh <m@corp.example>", "2026-11-17T01:00:00Z")];
    brain.queue(summed(["Minh again", false]));
    await inbox.tick();
    assert.ok((notes.at(-2) as string).startsWith("inbox, new: 1 mail"));
    assert.equal(notes.at(-1), "daily digest · (could not fetch Gmail: the token expired)");
  }
  // the digest waits while every mailbox failed and comes when one works
  {
    const outlook = new Calendar();
    const gmail = new Calendar();
    outlook.fails = "not signed in to Microsoft";
    gmail.fails = "not signed in to Google";
    const notes: string[] = [];
    const posted: string[] = [];
    const post = async (_url: string, text: string) => {
      posted.push(text);
    };
    const slack = "https://hooks.slack.com/services/T0/B0/live";
    const root = homeWith({ outlook: "a@x", gmail: "b@x" }, { digestAt: "09:00" });
    Secrets.in(root).set("inbox.slack_webhook", slack);
    let clock9 = new Date(2026, 10, 16, 9, 5);
    const brain = new FakeBrain(summed(["Ann asks", false]));
    const inbox = new Inbox(root, brain, (t) => notes.push(t), {
      sources: { outlook, gmail },
      now: () => clock9,
      post,
    });
    await inbox.tick();
    assert.ok(!notes.some((n) => n.startsWith("daily digest")), notes.join("|")); // nothing to say yet
    assert.deepEqual(posted, []);
    gmail.fails = ""; // one mailbox works again
    gmail.inbox = [GOO];
    clock9 = new Date(2026, 10, 16, 9, 10);
    await inbox.tick();
    const digest = notes.find((n) => n.startsWith("daily digest")) as string;
    assert.ok(digest, notes.join("|"));
    assert.ok(digest.includes("could not fetch Outlook: not signed in to Microsoft"), digest);
    assert.equal(posted.length, 1);
  }
});

test("test_a_failing_model_or_store_throws_whatever_the_mailboxes_do", async () => {
  // the model failing to sum up still throws whatever the mailboxes do
  const box = new ScriptedMailSource();
  box.inbox = [OUT];
  const inbox = new Inbox(homeWith(["gmail"]), new FakeBrain(), () => {}, {
    sources: { gmail: box },
    now: NOW,
  });
  await assert.rejects(
    inbox.sync(),
    (e) => e instanceof BrainError && e.message === "FakeBrain: no scripted result left",
  );
  assert.deepEqual(inbox.status().mailboxes[0]?.error, "");
  // a store failure during a fetch throws and is not a mailbox failure
  {
    const box = new ScriptedMailSource();
    // a mail the store cannot keep: SQLite refuses to bind its missing body
    box.inbox = [{ ...OUT, body: undefined } as unknown as Mail];
    const notes: string[] = [];
    const inbox = new Inbox(homeWith(["outlook"]), new FakeBrain(), (t) => notes.push(t), {
      sources: { outlook: box },
      now: NOW,
    });
    await assert.rejects(inbox.sync(), (e) => {
      assert.ok(!(e instanceof BrainError));
      assert.match((e as Error).message, /cannot be bound to SQLite parameter/);
      return true;
    });
    assert.deepEqual(notes, []); // no `inbox: could not fetch Outlook: ...`
    assert.equal(inbox.status().mailboxes[0]?.error, "");
  }
});

test("test_mailboxes_are_added_replaced_removed_and_signed_in_with_their_client_secret", async () => {
  // outlook and gmail are added replaced and removed and mock stands alone
  const { signIn, retired } = pretend();
  const outlook = new ScriptedMailSource();
  const gmail = new ScriptedMailSource();
  outlook.inbox = [OUT];
  gmail.inbox = [GOO];
  const root = tmpDir();
  const brain = new FakeBrain(summed(["a", false], ["b", false]));
  const inbox = new Inbox(root, brain, () => {}, {
    signIn,
    sources: { outlook, gmail },
    now: NOW,
  });
  const kinds = () => inbox.status().mailboxes.map((m) => m.kind);
  const file = () => saved(root);

  assert.equal(
    await inboxCommand(inbox, "outlook cid tid"),
    "inbox: Microsoft app saved. Now /inbox login outlook (opens your browser).",
  );
  assert.equal(
    await inboxCommand(inbox, "gmail gid GOCSPX-s3"),
    "inbox: Google client saved. Now /inbox login gmail (opens your browser).",
  );
  assert.deepEqual(kinds(), ["outlook", "gmail"]);
  assert.deepEqual(file().mailboxes.gmail, { clientId: "gid", tenantId: "", owner: "" });
  assert.equal(Secrets.in(root).get("gmail.client_secret"), "GOCSPX-s3"); // not in inbox.json
  assert.ok(!readFileSync(path.join(root, "inbox.json"), "utf-8").includes("GOCSPX"));
  assert.equal(inbox.ready(), true);
  await inbox.sync();
  assert.equal(rows(root, "SELECT id FROM mail").length, 2);

  // replacing one mailbox forgets its mail and cursor, and nothing of the other's
  await inboxCommand(inbox, "outlook cid2 tid2");
  assert.deepEqual(retired, ["outlook"]);
  assert.deepEqual(rows(root, "SELECT id, box FROM mail"), [["g1", "gmail"]]);
  assert.deepEqual(rows(root, "SELECT key FROM state WHERE key LIKE 'cursor%'"), [
    ["cursor:gmail"],
  ]);
  assert.equal(file().mailboxes.outlook.clientId, "cid2");
  assert.equal(inbox.status().costUsd, 0); // the inbox's own marks and cost are not a mailbox's
  assert.equal(new Inbox(root, new FakeBrain(), () => {}, { signIn }).status().mailboxes.length, 2);

  // mock takes the others away; a real mailbox takes the mock away
  assert.ok((await inboxCommand(inbox, "mock")).startsWith("inbox: using the mock mailbox"));
  assert.deepEqual(kinds(), ["mock"]);
  assert.deepEqual(retired, ["outlook", "outlook", "gmail"]);
  assert.deepEqual(rows(root, "SELECT id FROM mail"), []);
  await inboxCommand(inbox, "gmail gid GOCSPX-s3");
  assert.deepEqual(kinds(), ["gmail"]);
  assert.equal("mock" in file().mailboxes, false);

  // remove
  await inboxCommand(inbox, "outlook cid tid");
  assert.equal(
    await inboxCommand(inbox, "remove gmail"),
    "inbox: Gmail removed; its mail and sign-in are forgotten.",
  );
  assert.deepEqual(kinds(), ["outlook"]);
  assert.equal(retired.at(-1), "gmail");
  assert.equal(await inboxCommand(inbox, "remove gmail"), "inbox: no Gmail mailbox");
  assert.equal(await inboxCommand(inbox, "remove mock"), "inbox: no mock mailbox");
  assert.ok((await inboxCommand(inbox, "remove outlook")).startsWith("inbox: Outlook removed"));
  assert.equal(inbox.ready(), false);
  for (const wrong of [
    "remove",
    "remove all",
    "remove gmail outlook",
    "setup a b",
    "outlook a",
    "gmail a",
  ]) {
    assert.ok((await inboxCommand(inbox, wrong)).startsWith("usage:"), wrong);
  }
  // login signs in to the named mailbox or to the only real one
  {
    const { signIn } = pretend("me@x");
    const inbox = new Inbox(tmpDir(), new FakeBrain(), () => {}, { signIn });
    const owners = () => inbox.status().mailboxes.map((m) => m.owner);
    assert.ok((await inboxCommand(inbox, "login")).startsWith("usage:")); // no mailbox
    await inboxCommand(inbox, "outlook cid tid");
    assert.equal(await inboxCommand(inbox, "login"), "inbox: signed in to Microsoft as me@x.");
    assert.deepEqual(owners(), ["me@x"]);
    await inboxCommand(inbox, "gmail gid GOCSPX-s3");
    assert.deepEqual(owners(), ["me@x", ""]);
    assert.equal(await inboxCommand(inbox, "login gmail"), "inbox: signed in to Google as me@x.");
    assert.deepEqual(owners(), ["me@x", "me@x"]);
    assert.ok((await inboxCommand(inbox, "login")).startsWith("usage:")); // two: which one?
    assert.ok((await inboxCommand(inbox, "login mock")).startsWith("usage:"));
    await inboxCommand(inbox, "remove outlook");
    assert.ok((await inboxCommand(inbox, "login outlook")).startsWith("usage:")); // not set up
    assert.equal(await inboxCommand(inbox, "login"), "inbox: signed in to Google as me@x.");
    await inboxCommand(inbox, "mock");
    assert.ok((await inboxCommand(inbox, "login")).startsWith("usage:")); // the mock has no sign-in
  }
  // the google client secret goes with the gmail mailbox and its sign in
  {
    const { signIn } = pretend();
    const root = tmpDir();
    const inbox = new Inbox(root, new FakeBrain(), () => {}, { signIn });
    const secrets = Secrets.in(root);
    await inboxCommand(inbox, "gmail gid GOCSPX-one");
    assert.equal(secrets.get("gmail.client_secret"), "GOCSPX-one");
    await inboxCommand(inbox, "gmail gid2 GOCSPX-two"); // replaced, not kept beside the new one
    assert.equal(secrets.get("gmail.client_secret"), "GOCSPX-two");
    await inboxCommand(inbox, "remove gmail");
    assert.equal(secrets.get("gmail.client_secret"), null);
    await inboxCommand(inbox, "gmail gid3 GOCSPX-three");
    await inboxCommand(inbox, "mock"); // the mock takes the real mailboxes away
    assert.equal(secrets.get("gmail.client_secret"), null);
  }
});

test("test_a_sign_in_or_a_change_waits_for_the_fetch_in_flight_and_saves_nothing_after_the_mailbox_changed", async () => {
  // a google sign in that ends after the mailbox changed saves nothing
  const claims = Buffer.from(JSON.stringify({ email: "me@gmail.example" })).toString("base64url");
  const scope = "openid email https://www.googleapis.com/auth/gmail.readonly";
  const reply = { access_token: "at", refresh_token: "rt", expires_in: 3600, scope };
  const http = (async () =>
    new Response(
      JSON.stringify({ ...reply, id_token: `h.${claims}.s` }),
    )) as unknown as typeof fetch;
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
  const signIn = (_kind: "outlook" | "gmail", secrets: Secrets, box: MailboxConfig) =>
    new GoogleAuth(secrets, box.clientId, { http, open });
  const root = tmpDir();
  const inbox = new Inbox(root, new FakeBrain(), () => {}, { signIn });
  await inboxCommand(inbox, "gmail a GOCSPX-a");
  const login = inboxCommand(inbox, "login gmail");
  await opened.promise;
  await inboxCommand(inbox, "gmail b GOCSPX-b"); // another client while the owner is in the browser
  arrive.resolve();
  assert.equal(await login, "inbox: the mailbox changed during the sign-in; not saved.");
  assert.deepEqual(inbox.status().mailboxes, [{ kind: "gmail", owner: "", error: "" }]);
  assert.equal(saved(root).mailboxes.gmail?.owner, "");
  assert.equal(Secrets.in(root).get("gmail.oauth"), null);
  // a mailbox change waits for the fetch in flight and keeps the others mail
  {
    class Slow extends ScriptedMailSource {
      readonly entered = Promise.withResolvers<void>();
      readonly release = Promise.withResolvers<void>();
      override async changes(cursor: string | null): Promise<[Mail[], string]> {
        this.entered.resolve();
        await this.release.promise;
        return super.changes(cursor);
      }
    }
    const outlook = new Slow();
    const gmail = new ScriptedMailSource();
    outlook.inbox = [OUT];
    gmail.inbox = [GOO];
    const root = homeWith(["outlook", "gmail"]);
    const brain = new FakeBrain(summed(["a", false], ["b", false]));
    const inbox = new Inbox(root, brain, () => {}, { sources: { outlook, gmail }, now: NOW });
    const fetching = inbox.sync();
    await outlook.entered.promise;
    const removing = inboxCommand(inbox, "remove outlook");
    outlook.release.resolve();
    assert.equal(await fetching, 2);
    await removing;
    assert.deepEqual(rows(root, "SELECT id FROM mail"), [["g1"]]); // Outlook's mail is gone after it
  }
  // a sign in that worked clears the mailboxs stored fetch error
  {
    const { signIn } = pretend("me@gmail.example");
    const gmail = new ScriptedMailSource();
    gmail.fails = "not signed in to Google: sign in with /inbox login gmail";
    const inbox = new Inbox(homeWith(["gmail"]), new FakeBrain(), () => {}, {
      signIn,
      sources: { gmail },
      now: NOW,
    });
    await inbox.sync();
    assert.equal(inbox.status().mailboxes[0]?.error, gmail.fails);
    assert.ok((await inboxCommand(inbox, "login gmail")).startsWith("inbox: signed in to Google"));
    assert.deepEqual(inbox.status().mailboxes, [
      { kind: "gmail", owner: "me@gmail.example", error: "" },
    ]);
    assert.ok(!inbox.digest().includes("could not fetch")); // no stale line either (digest: no fetch)
  }
});

/** The calendar of a mailbox as a test sets it. */
class Calendar extends ScriptedMailSource {
  meetings: Meeting[] = [];
  down = "";

  override async events(): Promise<Meeting[]> {
    if (this.down) throw new InboxError(this.down);
    return this.meetings;
  }
}

const meeting = (hour: number, subject: string, where = ""): Meeting => ({
  start: utcIso(new Date(2026, 10, 16, hour)),
  end: utcIso(new Date(2026, 10, 16, hour + 1)),
  subject,
  where,
  allDay: false,
});

const clock = (hour: number): string => `${String(hour).padStart(2, "0")}:00`;

test("test_the_calendar_of_two_mailboxes_is_merged_and_the_mcp_server_serves_outlook_only", async () => {
  // the calendar of two mailboxes is merged by time with the mailbox named
  const outlook = new Calendar();
  const gmail = new Calendar();
  outlook.meetings = [meeting(10, "Review", "Teams"), meeting(14, "Planning")];
  gmail.meetings = [meeting(9, "Dentist"), meeting(12, "Lunch", "Cafe")];
  const inbox = new Inbox(homeWith(["outlook", "gmail"]), new FakeBrain(), () => {}, {
    sources: { outlook, gmail },
    now: NOW,
  });
  const day = new Date(2026, 10, 16, 8);
  assert.equal(
    await inbox.desk.agenda(day),
    [
      "today's calendar: 4 meetings",
      `• ${clock(9)}-${clock(10)} · Dentist · Gmail`,
      `• ${clock(10)}-${clock(11)} · Review · Teams · Outlook`,
      `• ${clock(12)}-${clock(13)} · Lunch · Cafe · Gmail`,
      `• ${clock(14)}-${clock(15)} · Planning · Outlook`,
    ].join("\n"),
  );

  gmail.down = "Google answered HTTP 403: Calendar API has not been used";
  assert.equal(
    await inbox.desk.agenda(day),
    [
      "today's calendar: 2 meetings",
      `• ${clock(10)}-${clock(11)} · Review · Teams · Outlook`,
      `• ${clock(14)}-${clock(15)} · Planning · Outlook`,
      "Gmail calendar: not available (Google answered HTTP 403: Calendar API has not been used)",
    ].join("\n"),
  );
  const tool = inbox.desk.tools()[2];
  assert.ok((await tool?.handler({}))?.includes("Gmail calendar: not available"));

  outlook.meetings = []; // nothing at all to list, but the Gmail calendar's trouble is still said
  assert.equal(
    await inbox.desk.agenda(day),
    "Gmail calendar: not available (Google answered HTTP 403: Calendar API has not been used)",
  );
  const alone = new Inbox(homeWith(["gmail"]), new FakeBrain(), () => {}, {
    sources: { gmail },
    now: NOW,
  });
  assert.ok((await alone.desk.agenda(day)).startsWith("today's calendar: not available (Google"));
  // the mcp server serves outlook only and a gmail mail is read from the store
  {
    const root = tmpDir();
    const server = path.join(root, "server");
    mkdirSync(path.join(server, "calendar"), { recursive: true });
    const copy = (id: string, from: Mail, body: string) =>
      writeFileSync(
        path.join(server, `${id}.json`),
        JSON.stringify({
          thread: from.thread,
          subject: from.subject,
          sender: from.sender,
          received: from.received,
          body,
        }),
        "utf-8",
      );
    copy("o1", OUT, "SERVER COPY of o1"); // the server has both ids; only Outlook's is asked
    copy("g1", GOO, "SERVER COPY of g1");
    const day = [{ start: "11:00", end: "11:30", subject: "Server standup" }];
    writeFileSync(path.join(server, "calendar", "day.json"), JSON.stringify(day), "utf-8");

    const outlook = new ScriptedMailSource();
    const gmail = new Calendar();
    outlook.inbox = [OUT];
    gmail.inbox = [GOO];
    gmail.meetings = [meeting(8, "Gmail standup")];
    const notes: string[] = [];
    const mcp = {
      command: process.execPath,
      args: [path.join(import.meta.dirname, "support", "mailbox_server.ts"), server],
    };
    const home = homeWith(["outlook", "gmail"], { mcp });
    const brain = new FakeBrain(summed(["a", false], ["b", false]));
    const inbox = new Inbox(home, brain, (t) => notes.push(t), {
      sources: { outlook, gmail },
      now: NOW,
    });
    await inbox.sync();
    assert.equal(inbox.desk.ready(), true);
    const fns = Object.fromEntries(inbox.desk.tools().map((f) => [f.name, f.handler]));
    const outlookRead = (await fns.inbox_read?.({ n: 1 })) as string;
    assert.ok(outlookRead.includes("SERVER COPY of o1") && !outlookRead.includes("quote please"));
    const gmailRead = (await fns.inbox_read?.({ n: 2 })) as string;
    assert.ok(gmailRead.includes("lunch?") && !gmailRead.includes("SERVER COPY"), gmailRead);
    assert.ok(!notes.some((n) => n.includes("MCP")));

    const calendar = (await fns.inbox_calendar?.({})) as string;
    assert.ok(calendar.includes(`• ${clock(8)}-${clock(9)} · Gmail standup · Gmail`), calendar);
    assert.ok(calendar.includes("· Server standup · Outlook"), calendar);
    assert.ok(calendar.indexOf("Gmail standup") < calendar.indexOf("Server standup"));
  }
  // a calendar that throws anything is one not available line and the digest still comes
  {
    const outlook = new Calendar();
    const gmail = new ScriptedMailSource();
    outlook.meetings = [meeting(10, "Review")];
    gmail.events = async () => {
      throw new Error("Command failed: powershell.exe"); // a token DPAPI cannot unseal, say
    };
    const notes: string[] = [];
    const brain = new FakeBrain();
    const root = homeWith({ outlook: "a@x", gmail: "b@x" }, { digestAt: "09:00" });
    const inbox = new Inbox(root, brain, (t) => notes.push(t), {
      sources: { outlook, gmail },
      now: () => new Date(2026, 10, 16, 9, 5),
    });
    await inbox.tick();
    assert.equal(
      notes.at(-1),
      [
        "daily digest · today's calendar: 1 meeting",
        `• ${clock(10)}-${clock(11)} · Review · Outlook`,
        "Gmail calendar: not available (Command failed: powershell.exe)",
      ].join("\n"),
    );
    assert.equal(inbox.status().costUsd, 0);
  }
});
