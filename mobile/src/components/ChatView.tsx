import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ChangeDiffBody, FeatureSummary, SlipMsg } from "../../../src/core/wire.ts";
import type { Called } from "../../../ui/src/api.ts";
import {
  argsOfBlock,
  type Block,
  editStat,
  fmtDur,
  folded,
  inp,
  rangeLabel,
  readRange,
  relPath,
  type Steps,
  stepsText,
  target,
  taskRow,
  entries as toEntries,
} from "../../../ui/src/blocks.ts";
import { chatName, sourceLabel } from "../../../ui/src/chats.ts";
import { gather, queuedOf } from "../../../ui/src/dock.ts";
import { chatView, latestTool, type Run, resultInput, turnRunning } from "../../../ui/src/feed.ts";
import { checkText, count, money, roleName } from "../../../ui/src/fmt.ts";
import { agentsOf, jobRows } from "../../../ui/src/jobrows.ts";
import {
  linkHost,
  type Block as MdBlock,
  type Inline as MdInline,
  parse as parseMarkdown,
} from "../../../ui/src/md.ts";
import {
  changeOf,
  frontOf,
  oneLine,
  shown as shownSlips,
  slipBrief,
  slipId,
  slipTitle,
  toolOf,
} from "../../../ui/src/slips.ts";
import { stageOf, WAY } from "../../../ui/src/stage.ts";
import { steerNote } from "../../../ui/src/steer.ts";
import type { Trace } from "../../../ui/src/types.ts";
import type { Machine } from "../machines.ts";
import type { FeatureAction, ProjectSession, SessionState, SlipAnswerInput } from "../session.ts";
import Composer, { type ComposerDraft, type RestoredDraft } from "./Composer.tsx";
import Face from "./Face.tsx";
import Icon from "./Icon.tsx";
import SlipSheet from "./SlipSheet.tsx";
import VerticalDiff from "./VerticalDiff.tsx";

const FAILURE_NOTE = /\b(error|failed|failure|could not|cannot|denied|unauthori[sz]ed)\b/i;

export interface ChatViewProps {
  readonly machine: Machine;
  readonly session: ProjectSession;
  readonly state: SessionState;
  readonly chatId: string;
  readonly onBack: () => void;
}

function formatClock(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}

/* ---- Safe React Markdown renderer over ui/src/md.ts (zero innerHTML) ---- */

function MdInlines(p: { readonly nodes: MdInline[] }): ReactNode {
  return p.nodes.map((node, i) => {
    switch (node.t) {
      case "text":
        // biome-ignore lint/suspicious/noArrayIndexKey: static parsed markdown AST does not reorder
        return <Fragment key={i}>{node.v}</Fragment>;
      case "code":
        // biome-ignore lint/suspicious/noArrayIndexKey: static parsed markdown AST does not reorder
        return <code key={i}>{node.v}</code>;
      case "link": {
        const host = linkHost(node.href, node.c);
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: static parsed markdown AST does not reorder
          <Fragment key={i}>
            <a href={node.href} target="_blank" rel="noreferrer">
              <MdInlines nodes={node.c} />
            </a>
            {host && <span className="m-md-host"> ({host})</span>}
          </Fragment>
        );
      }
      default: {
        const Tag = node.t === "strong" ? "strong" : node.t === "em" ? "em" : "del";
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: static parsed markdown AST does not reorder
          <Tag key={i}>
            <MdInlines nodes={node.c} />
          </Tag>
        );
      }
    }
  });
}

function MdCodeBlock(p: { readonly lang: string; readonly value: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number>(0);

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const copy = () => {
    void navigator.clipboard
      ?.writeText(p.value)
      .then(() => {
        setCopied(true);
        window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => undefined);
  };

  return (
    <div className="m-md-code">
      <div className="m-md-code-bar">
        <span>{p.lang || "code"}</span>
        <button type="button" onClick={copy}>
          <Icon name={copied ? "check" : "copy"} />
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre>
        <code>{p.value}</code>
      </pre>
    </div>
  );
}

function MdBlocks(p: { readonly blocks: MdBlock[] }): ReactNode {
  return p.blocks.map((block, i) => {
    switch (block.t) {
      case "heading": {
        const level = Math.min(6, Math.max(1, block.level));
        const Tag = `h${level}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: static parsed markdown AST does not reorder
          <Tag key={i}>
            <MdInlines nodes={block.c} />
          </Tag>
        );
      }
      case "p":
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: static parsed markdown AST does not reorder
          <p key={i}>
            <MdInlines nodes={block.c} />
          </p>
        );
      case "hr":
        // biome-ignore lint/suspicious/noArrayIndexKey: static parsed markdown AST does not reorder
        return <hr key={i} />;
      case "code":
        // biome-ignore lint/suspicious/noArrayIndexKey: static parsed markdown AST does not reorder
        return <MdCodeBlock key={i} lang={block.lang} value={block.v} />;
      case "quote":
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: static parsed markdown AST does not reorder
          <blockquote key={i}>
            <MdBlocks blocks={block.blocks} />
          </blockquote>
        );
      case "list": {
        const Tag = block.ordered ? "ol" : "ul";
        return (
          <Tag
            // biome-ignore lint/suspicious/noArrayIndexKey: static parsed markdown AST does not reorder
            key={i}
            start={block.ordered && block.start !== 1 ? block.start : undefined}
          >
            {block.items.map((item, j) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: static parsed markdown AST does not reorder
              <li key={j} className={item.check === null ? undefined : "task"}>
                {item.check !== null && (
                  <input
                    type="checkbox"
                    checked={item.check}
                    disabled
                    aria-label={item.check ? "done" : "to do"}
                  />
                )}
                <MdInlines nodes={item.c} />
                {item.blocks.length > 0 && <MdBlocks blocks={item.blocks} />}
              </li>
            ))}
          </Tag>
        );
      }
      default:
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: static parsed markdown AST does not reorder
          <div key={i} className="m-md-table">
            <table>
              <thead>
                <tr>
                  {block.head.map((cell, j) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: static parsed markdown AST does not reorder
                    <th key={j} style={{ textAlign: block.align[j] ?? undefined }}>
                      <MdInlines nodes={cell} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, j) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: static parsed markdown AST does not reorder
                  <tr key={j}>
                    {row.map((cell, k) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: static parsed markdown AST does not reorder
                      <td key={k} style={{ textAlign: block.align[k] ?? undefined }}>
                        <MdInlines nodes={cell} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
    }
  });
}

function MobileMarkdown(p: { readonly text: string; readonly streaming?: boolean }) {
  const blocks = useMemo(() => parseMarkdown(p.text), [p.text]);
  return (
    <div className="m-md">
      <MdBlocks blocks={blocks} />
      {p.streaming && <span className="m-cursor" aria-hidden />}
    </div>
  );
}

/* ---- Transcript sub-renderers ---- */

function StepBlockRow(p: { readonly block: Block; readonly repo: string }) {
  const { block, repo } = p;
  const args = argsOfBlock(block);
  const rawTarget = target(block.tool, args);
  const labelTarget = rawTarget ? relPath(rawTarget, repo) : "";
  const isEdit = block.result?.kind === "diff";
  const stat = isEdit ? editStat(block) : null;
  const dur = inp(block.result).duration_ms;

  const metaParts: string[] = [];
  if (stat) metaParts.push(`+${stat.add} -${stat.del}`);
  if (block.tool === "Read") {
    const r = rangeLabel(readRange(args, inp(block.result)));
    if (r) metaParts.push(r);
  }
  if (block.state === "running") metaParts.push("running");
  else if (block.state === "failed") metaParts.push("failed");
  else if (block.state === "stopped") metaParts.push("stopped");
  else if (block.state === "warning") metaParts.push("warning");
  if (dur != null) metaParts.push(fmtDur(dur));

  const snippet =
    block.state === "failed" && block.result?.text
      ? oneLine(block.result.text, 140).line
      : block.tool === "Bash" && typeof args.command === "string"
        ? oneLine(args.command, 140).line
        : "";

  return (
    <div className={block.state === "failed" ? "m-step-item failed" : "m-step-item"}>
      <div className="m-step-head">
        <span>
          {block.tool}
          {labelTarget ? `: ${labelTarget}` : ""}
        </span>
        {metaParts.length > 0 && <span className="m-step-meta">{metaParts.join(" ")}</span>}
      </div>
      {snippet && <p className="m-step-sub">{snippet}</p>}
    </div>
  );
}

function CollapsibleSteps(p: { readonly steps: Steps; readonly repo: string }) {
  const [open, setOpen] = useState(false);
  const total = p.steps.of.reduce(
    (sum, item) => sum + (item.type === "reads" ? item.blocks.length : 1),
    0,
  );
  const summary = stepsText(p.steps);

  return (
    <div className="m-steps">
      <button
        type="button"
        className="m-steps-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="chevron-right" className="m-steps-chev" />
        <span>{summary}</span>
        <span className="m-step-meta">{count(total, "step")}</span>
      </button>

      {open && (
        <div className="m-steps-list">
          {p.steps.of.map((entry) => {
            if (entry.type === "thought") {
              return (
                <div key={entry.key} className="m-step-item">
                  <div className="m-step-head">
                    <span>Thinking</span>
                    {entry.ms != null && <span className="m-step-meta">{fmtDur(entry.ms)}</span>}
                  </div>
                  {!entry.redacted && entry.text && (
                    <p className="m-step-sub">{oneLine(entry.text, 180).line}</p>
                  )}
                </div>
              );
            }
            if (entry.type === "reads") {
              return entry.blocks.map((block) => (
                <StepBlockRow key={block.key} block={block} repo={p.repo} />
              ));
            }
            return <StepBlockRow key={entry.key} block={entry} repo={p.repo} />;
          })}
        </div>
      )}
    </div>
  );
}

function FeatureRunCard(p: {
  readonly run: Run;
  readonly repo: string;
  readonly gateTexts: ReadonlySet<string>;
}) {
  const [open, setOpen] = useState(false);
  const own = p.run.rows.filter((m) => !m.parent);
  const result = own.findLast((m) => m.kind === "result");
  const info = resultInput(result);
  const state = result
    ? info.is_error
      ? "failed"
      : "done"
    : p.run.live
      ? "running"
      : p.run.done
        ? "done"
        : "stopped";

  const tools = own.filter((m) => m.kind === "tool_use").length;
  const activeTool = state === "running" ? latestTool(own) : undefined;
  const activeTarget = activeTool
    ? target(activeTool.tool ?? "", (activeTool.input ?? {}) as Record<string, unknown>)
    : "";
  const heading = activeTool
    ? `${activeTool.tool}${activeTarget ? `: ${relPath(activeTarget, p.repo)}` : ""}`
    : state === "running"
      ? "Working"
      : state === "failed"
        ? "Failed"
        : state === "stopped"
          ? "Stopped"
          : "Finished";

  const metaParts = [count(tools, "step")];
  if (info.cost_usd != null) metaParts.push(money(info.cost_usd, 2));
  if (info.duration_ms != null) metaParts.push(fmtDur(info.duration_ms));

  const lastSaid = own.findLast((m) => m.kind === "text" && !m.input?.thinking)?.text;
  const nestedEntries = useMemo(() => {
    if (!open) return [];
    const ownRows = p.run.rows.filter((m) => !m.parent);
    const filtered = ownRows.filter((m) => !(m.kind === "result" && p.gateTexts.has(m.text)));
    return toEntries(filtered, p.run.live);
  }, [open, p.run.rows, p.gateTexts, p.run.live]);

  return (
    <div className="m-steps">
      <button
        type="button"
        className="m-steps-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="chevron-right" className="m-steps-chev" />
        <span>{heading}</span>
        <span className="m-step-meta">{metaParts.join(" ")}</span>
      </button>

      {lastSaid && !open && <MobileMarkdown text={lastSaid} />}

      {open && (
        <div className="m-steps-list">
          {nestedEntries.map((entry, idx) => {
            if ("rows" in entry) return null;
            if (entry.type === "block") {
              return <StepBlockRow key={entry.key} block={entry} repo={p.repo} />;
            }
            if (entry.type === "reads") {
              return entry.blocks.map((block) => (
                <StepBlockRow key={block.key} block={block} repo={p.repo} />
              ));
            }
            if (entry.type === "trace" && entry.kind === "text") {
              return (
                <div key={entry.id ?? `rt-${idx}`} className="m-step-item">
                  <MobileMarkdown text={entry.text} />
                </div>
              );
            }
            if (entry.type === "trace" && entry.kind === "result") {
              const resInfo = resultInput(entry);
              const meta = [
                resInfo.cost_usd != null ? money(resInfo.cost_usd, 3) : "",
                resInfo.duration_ms != null ? fmtDur(resInfo.duration_ms) : "",
              ]
                .filter(Boolean)
                .join(", ");
              return (
                <div
                  key={entry.id ?? `rr-${idx}`}
                  className={resInfo.is_error ? "m-turn-end err" : "m-turn-end"}
                >
                  {resInfo.is_error ? entry.text || "Turn failed" : meta || entry.text}
                </div>
              );
            }
            return null;
          })}
        </div>
      )}
    </div>
  );
}

function SlipReceipt(p: { readonly slip: SlipMsg }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="m-receipt">
      <button
        type="button"
        className="m-steps-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="file-pen" />
        <span>{slipBrief(p.slip)}</span>
        <Icon name="chevron-right" className="m-steps-chev" />
      </button>
      {open && <pre className="m-receipt-pre">{p.slip.text}</pre>}
    </div>
  );
}

function FeatureWayBar(p: { readonly feature: FeatureSummary }) {
  const { at, works } = stageOf(p.feature);
  if (at === null) return null;

  return (
    <ol className="m-way" aria-label="Feature stages">
      {WAY.map((step, i) => (
        <li
          key={step}
          className={i < at ? "past" : i > at ? "" : works ? "works" : "waits"}
          aria-current={i === at ? "step" : undefined}
        >
          {step}
        </li>
      ))}
    </ol>
  );
}

function DiffModalSheet(p: {
  readonly change: NonNullable<SessionState["change"]>;
  readonly loadDiff: (file: string) => Promise<Called<ChangeDiffBody>>;
  readonly hasWaitingChangeSlip: boolean;
  readonly onOpenSlip: () => void;
  readonly onClose: () => void;
}) {
  const titleId = useId();
  const { onClose } = p;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div className="m-sheet-backdrop" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <button
        type="button"
        className="m-sheet-scrim"
        aria-label="Close diff"
        tabIndex={-1}
        onClick={onClose}
      />

      <div className="m-sheet">
        <div className="m-sheet-head">
          <h2 id={titleId}>Changed files ({p.change.files.length})</h2>
          <button type="button" className="btn-icon" aria-label="Close" onClick={onClose}>
            <Icon name="x" />
          </button>
        </div>

        <div className="m-sheet-body">
          {p.change.checks.length > 0 && (
            <div className="slip-checks">
              {p.change.checks.map((c) => (
                <span key={c.name} className={c.ok === false ? "m-banner err" : "m-banner ok"}>
                  <Icon
                    name={c.ok === true ? "circle-check" : c.ok === false ? "circle-x" : "circle"}
                  />
                  <span>{checkText(c)}</span>
                </span>
              ))}
            </div>
          )}

          {p.change.held.length > 0 && (
            <div className="m-banner warn">
              <Icon name="hand" />
              <span>{p.change.held.join("; ")}</span>
            </div>
          )}

          <VerticalDiff files={p.change.files} loadDiff={p.loadDiff} />
        </div>

        {p.hasWaitingChangeSlip && (
          <div className="m-sheet-foot">
            <button
              type="button"
              className="btn-accent grow"
              onClick={() => {
                onClose();
                p.onOpenSlip();
              }}
            >
              Review and approve
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function slipDockSubtitle(slip: SlipMsg, extraCount: number): string {
  const extra = extraCount > 0 ? ` (+${extraCount} more)` : "";
  if (slip.kind === "change") {
    const data = changeOf(slip);
    if (!data) return `Tap to inspect and approve${extra}`;
    const failed = data.checks.some((c) => c.ok === false);
    const base = count(data.files.length, "file");
    return `${base}${failed ? ", checks failed" : ""}${extra}`;
  }
  if (slip.kind === "tool") {
    const tool = toolOf(slip);
    if (!tool) return `Tap to allow or deny${extra}`;
    return `${tool.tool}: ${oneLine(tool.detail, 56).line}${extra}`;
  }
  return `${slipBrief(slip)}${extra}`;
}

/**
 * Screen 4: Live chat transcript, feature stage bar, subagent controls, feature recovery strip,
 * pinned yellow slip dock, diff viewer sheet, and thumb-anchored steering composer.
 */
export default function ChatView(p: ChatViewProps) {
  const { machine, session, state, chatId, onBack } = p;

  const logRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const restoreCounterRef = useRef(0);
  const mountedRef = useRef(true);

  const [openSlipKey, setOpenSlipKey] = useState<string | null>(null);
  const [diffOpen, setDiffOpen] = useState(false);
  const [confirmCancelKey, setConfirmCancelKey] = useState<string | null>(null);
  const [actingFeature, setActingFeature] = useState<FeatureAction | null>(null);
  const [stoppingAgentKey, setStoppingAgentKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [restored, setRestored] = useState<RestoredDraft | null>(null);
  const [waitingSteers, setWaitingSteers] = useState<ReadonlySet<string>>(() => new Set());
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const chat = useMemo(() => state.chats.find((c) => c.id === chatId), [state.chats, chatId]);
  const feature = useMemo(
    () => state.features.findLast((f) => f.chat === chatId) ?? null,
    [state.features, chatId],
  );
  const turnRuns = state.running.has(chatId);

  const view = useMemo(
    () => chatView(state.log, state.features, chatId),
    [state.log, state.features, chatId],
  );
  const live = turnRuns && turnRunning(view.items);

  const transcriptEntries = useMemo(
    () => toEntries(view.items, live, { tasks: view.tasks, results: view.results }),
    [view.items, live, view.tasks, view.results],
  );
  const lines = useMemo(() => folded(transcriptEntries), [transcriptEntries]);

  const rows = useMemo(
    () =>
      jobRows({
        view: {
          items: view.items,
          steps: view.steps,
          tasks: view.tasks,
          results: view.results,
          turnResult: view.turnResult,
        },
        features: state.features,
        checks: state.jobs,
        chat: chatId,
        turnRuns,
      }),
    [
      view.items,
      view.steps,
      view.tasks,
      view.results,
      view.turnResult,
      state.features,
      state.jobs,
      chatId,
      turnRuns,
    ],
  );

  const runningAgents = useMemo(
    () => agentsOf(rows).filter((r) => r.kind !== "lead" && r.status === "running"),
    [rows],
  );

  // Tick elapsed durations only while subagents or the turn are active.
  useEffect(() => {
    if (!live && runningAgents.length === 0) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [live, runningAgents.length]);

  // Stick to bottom when new lines arrive unless the user scrolled up.
  const lastItem = view.items.at(-1);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll follows transcript growth and latest line updates
  useLayoutEffect(() => {
    if (lastItem && !("rows" in lastItem) && lastItem.type === "human") {
      stickRef.current = true;
    }
    const el = logRef.current;
    if (el && stickRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [view.items.length, lastItem]);

  const chatSlips = useMemo(
    () => shownSlips(state.slips, chatId, state.features),
    [state.slips, chatId, state.features],
  );
  const activeSlipIds = useMemo(() => new Set(state.slips.map((s) => slipId(s))), [state.slips]);
  const dockSlip = useMemo(
    () => frontOf(chatSlips, openSlipKey ?? "", openSlipKey ?? "") ?? null,
    [chatSlips, openSlipKey],
  );
  const openSlip = useMemo(
    () => (openSlipKey ? (chatSlips.find((s) => slipId(s) === openSlipKey) ?? null) : null),
    [chatSlips, openSlipKey],
  );

  // Clear openSlipKey if the slip was answered remotely.
  useEffect(() => {
    if (openSlipKey !== null && openSlip === null) {
      setOpenSlipKey(null);
    }
  }, [openSlipKey, openSlip]);

  const featureCancelKey = feature ? `${feature.id}:${feature.state}` : "";
  const confirmCancel = confirmCancelKey !== null && confirmCancelKey === featureCancelKey;

  const loadDiff = useCallback((file: string) => session.loadDiff(chatId, file), [session, chatId]);
  const loadShot = useCallback(
    (fid: string, name: string, signal?: AbortSignal) => session.loadShot(fid, name, signal),
    [session],
  );

  const handleSend = useCallback(
    async (draft: ComposerDraft) => {
      stickRef.current = true;
      setActionError(null);
      if (draft.kind === "steer" && draft.id) {
        const steerId = draft.id;
        setWaitingSteers((cur) => new Set(cur).add(steerId));
      }
      const res = await session.send({
        chat: chatId,
        text: draft.text,
        images: draft.images,
        ...(draft.kind ? { kind: draft.kind } : {}),
        ...(draft.id ? { id: draft.id } : {}),
      });
      if (!res.ok && draft.kind === "steer" && draft.id && mountedRef.current) {
        const steerId = draft.id;
        setWaitingSteers((cur) => {
          if (!cur.has(steerId)) return cur;
          const next = new Set(cur);
          next.delete(steerId);
          return next;
        });
      }
      return res;
    },
    [session, chatId],
  );

  const handleStop = useCallback(async () => {
    setActionError(null);
    const res = await session.stop(chatId);
    if (!mountedRef.current) return;
    if (!res.ok) {
      setActionError(res.error);
      return;
    }
    const drained = [...res.body.back, ...res.body.follow_ups].map(queuedOf);
    if (drained.length > 0) {
      const combined = gather(drained);
      setRestored({
        n: ++restoreCounterRef.current,
        text: combined.text,
        images: combined.images,
      });
    }
  }, [session, chatId]);

  const handleStopAgent = async (key: string, channel: string, id: string) => {
    if (stoppingAgentKey) return;
    setStoppingAgentKey(key);
    setActionError(null);
    try {
      const res = await session.stopAgent(channel, id);
      if (mountedRef.current && !res.ok) {
        setActionError(res.error);
      }
    } finally {
      if (mountedRef.current) setStoppingAgentKey(null);
    }
  };

  const handleTakeQueue = useCallback(
    async (id: string) => {
      setActionError(null);
      const res = await session.takeQueueItem(chatId, id);
      if (!res.ok) {
        if (mountedRef.current) setActionError(res.error);
        return null;
      }
      return res.body.item;
    },
    [session, chatId],
  );

  const handleCancelQueue = useCallback(
    async (id: string) => {
      setActionError(null);
      const res = await session.takeQueueItem(chatId, id);
      if (!res.ok && mountedRef.current) {
        setActionError(res.error);
      }
    },
    [session, chatId],
  );

  const handleResumeQueue = useCallback(async () => {
    setActionError(null);
    const res = await session.resumeQueue(chatId);
    if (!res.ok && mountedRef.current) {
      setActionError(res.error);
    }
  }, [session, chatId]);

  const handleFeatureAction = async (fid: string, action: FeatureAction) => {
    if (actingFeature) return;
    setActingFeature(action);
    setActionError(null);
    try {
      const res = await session.actFeature(fid, action);
      if (!mountedRef.current) return;
      if (!res.ok) {
        setActionError(res.error);
      } else {
        setConfirmCancelKey(null);
      }
    } finally {
      if (mountedRef.current) setActingFeature(null);
    }
  };

  const handleAnswerSlip = useCallback(
    (slip: SlipMsg) => (answer: SlipAnswerInput) => session.answerSlip(slip, answer),
    [session],
  );

  const title = chatName(chat ?? { id: chatId, title: "New task" });
  const source = sourceLabel(chat?.source ?? null);
  const subtitle = feature
    ? feature.branch
      ? `Whole team, ${feature.branch}`
      : "Whole team"
    : chat?.copy
      ? `One agent, ${chat.copy.branch}`
      : ["One agent", source && `from ${source}`].filter(Boolean).join(", ");

  const openChange = state.activeChat === chatId ? state.change : null;
  const hasChangeFiles = !!openChange && openChange.files.length > 0;
  const waitingChangeSlip = chatSlips.find((s) => s.kind === "change") ?? null;

  const needsRetry = feature?.state === "halted" || feature?.state === "ship_failed";
  const needsFix =
    feature?.state === "waiting_merge" &&
    (feature.pr?.checks === "failed" || Boolean(feature.pr?.conflict));
  const showRecovery = feature !== null && (needsRetry || needsFix);
  const recoveryMessage = !feature
    ? ""
    : feature.state === "halted"
      ? feature.halted || "This feature stopped on an error."
      : feature.state === "ship_failed"
        ? feature.halted || "Could not open or update the pull request."
        : [
            feature.pr?.checks === "failed" && "Pull request checks failed",
            feature.pr?.conflict && "Pull request has merge conflicts",
          ]
            .filter(Boolean)
            .join(" and ");

  const openSlipFeature = openSlip
    ? (state.features.find((f) => f.id === openSlip.channel) ?? feature)
    : null;

  const activeWaitingSteers = useMemo(() => {
    if (!turnRuns || waitingSteers.size === 0) return new Set<string>();
    const out = new Set<string>();
    for (const id of waitingSteers) {
      if (!state.marks[id]) out.add(id);
    }
    return out;
  }, [turnRuns, waitingSteers, state.marks]);
  let speaker = "";
  const speakerHead = (role: string, at?: number) => {
    if (speaker === role) return null;
    speaker = role;
    return (
      <div className="m-agent-head">
        <Face name={role} size={32} />
        <b>{roleName(role)}</b>
        {at !== undefined && <time>{formatClock(at)}</time>}
      </div>
    );
  };

  return (
    <div className="m-screen">
      <header className="m-head with-back">
        <button type="button" className="btn-icon" aria-label="Back to tasks" onClick={onBack}>
          <Icon name="chevron-left" />
        </button>

        <div className="m-head-title">
          <h1>{title}</h1>
          <span className="m-head-sub">{subtitle}</span>
        </div>

        <div className="m-head-acts">
          {state.streamState === "reconnecting" && (
            <button
              type="button"
              className="m-conn-pill"
              aria-label={`Reconnecting to ${machine.name}. Tap to retry now.`}
              onClick={() => session.reconnectNow()}
            >
              <Icon name="loader-circle" className="icon-spin" />
              <span>Reconnecting</span>
            </button>
          )}

          {hasChangeFiles && (
            <button
              type="button"
              className="m-head-chip"
              aria-label={`View diff (${openChange.files.length} files)`}
              onClick={() => setDiffOpen(true)}
            >
              <Icon name="file-pen" />
              <span>Diff</span>
            </button>
          )}

          {turnRuns && (
            <button
              type="button"
              className="m-head-chip btn-danger"
              aria-label="Stop running turn"
              onClick={() => void handleStop()}
            >
              <Icon name="square" />
              <span>Stop</span>
            </button>
          )}
        </div>
      </header>

      {feature && <FeatureWayBar feature={feature} />}

      {runningAgents.length > 0 && (
        <section className="m-agents-strip" aria-label="Running agents">
          {runningAgents.map((agent) => (
            <div key={agent.key} className="m-agent-chip">
              <Face name={agent.name} size={26} state="run" />
              <div className="m-agent-chip-text">
                <strong>{roleName(agent.name)}</strong>
                {agent.tool?.name && <span>{agent.tool.name}</span>}
              </div>
              {agent.act && (
                <button
                  type="button"
                  className="btn-danger m-agent-stop"
                  aria-label={`Stop ${roleName(agent.name)}`}
                  disabled={stoppingAgentKey === agent.key}
                  onClick={() => {
                    if (agent.act) {
                      void handleStopAgent(agent.key, agent.act.channel, agent.act.id);
                    }
                  }}
                >
                  <Icon name="square" />
                </button>
              )}
            </div>
          ))}
        </section>
      )}

      <main
        ref={logRef}
        className="m-log"
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) {
            stickRef.current = true;
          } else if (el.scrollTop < lastScrollTopRef.current) {
            stickRef.current = false;
          }
          lastScrollTopRef.current = el.scrollTop;
        }}
      >
        {state.error && state.streamState !== "reconnecting" && (
          <div className="m-banner err" role="alert">
            <Icon name="triangle-alert" />
            <span>{state.error}</span>
          </div>
        )}

        {actionError && (
          <div className="m-banner err" role="alert">
            <Icon name="triangle-alert" />
            <span>{actionError}</span>
          </div>
        )}

        {lines.length === 0 && (
          <p className="m-group-note">
            {turnRuns ? "Working on your task…" : "Send a message to start."}
          </p>
        )}

        {lines.map((entry, idx) => {
          if ("rows" in entry) {
            const head = speakerHead(entry.role, entry.rows[0]?.at);
            return (
              <Fragment key={entry.key}>
                {head}
                <FeatureRunCard run={entry} repo={state.repo} gateTexts={view.gateTexts} />
              </Fragment>
            );
          }

          if (entry.type === "steps") {
            const head = speakerHead(entry.role, entry.at);
            return (
              <Fragment key={entry.key}>
                {head}
                <CollapsibleSteps steps={entry} repo={state.repo} />
              </Fragment>
            );
          }

          if (entry.type === "tasks") {
            const head = speakerHead(entry.blocks[0].row.role, entry.blocks[0].at);
            return (
              <Fragment key={entry.key}>
                {head}
                <div className="m-task-card">
                  {entry.blocks.map((block) => {
                    const row = taskRow(block, view.steps.get(block.call) ?? [], nowMs, live);
                    const taskId = inp(block.task).task_id;
                    const faceState = row.state === "running" ? "run" : "off";
                    const meta = [
                      count(row.tools, "tool"),
                      row.ms !== undefined ? fmtDur(row.ms) : "",
                      row.state !== "running" ? row.state : "",
                    ]
                      .filter(Boolean)
                      .join(", ");

                    return (
                      <div key={row.key} className="m-task-card-row">
                        <Face name={row.name} size={32} state={faceState} />
                        <div className="m-task-card-body">
                          <div className="m-task-card-head">
                            <span>{roleName(row.name)}</span>
                            <span className="m-step-meta">{meta}</span>
                          </div>
                          {(row.tool?.name || row.desc || row.text) && (
                            <span className="m-task-card-sub">
                              {row.tool
                                ? `${row.tool.name}${row.tool.target ? `: ${relPath(row.tool.target, state.repo)}` : ""}`
                                : row.desc || oneLine(row.text, 100).line}
                            </span>
                          )}
                        </div>
                        {row.state === "running" && taskId && (
                          <button
                            type="button"
                            className="btn-danger m-agent-stop"
                            aria-label={`Stop ${roleName(row.name)}`}
                            disabled={stoppingAgentKey === block.call}
                            onClick={() => void handleStopAgent(block.call, chatId, taskId)}
                          >
                            <Icon name="square" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </Fragment>
            );
          }

          if (entry.type === "block") {
            const head = speakerHead(entry.row.role, entry.at);
            return (
              <Fragment key={entry.key}>
                {head}
                <StepBlockRow block={entry} repo={state.repo} />
              </Fragment>
            );
          }

          if (entry.type === "reads" || entry.type === "thought") {
            return null;
          }

          if (entry.type === "trace") {
            const trace: Trace = entry;
            if (trace.kind === "text" || (trace.kind === "delta" && !trace.tool)) {
              const head = speakerHead(trace.role, trace.at);
              return (
                <Fragment key={trace.id ?? `live-${idx}`}>
                  {head}
                  <MobileMarkdown text={trace.text} streaming={trace.kind === "delta"} />
                </Fragment>
              );
            }
            if (trace.kind === "result") {
              const info = resultInput(trace);
              const meta = [
                info.cost_usd != null ? money(info.cost_usd, 3) : "",
                info.duration_ms != null ? fmtDur(info.duration_ms) : "",
              ]
                .filter(Boolean)
                .join(", ");
              return (
                <div
                  key={trace.id ?? `res-${idx}`}
                  className={info.is_error ? "m-turn-end err" : "m-turn-end"}
                >
                  {info.is_error ? trace.text || "Turn failed" : meta || trace.text}
                </div>
              );
            }
            return null;
          }

          speaker = "";

          if (entry.type === "ask") {
            if (activeSlipIds.has(slipId(entry))) return null;
            return <SlipReceipt key={entry.id ?? `ask-${idx}`} slip={entry} />;
          }

          if (entry.type === "human") {
            const note = entry.told ? steerNote(entry, state.marks, activeWaitingSteers) : null;
            const pics = entry.images ? count(entry.images, "image") : "";
            const meta = [pics, note].filter(Boolean).join(", ");
            return (
              <div key={entry.id ?? `h-${idx}`} className="m-human">
                <div className="m-human-bubble">{entry.text || "(images)"}</div>
                {meta && <span className="m-human-meta">{meta}</span>}
              </div>
            );
          }

          if (entry.type === "fork") {
            return (
              <div key={entry.id ?? `f-${idx}`} className="m-sys">
                <Icon name="git-branch" />
                <span>{entry.title}</span>
              </div>
            );
          }

          if (entry.type === "notify") {
            const bad = FAILURE_NOTE.test(entry.text) || entry.watchdog === "blocker";
            return (
              <div key={entry.id ?? `n-${idx}`} className={bad ? "m-sys err" : "m-sys"}>
                <Icon name={bad ? "triangle-alert" : "circle-dot"} />
                <span>{entry.text}</span>
              </div>
            );
          }

          return null;
        })}

        {live && speaker && (
          <p className="m-typing" role="status">
            <i className="m-run-dot" aria-hidden />
            <span>{roleName(speaker)} is working…</span>
          </p>
        )}
      </main>

      {showRecovery && feature && (
        <section className="m-recovery" aria-label="Feature recovery">
          <p>{recoveryMessage}</p>

          {needsRetry && !confirmCancel && (
            <>
              <button
                type="button"
                className="btn-accent"
                disabled={actingFeature !== null}
                onClick={() => void handleFeatureAction(feature.id, "retry")}
              >
                <Icon name="rotate-ccw" />
                {actingFeature === "retry" ? "Retrying…" : "Retry"}
              </button>
              <button
                type="button"
                className="btn-danger"
                disabled={actingFeature !== null}
                onClick={() => setConfirmCancelKey(featureCancelKey)}
              >
                <Icon name="x" />
                Cancel
              </button>
            </>
          )}

          {needsRetry && confirmCancel && (
            <>
              <button
                type="button"
                disabled={actingFeature !== null}
                onClick={() => setConfirmCancelKey(null)}
              >
                Keep
              </button>
              <button
                type="button"
                className="btn-danger"
                disabled={actingFeature !== null}
                onClick={() => void handleFeatureAction(feature.id, "cancel")}
              >
                {actingFeature === "cancel" ? "Cancelling…" : "Confirm cancel"}
              </button>
            </>
          )}

          {needsFix && (
            <button
              type="button"
              className="btn-accent"
              disabled={actingFeature !== null}
              onClick={() => void handleFeatureAction(feature.id, "fix")}
            >
              <Icon name="wrench" />
              {actingFeature === "fix" ? "Fixing…" : "Fix"}
            </button>
          )}

          {feature.pr && /^https?:\/\//i.test(feature.pr.url) && (
            <a className="m-head-chip" href={feature.pr.url} target="_blank" rel="noreferrer">
              <Icon name="git-branch" />
              <span>{feature.pr.ref}</span>
            </a>
          )}
        </section>
      )}

      {dockSlip && (
        <div className="m-slip-dock">
          <button
            type="button"
            className="slip-paper urgent-strip"
            onClick={() => setOpenSlipKey(slipId(dockSlip))}
          >
            <span className="urgent-copy">
              <strong>{slipTitle(dockSlip)}</strong>
              <span>{slipDockSubtitle(dockSlip, chatSlips.length - 1)}</span>
            </span>
            <Icon name="chevron-right" />
          </button>
        </div>
      )}

      <Composer
        turnRuns={turnRuns}
        queue={state.queues[chatId] ?? null}
        restored={restored}
        onSend={handleSend}
        onStop={handleStop}
        onTakeQueue={handleTakeQueue}
        onCancelQueue={handleCancelQueue}
        onResumeQueue={handleResumeQueue}
      />

      {diffOpen && openChange && (
        <DiffModalSheet
          change={openChange}
          loadDiff={loadDiff}
          hasWaitingChangeSlip={waitingChangeSlip !== null}
          onOpenSlip={() => {
            if (waitingChangeSlip) setOpenSlipKey(slipId(waitingChangeSlip));
          }}
          onClose={() => setDiffOpen(false)}
        />
      )}

      {openSlip && (
        <SlipSheet
          key={slipId(openSlip)}
          slip={openSlip}
          feature={openSlipFeature}
          loadDiff={openSlip.kind === "change" ? loadDiff : undefined}
          loadShot={openSlip.kind === "gate" ? loadShot : undefined}
          onAnswer={handleAnswerSlip(openSlip)}
          onClose={() => setOpenSlipKey(null)}
        />
      )}
    </div>
  );
}
