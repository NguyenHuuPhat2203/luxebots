import path from "node:path";
import type { ShellWatch } from "../core/domain.ts";
import { type CheckResult, selfPass } from "../core/flow.ts";
import { slugOf } from "../core/home.ts";
import type {
  ChangeBody,
  ChangeData,
  ChangeDiffBody,
  CopyView,
  SlipMessage,
  SlipOutcome,
  TurnEnding,
} from "../core/wire.ts";
import * as checks from "../repo/checks.ts";
import { endingsText, TaskUndo } from "../repo/undo.ts";
import { unixNow } from "../std/dates.ts";
import { isDir, readJson, writeJson } from "../std/files.ts";
import { changeSlip } from "./change_slip.ts";
import {
  type ChangeCloser,
  type ChangeState,
  ChangeStore,
  type ChatChange,
} from "./change_store.ts";
import { type ChangeSummary, OpenChange, type SummarySources } from "./open_change.ts";
import type { Seat } from "./seats.ts";
import { type ShellFile, ShellWindows } from "./shell_windows.ts";

export type { ChatChange } from "./change_store.ts";

export interface ChangeSlipSink {
  slip(chat: string, kind: "change", key: string, text: string, data: ChangeData): void;
  slipClosed(chat: string, kind: "change", key: string, outcome: SlipOutcome): void;
  notify(chat: string, text: string): Promise<void>;
}

export interface ChangeMemory {
  chatAnswered(answer: {
    chat: string;
    change: number;
    verdict: "approved" | "rejected";
    reason: string;
    files: readonly string[];
  }): void;
}

export interface Places {
  where(chat: string): string;
  view(chat: string): CopyView | null;
}

export interface DataFiles {
  among(chat: string, files: string[]): string[];
  back(files: string[]): void;
}

export interface ChangeOutcome {
  note: string;
  redo?: string;
  seat?: Seat;
}

interface RunningTurn {
  depth: number;
  hasWritten: boolean;
  stampBeforeWrite: string;
  isHeld: boolean;
  seat: Seat | null;
}

interface KeptFile {
  file: string;
  before?: Buffer | null;
  replace?: boolean;
}

interface Decision {
  change: OpenChange;
  state: Exclude<ChangeState, "open">;
  closer: ChangeCloser;
  reason: string;
}

interface Restored {
  put: string[];
  left: string[];
}

const CHECK_OUTPUT_TAIL_CHARS = 300;
const CHAT_KEEPS_GATE = true;
export const MAX_DIFF_LINES = 2000;
export const changeKey = (id: number): string => `change:${id}`;

export interface ChangesOptions {
  readonly databaseFile: string;
  readonly stateDir: string;
  readonly repoDir: string;
  readonly host: ChangeSlipSink;
  readonly memory?: ChangeMemory | null;
  readonly places?: Places | null;
  readonly data?: DataFiles | null;
  readonly refusal: checks.ChecksRefusal;
}

export class Changes {
  private readonly store: ChangeStore;
  private readonly stateDir: string;
  private readonly repoDir: string;
  private readonly host: ChangeSlipSink;
  private readonly memory: ChangeMemory | null;
  private readonly places: Places | null;
  private readonly data: DataFiles | null;
  private readonly refusal: checks.ChecksRefusal;
  private readonly open = new Map<string, OpenChange>();
  private readonly runningTurns = new Map<string, RunningTurn>();
  private readonly askingSeats: Map<string, unknown>;
  private readonly seatsFile: string;
  private readonly shellWindows: ShellWindows;
  private slipNotesFromOtherJobs: (chat: string, files: string[]) => string[] = () => [];

  constructor(options: ChangesOptions) {
    const { databaseFile, stateDir, repoDir } = options;
    this.stateDir = stateDir;
    this.repoDir = repoDir;
    this.host = options.host;
    this.memory = options.memory ?? null;
    this.places = options.places ?? null;
    this.data = options.data ?? null;
    this.refusal = options.refusal;
    this.store = new ChangeStore(databaseFile);
    this.seatsFile = path.join(stateDir, "change_seats.json");
    this.askingSeats = new Map(Object.entries(readJson(this.seatsFile, {}) as object));
    this.shellWindows = new ShellWindows(stateDir, repoDir, {
      folderOf: (chat: string): string => this.folderOf(chat),
      isTurnRunning: (chat: string): boolean => this.runningTurns.has(chat),
      stampBeforeFirstWrite: (chat: string): string | undefined => this.stampBeforeFirstWrite(chat),
      keepShellFiles: (chat: string, files: ShellFile[], stampBefore: string | undefined): void => {
        this.keepFiles(chat, files, stampBefore);
      },
      notify: (chat: string, text: string): Promise<void> => this.host.notify(chat, text),
    });
    this.reload();
  }

  all(): ChatChange[] {
    return this.store.all();
  }

  slips(): SlipMessage[] {
    return [...this.open.values()]
      .filter((change) => change.isAsked)
      .map((change) => this.slipMessage(change));
  }

  onSlipNotes(others: (chat: string, files: string[]) => string[]): void {
    this.slipNotesFromOtherJobs = others;
  }

  slipKeyOf(chat: string): string | null {
    const change = this.open.get(chat);
    return change?.isAsked ? changeKey(change.record.id) : null;
  }

  files(chat: string): string[] {
    return this.open.get(chat)?.undo.changed() ?? [];
  }

  heldFiles(): { chat: string; id: number; cwd: string; files: string[] }[] {
    return [...this.open.values()].map((change) => ({
      chat: change.record.chat,
      id: change.record.id,
      cwd: this.folderOf(change.record.chat),
      files: change.undo.files(),
    }));
  }

  view(chat: string): ChangeBody["change"] {
    const change = this.open.get(chat);
    if (change === undefined) return null;
    const summary: ChangeSummary = this.summarize(change);
    if (summary.files.length === 0) return null;
    const lastResults: CheckResult[] = change.record.rounds.at(-1)?.results ?? [];
    const isEditKnown: boolean = change.isSealed && !this.runningTurns.has(chat);
    const edited = new Set<string>(isEditKnown ? change.undo.edited() : []);
    return {
      id: change.record.id,
      waiting: change.isAsked,
      ...summary,
      files: summary.files.map((changed) => ({
        ...changed,
        endings: changed.endings ?? 0,
        edited: edited.has(changed.file),
      })),
      checks: lastResults.map((result) => ({ name: result.name, ok: result.ok })),
    };
  }

  diff(chat: string, file: string): ChangeDiffBody | null {
    const change = this.open.get(chat);
    if (change === undefined || !change.undo.changed().includes(file)) return null;
    const patch = change.undo.patch(file);
    if (patch === null) return null;
    const isTruncated: boolean = patch.lines.length > MAX_DIFF_LINES;
    return {
      file,
      diff: (isTruncated ? patch.lines.slice(0, MAX_DIFF_LINES) : patch.lines).join("\n"),
      binary: patch.binary,
      truncated: isTruncated,
      endings: endingsText(patch.endings),
    };
  }

  turnBegan(
    chat: string,
    { isHeld = false, seat = null }: { isHeld?: boolean; seat?: Seat | null } = {},
  ): void {
    const turn = this.runningTurns.get(chat);
    if (turn !== undefined) {
      turn.depth += 1;
      turn.isHeld ||= isHeld;
      return;
    }
    this.runningTurns.set(chat, {
      depth: 1,
      hasWritten: false,
      stampBeforeWrite: "",
      isHeld,
      seat,
    });
    const change = this.open.get(chat);
    if (change?.isAsked) {
      change.isAsked = false;
      this.withdrawSlip(change, "withdrawn");
    }
  }

  beforeWrite(chat: string, file: string): void {
    const added: string[] = this.keepFiles(chat, [{ file }]);
    this.shellWindows.noteKeptByFileTool(chat, added);
  }

  original(chat: string, file: string, before: Buffer): string | null {
    const stampBefore: string = this.open.get(chat)?.undo.changedContentKey() ?? "";
    this.keepFiles(chat, [{ file, before }], stampBefore);
    return this.open.get(chat)?.undo.kept(file) ?? null;
  }

  putBack(chat: string, file: string): "done" | "none" | "edited" {
    const change = this.open.get(chat);
    if (change === undefined || !change.undo.changed().includes(file)) return "none";
    const isWorking: boolean = this.runningTurns.has(chat);
    if (change.isSealed && !isWorking && change.undo.edited().includes(file)) return "edited";
    change.undo.putBack(file);
    this.data?.back([file]);
    if (isWorking) return "done";
    if (this.refreshSummary(change) > 0) this.again(chat);
    else {
      this.withdrawSlip(change, "withdrawn");
      this.forget(change);
    }
    return "done";
  }

  shellWatch(chat: string): ShellWatch {
    return this.shellWindows.watch(chat);
  }

  cost(chat: string, usd: number): void {
    const change = this.open.get(chat);
    if (change === undefined) return;
    change.record.costUsd += usd;
    this.store.save(change.record);
  }

  checked(chat: string, results: readonly CheckResult[]): void {
    const change = this.open.get(chat);
    if (change === undefined) return;
    const tails: CheckResult[] = results.map((result) => ({
      ...result,
      output: result.output.slice(-CHECK_OUTPUT_TAIL_CHARS),
    }));
    change.record.rounds.push({ at: unixNow(), results: tails });
    change.checkedStamp = change.undo.changedContentKey();
    this.store.save(change.record);
  }

  async turnEnded(chat: string, ended: TurnEnding): Promise<string[]> {
    await this.finishTurn(chat, ended);
    await this.shellWindows.settle(chat);
    return this.open.get(chat)?.record.files.map((changed) => changed.file) ?? [];
  }

  resume(): void {
    for (const change of this.open.values()) {
      if (change.isAsked && !change.isRaised) {
        change.isRaised = true;
        this.raise(change);
      }
    }
  }

  again(chat: string): void {
    const change = this.open.get(chat);
    if (change?.isAsked) this.raise(change);
  }

  discard(chat: string): void {
    const change = this.open.get(chat);
    if (change !== undefined) {
      change.undo.drop();
      this.close({ change, state: "rejected", closer: "human", reason: "its copy was discarded" });
      if (change.isAsked) this.withdrawSlip(change, "withdrawn");
    }
    this.shellWindows.dropCopy(this.folderOf(chat));
  }

  answer(chat: string, key: string, approved: boolean, reason: string): ChangeOutcome | null {
    const change = this.open.get(chat);
    if (change === undefined || !change.isAsked || key !== changeKey(change.record.id)) return null;
    this.memory?.chatAnswered({
      chat,
      change: change.record.id,
      verdict: approved ? "approved" : "rejected",
      reason: reason.trim(),
      files: change.record.files.map((changed) => changed.file),
    });
    if (approved) return this.approve(change, reason);
    const seat: Seat | null = this.seatAsking(change.record.id);
    const outcome: ChangeOutcome = this.reject(change, reason);
    return seat === null ? outcome : { ...outcome, seat };
  }

  private seatAsking(id: number): Seat | null {
    const seat = this.askingSeats.get(String(id));
    if (seat === undefined) return null;
    return seat === "member" ? "member" : "guest";
  }

  private keepSeat(id: number, seat: Seat): void {
    if (this.askingSeats.has(String(id))) return;
    this.askingSeats.set(String(id), seat);
    writeJson(this.seatsFile, Object.fromEntries(this.askingSeats));
  }

  private dropSeat(id: number): void {
    if (this.askingSeats.delete(String(id))) {
      writeJson(this.seatsFile, Object.fromEntries(this.askingSeats));
    }
  }

  private approve(change: OpenChange, reason: string): ChangeOutcome {
    change.undo.drop();
    this.close({ change, state: "approved", closer: "human", reason });
    this.withdrawSlip(change, "approved");
    return { note: `change #${change.record.id} approved` };
  }

  private reject(change: OpenChange, reason: string): ChangeOutcome {
    const restored: Restored = change.undo.restore();
    this.data?.back(restored.put);
    this.close({ change, state: "rejected", closer: "human", reason });
    this.withdrawSlip(change, "rejected");
    return rejectionOutcome(change.record.id, reason.trim(), restored);
  }

  private reload(): void {
    for (const { record, isSealed } of this.store.openChanges()) {
      const change = new OpenChange(record, this.undoOf(record), {
        isAsked: true,
        isRaised: false,
        isSealed,
      });
      this.open.set(record.chat, change);
      if (!isDir(this.folderOf(record.chat))) {
        this.forget(change);
        continue;
      }
      if (!change.isSealed) this.seal(change);
      if (this.refreshSummary(change) === 0) this.forget(change);
    }
  }

  private declaredFor(chat: string): checks.Checks | null {
    return checks.loadOrNone(this.folderOf(chat), { refusal: this.refusal });
  }

  private folderOf(chat: string): string {
    return this.places?.where(chat) ?? this.repoDir;
  }

  private stampBeforeFirstWrite(chat: string): string | undefined {
    const turn = this.runningTurns.get(chat);
    if (turn === undefined || turn.hasWritten) return undefined;
    return this.open.get(chat)?.undo.changedContentKey() ?? "";
  }

  private keepFiles(chat: string, files: readonly KeptFile[], stampBefore?: string): string[] {
    const change: OpenChange = this.open.get(chat) ?? this.openChange(chat);
    const added: string[] = files.flatMap(
      (kept) =>
        change.undo.keepContent(kept.file, kept.before, { replaceKept: kept.replace }) ?? [],
    );
    if (change.isSealed) {
      change.isSealed = false;
      this.store.setSealed(change.record.id, false);
    }
    const turn = this.runningTurns.get(chat);
    if (turn?.seat) this.keepSeat(change.record.id, turn.seat);
    if (turn !== undefined && !turn.hasWritten) {
      turn.hasWritten = true;
      turn.stampBeforeWrite = stampBefore ?? change.undo.changedContentKey();
      change.record.turns += 1;
      this.store.save(change.record);
    }
    return added;
  }

  private async finishTurn(chat: string, ended: TurnEnding): Promise<void> {
    const turn = this.runningTurns.get(chat);
    if (turn === undefined) return;
    turn.depth -= 1;
    if (turn.depth > 0) return;
    for (
      let commandId = this.shellWindows.openCommandOf(chat);
      commandId !== undefined;
      commandId = this.shellWindows.openCommandOf(chat)
    ) {
      const openId: string = commandId;
      await this.shellWindows.guarded(chat, () => this.shellWindows.release(openId));
    }
    if (turn.depth > 0) return;
    this.runningTurns.delete(chat);
    const change = this.open.get(chat);
    if (change !== undefined) await this.decide(change, turn, ended);
  }

  private async decide(change: OpenChange, turn: RunningTurn, ended: TurnEnding): Promise<void> {
    const record: ChatChange = change.record;
    if (turn.hasWritten && change.undo.changedContentKey() === turn.stampBeforeWrite)
      record.turns -= 1;
    if (!change.isSealed) this.seal(change);
    const declared = this.declaredFor(record.chat);
    if (this.refreshSummary(change, declared) === 0) {
      this.forget(change);
      return;
    }
    const verdict: ReturnType<typeof selfPass> = selfPass({
      changed: true,
      results: change.currentCheckResults() ?? [],
      autoApprove: (declared?.autoApproveChange ?? false) && !turn.isHeld,
      keepsGate: CHAT_KEEPS_GATE,
      held: record.held,
    });
    if (verdict.pass) {
      change.undo.drop();
      this.close({ change, state: "auto", closer: "checks", reason: verdict.reason });
      await this.host.notify(
        record.chat,
        `change #${record.id}: ${verdict.reason}; kept on its own`,
      );
      return;
    }
    change.endNote = ended === "done" ? "" : `the turn ${ended} before it was over`;
    change.isAsked = true;
    change.isRaised = true;
    this.store.save(record);
    this.raise(change);
  }

  private raise(change: OpenChange): void {
    const slip = this.slipOf(change);
    this.host.slip(change.record.chat, "change", changeKey(change.record.id), slip.text, slip.data);
  }

  private withdrawSlip(change: OpenChange, outcome: SlipOutcome): void {
    this.host.slipClosed(change.record.chat, "change", changeKey(change.record.id), outcome);
  }

  private seal(change: OpenChange): void {
    change.undo.recordAfterRun();
    change.isSealed = true;
    this.store.setSealed(change.record.id, true);
  }

  private summarize(
    change: OpenChange,
    declared: checks.Checks | null = this.declaredFor(change.record.chat),
  ): ChangeSummary {
    const sources: SummarySources = {
      declared,
      dataAmong: (chat: string, files: string[]): string[] => this.data?.among(chat, files) ?? [],
      notesFromOtherJobs: this.slipNotesFromOtherJobs,
    };
    return change.summarize(sources);
  }

  private refreshSummary(change: OpenChange, declared?: checks.Checks | null): number {
    const summary: ChangeSummary = this.summarize(change, declared);
    if (summary.files.length === 0) return 0;
    Object.assign(change.record, summary);
    this.store.save(change.record);
    return summary.files.length;
  }

  private slipOf(change: OpenChange): { text: string; data: ChangeData } {
    return changeSlip(change.record, {
      stale: change.record.rounds.length > 0 && change.currentCheckResults() === null,
      ended: change.endNote,
      copy: this.places?.view(change.record.chat) ?? null,
    });
  }

  private slipMessage(change: OpenChange): SlipMessage {
    const { text, data } = this.slipOf(change);
    return {
      type: "ask",
      kind: "change",
      key: changeKey(change.record.id),
      channel: change.record.chat,
      gate: null,
      taskId: null,
      text,
      data,
    };
  }

  private openChange(chat: string): OpenChange {
    const record: ChatChange = this.store.insert(chat, unixNow());
    const change = new OpenChange(record, this.undoOf(record), {
      isAsked: false,
      isRaised: true,
      isSealed: true,
    });
    this.open.set(chat, change);
    return change;
  }

  private undoOf(record: ChatChange): TaskUndo {
    const chatFolder = `chat-${slugOf(record.chat) || "web"}`;
    const folder: string = path.join(this.stateDir, "undo", chatFolder, String(record.id));
    return new TaskUndo(folder, this.folderOf(record.chat));
  }

  private close({ change, state, closer, reason }: Decision): void {
    change.record.state = state;
    change.record.closedBy = closer;
    change.record.reason = reason;
    change.record.closedAt = unixNow();
    this.open.delete(change.record.chat);
    this.store.save(change.record);
    this.dropSeat(change.record.id);
  }

  private forget(change: OpenChange): void {
    change.undo.drop();
    this.open.delete(change.record.chat);
    this.store.delete(change.record.id);
    this.dropSeat(change.record.id);
  }
}

function rejectionOutcome(id: number, why: string, { put, left }: Restored): ChangeOutcome {
  const said: string = why === "" ? "" : `: ${why}`;
  const back: string = put.length > 0 ? `; put back: ${put.join(", ")}` : "";
  const kept: string =
    left.length > 0 ? `; changed since, left as they are: ${left.join(", ")}` : "";
  const leftAlone: string =
    left.length > 0
      ? ` These changed after your last run, so they were left as they are: ${left.join(", ")}.`
      : "";
  const redo: string =
    `The human sent your change back${why === "" ? " without saying why" : `: ${why}`}.` +
    ` The files were put back as they were before it: ${put.join(", ") || "none"}.` +
    `${leftAlone} Do it again as they asked.`;
  return { note: `change #${id} rejected${said}${back}${kept}`, redo };
}
