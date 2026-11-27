/**
 * A stand-in for Microsoft's Work IQ MCP server over a mock mailbox folder (the layout
 * `MockSource` in src/mail/source.ts reads): its `fetch` tool, with the argument and the answer
 * shaped as the real one's, for the two things the inbox reads through a server: one mail by
 * its id (`/me/messages/{id}`) and the meetings of a span (`/me/calendarView`).
 *
 * Run: node mailbox_server.ts <folder>   (stdio)
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const FOLDER = process.argv[2] as string;
const KINDS: Record<string, string> = { to: "toRecipients", cc: "ccRecipients" };

// biome-ignore lint/suspicious/noExplicitAny: JSON read from files
type Json = Record<string, any>;

/** A mock mail as Microsoft Graph shapes a message. */
function message(file: string): Json {
  const m = JSON.parse(readFileSync(file, "utf-8")) as Json;
  const who = /^(.*?)\s*<(.*)>$/s.exec(m.sender) as RegExpExecArray;
  const out: Json = {
    id: path.basename(file, ".json"),
    conversationId: m.thread,
    subject: m.subject,
    receivedDateTime: m.received,
    from: { emailAddress: { name: who[1], address: who[2] } },
    body: { contentType: "text", content: m.body },
  };
  for (const part of (m.to ?? "").split("; ").filter(Boolean)) {
    // "to: a@x, b@x; cc: c@x"
    const i = part.indexOf(": ");
    const kind = part.slice(0, i);
    out[KINDS[kind] as string] = part
      .slice(i + 2)
      .split(", ")
      .map((a: string) => ({ emailAddress: { address: a } }));
  }
  return out;
}

/** The mock calendar's day as Graph events, in UTC from the span's start. */
function events(start: string): Json[] {
  const day = path.join(FOLDER, "calendar", "day.json");
  const midnight = new Date(start).getTime();
  const at = (hm: string): Json => {
    const t = new Date(midnight + (Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3))) * 60_000);
    return { dateTime: `${t.toISOString().slice(0, 19)}.0000000`, timeZone: "UTC" };
  };
  const list: Json[] = existsSync(day) ? JSON.parse(readFileSync(day, "utf-8")) : [];
  return list.map((e) => ({
    subject: e.subject,
    start: at(e.start),
    end: at(e.end),
    location: { displayName: e.where ?? "" },
    isAllDay: false,
  }));
}

function get(url: string): Json {
  const parts = new URL(url, "http://x");
  const p = parts.pathname.replace(/\/+$/, "").toLowerCase();
  if (p === "/me/calendarview") {
    const start = parts.searchParams.get("startDateTime") as string;
    return { statusCode: 200, data: { value: events(start) } };
  }
  if (p.startsWith("/me/messages/")) {
    const id = decodeURIComponent(parts.pathname.slice(parts.pathname.lastIndexOf("/") + 1));
    const file = path.join(FOLDER, `${id}.json`);
    if (existsSync(file) && statSync(file).isFile())
      return { statusCode: 200, data: message(file) };
  }
  return { statusCode: 404, data: { error: `no such path: ${parts.pathname}` } };
}

const server = new McpServer({ name: "mailbox", version: "1.0.0" });
server.registerTool(
  "fetch",
  {
    description: "Reads one or more entities by relative resource path.",
    inputSchema: { entityUrls: z.array(z.string()) },
  },
  async ({ entityUrls }) => ({
    content: [{ type: "text", text: JSON.stringify({ results: entityUrls.map(get) }) }],
  }),
);
await server.connect(new StdioServerTransport());
