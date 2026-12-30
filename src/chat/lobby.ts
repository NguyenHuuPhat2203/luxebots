/**
 * The lobby: the one place a human types. Every message passes the router (an invisible
 * classification call: department + model/effort, and whether it starts or answers the gated
 * flow), then goes on: IT work to the developer, the one writer; a big feature into the
 * gated flow (business-analyst spec -> plan -> coders -> review, a human gate at each step);
 * an answer to a waiting gate to that gate; a custom department to its own session; a
 * question about the human's mail to the inbox's agent (the Inbox chat goes straight to it).
 *
 * A chat is a lobby conversation with its own sessions and log channel: `""` (web default),
 * `web:<hex>` (more web chats), `vscode:<hex>` (one per Copilot conversation),
 * `telegram:<chat>[-<topic>]` (a private chat with the bot), `discord:<channel>` (a DM with
 * the bot). Its cost is not accounted to any feature.
 */
import { sessionName } from "../agents/agents.ts";
import {
  AsideAgent,
  DepartmentAgent,
  DeskAgent,
  newRouterVerdict,
  RouterAgent,
  type RoutingDecision,
} from "../agents/lobby_agents.ts";
import { IT, type Roster } from "../agents/roster.ts";
import type { Brain } from "../brains/brain.ts";
import { isClaudeSession, type SessionStore } from "../brains/sessions.ts";
import {
  type AgentAssignment,
  type Alias,
  type Attachment,
  AUTO,
  asEffort,
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  type Effort,
  newAgentTask,
  Role,
  type SessionFork,
  type Toolkit,
  type TraceEvent,
} from "../core/domain.ts";
import { checksFileIn } from "../core/flow.ts";
import type { Settings } from "../core/settings.ts";
import { DESK, DESK_FOR, INBOX_CHAT, type InboxDesk } from "../mail/inbox.ts";
import { apartNote, type Conductor, chatHolder } from "../orchestrator/conductor.ts";
import type { Orchestrator } from "../orchestrator/orchestrator.ts";
import { isOpen, waitingGate } from "../orchestrator/state.ts";
import type { Trust } from "../repo/trust.ts";
import { type Handle, isAbort } from "../std/aio.ts";
import type { Background } from "../std/background.ts";
import { decimals, errorText, isDir } from "../std/compat.ts";
import type { Analyses } from "./analyses.ts";
import type { Approvals } from "./approvals.ts";
import type { Changes } from "./changes.ts";
import type { Copies } from "./copies.ts";
import {
  type CarriedSteers,
  type ChatTraceListener,
  type DeveloperDeps,
  DeveloperTurn,
} from "./developer.ts";
import type { ChatHumans } from "./humans.ts";
import type { Rewinds } from "./rewinds.ts";
import { CHEAP_RUN, modelFor, OWNER_ONLY, policyOf, type Seat } from "./seats.ts";
import { type Ended, Turns } from "./turns.ts";

/** What the router runs on unless `/settings` names a model: a small one, thinking little. */
const ROUTER_DEFAULT = { model: "haiku", effort: "low" } as const satisfies {
  model: Alias;
  effort: Effort;
};

/** What a feature started with files attached says: its agents get its words only. */
const UNSEEN =
  "The team does not get attached files. To have it read one, cancel this feature, commit the file to the project and name it in your request.";

/** What a side question runs with: a few reads, and little money. */
const ASIDE_RUN = { maxCalls: 10, maxBudgetUsd: 0.25 } as const;

/** What `/btw` with no question answers. */
const ASIDE_USAGE =
  "/btw <question>: ask something on the side; the chat's developer never sees it or the answer";

export interface SayOptions {
  chat?: string;
  model?: ModelPick["model"];
  effort?: ModelPick["effort"];
  kit?: Toolkit | null;
  editorContext?: string;
  images?: readonly Attachment[];
  /** a follow-up: it waits for the chat's running turn, so the tool calls that wait for a human stay up */
  followUp?: boolean;
  /** not the owner speaking (a chat app's server channel); absent: the owner */
  seat?: Seat;
  /** the id its sender gave the message (the log's `client`): the point a new chat can be forked from is kept under it */
  id?: string;
  /** who the human asked for; absent: the router decides */
  mode?: Mode;
}

/** Who a human gives a new task to: the developer alone, the developer as a data analyst, or the whole team (the gated flow). */
export type Mode = "one" | "analysis" | "team";

/** A human's answer to a slip of a chat, as the answer funnel (`ui/slips.ts`) hands it over. */
export interface ChatSlipAnswer {
  approved: boolean;
  /** what to change (a Reject), or why a tool call is denied */
  reason: string;
  /** a tool call: this once, or for the rest of the chat */
  scope: "once" | "chat";
  /** the tools the chat's editor lends, for the turn a Reject asks (absent: the built-in ones) */
  kit?: Toolkit;
}

/** The model and effort a human picked for a message: null, none of their own (the default); `AUTO`, the router's. */
interface ModelPick {
  model: string | null;
  effort: Effort | typeof AUTO | null;
}

/** What a message runs on: what was picked, else the default. With the model left to the router, so is an effort nobody picked. */
function resolveRun(pick: ModelPick, route: RoutingDecision): { model: string; effort: Effort } {
  const auto = pick.model === AUTO;
  const effort = pick.effort ?? (auto ? AUTO : DEFAULT_EFFORT);
  return {
    model: auto ? route.model : (pick.model ?? DEFAULT_MODEL),
    effort: effort === AUTO ? route.effort : effort,
  };
}

/** One message of a chat with the picks it came with. */
interface ChatMessage extends ModelPick {
  text: string;
  chat: string;
  kit: Toolkit | null;
  /** what the editor sent with it (open file, selection, attachments): for the developer, not the router */
  editorContext: string;
  images: readonly Attachment[];
  seat: Seat | null;
  /** the sender's id of the message; `""`: none */
  id: string;
  mode: Mode | null;
}

/** Where a message goes; the desk carries the agent that answers it. */
type Destination<D> = "ask_only" | "decide" | { desk: D } | "department" | "start" | "developer";

/** What the lobby knows of a message's surroundings when it picks where it goes. */
export interface RoutingContext {
  /** ask mode: nothing is written */
  readonly readonly: boolean;
  /** a company server */
  readonly remote: boolean;
  /** the feature flow is on (off: `start` and `decide` go to the developer) */
  readonly flows: boolean;
}

/**
 * Where the router's `route` sends a message. Pure: `desk` = the inbox's agent when a mailbox is
 * chosen (or null). Ask mode (or a company server's web chat) lends nothing to work with: no
 * new feature, and no answer that would move a feature onto this chat's tools.
 */
export function destinationOf<D>(
  route: RoutingDecision,
  desk: D | null,
  { readonly, remote, flows }: RoutingContext,
): Destination<D> {
  const flow = flows && (route.department === IT || route.flow === "decide") ? route.flow : "none";
  if (flow !== "none" && readonly && (flow === "start" || !remote)) return "ask_only";
  if (flow === "decide") return "decide";
  if (route.department === DESK && desk !== null) return { desk };
  if (route.department !== IT) return "department";
  return flow === "start" ? "start" : "developer";
}

/** The router's `route` with who the human asked for: `team` starts a feature, `one` never does; an answer to a gate or a question for a department goes where the router says. `analysis` is always the developer's. */
export function routeForMode(route: RoutingDecision, mode: Mode | null): RoutingDecision {
  if (mode === "team") return { ...route, department: IT, flow: "start" };
  if (mode === "analysis") return { ...route, department: IT, flow: "none" };
  return mode === "one" && route.flow === "start" ? { ...route, flow: "none" } : route;
}

export interface LobbyOptions {
  /** the model each role runs on (`/settings`) */
  settings: DeveloperDeps["settings"] & Pick<Settings, "flowsOn">;
  /** the custom departments */
  roster: Pick<Roster, "departments" | "persona" | "department">;
  /** null: the developer remembers nothing */
  memory: DeveloperDeps["memory"];
  cwd?: string | null;
  onTrace?: ChatTraceListener | null;
  /** The human's words in a chat (a `said` fact quotes them). */
  said?: ((chat: string) => string) | null;
  /** The owner's chats, for the developer's `search_chats`; null: it has none. */
  chats?: DeveloperDeps["chats"];
  /** The auto memory notes, journaled when an owner's developer turn ends; null: not kept. */
  journal?: DeveloperDeps["journal"];
  /** The mailbox whose agent answers mail questions; null: none. */
  desk?: InboxDesk | null;
  /** What the developer leaves in the repo, kept as changes for a human to decide; null: none are kept. */
  changes?: (DeveloperDeps["changes"] & Pick<Changes, "held" | "noting" | "answer">) | null;
  /** Where the figures of the chats' developers are shown; null: nowhere. */
  canvas?: DeveloperDeps["canvas"];
  /** Which chats are analysis tasks, for good once their first message said so; null: none is. */
  analyses?: Pick<Analyses, "has" | "add"> | null;
  /** The data files as they were before an analysis worked; null: they are not kept. */
  originals?: DeveloperDeps["originals"];
  /** The copies of the repo that chats work in; null: every chat works in the repo. */
  copies?: Pick<Copies, "enter" | "where"> | null;
  /** The tool calls waiting for a human (`Context` forgets a chat's grants through the same one). */
  approvals: DeveloperDeps["approvals"] & Pick<Approvals, "denyForText" | "denyAll" | "answer">;
  /** Which job holds which file (the orchestrator's). */
  conductor: DeveloperDeps["conductor"] & Pick<Conductor, "watch">;
  /** What the human types while a chat's developer works (`ui/project.ts` steers through the same one). */
  steering: DeveloperDeps["steering"];
  /** The places of the agents at work, over every project. */
  slots: DeveloperDeps["slots"];
  /** The subagents of the chats' developers. */
  fleet: DeveloperDeps["fleet"];
  /** The cheap reviewer of a developer's running turn. */
  watchdog: DeveloperDeps["watchdog"];
  /** Whether its human trusts the repo (`/trust`); null: nothing here to trust, so it is. */
  trust?: (NonNullable<DeveloperDeps["trust"]> & Pick<Trust, "pin">) | null;
  /** Where the chats' developers stood before each message, for a fork. */
  rewinds: DeveloperDeps["rewinds"] & Pick<Rewinds, "copyOf">;
  /** What the human and the developer last said in a chat: what a side question reads when the developer has no session to copy. */
  recent?: ((chat: string) => string) | null;
  /** A chat's turn began (`running`) or its last one ended; called only when that changes. */
  onTurn?: (chat: string, running: boolean, ended?: Ended) => void;
}

/** What the lobby asks of the orchestrator: start a feature, answer a gate in words, list a chat's features, and run the repo's checks for the developer. */
type OrchestratorNeeds = "startFeature" | "decide" | "chatFeatures" | "remote" | "runChecks";

export class Lobby {
  private readonly orch: Pick<Orchestrator, OrchestratorNeeds>;
  private readonly brain: Brain;
  private readonly sessions: SessionStore;
  private readonly human: ChatHumans;
  private readonly background: Background;
  private readonly cwd: string;
  private readonly onTrace: ChatTraceListener | null;
  private readonly recent: ((chat: string) => string) | null;
  private readonly rewinds: LobbyOptions["rewinds"];
  private readonly settings: LobbyOptions["settings"];
  private readonly roster: LobbyOptions["roster"];
  /** Mail questions go to the inbox's agent (null: this install has none). */
  private readonly desk: InboxDesk | null;
  /** The changes the developer's turns leave (null: this lobby keeps none). */
  private readonly changes: LobbyOptions["changes"];
  private readonly analyses: NonNullable<LobbyOptions["analyses"]> | null;
  private readonly copies: NonNullable<LobbyOptions["copies"]> | null;
  /** The tool calls the chat's developer waits to make, and what the chat approved for itself. */
  private readonly approvals: LobbyOptions["approvals"];
  private readonly conductor: LobbyOptions["conductor"];
  private readonly turns: Turns;
  private readonly developer: DeveloperTurn;
  private readonly trust: LobbyOptions["trust"];

  constructor(
    orch: Pick<Orchestrator, OrchestratorNeeds>,
    brain: Brain,
    sessions: SessionStore,
    human: ChatHumans,
    background: Background,
    opts: LobbyOptions,
  ) {
    this.changes = opts.changes ?? null;
    this.analyses = opts.analyses ?? null;
    this.copies = opts.copies ?? null;
    this.conductor = opts.conductor;
    const { changes, conductor } = this;
    // a chat holds the files of its open change until a human decides it; its slip says what
    // another tree of the repo (a feature's worktree) changes too
    if (changes !== null) {
      conductor.watch(() => changes.held());
      changes.noting((chat, files) => {
        const apart = conductor.elsewhere(chatHolder(chat), files, this.where(chat));
        return apart.length > 0 ? [apartNote(apart)] : [];
      });
    }
    this.approvals = opts.approvals;
    this.trust = opts.trust ?? null;
    this.orch = orch;
    this.brain = brain;
    this.sessions = sessions;
    this.human = human;
    this.background = background;
    this.cwd = opts.cwd ?? process.cwd();
    this.onTrace = opts.onTrace ?? null;
    this.recent = opts.recent ?? null;
    this.rewinds = opts.rewinds;
    this.settings = opts.settings;
    this.roster = opts.roster;
    this.desk = opts.desk ?? null;
    this.turns = new Turns({
      background,
      say: (chat, text) => human.notify(chat, text),
      onTurn: opts.onTurn,
    });
    this.developer = new DeveloperTurn({
      brain,
      sessions,
      settings: opts.settings,
      human,
      orch,
      conductor,
      turns: this.turns,
      approvals: this.approvals,
      slots: opts.slots,
      steering: opts.steering,
      fleet: opts.fleet,
      watchdog: opts.watchdog,
      rewinds: this.rewinds,
      changes,
      canvas: opts.canvas ?? null,
      analyses: this.analyses,
      originals: opts.originals ?? null,
      memory: opts.memory,
      cwd: this.cwd,
      onTrace: this.onTrace,
      said: opts.said ?? null,
      chats: opts.chats ?? null,
      journal: opts.journal ?? null,
      trust: this.trust,
      again: (carried: CarriedSteers, signal) =>
        this.turn(
          { ...carried, model: null, effort: null, editorContext: "", id: "", mode: null },
          signal,
        ),
    });
  }

  /**
   * `model`/`effort` = the human's pick (see `Wanted`).
   * Editor turns add `kit` (its tools), `editorContext` (open file, selection, attachments:
   * for the developer, not the router) and `images`. Returns the turn's handle: done when
   * every visible line of this turn is out; aborting it stops the agent (Stop).
   */
  say(text: string, opts: SayOptions = {}): Handle<void> {
    const { chat = "", model = null, effort = null, kit = null, images = [] } = opts;
    const t: ChatMessage = {
      text,
      chat,
      model,
      effort,
      kit,
      editorContext: opts.editorContext ?? "",
      images,
      seat: opts.seat ?? null,
      id: opts.id ?? "",
      mode: opts.mode ?? null,
    };
    if (t.mode === "analysis") this.analyses?.add(chat);
    if (!opts.followUp) this.approvals.denyForText(chat, text);
    return this.turns.start(chat, (signal) => this.turn(t, signal));
  }

  /**
   * Stop every turn of `chat`, the running one and those waiting in line; false: there was
   * none. The tool calls that wait are denied first.
   */
  stop(chat: string): boolean {
    this.approvals.denyAll(chat, "the human stopped the run");
    return this.turns.stop(chat);
  }

  /** A turn of `chat` runs or waits in line. */
  running(chat: string): boolean {
    return this.turns.running(chat);
  }

  /** The folder `chat` works in. */
  private where(chat: string): string {
    return this.copies?.where(chat) ?? this.cwd;
  }

  /** The developer works on `task` in its chat's folder; a copy that cannot be made ends the turn with the reason, before anything runs. */
  private async work(
    task: AgentAssignment,
    kit: Toolkit | null,
    signal: AbortSignal,
    seat: Seat | null,
    id: string,
  ): Promise<void> {
    let cwd = this.cwd;
    try {
      cwd = (await this.copies?.enter(task.channel, signal)) ?? cwd;
    } catch (e) {
      if (isAbort(e)) throw e;
      this.turns.fail(signal);
      await this.human.notify(
        task.channel,
        `this task's own copy of the code could not be made: ${errorText(e)}`,
      );
      return;
    }
    await this.developer.run({ ...task, cwd }, kit, signal, seat, id);
  }

  /**
   * A turn the harness itself asks of the chat's developer (/learn, /retro apply):
   * no router, the model /settings names for it or the default. Returns its handle.
   */
  develop(text: string, opts: { chat?: string; kit?: Toolkit | null } = {}): Handle<void> {
    const { chat = "", kit = null } = opts;
    const turn = async (signal: AbortSignal): Promise<void> => {
      const o = this.settings.role(String(Role.SOFTWARE_ENGINEER));
      const task = newAgentTask({
        channel: chat,
        instruction: text,
        cwd: this.cwd,
        model: o.model || DEFAULT_MODEL,
        effort: o.effort || DEFAULT_EFFORT,
      });
      await this.work(task, kit, signal, null, "");
    };
    return this.turns.start(chat, turn);
  }

  /**
   * A human's answer to the slip `key` of `chat` (the funnel's `kindOf` of `ui/slips.ts` says which kind it is) -> what
   * happened, or null when no such slip is up. A change kept or sent back; a sent-back one
   * asks the developer to do it again, in a turn of its own (with `kit`, the chat's tools).
   */
  answerSlip(chat: string, key: string, a: ChatSlipAnswer): string | null {
    if (key.startsWith("tool:")) return this.approvals.answer(chat, key, a);
    const files = this.changes?.files(chat) ?? [];
    const done = this.changes?.answer(chat, key, a.approved, a.reason) ?? null;
    if (done === null) return null;
    // a human read the change that edits the checks file: it is the one that counts now
    if (a.approved && checksFileIn(files) !== null) {
      const dir = this.where(chat);
      this.trust?.pin(...(dir === this.cwd ? [] : [dir]));
    }
    this.conductor.wake(); // its files are free now
    if (done.redo !== undefined) this.develop(done.redo, { chat, kit: a.kit });
    return done.note;
  }

  private async turn(t: ChatMessage, signal: AbortSignal): Promise<void> {
    const { text, chat, seat } = t;
    const policy = policyOf(seat);
    const kit = policy.kit ?? t.kit;
    const desk = policy.owns && this.desk?.ready() ? this.desk : null; // the owner's mail
    const deskTask = (on: { model: string; effort: Effort }): AgentAssignment =>
      newAgentTask({
        channel: chat,
        instruction: text,
        cwd: this.cwd,
        images: t.images,
        ...on,
      });
    if (desk !== null && chat === INBOX_CHAT) {
      // the inbox's own chat: no router in between, and cheap unless the human picked otherwise
      const own = (x: string | null) => (x === null || x === AUTO ? undefined : x);
      const on = {
        model: own(t.model) ?? CHEAP_RUN.model,
        effort: asEffort(own(t.effort)) ?? CHEAP_RUN.effort,
      };
      await this.mail(desk, deskTask(on), signal);
      return;
    }
    const flows = this.settings.flowsOn();
    const [waiting, open] = this.gates(chat, flows);
    const mode = this.analyses?.has(chat) ? "analysis" : t.mode;
    const route = routeForMode(
      await this.route(text, chat, waiting, open, desk !== null, signal),
      mode,
    );
    const o = this.settings.role(String(Role.SOFTWARE_ENGINEER)); // /settings > pick > default
    const on = resolveRun(t, route);
    const task = newAgentTask({
      channel: chat,
      instruction: t.editorContext !== "" ? `${text}\n\n${t.editorContext}` : text,
      cwd: this.cwd,
      images: t.images,
      // a stranger's question runs on the cheapest model, whatever anyone picked
      ...modelFor(seat, {
        model: o.model || on.model,
        effort: o.effort || on.effort,
      }),
    });
    const dest = destinationOf(route, desk, {
      readonly: kit?.readonly ?? false,
      remote: this.orch.remote,
      flows,
    });
    if (typeof dest === "object") {
      await this.mail(dest.desk, deskTask(on), signal);
      return;
    }
    switch (dest) {
      case "ask_only":
        await this.human.notify(chat, policy.askOnly);
        break;
      case "decide":
        if (policy.owns) await this.decide(chat, text, route, waiting, kit);
        else await this.human.notify(chat, OWNER_ONLY);
        break;
      case "department":
        await this.department(route.department, task, seat, signal);
        break;
      case "start": {
        const fid = await this.orch.startFeature(text, {
          model: task.model,
          effort: task.effort,
          chat,
          editor: kit !== null,
        });
        await this.human.notify(chat, `feature ${fid} started: ${text.slice(0, 80)}`);
        if (t.images.length > 0) await this.human.notify(chat, UNSEEN);
        break;
      }
      case "developer":
        await this.work(task, kit, signal, seat, t.id);
        break;
      default: {
        const never: never = dest;
        throw new Error(`no case for ${never}`);
      }
    }
  }

  /**
   * `/btw <question>`: a side question about `chat`, answered in it as an aside. It needs neither the
   * chat's lock nor an idle chat: its own read-only run (no shell, no writes, no notes, few calls and
   * little money) asks a copy of the developer's session as it stands, and the copy's session id is
   * thrown away, so the developer's session, its next turn and the log it replays never hold the
   * question or the answer. Without a session of the developer's (none yet, or another provider's)
   * it reads the chat's recent lines instead. A guest's runs on the cheapest model and confined to the repo.
   * ponytail: Stop does not reach it, and it reads a session the developer may be writing; a handle in
   * `turns` when a side question runs long enough to need a Stop.
   */
  aside(chat: string, question: string, opts: { seat?: Seat } = {}): Handle<void> {
    const seat = opts.seat ?? null;
    return this.background.spawn((signal) => this.beside(chat, question.trim(), seat, signal));
  }

  private async beside(
    chat: string,
    question: string,
    seat: Seat | null,
    signal: AbortSignal,
  ): Promise<void> {
    if (question === "") {
      await this.human.notify(chat, ASIDE_USAGE);
      return;
    }
    const policy = policyOf(seat);
    const who = sessionName(String(Role.SOFTWARE_ENGINEER), seat);
    const own = this.sessions.get(chat, who);
    const stands: SessionFork | null =
      own === null ? this.rewinds.copyOf(chat, who) : { session: own, at: null };
    const copy = stands !== null && isClaudeSession(stands.session) ? stands : null;
    const recent = copy === null ? (this.recent?.(chat) ?? "") : "";
    const o = this.settings.role(String(Role.SOFTWARE_ENGINEER));
    const at = this.where(chat);
    const task = newAgentTask({
      channel: chat,
      instruction:
        recent === ""
          ? question
          : `The chat so far:\n\n${recent}\n\nThe side question: ${question}`,
      cwd: isDir(at) ? at : this.cwd, // its copy may not be made yet
      ...modelFor(seat, { model: o.model || DEFAULT_MODEL, effort: o.effort || DEFAULT_EFFORT }),
    });
    const agent = new AsideAgent(this.brain, this.sessions, {
      ...ASIDE_RUN,
      copy,
      seat,
      confined: policy.confined,
      kit: policy.kit,
      cacheTtl: this.settings.cacheTtl(),
    });
    try {
      const done = await agent.run(task, undefined, signal);
      await this.human.aside(
        chat,
        `btw: ${question}\n\n${done.output}\n\n($${decimals(done.cost, 3)})`,
      );
    } catch (e) {
      if (isAbort(e)) throw e;
      await this.human.notify(chat, `btw failed: ${errorText(e)}`);
    }
  }

  /**
   * For the router: (waiting at a gate, still open), id -> 'gate <g>: <request>' /
   * '<state>: <request>', latest first. Maps, not objects: a feature id can be all digits.
   * Both empty while the feature flow is off (`flows`): the router hears of no feature.
   */
  private gates(chat: string, flows: boolean): [Map<string, string>, Map<string, string>] {
    const waiting = new Map<string, string>();
    const open = new Map<string, string>();
    for (const f of flows ? this.orch.chatFeatures(chat) : []) {
      const w = waitingGate(f);
      if (w) {
        const task = w[1] ? ` (task ${w[1]})` : "";
        waiting.set(f.id, `gate ${w[0]}${task}: ${f.request.slice(0, 100)}`);
      }
      if (isOpen(f)) {
        open.set(f.id, `${f.state}: ${f.request.slice(0, 100)}`);
      }
    }
    return [waiting, open];
  }

  /**
   * Silent: only a quota reading reaches the UI. If routing fails the message still
   * goes out, to IT at the default model.
   */
  private async route(
    text: string,
    chat: string,
    waiting: Map<string, string>,
    open: Map<string, string>,
    mail: boolean,
    signal: AbortSignal,
  ): Promise<RoutingDecision> {
    if (text.trim() === "")
      return newRouterVerdict({ department: IT, model: DEFAULT_MODEL, effort: DEFAULT_EFFORT }); // images only: nothing to route
    const o = this.settings.role(String(Role.ROUTER));
    const task = newAgentTask({
      channel: "",
      instruction: text,
      cwd: this.cwd,
      model: o.model || ROUTER_DEFAULT.model,
      effort: o.effort || ROUTER_DEFAULT.effort,
    });
    const departments = this.roster.departments();
    if (mail) departments.set(DESK, DESK_FOR);
    const [name, prompt] = this.roster.persona(Role.ROUTER);
    const router = new RouterAgent(this.brain, this.sessions, {
      departments,
      waiting,
      open,
      name,
      prompt,
    });

    const trace = (ev: TraceEvent): void => {
      if (this.onTrace && ev.kind === "rate_limit") this.onTrace(chat, Role.ROUTER, ev);
    };

    try {
      const { output: route } = await router.run(task, trace, signal);
      return route;
    } catch (e) {
      if (isAbort(e)) throw e;
      return newRouterVerdict({ department: IT, model: DEFAULT_MODEL, effort: DEFAULT_EFFORT });
    }
  }

  /**
   * The human answered a gate in words. The router only proposes: the answer counts
   * when this chat has exactly one gate waiting, or the message itself names the
   * feature; otherwise ask which. A human gate is never decided on a guess.
   */
  private async decide(
    chat: string,
    text: string,
    route: RoutingDecision,
    waiting: Map<string, string>,
    kit: Toolkit | null,
  ): Promise<void> {
    const [only] = waiting.keys();
    const fid = waiting.size === 1 ? only : route.featureId;
    if (!fid || (waiting.size > 1 && !text.includes(fid))) {
      const gates = [...waiting].map(([k, v]) => `\`${k}\` (${v})`).join("; ");
      await this.human.notify(
        chat,
        `Which gate? Waiting: ${gates}. Name it: \`/approve <id>\` or` +
          " `/reject <id> <what to change>`.",
      );
      return;
    }
    const note = await this.orch.decide(fid, route.approved, {
      reason: route.reason,
      chat,
      editor: kit !== null,
    });
    await this.human.notify(
      chat,
      note ? `feature ${fid} ${note}` : `feature ${fid} is not waiting at a gate`,
    );
  }

  /**
   * A custom department answers in its own session per chat and seat; no team, no feature. A
   * guest's: with the guest's kit and limits; anyone's but the owner's reads inside the repo.
   */
  private async department(
    name: string,
    task: AgentAssignment,
    seat: Seat | null,
    signal: AbortSignal,
  ): Promise<void> {
    const a = this.roster.department(name);
    if (a === null) {
      // the router only names known departments; the roster changed since
      await this.human.notify(task.channel, `unknown department ${name}`);
      return;
    }
    const policy = policyOf(seat);
    // built inside the guarded call: a persona that cannot be read is said in the chat
    const agent = () =>
      new DepartmentAgent(this.brain, this.sessions, {
        name: a.name,
        prompt: a.prompt,
        kit: policy.kit,
        seat,
        confined: policy.confined,
        ...policy.run,
      });
    await this.answer((t, trace, s) => agent().run(t, trace, s), name, task, signal);
  }

  /**
   * The inbox's agent answers about the human's mail, in its own session per chat.
   * It has tools that read mail and nothing else: mail is text from outside the team.
   */
  private async mail(desk: InboxDesk, task: AgentAssignment, signal: AbortSignal): Promise<void> {
    const agent = () =>
      new DeskAgent(this.brain, this.sessions, {
        name: DESK,
        prompt: desk.persona(),
        functions: desk.tools(),
      });
    await this.answer((t, trace, s) => agent().run(t, trace, s), DESK, task, signal);
  }

  /**
   * What a department and the desk share: `run` answers `task` in the chat, in the session
   * its agent keeps there (`department:<name>`); a failure is said in the chat, a Stop goes on up.
   */
  private async answer(
    run: (
      task: AgentAssignment,
      trace: ((ev: TraceEvent) => void) | undefined,
      signal: AbortSignal,
    ) => Promise<unknown>,
    name: string,
    task: AgentAssignment,
    signal: AbortSignal,
  ): Promise<void> {
    const chat = task.channel;
    const on = this.onTrace;
    const trace = on ? (ev: TraceEvent) => on(chat, name, ev) : undefined;
    try {
      await run(task, trace, signal);
    } catch (e) {
      if (isAbort(e)) throw e;
      this.turns.fail(signal);
      await this.human.notify(chat, `${name} could not answer: ${errorText(e)}`);
    }
  }
}
