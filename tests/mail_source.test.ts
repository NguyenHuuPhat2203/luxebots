import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { graphThroughMcp, MockSource, OutlookSource } from "../src/mail/source.ts";
import { temporaryFolder } from "./support/helpers.ts";

const RECEIVED_AT = "2026-11-16T03:00:00Z";

const answering = (...pages: object[]): OutlookSource =>
  new OutlookSource(async () => pages.shift() as Record<string, unknown>);

test("test_a_mail_missing_what_graph_may_leave_out_is_read_with_plain_fallbacks_and_a_fetch_without_a_link_is_an_error", async () => {
  const { mails, cursor } = await answering({
    value: [
      { id: "1", receivedDateTime: RECEIVED_AT, from: { emailAddress: { address: "o@x" } } },
      { id: "2", receivedDateTime: RECEIVED_AT, "@removed": { reason: "deleted" } },
      {
        id: "3",
        conversationId: "c",
        subject: "S",
        from: { emailAddress: { name: "Ann", address: "a@x" } },
        ccRecipients: [{ emailAddress: { address: "c@x" } }, {}],
        body: { content: "b" },
        receivedDateTime: RECEIVED_AT,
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
      received: RECEIVED_AT,
      body: "",
      recipients: "",
    },
    {
      id: "3",
      thread: "c",
      subject: "S",
      sender: "Ann <a@x>",
      received: RECEIVED_AT,
      body: "b",
      recipients: "cc: c@x, ",
    },
  ]);
  await assert.rejects(answering({ value: [] }).changes(null), /without @odata\.nextLink/);
});

test("test_a_conversation_a_meeting_and_the_mock_mailbox_read_without_their_optional_fields", async () => {
  assert.deepEqual(await answering({}).thread("t"), []);
  const times = { start: { dateTime: "2026-11-16T02:30:00.0000000" }, end: { dateTime: "x" } };
  const [meeting] = await answering({
    value: [{ ...times, end: { dateTime: "2026-11-16T03:00:00.0000000" }, isAllDay: true }],
  }).events(new Date(RECEIVED_AT), new Date(RECEIVED_AT));
  assert.deepEqual(meeting, {
    start: "2026-11-16T02:30:00Z",
    end: "2026-11-16T03:00:00Z",
    subject: "(no subject)",
    where: "",
    allDay: true,
  });
  const folder = temporaryFolder();
  const mail = { thread: "t", subject: "S", sender: "A <a@x>", received: RECEIVED_AT, body: "b" };
  writeFileSync(path.join(folder, "a.json"), JSON.stringify(mail), "utf-8");
  const mock = new MockSource(folder);
  const { mails } = await mock.changes(null);
  assert.deepEqual(mails, [{ id: "a", ...mail, recipients: "" }]);
  assert.deepEqual(await mock.thread("t"), []);
  assert.deepEqual(await mock.events(new Date(RECEIVED_AT), new Date(RECEIVED_AT)), []);
});

test("test_the_inboxes_mcp_server_is_not_sent_its_headers_over_plain_http", async () => {
  const read = graphThroughMcp({
    type: "http",
    url: "http://mcp.example.invalid/mcp",
    headers: { Authorization: "Bearer value" },
  });
  await assert.rejects(read("/me"), { name: "InboxError", message: /https/ });
});
