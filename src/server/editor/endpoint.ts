import type { ServerResponse } from "node:http";
import { asEffort, Toolkit } from "../../core/domain.ts";
import type { ChannelMessage, SlipMessage, SpecData } from "../../core/wire.ts";
import { type Queue, startTask, untilAborted } from "../../std/aio.ts";
import { dropOldest } from "../chat_apps/bounded.ts";
import { secretRefusal } from "../commands/table.ts";
import { type Req, sendJson, sse } from "../http.ts";
import { answerOf, ChatTranscriber, OpenToolCalls, SLIP, type Verb, verbs } from "../lines.ts";
import { type Project, steer } from "../project.ts";
import type { Projects } from "../projects.ts";
import { answer, chatSlips, outcomeText } from "../slips.ts";
import {
  type Completion,
  chunkJson,
  completionOf,
  replyBody,
  toolCallDelta,
  toolResults,
  trailingToolResults,
  usageJson,
} from "./completion.ts";
import {
  chatId,
  type EditorMessage,
  editorContext,
  editorCwd,
  environment,
  images,
  lastUserText,
} from "./messages.ts";
import { ASK_TOOL, answered, asPicked, type Picked, pickedVerb } from "./picker.ts";
import {
  ASK_MODE_TOOLKIT,
  EDITOR_CALL_WAIT_MS,
  EditorCallRelay,
  type EditorTools,
  NO_TOOLS,
  type OutCall,
  remoteNote,
  type ToolDef,
  toolkitFor,
} from "./tools.ts";
import { allOf, EditorTurn, type TurnJob, type TurnStep } from "./turn.ts";

const LEAKED_SECRET_WARNING =
  "In a chat's first message Copilot may already have sent it to GitHub to title the chat: replace it.";
const NOT_RUN =
  "no result came back: the human sent a new message instead (the call may not have run)";
const ABANDON_TURN_AFTER_MS: number = EDITOR_CALL_WAIT_MS + 60_000;
const COPILOT_SSE_SEPARATOR = "\n";

interface EditorHost {
  readonly projects: Projects;
  readonly nothing: Toolkit | null;
  loggedIn(): Promise<boolean>;
}

interface EditorOptions {
  readonly tools: EditorTools;
}

class EditorConversation {
  readonly bridge: EditorCallRelay = new EditorCallRelay();
  readonly calls: OpenToolCalls = new OpenToolCalls();
  private tools: ToolDef[] = [];
  private toolNote: string = "";

  get offered(): readonly ToolDef[] {
    return this.tools;
  }

  get note(): string {
    return this.toolNote;
  }

  offer(tools: ToolDef[], note: string): void {
    this.tools = tools;
    this.toolNote = note;
  }
}

const conversationKey = (project: Project, chat: string): string =>
  `${project.user}\u0000${project.repo}\u0000${chat}`;

interface TurnStart {
  project: Project;
  chat: string;
  said: string;
  kit: Toolkit | null;
  stalled: EditorTurn[];
}

interface StartedJobs {
  queue: Queue<ChannelMessage>;
  jobs: TurnJob[];
}

function followedFeatures(completion: Completion, start: TurnStart): Set<string> {
  const { project, chat, stalled } = start;
  const running: string[] =
    completion.tools.length > 0
      ? project.links
          .featuresOf(chat)
          .filter((featureId: string): boolean => project.orch.running(featureId))
      : [];
  return new Set([
    ...running,
    ...stalled.flatMap((turn: EditorTurn): string[] => [...turn.lines.featureIds]),
  ]);
}

function startJobs(completion: Completion, start: TurnStart): StartedJobs {
  const { project, chat, said, kit } = start;
  const queue: Queue<ChannelMessage> = project.channels.subscribe();
  const jobs: TurnJob[] = start.stalled.map((turn: EditorTurn): TurnJob => turn.task);
  if (said.startsWith("/")) {
    const admin: boolean = completion.user.admin;
    jobs.push(
      startTask((signal: AbortSignal) =>
        project.commands.run(said, { chat, kit, admin, via: "editor", signal }),
      ),
    );
    return { queue, jobs };
  }
  const sent = steer(project, chat, said, {
    effort: asEffort(completion.reasoningEffort),
    kit,
    editorContext: editorContext(completion.messages),
    images: images(completion.messages),
    typedAt: completion.created,
  });
  if (!sent.told) jobs.push(sent.turn);
  return { queue, jobs };
}

interface SlipDecision {
  turn: EditorTurn;
  ask: SlipMessage;
  verb: Verb;
  picked: Picked | null;
}

export class EditorEndpoint {
  private readonly host: EditorHost;
  private readonly mode: EditorTools;
  private readonly conversations: Map<string, EditorConversation> = new Map();
  private readonly waiting: Set<EditorTurn> = new Set();

  constructor(host: EditorHost, options: EditorOptions) {
    this.host = host;
    this.mode = options.tools;
  }

  private lend(conversation: EditorConversation, tools: readonly ToolDef[]): Toolkit | null {
    const { bridge, note } = conversation;
    if (!this.host.projects.remote) return toolkitFor({ relay: bridge, tools, mode: this.mode });
    const kit: Toolkit | null = toolkitFor({ relay: bridge, tools, mode: "mcp" });
    if (kit === null || kit === ASK_MODE_TOOLKIT) return NO_TOOLS;
    return new Toolkit(kit.functions, kit.replacements, { readonly: kit.lendsNoWriters, note });
  }

  toolkitOf(chat: string, owner?: Project): Toolkit | null {
    const holders: Project[] = owner
      ? [owner]
      : this.host.projects
          .builtProjects()
          .filter((project: Project): boolean => project.links.featuresOf(chat).length > 0);
    if (holders.length > 1) return NO_TOOLS;
    const conversation: EditorConversation | undefined = holders[0]
      ? this.conversations.get(conversationKey(holders[0], chat))
      : undefined;
    return conversation ? this.lend(conversation, conversation.offered) : this.host.nothing;
  }

  private turnOf(callIds: Iterable<string>, user: string): EditorTurn | undefined {
    return [...this.waiting].find(
      (turn: EditorTurn): boolean => turn.project.user === user && turn.waitsOn(callIds),
    );
  }

  private release(turn: EditorTurn): string[] {
    this.waiting.delete(turn);
    return turn.release();
  }

  private async sayStillWaiting(turn: EditorTurn, ask: SlipMessage, said: string): Promise<void> {
    if (verbs(ask).includes("deny") && said === NOT_RUN) return;
    await turn.project.channels.notify(turn.chat, SLIP[ask.kind].still(ask));
  }

  private async answerSlip(turn: EditorTurn, ask: SlipMessage, said: string): Promise<void> {
    const picked: Picked | null = asPicked(said, ask);
    const verb: Verb | null = ask.rejecting ? "reject" : pickedVerb(ask, picked?.choice ?? null);
    if (verb === null) return this.sayStillWaiting(turn, ask, said);
    const asksWhy: boolean = !ask.rejecting && verb === "reject";
    const isWhySkipped: boolean = ask.rejecting === true && !picked?.why;
    if (asksWhy || isWhySkipped) {
      turn.lines.requeue({ ...ask, rejecting: asksWhy });
      return;
    }
    await this.decide({ turn, ask, verb, picked });
  }

  private async decide({ turn, ask, verb, picked }: SlipDecision): Promise<void> {
    const output: SpecData | null = picked && !ask.rejecting ? answered(ask, picked) : null;
    const kit: Toolkit | null = this.toolkitOf(turn.chat, turn.project);
    const done = await answer(turn.project, ask.channel, ask.key, {
      ...answerOf(verb),
      reason: picked?.why ?? "",
      ...(output ? { output } : {}),
      chat: turn.chat,
      ...(kit ? { kit } : {}),
    });
    await turn.project.channels.notify(turn.chat, outcomeText(ask, done));
  }

  async completions(request: Req, response: ServerResponse): Promise<void> {
    const body: unknown = await request.json();
    const completion: Completion = completionOf({ body, response, user: request.user });
    const results: Map<string, string> = trailingToolResults(completion.messages);
    if (results.size > 0) return this.resumeTurn(completion, results);
    return this.newTurn(completion);
  }

  private abandon(turn: EditorTurn, callIds: string[]): void {
    if (!turn.waitsOn(callIds)) return;
    this.release(turn);
    turn.stop();
  }

  private respond(completion: Completion, turn: EditorTurn): Promise<void> {
    return sse(
      completion.response,
      (signal: AbortSignal) => this.stream(completion, turn, signal),
      COPILOT_SSE_SEPARATOR,
    );
  }

  private handOver(turn: EditorTurn, calls: OutCall[]): Record<string, unknown> {
    const callIds: string[] = calls.map((call: OutCall): string => call.id);
    turn.awaitCalls(callIds);
    this.waiting.add(turn);
    setTimeout((): void => this.abandon(turn, callIds), ABANDON_TURN_AFTER_MS).unref();
    return toolCallDelta(calls);
  }

  private async *stream(
    completion: Completion,
    turn: EditorTurn,
    signal: AbortSignal,
  ): AsyncGenerator<string, void, undefined> {
    yield chunkJson(completion, { delta: { role: "assistant", content: "" } });
    let finishReason: string = "stop";
    let isOver: boolean = false;
    try {
      for (;;) {
        const next: IteratorResult<TurnStep, void> = await untilAborted(turn.steps.next(), signal);
        if (next.done) break;
        const step: TurnStep = next.value;
        if (typeof step !== "string") {
          finishReason = "tool_calls";
          yield chunkJson(completion, { delta: this.handOver(turn, step) });
          break;
        }
        if (step !== "") yield chunkJson(completion, { delta: { content: step } });
      }
      isOver = true;
    } finally {
      if (!isOver) turn.stop();
    }
    yield chunkJson(completion, { delta: {}, finishReason });
    const usage = turn.lines.usage;
    if (completion.includesUsage && finishReason === "stop" && Object.keys(usage).length > 0) {
      yield usageJson(completion, {
        promptTokens: usage.contextTokens ?? 0,
        completionTokens: usage.outputTokens ?? 0,
      });
    }
    yield "[DONE]";
  }

  private async resumeTurn(completion: Completion, results: Map<string, string>): Promise<void> {
    const turn: EditorTurn | undefined = this.turnOf(results.keys(), completion.user.name);
    if (turn === undefined) {
      return sendJson(
        completion.response,
        { error: "luxebots: this turn is gone (server restarted?); ask again" },
        410,
      );
    }
    this.release(turn);
    await this.answerSlips(turn, results);
    turn.bridge.resolve(Object.fromEntries(results));
    return this.respond(completion, turn);
  }

  private async answerSlips(turn: EditorTurn, results: Map<string, string>): Promise<void> {
    for (const [callId, said] of results) {
      const ask: SlipMessage | undefined = turn.slips.get(callId);
      turn.slips.delete(callId);
      if (ask) await this.answerSlip(turn, ask, said);
    }
  }

  private async settleStalled(
    chat: string,
    project: Project,
    messages: EditorMessage[],
  ): Promise<EditorTurn[]> {
    const stalled: EditorTurn[] = [...this.waiting].filter(
      (turn: EditorTurn): boolean => turn.chat === chat && turn.project === project,
    );
    const ran: Map<string, string> = toolResults(messages);
    for (const turn of stalled) {
      const got: Map<string, string> = new Map(
        this.release(turn).map((callId: string): [string, string] => [
          callId,
          ran.get(callId) ?? NOT_RUN,
        ]),
      );
      await this.answerSlips(turn, got);
      turn.bridge.resolve(Object.fromEntries(got));
      turn.close();
    }
    return stalled;
  }

  private async admit(completion: Completion): Promise<string | null> {
    const { response } = completion;
    const said: string = lastUserText(completion.messages);
    if (!said) {
      sendJson(response, { error: "no user message" }, 400);
      return null;
    }
    const refusal: string | null = secretRefusal(said, "editor");
    if (refusal) {
      const error: string = `luxebots: ${refusal}, not the editor. ${LEAKED_SECRET_WARNING}`;
      sendJson(response, { error }, 400);
      return null;
    }
    if (!(await this.host.loggedIn())) {
      sendJson(response, { error: "luxebots: not logged in" }, 409);
      return null;
    }
    return said;
  }

  private conversationOf(
    chat: string,
    project: Project,
    completion: Completion,
  ): EditorConversation {
    const key: string = conversationKey(project, chat);
    const conversation: EditorConversation =
      this.conversations.get(key) ?? new EditorConversation();
    this.conversations.delete(key);
    this.conversations.set(key, conversation);
    dropOldest(this.conversations);
    if (completion.tools.length > 0) {
      const note: string = this.host.projects.remote
        ? remoteNote({
            workspace: project.workspace,
            environment: environment(completion.messages),
          })
        : "";
      conversation.offer(completion.tools, note);
    }
    return conversation;
  }

  private async reply(completion: Completion, turn: EditorTurn): Promise<void> {
    if (completion.isStreamed) return this.respond(completion, turn);
    let content: string = "";
    for (let next = await turn.steps.next(); !next.done; next = await turn.steps.next()) {
      if (typeof next.value === "string") content += next.value;
    }
    return sendJson(completion.response, replyBody(completion, content));
  }

  private projectFor(completion: Completion): Project {
    const { projects } = this.host;
    const user: string = completion.user.name;
    const workspace: string | null = editorCwd(completion.messages, {
      known: projects.workspacesOf(user),
      remote: projects.remote,
    });
    const project: Project =
      projects.remote && workspace === null
        ? projects.shownTo(user)
        : projects.projectOf(user, workspace);
    projects.showInWebUi(project);
    return project;
  }

  private linesFor(
    completion: Completion,
    conversation: EditorConversation,
    start: TurnStart,
  ): ChatTranscriber {
    const { project, chat, kit, stalled } = start;
    const hasPicker: boolean =
      completion.isStreamed &&
      completion.tools.some((tool: ToolDef): boolean => tool.function?.name === ASK_TOOL);
    const drawn: Set<string> = new Set(kit?.functions.map((lent): string => lent.name));
    const lines: ChatTranscriber = new ChatTranscriber(followedFeatures(completion, start), {
      chat,
      box: hasPicker,
      drawn,
      root: project.repo,
      calls: conversation.calls,
    });
    for (const ask of stalled.flatMap((turn: EditorTurn): SlipMessage[] => [...turn.lines.asks])) {
      lines.requeue(ask);
    }
    return lines;
  }

  private async newTurn(completion: Completion): Promise<void> {
    const said: string | null = await this.admit(completion);
    if (said === null) return;
    const project: Project = this.projectFor(completion);
    const chat: string = chatId(completion.messages, project.repo);
    const isFirstSeen: boolean = !this.conversations.has(conversationKey(project, chat));
    const conversation: EditorConversation = this.conversationOf(chat, project, completion);
    const kit: Toolkit | null = completion.isStreamed
      ? this.lend(conversation, completion.tools)
      : this.host.nothing;
    const stalled: EditorTurn[] = await this.settleStalled(chat, project, completion.messages);
    const start: TurnStart = { project, chat, said, kit, stalled };
    const { queue, jobs } = startJobs(completion, start);
    const lines: ChatTranscriber = this.linesFor(completion, conversation, start);
    if (isFirstSeen && lines.box) {
      for (const ask of chatSlips(project, chat)) lines.requeue(ask);
    }
    const turn: EditorTurn = new EditorTurn({
      bridge: conversation.bridge,
      lines,
      task: allOf(jobs),
      project,
      chat,
      queue,
      offersTools: completion.tools.length > 0,
    });
    return this.reply(completion, turn);
  }
}
