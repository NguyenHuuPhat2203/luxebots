/** /inbox and /routine: what runs unasked. Null on a company server. */

import { asAlias } from "../../core/domain.ts";
import { chatSource } from "../../core/uilog.ts";
import type { Inbox } from "../../mail/inbox.ts";
import { NoMailbox } from "../../mail/inbox.ts";
import { KINDS, MAILBOX_LABEL } from "../../mail/mailboxes.ts";
import { InboxError } from "../../mail/source.ts";
import { RoutineMisfit, type Routines, splitWhen } from "../../reports/routines.ts";
import { decimals, InvalidValueError } from "../../std/compat.ts";
import { type Call, type Part, partition, unavailableCommands, words } from "./part.ts";

const INBOX_USAGE =
  "usage: /inbox (fetch now, show what came in since the last digest) | /inbox mock (a" +
  " stand-in mailbox) | /inbox outlook <client-id> <tenant-id>, then /inbox login outlook" +
  " (Outlook through Microsoft Graph) | /inbox gmail <client-id> <client-secret>, then /inbox" +
  " login gmail (Gmail and Google Calendar) | /inbox remove <outlook|gmail|mock> | /inbox on |" +
  " /inbox off (the scheduled fetch) | /inbox skip [<sender text>] | /inbox unskip <sender" +
  " text> (senders never stored nor read by the model) | /inbox keep <days> | /inbox slack" +
  " <webhook url> | /inbox slack off (the daily digest in a Slack channel too). Anything else," +
  " ask in words in the Inbox chat: read a mail, draft a reply, today's meetings.";

const ROUTINE_USAGE =
  "usage: /routine (list) | /routine add <when> [sonnet|opus|haiku] <what to look at> |" +
  " /routine cleanup <when> [model] (dead code and stale docs become small gated features) |" +
  " /routine report <when> [model] [how to write it] (the work since its last run:" +
  " commits, changes, the AI team's features) | /routine news <when> [model] <topic> (looked" +
  " up on the web) | /routine memory <when> [model] (the memory's clean-up: stale, duplicate," +
  " unused facts; proposals you apply with /memory apply <n>) | /routine slack <id>" +
  " <webhook url>|off (its reports in a Slack channel" +
  " too) | /routine pause <id> | /routine resume <id> (a paused one runs only with run) |" +
  " /routine run <id> | /routine rm <id>. <when>: daily HH:MM | weekly mon..sun HH:MM" +
  " | every <N>m | every <N>h";

/** `/inbox <arg>` -> the reply for the chat it was typed in. */
export async function inboxCommand(inbox: Inbox, arg: string): Promise<string> {
  const [head, ...rest] = words(arg);
  switch (head) {
    case undefined: {
      try {
        const { digest, spent } = await inbox.fetchNow();
        return `${digest}\n(model cost of the inbox so far: $${decimals(spent, 3)})`;
      } catch (e) {
        if (e instanceof NoMailbox) throw new InboxError(`${e.message}. ${INBOX_USAGE}`);
        throw e;
      }
    }
    case "mock": {
      if (rest.length > 0) return INBOX_USAGE;
      const folder = await inbox.useMock();
      return (
        `inbox: using the mock mailbox ${folder} (a JSON file there is a` +
        " mail; add one to see it arrive)."
      );
    }
    case "outlook":
      if (rest.length !== 2) return INBOX_USAGE;
      await inbox.connectOutlook(rest[0], rest[1]);
      return "inbox: Microsoft app saved. Now /inbox login outlook (opens your browser).";
    case "gmail":
      if (rest.length !== 2) return INBOX_USAGE;
      await inbox.connectGmail(rest[0], rest[1]);
      return "inbox: Google client saved. Now /inbox login gmail (opens your browser).";
    case "login":
      return login(inbox, rest);
    case "remove": {
      const kind = KINDS.find((k) => k === rest[0]);
      if (rest.length !== 1 || kind === undefined) return INBOX_USAGE;
      if (!(await inbox.remove(kind))) return `inbox: no ${MAILBOX_LABEL[kind]} mailbox`;
      return `inbox: ${MAILBOX_LABEL[kind]} removed; its mail and sign-in are forgotten.`;
    }
    case "on":
    case "off":
      if (rest.length > 0) return INBOX_USAGE;
      inbox.setScheduled(head === "on");
      return `inbox: scheduled fetch ${head}`;
    case "skip": {
      if (rest.length === 0) return skipping(inbox);
      const { text, forgotten } = inbox.skip(rest.join(" "));
      return `inbox: skipping senders containing '${text}'; ${forgotten} mail forgotten`;
    }
    case "unskip":
      inbox.unskip(rest.join(" "));
      return skipping(inbox);
    case "keep": {
      const days = rest[0];
      if (rest.length !== 1 || !/^[0-9]+$/.test(days) || Number(days) <= 0) return INBOX_USAGE;
      inbox.keepDays(Number(days));
      return `inbox: a mail is forgotten ${days} days after it was fetched`;
    }
    case "slack":
      return slackCommand(inbox, rest);
    default:
      return INBOX_USAGE;
  }
}

/** `/inbox login [outlook|gmail]`: the browser opens; bare, when only one real mailbox is set up. */
async function login(inbox: Inbox, rest: string[]): Promise<string> {
  const real = inbox.real();
  const kind = rest.length === 0 && real.length === 1 ? real[0] : real.find((k) => k === rest[0]);
  if (rest.length > 1 || kind === undefined) return INBOX_USAGE;
  const signed = await inbox.login(kind);
  // another mailbox of this kind, or none, may have come while the owner was in the browser
  if (signed === null) return "inbox: the mailbox changed during the sign-in; not saved.";
  return `inbox: signed in to ${signed.provider} as ${signed.who || "this account"}.`;
}

function skipping(inbox: Inbox): string {
  return `inbox: skipping senders containing: ${inbox.status().skip.join(", ") || "-"}`;
}

/** `/inbox slack` (where the digest goes), `slack off`, `slack <webhook url>`. */
async function slackCommand(inbox: Inbox, rest: string[]): Promise<string> {
  const { digestAt, slack } = inbox.status();
  const when = `daily digest (${digestAt})`;
  if (rest.length === 0) {
    return `inbox: the ${when} goes to ${slack ? "a Slack channel too" : "the Inbox chat only"}`;
  }
  if (rest.length > 1) return INBOX_USAGE;
  if (rest[0] === "off") {
    await inbox.slackTo(null);
    return "inbox: the daily digest goes to the Inbox chat only";
  }
  await inbox.slackTo(rest[0]);
  return `inbox: the ${when} also goes to that Slack channel; a test message is there now`;
}

/**
 * The inbox says what happened; where to fetch depends on where the human typed: the web UI
 * has a button, VS Code and the chat apps only the command. Only what left a mailbox ready to
 * fetch gets it: `mock`, and a `login` that signed in.
 */
function withFetchHint(apps: readonly string[], arg: string, call: Call, reply: string) {
  const [head, ...rest] = words(arg);
  const chose =
    (head === "mock" && rest.length === 0) ||
    (head === "login" && reply.startsWith("inbox: signed in"));
  if (!chose) return reply;
  const button = call.via === "web" && chatSource(call.chat, apps) === "web";
  return `${reply} ${button ? "Fetch now in Settings › Connections." : "Fetch now with /inbox."}`;
}

/** `apps`: the names of the chat apps, which tell a chat app's chat from the web's. */
export function inboxCommands(inbox: Inbox | null, apps: readonly string[]): Part {
  if (inbox === null) return unavailableCommands(["/inbox"]);
  return {
    "/inbox": async (arg, call) =>
      call.say(withFetchHint(apps, arg, call, await inboxCommand(inbox, arg))),
  };
}

/** `<when> [model] <what>` of `/routine add` and its kinds -> the schedule, the model and the prompt. */
function schedule(arg: string): { when: string; model: string; prompt: string } {
  const [when, rest] = splitWhen(arg);
  const [first, more] = partition(rest);
  const aliased = asAlias(first);
  const [model, prompt] = aliased === undefined ? ["", rest] : [aliased, more.trim()];
  return { when, model, prompt };
}

/** `/routine <arg>` -> the reply for the chat it was typed in. */
export async function routineCommand(routines: Routines, arg: string): Promise<string> {
  try {
    return await routineReply(routines, arg);
  } catch (e) {
    if (e instanceof RoutineMisfit) throw new InvalidValueError(ROUTINE_USAGE);
    throw e;
  }
}

async function routineReply(routines: Routines, arg: string): Promise<string> {
  const text = arg.trim();
  const [sub, tail] = partition(text);
  const rest = tail.trim();
  switch (sub) {
    case "": {
      const items = routines.status();
      if (items.length === 0) return `no routines yet. ${ROUTINE_USAGE}`;
      return items
        .map(
          (r) =>
            `${r.id} · ${r.when} · ${r.model}${r.slack ? " · slack" : ""}${r.paused ? " · paused" : ""}` +
            ` · last run ${r.lastRun.slice(0, 16).replace("T", " ")} · $${decimals(r.costUsd, 3)}` +
            ` · ${routines.title(r)}`,
        )
        .join("\n");
    }
    case "add":
    case "cleanup":
    case "report":
    case "news":
    case "memory": {
      const r = routines.add(sub === "add" ? "custom" : sub, schedule(rest));
      return `routine ${r.id} added: ${r.when}. /routine run ${r.id} runs it now.`;
    }
    case "slack": {
      const [rid, more] = partition(rest);
      const url = more.trim();
      if (url === "off") {
        await routines.slackTo(rid, null);
        return `routine ${rid}: its reports go to the Routines chat only`;
      }
      await routines.slackTo(rid, url);
      return `routine ${rid}: its reports also go to that Slack channel (a test message is there)`;
    }
    case "pause":
    case "resume": {
      routines.setPaused(rest, sub === "pause");
      return sub === "pause"
        ? `routine ${rest} paused: it runs only with /routine run until /routine resume ${rest}`
        : `routine ${rest} resumed`;
    }
    case "run": {
      const isNew = await routines.runNow(rest);
      return `routine ${rest}: ${isNew ? "reported in the Routines chat" : "nothing new"}`;
    }
    case "rm":
      routines.remove(rest);
      return `routine ${rest} removed`;
    default:
      return ROUTINE_USAGE;
  }
}

export function routineCommands(routines: Routines | null): Part {
  if (routines === null) return unavailableCommands(["/routine"]);
  return { "/routine": async (arg, { say }) => say(await routineCommand(routines, arg)) };
}
