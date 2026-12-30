/** A turn of a chat's developer: the agent built with the chat's tools, memory, approvals, checks and steering, and the change it leaves. */
import path from "node:path";
import { sessionName } from "../agents/agents.ts";
import { CREW, DeveloperAgent } from "../agents/lobby_agents.ts";
import type { Brain } from "../brains/brain.ts";
import type { SessionStore } from "../brains/sessions.ts";
import {
  type AgentAssignment,
  type Approval,
  type Attachment,
  type BrainRequest,
  type HarnessTool,
  Role,
  type ShellWatch,
  type Subagent,
  type Toolkit,
  type TraceEvent,
} from "../core/domain.ts";
import type { CheckResult } from "../core/flow.ts";
import { memoryDir } from "../core/home.ts";
import type { NotesJournal } from "../core/notes_journal.ts";
import type { Settings } from "../core/settings.ts";
import type { UiLog } from "../core/uilog.ts";
import type { WatchSeverity } from "../core/wire.ts";
import { Caller, type Memory } from "../memory/index.ts";
import { memoryTools } from "../memory/tools.ts";
import { apartNote, type Conductor, chatHolder } from "../orchestrator/conductor.ts";
import type { Orchestrator } from "../orchestrator/orchestrator.ts";
import type { JobUpdate } from "../repo/checks.ts";
import * as checks from "../repo/checks.ts";
import { pdfTool } from "../repo/pdf.ts";
import { fingerprint, RAW_DATA } from "../repo/repo.ts";
import { NOT_TRUSTED, type Trust } from "../repo/trust.ts";
import { isAbort, type Slots } from "../std/aio.ts";
import { errorText, isFile, relativeTo, resolveReal } from "../std/compat.ts";
import type { Analyses } from "./analyses.ts";
import { AnswerCheck } from "./answer_check.ts";
import type { Approvals } from "./approvals.ts";
import type { Canvas } from "./canvas.ts";
import type { Changes } from "./changes.ts";
import { searchChatsTool } from "./chat_search.ts";
import type { Fleet } from "./fleet.ts";
import type { Changed, DataTurn, Originals } from "./originals.ts";
import type { Rewinds } from "./rewinds.ts";
import { modeFor, policyOf, type Seat } from "./seats.ts";
import type { RunInbox, Steering } from "./steering.ts";
import { turnChecks } from "./turn_checks.ts";
import type { Ended, Turns } from "./turns.ts";
import type { Watchdog } from "./watchdog.ts";

/** What a chat's developer says to its humans. */
export interface DeveloperHumans {
  notify(chat: string, text: string): Promise<void>;
  job(chat: string, job: JobUpdate): void;
  watchdog(chat: string, severity: WatchSeverity, note: string): void;
}

/** Where the trace lines of a run go: its chat, the agent's name and the line. */
export type ChatTraceListener = (chat: string, role: string, ev: TraceEvent) => void;

/** What the human told the developer after its run had read its last message: a turn of its own. */
export interface CarriedSteers {
  readonly text: string;
  readonly chat: string;
  readonly kit: Toolkit | null;
  readonly images: readonly Attachment[];
  readonly seat: Seat | null;
}

/** What a developer's turn asks before it may stop (the repo's checks, an analysis's self-check), or null. */
type BeforeStop = BrainRequest["beforeStop"];

/** What this turn's agent is built from: the pieces `run` made before it. */
interface DeveloperWiring {
  readonly task: AgentAssignment;
  readonly kit: Toolkit | null;
  readonly seat: Seat | null;
  /** the developer's session name for this seat */
  readonly who: string;
  readonly remembered: { functions: readonly HarnessTool[]; task: AgentAssignment };
  readonly heard: RunInbox;
  readonly control: BrainRequest["onControl"];
  readonly beforeStop: BeforeStop;
  readonly mode: Approval;
  readonly ask: NonNullable<BrainRequest["canUseTool"]>;
  readonly data: DataTurn | null;
}

/** What the developer reads when it writes a note after its chat read the web. */
const NOTES_CLOSED =
  "this chat has read the web: no note is written from it. Say what is worth keeping, for the" +
  " human to tell you in a chat that has not.";

/** What the analyst reads when it would write over a data file. */
const DATA_KEPT =
  "a data file is not edited in an analysis: write what you make to a new file, with a script." +
  " Say what is wrong in the data, for the human to decide.";

/** What the analyst reads when a command of its changed a data file; `kept`: where the content from before is. */
const DATA_CHANGED = (file: string, kept: string | null): string =>
  [
    `[luxebots] ${file} changed while your command ran, and it was there before this work: raw data stays as it is.`,
    "These are the app's words, not the human's.",
    `The human has been told${kept === null ? "" : ' and can put it back with "Put this file back" in Changes; do not put it back yourself'}.`,
    "Take it that your command did it. Find the write: read the script and the modules and libraries it calls.",
    "Do not run it again as it is; make what you wrote write to a new file.",
    kept === null
      ? "There is no copy of it from before: say so."
      : `Its content from before is in ${kept}, a file without an extension that only a command can open, not Read` +
        " (in Python: io.BytesIO(open(path, 'rb').read())). Only read it, and use it until the human has put the file back.",
    "Say in the first lines of your answer what happened and what the whole file lost: rows, columns and, in a workbook, sheets.",
  ].join(" ");

/** What the chat hears then. */
const dataNote = (file: string, kept: string | null): string =>
  `the data file ${file} changed while a command of the agent ran.` +
  (kept === null
    ? " There is no copy of it from before."
    : ' It is kept as it was before: open Changes, pick the file and press "Put this file back".');

/** What a chat hears, once, when its developer first reads the web. */
const WEB_READ =
  "this chat has read the web: from here a command, a fact to remember and a skill wait for" +
  " your OK, and a page opens on its own only at an address you typed or a search returned." +
  " /new starts clean.";

/** What the developer of a task in a copy (at `cwd`) is told of the human's own folder, `repo`. */
const inCopy = (cwd: string, repo: string): string =>
  `You work in this task's own copy of the project, a git worktree at ${cwd}. The human's folder is ${repo}:` +
  " never write there, by a command either; a path they give inside it means the same file in your copy." +
  " The human brings your change into their folder, or makes it a pull request, once you are done.";

export interface DeveloperDeps {
  readonly brain: Brain;
  readonly sessions: SessionStore;
  readonly settings: Pick<Settings, "approval" | "cacheTtl" | "role">;
  readonly human: DeveloperHumans;
  readonly orch: Pick<Orchestrator, "runChecks">;
  /** Where the developer takes its place among the agents at work: at once, a human waits for it. */
  readonly slots: Pick<Slots, "hold">;
  readonly conductor: Pick<
    Conductor,
    "running" | "wake" | "shared" | "elsewhere" | "wrote" | "refuse"
  >;
  readonly turns: Pick<Turns, "fail" | "failed">;
  readonly approvals: Pick<Approvals, "gate" | "readWeb" | "watch">;
  readonly steering: Pick<
    Steering,
    "listen" | "note" | "word" | "owed" | "leave" | "carry" | "settle"
  >;
  readonly fleet: Pick<Fleet, "watch">;
  readonly watchdog: Pick<Watchdog, "watch">;
  readonly rewinds: Pick<Rewinds, "mark" | "copyOf" | "settle">;
  /** What the developer leaves in the repo, kept as changes for a human to decide; null: none are kept. */
  readonly changes: Pick<
    Changes,
    "begin" | "end" | "files" | "checked" | "cost" | "keep" | "original" | "shellWatch"
  > | null;
  /** Where the figures the developer makes are shown; null: nowhere. */
  readonly canvas: Pick<Canvas, "collect" | "tool"> | null;
  /** Which chats are analysis tasks; null: none. */
  readonly analyses: Pick<Analyses, "has"> | null;
  /** The data files as they were before an analysis worked; null: they are not kept. */
  readonly originals: Pick<Originals, "begin"> | null;
  /** null: the developer remembers nothing */
  readonly memory: Pick<Memory, "agents" | "harness"> | null;
  readonly cwd: string;
  readonly onTrace: ChatTraceListener | null;
  /** The owner's chats, for the owner's `search_chats`; null: the developer has none. */
  readonly chats: Pick<UiLog, "find" | "title"> | null;
  /** The auto memory notes, journaled when an owner's turn ends; null: not kept. */
  readonly journal: Pick<NotesJournal, "sync"> | null;
  /** The human's words in a chat (a `said` fact quotes them). */
  readonly said: ((chat: string) => string) | null;
  /** Whether its human trusts the repo (`/trust`); null: nothing here to trust, so it is. */
  readonly trust: Trust | null;
  /** Runs what was told after the run's last read as a turn of its own, in this one. */
  readonly again: (carried: CarriedSteers, signal: AbortSignal) => Promise<void>;
}

export class DeveloperTurn {
  private readonly d: DeveloperDeps;
  /** chat -> what was last said of its change's files that other jobs change too: said again only when it changes */
  private readonly overlaps = new Map<string, string[]>();
  /** The chats told their repo is not trusted, in this run of the app: said once each. */
  private readonly warned = new Set<string>();

  constructor(deps: DeveloperDeps) {
    this.d = deps;
  }

  /**
   * The chat's developer works (`work`), and what it leaves in the repo is kept as a change:
   * the turn ends with the rule of the change gate, which passes it on its own or puts a slip
   * to a human (always, when someone but the owner asked: `seat`). The developer never waits
   * for the slip. While it works the conductor counts it as writing; when the turn is over, a
   * file of its change that another job holds too (a shell command wrote it), or that another
   * tree of the repo changes too (a feature's worktree), is said.
   */
  async run(
    task: AgentAssignment,
    kit: Toolkit | null,
    signal: AbortSignal,
    seat: Seat | null,
    id: string,
  ): Promise<void> {
    const { changes, conductor, human, turns } = this.d;
    const chat = task.channel;
    const holder = chatHolder(chat);
    // a change in a copy always waits: its human says where it goes
    changes?.begin(chat, policyOf(seat).held || task.cwd !== this.d.cwd);
    let ended: Ended = "done";
    const data = await this.dataKept(chat);
    try {
      await conductor.running(holder, task.cwd, () => this.work(task, kit, signal, seat, id, data));
    } catch (e) {
      ended = isAbort(e) ? "stopped" : "failed";
      throw e;
    } finally {
      if (turns.failed(signal)) ended = "failed";
      if (data && changes) await this.dataSeen(chat, changes, (changed) => data.end(changed));
      if (changes) this.d.canvas?.collect(chat, task.cwd, changes.files(chat)); // before the change may pass
      await changes?.end(chat, ended);
      await this.journaled(chat, seat);
      conductor.wake(); // the change may have passed or been dropped: its files are free
      const shared = conductor.shared(holder);
      const files = changes?.files(chat) ?? [];
      const apart = conductor.elsewhere(holder, files, task.cwd);
      const notes = [
        ...(shared.length > 0
          ? [
              `a shell command changed files another job holds: ${shared.join(", ")}; a Reject of either change puts them back`,
            ]
          : []),
        ...(apart.length > 0 ? [apartNote(apart)] : []),
      ];
      const said = this.overlaps.get(chat) ?? [];
      for (const note of notes) if (!said.includes(note)) await human.notify(chat, note);
      this.overlaps.set(chat, notes);
    }
  }

  private async work(
    task: AgentAssignment,
    kit: Toolkit | null,
    signal: AbortSignal,
    seat: Seat | null,
    id: string,
    data: DataTurn | null,
  ): Promise<void> {
    const { changes, human, fleet, rewinds, sessions, steering, watchdog, turns } = this.d;
    const policy = policyOf(seat);
    const chat = task.channel;
    const on = this.d.onTrace;
    const { trace, control } = fleet.watch(
      chat,
      on ? (ev: TraceEvent) => on(chat, Role.SOFTWARE_ENGINEER, ev) : undefined,
    );
    const remembered = this.remembering(task, kit, seat);
    // Where the developer stands before this message is what a fork of the chat continues from;
    // only the owner's own conversation is forked.
    const who = sessionName(String(Role.SOFTWARE_ENGINEER), seat);
    if (policy.owns) rewinds.mark(chat, id, who, sessions.get(chat, who));
    // It listens while it works: what the human types meanwhile reaches it (`tell`), from
    // the web composer or from VS Code's "Steer with message" (see ui/server.ts).
    const heard = steering.listen(chat);
    const owed = steering.owed(chat);
    const asked = remembered.task;
    const told = owed ? { ...asked, instruction: `${asked.instruction}\n\n${owed}` } : asked;
    // Off for a guest, whose turn is read-only; a member's turn is watched like the owner's.
    const watch = policy.watched
      ? watchdog.watch(task, seat, {
          say: (severity, note) => human.watchdog(chat, severity, note),
          steer: (text) => steering.note(chat, text),
        })
      : null;
    const answers = this.d.analyses?.has(chat)
      ? new AnswerCheck(this.d.brain, sessions, task, (text) => human.notify(chat, text))
      : null;
    const beside = [watch, answers].filter((x) => x !== null);
    const traced =
      trace || beside.length > 0
        ? (ev: TraceEvent) => {
            trace?.(beside.reduce((e, x) => x.billed(e), ev));
            for (const x of beside) x.see(ev);
          }
        : undefined;
    try {
      const mode = modeFor(this.d.settings.approval(), seat, this.trusted());
      const ask = this.d.approvals.gate(chat, mode);
      const checked = await this.checksAtStop(task, chat, signal, ask);
      const beforeStop: BeforeStop = answers
        ? async (edited, said) =>
            (await checked?.(edited)) ?? (await answers.stop(said ?? "", signal))
        : checked;
      if (policy.owns && !this.trusted() && !this.warned.has(chat)) {
        this.warned.add(chat);
        await human.notify(chat, NOT_TRUSTED);
      }
      const dev = this.developer({
        task,
        kit,
        seat,
        who,
        remembered,
        heard,
        control,
        beforeStop,
        mode,
        ask,
        data,
      });
      try {
        const done = await this.d.slots.hold(() => dev.run(told, traced, signal));
        changes?.cost(chat, done.cost + beside.reduce((sum, x) => sum + x.cost, 0));
      } catch (e) {
        if (isAbort(e)) throw e;
        turns.fail(signal);
        await human.notify(chat, `developer could not finish: ${errorText(e)}`);
      }
    } finally {
      watch?.end(); // a review still reading is dropped with its answer
      steering.leave(chat, heard, signal.aborted);
    }
    await this.carryOn(chat, heard, kit, seat, signal);
  }

  /**
   * The agent of one turn. Its own tools only: an editor's file tools write `.claude/`
   * themselves (and show the human the diff); a chat that lends none cannot write at all. A
   * skill is the owner's to save.
   */
  private developer(w: DeveloperWiring): DeveloperAgent {
    const { approvals, brain, changes, conductor, human, memory, rewinds, sessions, settings } =
      this.d;
    const { task, kit, seat, who, heard } = w;
    const policy = policyOf(seat);
    const chat = task.channel;
    const analysis = this.d.analyses?.has(chat) ?? false;
    const typed = () => `${this.d.said?.(chat) ?? ""}\n${task.instruction}`;
    return new DeveloperAgent(brain, sessions, {
      kit,
      seat,
      confined: policy.confined,
      ...policy.run,
      copy: rewinds.copyOf(chat, who),
      onSession: policy.owns ? (s, tail) => rewinds.settle(chat, who, s, tail) : null,
      skillsIn: kit || !policy.owns ? null : task.cwd,
      saved: memory ? (name, about) => memory.harness.skillSaved(name, about, chat) : null,
      note: task.cwd === this.d.cwd ? "" : inCopy(task.cwd, this.d.cwd),
      analysis,
      subagents: CREW.map((s) => this.ownModel(s)),
      cacheTtl: settings.cacheTtl(),
      functions: [
        ...w.remembered.functions,
        // a seat with tools of its own (a guest) gets those and no more
        ...(policy.kit === null ? [pdfTool(task.cwd)] : []),
        ...(this.d.canvas && policy.kit === null ? [this.d.canvas.tool(chat, task.cwd)] : []),
      ],
      hooks: {
        steers: (s) => heard.next(s),
        onDelivered: (id) => heard.delivered(id),
        onControl: w.control,
        beforeStop: w.beforeStop,
        beforeWrite: (file) => {
          if (approvals.readWeb(chat) && this.isNote(file, task.cwd)) return NOTES_CLOSED;
          if (analysis && RAW_DATA.test(file) && isFile(path.resolve(task.cwd, file)))
            return DATA_KEPT;
          if (changes === null) return null;
          const refused = conductor.refuse(chatHolder(chat), file, task.cwd);
          if (refused === null) changes.keep(chat, file);
          return refused;
        },
        watchShell: changes ? this.shellOf(chat, changes, w.data) : undefined,
        approval: w.mode,
        canUseTool: w.ask,
      },
      web: approvals.watch(chat, {
        typed,
        careful: policy.held || !this.trusted(),
        told: () => {
          void human.notify(chat, WEB_READ);
        },
      }),
    });
  }

  /**
   * What the human told the developer after its run had read its last message: a turn of
   * their own, in this one, so an editor's response carries it and it keeps the chat's tools.
   * They are that turn's `pending` until its model has read them, so a Stop in between gives
   * them back (`unread`).
   */
  private async carryOn(
    chat: string,
    heard: RunInbox,
    kit: Toolkit | null,
    seat: Seat | null,
    signal: AbortSignal,
  ): Promise<void> {
    const left = await this.d.steering.carry(chat, heard);
    if (left.length === 0) return;
    try {
      await this.d.again(
        {
          text: left.map((f) => f.text).join("\n\n"),
          chat,
          kit,
          images: left.flatMap((f) => f.images),
          seat,
        },
        signal,
      );
    } finally {
      this.d.steering.settle(chat, left, signal.aborted);
    }
  }

  /**
   * The developer's memory: its tools, and the task with what the memory recalls for it. Only
   * the owner's own turn writes it: a member recalls, a guest gets none of it.
   */
  private remembering(
    task: AgentAssignment,
    kit: Toolkit | null,
    seat: Seat | null,
  ): { functions: readonly HarnessTool[]; task: AgentAssignment } {
    const g = this.d.memory;
    const access = policyOf(seat).memory;
    const chat = task.channel;
    // the owner's own history: no member's or guest's turn, and no chat that read the web, may look through it
    const search =
      policyOf(seat).owns && this.d.chats
        ? [searchChatsTool(this.d.chats, chat, () => this.d.approvals.readWeb(chat))]
        : [];
    if (!g || access === "none") return { functions: search, task }; // a guest's words are not the owner's
    const said = this.d.said;
    const words = task.instruction;
    const who = new Caller("developer", { chat, heard: () => (said ? said(chat) : words) });
    const write = access === "write" && !(kit?.readonly ?? false);
    const functions = [
      ...memoryTools(g.agents, who, write, (line) => this.d.human.notify(chat, line)),
      ...search,
    ];
    const block = g.agents.briefRequest(who, words);
    return { functions, task: block ? { ...task, instruction: `${words}\n\n${block}` } : task };
  }

  /** The auto memory notes an owner's turn changed are journaled; a failure is said in the chat, never thrown out of the turn. */
  private async journaled(chat: string, seat: Seat | null): Promise<void> {
    const { chats, human, journal } = this.d;
    if (journal === null || !policyOf(seat).owns) return;
    try {
      journal.sync(`developer · chat ${chats?.title(chat).slice(0, 40) || chat || "web"}`);
    } catch (e) {
      await human.notify(chat, `notes journal: ${errorText(e)}`);
    }
  }

  /** Whether the repo's human trusts it (a lobby given no `trust`: yes). */
  private trusted(): boolean {
    return this.d.trust?.on ?? true;
  }

  /** Whether `file`, as a file tool working in `cwd` got it, is one of the notes of Claude Code's auto memory. */
  private isNote(file: string, cwd: string): boolean {
    const notes = resolveReal(memoryDir(this.d.cwd));
    return relativeTo(notes, resolveReal(path.resolve(cwd, file))) !== null;
  }

  /**
   * The repo's checks, as the developer's `before_stop` (`turn_checks.ts`); none when the repo
   * has no checks file. Whatever the file holds when the turn ends is what counts: a turn that
   * adds the first command, breaks the file or edits it is told so in the chat. The checks
   * execute what the turn wrote: `ask` (the chat's handler) hears of them first, as it does of
   * a command.
   */
  private async checksAtStop(
    task: AgentAssignment,
    chat: string,
    signal: AbortSignal,
    ask: NonNullable<BrainRequest["canUseTool"]>,
  ): Promise<BeforeStop> {
    if (checks.fileOf(task.cwd) === null) return null;
    const { changes, human, orch } = this.d;
    const start = await fingerprint(task.cwd);
    const host = {
      notify: (text: string) => human.notify(chat, text),
      allowed: (declared: checks.Checks, s?: AbortSignal) => {
        const lines = [...declared.commands].map(([name, [argv]]) => `${name}: ${argv.join(" ")}`);
        return ask("checks", { command: lines.join("\n") }, s ?? signal, "exec");
      },
      run: (declared: checks.Checks, s?: AbortSignal) =>
        orch.runChecks(task.cwd, declared, {
          signal: s,
          report: (j) => human.job(chat, j),
          holder: chatHolder(chat),
          say: (text) => human.notify(chat, text),
        }),
      files: () => changes?.files(chat) ?? [],
      checked: (results: CheckResult[]) => changes?.checked(chat, results),
    };
    return turnChecks(task.cwd, start, host, signal);
  }

  /**
   * The chat's shell commands, watched by its change (`Changes.shellWatch`); one that ran may have
   * written files no file tool announced, which the checks of other jobs need to know (`Conductor.wrote`).
   */
  private shellOf(
    chat: string,
    changes: NonNullable<DeveloperDeps["changes"]>,
    data: DataTurn | null,
  ): ShellWatch {
    const watch = changes.shellWatch(chat);
    const background = new Set<string>();
    return {
      before: async (id, apart) => {
        if (apart) background.add(id);
        if (data) await this.dataSeen(chat, changes, () => data.before(id));
        await watch.before(id, apart);
      },
      after: async (id, over) => {
        if (data) {
          const ended = over === true || !background.has(id);
          await this.dataSeen(chat, changes, (changed) => data.after(id, ended, changed));
        }
        await watch.after(id, over);
        if (over !== true) this.d.conductor.wrote(chatHolder(chat));
      },
    };
  }

  /** The data files of an analysis are kept as they are now; null: this chat is none, or they could not be (which is said). */
  private async dataKept(chat: string): Promise<DataTurn | null> {
    const { analyses, changes, human, originals } = this.d;
    if (!analyses?.has(chat) || changes === null || originals === null) return null;
    try {
      const turn = await originals.begin();
      if (turn.bare.length > 0) {
        const more = turn.bare.length > 5 ? ` and ${turn.bare.length - 5} more` : "";
        await human.notify(
          chat,
          `no copy is kept of ${turn.bare.slice(0, 5).join(", ")}${more} (too large, or in use):` +
            " a script that writes over one cannot be undone here. Keep a copy yourself.",
        );
      }
      return turn;
    } catch (e) {
      await human.notify(chat, `the data files are not kept in this turn: ${errorText(e)}`);
      return null;
    }
  }

  /** `look` finds which data files a command changed: each enters the chat's change, and the human and the agent are told, once while it stays changed. */
  private async dataSeen(
    chat: string,
    changes: NonNullable<DeveloperDeps["changes"]>,
    look: (changed: Changed) => Promise<void>,
  ): Promise<void> {
    const { human, steering } = this.d;
    const seen: [file: string, kept: string | null][] = [];
    try {
      await look((file, before) => {
        if (changes.files(chat).includes(file)) return;
        seen.push([file, before === null ? null : changes.original(chat, file, before)]);
      });
    } catch (e) {
      await human.notify(chat, `the data files could not be looked at: ${errorText(e)}`);
    }
    for (const [file, kept] of seen) {
      steering.word(chat, DATA_CHANGED(file, kept));
      await human.notify(chat, dataNote(file, kept));
    }
  }

  /**
   * `/settings review <model>` (or `test`): that crew member on a model of its own,
   * so the one that reads a change is not the one that wrote it. Unset: the developer's.
   */
  private ownModel(s: Subagent): Subagent {
    const o = this.d.settings.role(s.name);
    return { ...s, model: o.model || s.model, effort: o.effort || s.effort };
  }
}
