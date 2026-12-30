import { dayMonthTime } from "../std/compat.ts";
import type { MailRow, MailStore } from "./mail_store.ts";
import { MAILBOX_LABEL } from "./mailboxes.ts";

const MAX_BODY_CHARS_FOR_MODEL: number = 3000;
const MAX_EARLIER_MAILS_FOR_MODEL: number = 8;
const EARLIER_SNIPPET_CHARS: number = 300;
const MAX_LISTED_CONVERSATIONS: number = 15;
const LISTED_EARLIER_MAILS: number = 3;
const MAX_LISTED_EARLIER_CHARS: number = 140;

interface ModelMailContext {
  readonly number: number;
  readonly nameMailbox: boolean;
  readonly earlier: readonly MailRow[];
}

export function mailForModel(
  mail: MailRow,
  { number, nameMailbox, earlier }: ModelMailContext,
): string {
  const mailbox: string = nameMailbox ? `Mailbox: ${MAILBOX_LABEL[mail.kind]}\n` : "";
  const text: string =
    `<mail n="${number}">\n${mailbox}From: ${mail.sender}\n` +
    `Recipients: ${mail.sentTo}\nReceived: ${mail.received}\nSubject: ${mail.subject}\n\n` +
    `${mail.body.slice(0, MAX_BODY_CHARS_FOR_MODEL)}\n</mail>`;
  const shown: readonly MailRow[] = earlier.slice(-MAX_EARLIER_MAILS_FOR_MODEL);
  if (shown.length === 0) return text;
  const lines: string[] = shown.map(
    (before) =>
      `- ${before.received} ${before.sender}: ${before.summary || before.body.slice(0, EARLIER_SNIPPET_CHARS)}`,
  );
  return `${text}\n\n<earlier of="${number}">\n${lines.join("\n")}\n</earlier>`;
}

const newestFirst = (left: { received: string }, right: { received: string }): number => {
  if (left.received === right.received) return 0;
  return left.received < right.received ? 1 : -1;
};

function latestPerThread(rows: readonly MailRow[]): MailRow[] {
  const latest: Map<string, MailRow> = new Map(rows.map((row) => [row.thread, row]));
  return [...latest.values()]
    .sort(newestFirst)
    .sort((left, right) => Number(right.needsReply) - Number(left.needsReply));
}

const senderName = (sender: string): string => sender.split(" <")[0] ?? sender;

const receivedAt = (mail: MailRow): string => dayMonthTime(new Date(mail.received));

function earlierLine(mail: MailRow): string {
  const full: string = mail.summary || mail.subject;
  const said: string =
    full.length <= MAX_LISTED_EARLIER_CHARS
      ? full
      : `${full.slice(0, MAX_LISTED_EARLIER_CHARS - 1)}…`;
  return `    - ${receivedAt(mail)} ${senderName(mail.sender)}: ${said}`;
}

interface EntryOptions {
  readonly nameMailbox: boolean;
  readonly earlier: readonly MailRow[];
}

function entryLines(mail: MailRow, { nameMailbox, earlier }: EntryOptions): string[] {
  const flag: string = mail.needsReply ? "needs reply · " : "";
  const place: string = nameMailbox ? ` · ${MAILBOX_LABEL[mail.kind]}` : "";
  const lines: string[] = [
    `• #${mail.number} · ${flag}${senderName(mail.sender)} · ${mail.subject} · ${receivedAt(mail)}${place}`,
    `  ${mail.summary}`,
  ];
  const [oldest] = earlier;
  if (!oldest) return lines;
  lines.push(
    `  ↳ ${earlier.length} earlier in this conversation, since ${receivedAt(oldest)}:`,
    `    ${mail.story}`,
    ...earlier.slice(-LISTED_EARLIER_MAILS).map(earlierLine),
  );
  return lines;
}

export interface MailListing {
  readonly head: string;
  readonly rows: readonly MailRow[];
  readonly nameMailbox: boolean;
  readonly onlyWaiting?: boolean;
}

interface Counts {
  readonly mails: number;
  readonly conversations: number;
  readonly replies: number;
  readonly onlyWaiting: boolean;
}

function headLine(head: string, counts: Counts): string {
  const needs: string = `${counts.replies} need${counts.replies === 1 ? "s" : ""} a reply`;
  if (counts.onlyWaiting) return `${head}: ${needs}`;
  const threads: string = `${counts.conversations} conversation${counts.conversations === 1 ? "" : "s"}`;
  return `${head}: ${counts.mails} mail in ${threads}, ${needs}`;
}

export function mailListing(
  store: MailStore,
  { head, rows, nameMailbox, onlyWaiting = false }: MailListing,
): string {
  const latest: MailRow[] = latestPerThread(rows);
  const ordered: MailRow[] = onlyWaiting ? latest.filter((row) => row.needsReply) : latest;
  if (ordered.length === 0) return `${head}: ${onlyWaiting ? "nothing needs a reply" : "no mail"}`;
  const counts: Counts = {
    mails: rows.length,
    conversations: ordered.length,
    replies: ordered.filter((row) => row.needsReply).length,
    onlyWaiting,
  };
  const listed: MailRow[] = ordered.slice(0, MAX_LISTED_CONVERSATIONS);
  const earlierOf: (mail: MailRow) => MailRow[] = store.earlierThan(listed);
  const lines: string[] = [headLine(head, counts)];
  for (const row of listed) {
    lines.push(...entryLines(row, { nameMailbox, earlier: earlierOf(row) }));
  }
  const unlisted: number = ordered.length - listed.length;
  if (unlisted > 0) lines.push(`… and ${unlisted} more conversations`);
  return lines.join("\n");
}

export function mailSinceDigest(store: MailStore): { head: string; rows: MailRow[] } {
  const since: string = store.getState("digest_since") || "";
  const head: string = `inbox since ${since ? dayMonthTime(new Date(since)) : "the start"}`;
  return { head, rows: store.seenSince(since) };
}
