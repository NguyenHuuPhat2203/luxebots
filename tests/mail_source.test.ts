import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MockSource, OutlookSource } from "../src/mail/source.ts";
import { MissingKeyError } from "../src/std/compat.ts";
import { tmpDir } from "./support/helpers.ts";

const AT = "2026-11-16T03:00:00Z";

/** A source whose Graph answers `pages` in turn. */
const answering = (...pages: object[]) =>
  new OutlookSource(async () => pages.shift() as Record<string, unknown>);

test("test_a_mail_missing_what_graph_may_leave_out_is_read_with_plain_fallbacks_and_a_fetch_without_a_link_is_an_error", async () => {
  // a mail missing what graph may leave out is read with plain fallbacks
  const [mails, cursor] = await answering({
    value: [
      { id: "1", receivedDateTime: AT, from: { emailAddress: { address: "o@x" } } },
      { id: "2", receivedDateTime: AT, "@removed": { reason: "deleted" } },
      {
        id: "3",
        conversationId: "c",
        subject: "S",
        from: { emailAddress: { name: "Ann", address: "a@x" } },
        ccRecipients: [{ emailAddress: { address: "c@x" } }, {}],
        body: { content: "b" },
        receivedDateTime: AT,
      },
    ],
    "@odata.deltaLink": "d",
  }).changes(null);
  assert.equal(cursor, "d");
  assert.deepEqual(mails, [
    {
      id: "1",
      thread: "1",
      subject: "(no subject)",
      sender: "o@x",
      received: AT,
      body: "",
      to: "",
    },
    {
      id: "3",
      thread: "c",
      subject: "S",
      sender: "Ann <a@x>",
      received: AT,
      body: "b",
      to: "cc: c@x, ",
    },
  ]);
  await assert.rejects(answering({ value: [] }).changes(null), MissingKeyError);
});

test("test_a_conversation_a_meeting_and_the_mock_mailbox_read_without_their_optional_fields", async () => {
  // a conversation and a meeting missing their optional fields still read
  assert.deepEqual(await answering({}).thread("t"), []); // no `value` at all
  const at = { start: { dateTime: "2026-11-16T02:30:00.0000000" }, end: { dateTime: "x" } };
  const [meeting] = await answering({
    value: [{ ...at, end: { dateTime: "2026-11-16T03:00:00.0000000" }, isAllDay: true }],
  }).events(new Date(AT), new Date(AT));
  assert.deepEqual(meeting, {
    start: "2026-11-16T02:30:00Z",
    end: "2026-11-16T03:00:00Z",
    subject: "(no subject)",
    where: "",
    allDay: true,
  });
  // the mock mailbox reads a mail without recipients and a day without a calendar
  const folder = tmpDir();
  const mail = { thread: "t", subject: "S", sender: "A <a@x>", received: AT, body: "b" };
  writeFileSync(path.join(folder, "a.json"), JSON.stringify(mail), "utf-8");
  const mock = new MockSource(folder);
  const [mails] = await mock.changes(null);
  assert.deepEqual(mails, [{ id: "a", ...mail, to: "" }]);
  assert.deepEqual(await mock.thread("t"), []);
  assert.deepEqual(await mock.events(new Date(AT), new Date(AT)), []);
});
