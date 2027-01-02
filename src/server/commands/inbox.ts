import { asAlias } from "../../core/domain.ts";
import { chatSource } from "../../core/uilog.ts";
import type { MailboxKind } from "../../core/wire.ts";
import type { Inbox } from "../../mail/inbox.ts";
import { NoMailboxError } from "../../mail/inbox.ts";
import { MAILBOX_LABEL, MAILBOX_ORDER } from "../../mail/mailboxes.ts";
import { InboxError } from "../../mail/source.ts";
import { RoutineMisfit, type Routines, splitWhen } from "../../reports/routines.ts";
import { InvalidValueError } from "../../std/errors.ts";
import { decimals } from "../../std/text.ts";
import {
  type Call,
  type CommandCall,
  type Part,
  splitFirstWord,
  splitWords,
  unavailableCommands,
} from "./part.ts";

interface Outcome {
  readonly text: string;
  readonly isRefused: boolean;
}

type InboxHandler = (inbox: Inbox, rest: readonly string[]) => Outcome | Promise<Outcome>;

interface RoutineRequest {
  readonly routines: Routines;
  readonly verb: string;
  readonly rest: string;
}

type RoutineHandler = (request: RoutineRequest) => Outcome | Promise<Outcome>;

const INBOX_USAGE: string =
  "usage: /inbox (fetch now, show what came in since the last digest) | /inbox mock (a" +
  " stand-in mailbox) | /inbox outlook <client-id> <tenant-id>, then /inbox login outlook" +
  " (Outlook through Microsoft Graph) | /inbox gmail <client-id> <client-secret>, then /inbox" +
  " login gmail (Gmail and Google Calendar) | /inbox remove <outlook|gmail|mock> | /inbox on |" +
  " /inbox off (the scheduled fetch) | /inbox skip [<sender text>] | /inbox unskip <sender" +
  " text> (senders never stored nor read by the model) | /inbox keep <days> | /inbox slack" +
  " <webhook url> | /inbox slack off (the daily digest in a Slack channel too). Anything else," +
  " ask in words in the Inbox chat: read a mail, draft a reply, today's meetings.";

const ROUTINE_USAGE: string =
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

const ACCESS_AFTER_REMOVAL: Readonly<Record<MailboxKind, string>> = {
  outlook:
    " Microsoft keeps the permission until you remove it: https://myapps.microsoft.com (work" +
    " account) or https://account.live.com/consent/Manage (personal account).",
  gmail:
    " Google was asked to revoke the sign-in; to check: https://myaccount.google.com/permissions",
  mock: "",
};

const MAX_DATE_TIME_LENGTH: number = 16;

function done(text: string): Outcome {
  return { text, isRefused: false };
}

function refused(text: string): Outcome {
  return { text, isRefused: true };
}

async function fetchNow(inbox: Inbox): Promise<Outcome> {
  try {
    const { digest, spent } = await inbox.fetchNow();
    return done(`${digest}\n(model cost of the inbox so far: $${decimals(spent, 3)})`);
  } catch (error) {
    if (error instanceof NoMailboxError) throw new InboxError(`${error.message}. ${INBOX_USAGE}`);
    throw error;
  }
}

async function useMock(inbox: Inbox, rest: readonly string[]): Promise<Outcome> {
  if (rest.length > 0) return refused(INBOX_USAGE);
  const folder = await inbox.useMock();
  return done(
    `inbox: using the mock mailbox ${folder} (a JSON file there is a mail; add one to see it arrive).`,
  );
}

async function connectOutlook(inbox: Inbox, rest: readonly string[]): Promise<Outcome> {
  if (rest.length !== 2) return refused(INBOX_USAGE);
  await inbox.connectOutlook(rest[0], rest[1]);
  return done("inbox: Microsoft app saved. Now /inbox login outlook (opens your browser).");
}

async function connectGmail(inbox: Inbox, rest: readonly string[]): Promise<Outcome> {
  if (rest.length !== 2) return refused(INBOX_USAGE);
  await inbox.connectGmail(rest[0], rest[1]);
  return done("inbox: Google client saved. Now /inbox login gmail (opens your browser).");
}

async function login(inbox: Inbox, rest: readonly string[]): Promise<Outcome> {
  const real = inbox.realMailboxes();
  const kind =
    rest.length === 0 && real.length === 1 ? real[0] : real.find((each) => each === rest[0]);
  if (rest.length > 1 || kind === undefined) return refused(INBOX_USAGE);
  const signedIn = await inbox.login(kind);
  if (signedIn === null)
    return refused("inbox: the mailbox changed during the sign-in; not saved.");
  return done(`inbox: signed in to ${signedIn.provider} as ${signedIn.who || "this account"}.`);
}

async function removeMailbox(inbox: Inbox, rest: readonly string[]): Promise<Outcome> {
  const kind = MAILBOX_ORDER.find((each) => each === rest[0]);
  if (rest.length !== 1 || kind === undefined) return refused(INBOX_USAGE);
  if (!(await inbox.remove(kind))) return refused(`inbox: no ${MAILBOX_LABEL[kind]} mailbox`);
  return done(
    `inbox: ${MAILBOX_LABEL[kind]} removed; its mail and sign-in are forgotten.${ACCESS_AFTER_REMOVAL[kind]}`,
  );
}

function schedulingHandler(isOn: boolean): InboxHandler {
  return (inbox: Inbox, rest: readonly string[]): Outcome => {
    if (rest.length > 0) return refused(INBOX_USAGE);
    inbox.setScheduled(isOn);
    return done(`inbox: scheduled fetch ${isOn ? "on" : "off"}`);
  };
}

function skipping(inbox: Inbox): Outcome {
  return done(`inbox: skipping senders containing: ${inbox.status().skip.join(", ") || "-"}`);
}

function skip(inbox: Inbox, rest: readonly string[]): Outcome {
  if (rest.length === 0) return skipping(inbox);
  const { text, forgotten } = inbox.skip(rest.join(" "));
  return done(`inbox: skipping senders containing '${text}'; ${forgotten} mail forgotten`);
}

function unskip(inbox: Inbox, rest: readonly string[]): Outcome {
  inbox.unskip(rest.join(" "));
  return skipping(inbox);
}

function keep(inbox: Inbox, rest: readonly string[]): Outcome {
  const days = rest[0];
  if (rest.length !== 1 || !/^[0-9]+$/.test(days) || Number(days) <= 0) return refused(INBOX_USAGE);
  inbox.setKeepDays(Number(days));
  return done(`inbox: a mail is forgotten ${days} days after it was fetched`);
}

async function slack(inbox: Inbox, rest: readonly string[]): Promise<Outcome> {
  const { digestAt, slack: hasSlack } = inbox.status();
  const when = `daily digest (${digestAt})`;
  if (rest.length === 0) {
    return done(
      `inbox: the ${when} goes to ${hasSlack ? "a Slack channel too" : "the Inbox chat only"}`,
    );
  }
  if (rest.length > 1) return refused(INBOX_USAGE);
  if (rest[0] === "off") {
    await inbox.slackTo(null);
    return done("inbox: the daily digest goes to the Inbox chat only");
  }
  await inbox.slackTo(rest[0]);
  return done(`inbox: the ${when} also goes to that Slack channel; a test message is there now`);
}

const INBOX_HANDLERS: Readonly<Record<string, InboxHandler>> = {
  mock: useMock,
  outlook: connectOutlook,
  gmail: connectGmail,
  login,
  remove: removeMailbox,
  on: schedulingHandler(true),
  off: schedulingHandler(false),
  skip,
  unskip,
  keep,
  slack,
};

async function inboxOutcome(inbox: Inbox, argument: string): Promise<Outcome> {
  const [verb, ...rest] = splitWords(argument);
  if (verb === undefined) return fetchNow(inbox);
  if (!Object.hasOwn(INBOX_HANDLERS, verb)) return refused(INBOX_USAGE);
  return INBOX_HANDLERS[verb](inbox, rest);
}

export async function inboxCommand(inbox: Inbox, argument: string): Promise<string> {
  return (await inboxOutcome(inbox, argument)).text;
}

interface HintedReply {
  readonly apps: readonly string[];
  readonly argument: string;
  readonly call: Call;
  readonly text: string;
}

function withFetchHint({ apps, argument, call, text }: HintedReply): string {
  const [verb, ...rest] = splitWords(argument);
  const hasNewMailbox =
    (verb === "mock" && rest.length === 0) ||
    (verb === "login" && text.startsWith("inbox: signed in"));
  if (!hasNewMailbox) return text;
  const hasButton = call.via === "web" && chatSource(call.chat, apps) === "web";
  return `${text} ${hasButton ? "Fetch now in Settings › Connections." : "Fetch now with /inbox."}`;
}

export function inboxCommands(
  inbox: Inbox | null,
  apps: readonly string[],
  forgetFeed?: () => void,
): Part {
  if (inbox === null) return unavailableCommands(["/inbox"]);
  return {
    "/inbox": async (argument: string, call: CommandCall): Promise<boolean> => {
      const { text, isRefused } = await inboxOutcome(inbox, argument);
      if (!isRefused && splitWords(argument)[0] === "remove") forgetFeed?.();
      await call.say(withFetchHint({ apps, argument, call, text }));
      return !isRefused;
    },
  };
}

interface Schedule {
  readonly when: string;
  readonly model: string;
  readonly prompt: string;
}

function schedule(argument: string): Schedule {
  const { when, rest } = splitWhen(argument);
  const [first, more] = splitFirstWord(rest);
  const aliased = asAlias(first);
  const [model, prompt] = aliased === undefined ? ["", rest] : [aliased, more.trim()];
  return { when, model, prompt };
}

function listRoutines({ routines }: RoutineRequest): Outcome {
  const items = routines.status();
  if (items.length === 0) return done(`no routines yet. ${ROUTINE_USAGE}`);
  return done(
    items
      .map(
        (routine) =>
          `${routine.id} · ${routine.when} · ${routine.model}${routine.slack ? " · slack" : ""}${routine.paused ? " · paused" : ""}` +
          ` · last run ${routine.lastRun.slice(0, MAX_DATE_TIME_LENGTH).replace("T", " ")} · $${decimals(routine.costUsd, 3)}` +
          ` · ${routines.title(routine)}`,
      )
      .join("\n"),
  );
}

function addRoutine(kind: Parameters<Routines["add"]>[0]): RoutineHandler {
  return ({ routines, rest }: RoutineRequest): Outcome => {
    const routine = routines.add(kind, schedule(rest));
    return done(
      `routine ${routine.id} added: ${routine.when}. /routine run ${routine.id} runs it now.`,
    );
  };
}

async function routineSlack({ routines, rest }: RoutineRequest): Promise<Outcome> {
  const [id, more] = splitFirstWord(rest);
  const url = more.trim();
  if (url === "off") {
    await routines.slackTo(id, null);
    return done(`routine ${id}: its reports go to the Routines chat only`);
  }
  await routines.slackTo(id, url);
  return done(`routine ${id}: its reports also go to that Slack channel (a test message is there)`);
}

function setPaused({ routines, verb, rest }: RoutineRequest): Outcome {
  const isPaused = verb === "pause";
  routines.setPaused(rest, isPaused);
  return done(
    isPaused
      ? `routine ${rest} paused: it runs only with /routine run until /routine resume ${rest}`
      : `routine ${rest} resumed`,
  );
}

async function runRoutine({ routines, rest }: RoutineRequest): Promise<Outcome> {
  const isNew = await routines.runNow(rest);
  return done(`routine ${rest}: ${isNew ? "reported in the Routines chat" : "nothing new"}`);
}

function removeRoutine({ routines, rest }: RoutineRequest): Outcome {
  routines.remove(rest);
  return done(`routine ${rest} removed`);
}

const ROUTINE_HANDLERS: Readonly<Record<string, RoutineHandler>> = {
  "": listRoutines,
  add: addRoutine("custom"),
  cleanup: addRoutine("cleanup"),
  report: addRoutine("report"),
  news: addRoutine("news"),
  memory: addRoutine("memory"),
  slack: routineSlack,
  pause: setPaused,
  resume: setPaused,
  run: runRoutine,
  rm: removeRoutine,
};

async function routineOutcome(routines: Routines, argument: string): Promise<Outcome> {
  const [verb, tail] = splitFirstWord(argument.trim());
  if (!Object.hasOwn(ROUTINE_HANDLERS, verb)) return refused(ROUTINE_USAGE);
  try {
    return await ROUTINE_HANDLERS[verb]({ routines, verb, rest: tail.trim() });
  } catch (error) {
    if (error instanceof RoutineMisfit) throw new InvalidValueError(ROUTINE_USAGE);
    throw error;
  }
}

export async function routineCommand(routines: Routines, argument: string): Promise<string> {
  return (await routineOutcome(routines, argument)).text;
}

export function routineCommands(routines: Routines | null): Part {
  if (routines === null) return unavailableCommands(["/routine"]);
  return {
    "/routine": async (argument: string, { say }: CommandCall): Promise<boolean> => {
      const { text, isRefused } = await routineOutcome(routines, argument);
      await say(text);
      return !isRefused;
    },
  };
}
