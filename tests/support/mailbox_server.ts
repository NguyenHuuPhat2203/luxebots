import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import type { Json } from "../../src/std/values.ts";
import { checked, isText, listOf, optional, shapeOf } from "./helpers.ts";

interface StoredMail {
  readonly thread: string;
  readonly subject: string;
  readonly received: string;
  readonly sender: string;
  readonly body: string;
  readonly to?: string;
}

interface StoredMeeting {
  readonly subject: string;
  readonly start: string;
  readonly end: string;
  readonly where?: string;
}

const isStoredMail = shapeOf<StoredMail>({
  thread: isText,
  subject: isText,
  received: isText,
  sender: isText,
  body: isText,
  to: optional(isText),
});

const isStoredMeeting = shapeOf<StoredMeeting>({
  subject: isText,
  start: isText,
  end: isText,
  where: optional(isText),
});

const FOLDER: string = process.argv[2] as string;
const RECIPIENT_FIELDS: Record<string, string> = { to: "toRecipients", cc: "ccRecipients" };

function addRecipients(graphMessage: Json, recipientLists: string): void {
  for (const list of recipientLists.split("; ").filter(Boolean)) {
    const separator = list.indexOf(": ");
    const kind = list.slice(0, separator);
    graphMessage[RECIPIENT_FIELDS[kind] as string] = list
      .slice(separator + 2)
      .split(", ")
      .map((address: string) => ({ emailAddress: { address } }));
  }
}

function graphMessageOf(file: string): Json {
  const mail = checked(JSON.parse(readFileSync(file, "utf-8")), isStoredMail);
  const sender = /^(.*?)\s*<(.*)>$/s.exec(mail.sender) as RegExpExecArray;
  const graphMessage: Json = {
    id: path.basename(file, ".json"),
    conversationId: mail.thread,
    subject: mail.subject,
    receivedDateTime: mail.received,
    from: { emailAddress: { name: sender[1], address: sender[2] } },
    body: { contentType: "text", content: mail.body },
  };
  addRecipients(graphMessage, mail.to ?? "");
  return graphMessage;
}

function graphTimeOf(midnight: number, hoursAndMinutes: string): Json {
  const minutes = Number(hoursAndMinutes.slice(0, 2)) * 60 + Number(hoursAndMinutes.slice(3));
  const moment = new Date(midnight + minutes * 60_000);
  return { dateTime: `${moment.toISOString().slice(0, 19)}.0000000`, timeZone: "UTC" };
}

function graphEventsFrom(start: string): Json[] {
  const day = path.join(FOLDER, "calendar", "day.json");
  const midnight = new Date(start).getTime();
  const meetings = existsSync(day)
    ? checked(JSON.parse(readFileSync(day, "utf-8")), listOf(isStoredMeeting))
    : [];
  return meetings.map((meeting) => ({
    subject: meeting.subject,
    start: graphTimeOf(midnight, meeting.start),
    end: graphTimeOf(midnight, meeting.end),
    location: { displayName: meeting.where ?? "" },
    isAllDay: false,
  }));
}

function answerFor(url: string): Json {
  const requested = new URL(url, "http://x");
  const resourcePath = requested.pathname.replace(/\/+$/, "").toLowerCase();
  if (resourcePath === "/me/calendarview") {
    const start = requested.searchParams.get("startDateTime") as string;
    return { statusCode: 200, data: { value: graphEventsFrom(start) } };
  }
  if (resourcePath.startsWith("/me/messages/")) {
    const lastSegment = requested.pathname.slice(requested.pathname.lastIndexOf("/") + 1);
    const file = path.join(FOLDER, `${decodeURIComponent(lastSegment)}.json`);
    if (existsSync(file) && statSync(file).isFile()) {
      return { statusCode: 200, data: graphMessageOf(file) };
    }
  }
  return { statusCode: 404, data: { error: `no such path: ${requested.pathname}` } };
}

const server = new McpServer({ name: "mailbox", version: "1.0.0" });
server.registerTool(
  "fetch",
  {
    description: "Reads one or more entities by relative resource path.",
    inputSchema: { entityUrls: z.array(z.string()) },
  },
  async ({ entityUrls }) => ({
    content: [{ type: "text", text: JSON.stringify({ results: entityUrls.map(answerFor) }) }],
  }),
);
await server.connect(new StdioServerTransport());
