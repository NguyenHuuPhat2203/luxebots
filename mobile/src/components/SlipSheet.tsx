import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  ChangeDiffBody,
  CopyTo,
  FeatureSummary,
  Shots,
  SlipMsg,
  SpecData,
} from "../../../src/core/wire.ts";
import type { Called } from "../../../ui/src/api.ts";
import { checkText, roleName } from "../../../ui/src/fmt.ts";
import {
  changeOf,
  checksNote,
  criteriaOf,
  planOf,
  reasonRequired,
  slipTitle,
  slipWho,
  toolOf,
  waysOf,
} from "../../../ui/src/slips.ts";
import { REJECT_PRESETS } from "../dispatch.ts";
import type { SlipAnswerInput } from "../session.ts";
import Face from "./Face.tsx";
import Icon from "./Icon.tsx";
import VerticalDiff from "./VerticalDiff.tsx";

export interface SlipSheetProps {
  readonly slip: SlipMsg;
  readonly feature?: FeatureSummary | null;
  readonly loadDiff?: (file: string) => Promise<Called<ChangeDiffBody>>;
  readonly loadShot?: (fid: string, name: string, signal?: AbortSignal) => Promise<Called<Blob>>;
  readonly onAnswer: (answer: SlipAnswerInput) => Promise<Called<{ note: string }>>;
  readonly onClose: () => void;
}

interface LoadedShot {
  readonly name: string;
  readonly note: string;
  readonly url: string | null;
  readonly error: string | null;
}

function shotsOf(gate: string | null, data?: object | null): Shots | null {
  if (gate !== "done" && gate !== "bugs") return null;
  if (!data || typeof data !== "object") return null;
  const candidate = data as Partial<Shots>;
  if (typeof candidate.feature !== "string" || !Array.isArray(candidate.shots)) return null;
  return candidate as Shots;
}

function copyPillLabel(to: CopyTo, prRef?: string): string {
  if (to === "folder") return "In folder";
  if (to === "pr") return prRef ? `Push ${prRef}` : "Open PR";
  return "Mix";
}

function SlipShots(p: {
  readonly seen: Shots;
  readonly loadShot: (fid: string, name: string, signal?: AbortSignal) => Promise<Called<Blob>>;
}) {
  const { seen, loadShot } = p;
  const seenRef = useRef(seen);
  seenRef.current = seen;
  const shotsKey = `${seen.feature}|${seen.shots.map((s) => `${s.name}:${s.note}`).join("|")}`;

  const [shots, setShots] = useState<readonly LoadedShot[]>(() =>
    seen.shots.map((s) => ({ name: s.name, note: s.note, url: null, error: null })),
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: shotsKey stabilizes seen across background slip refreshes
  useEffect(() => {
    const current = seenRef.current;
    const controller = new AbortController();
    const createdUrls: string[] = [];
    let cancelled = false;

    setShots(current.shots.map((s) => ({ name: s.name, note: s.note, url: null, error: null })));

    void Promise.all(
      current.shots.map(async (s): Promise<LoadedShot> => {
        const res = await loadShot(current.feature, s.name, controller.signal);
        if (cancelled) return { name: s.name, note: s.note, url: null, error: null };
        if (!res.ok) {
          return { name: s.name, note: s.note, url: null, error: res.error };
        }
        const url = URL.createObjectURL(res.body);
        createdUrls.push(url);
        return { name: s.name, note: s.note, url, error: null };
      }),
    ).then((loaded) => {
      if (!cancelled) setShots(loaded);
    });

    return () => {
      cancelled = true;
      controller.abort();
      for (const url of createdUrls) {
        URL.revokeObjectURL(url);
      }
    };
  }, [shotsKey, loadShot]);

  if (shots.length === 0) return null;

  return (
    <section className="slip-shots" aria-label="QA screenshots">
      {shots.map((shot) => (
        <figure key={shot.name} className="slip-shot">
          {shot.url ? (
            <img src={shot.url} alt={shot.note || shot.name} />
          ) : shot.error ? (
            <p className="slip-sub">{shot.error}</p>
          ) : (
            <p className="slip-sub">Loading screenshot…</p>
          )}
          <figcaption>{shot.note || shot.name}</figcaption>
        </figure>
      ))}
    </section>
  );
}

/**
 * Full-height yellow folded-paper decision sheet for change, gate, and tool slips.
 * Keeps refusals inline (`role="alert"`), prevents double-submits, and uses 1-tap chips
 * for spec questions, copy destinations, and rejection reasons.
 */
export default function SlipSheet(p: SlipSheetProps) {
  const { slip, feature, loadDiff, loadShot, onAnswer, onClose } = p;
  const titleId = useId();
  const reasonId = useId();

  const change = changeOf(slip);
  const tool = toolOf(slip);
  const tasks = useMemo(() => planOf(slip), [slip]);
  const criteria = useMemo(() => criteriaOf(slip), [slip]);
  const questions = useMemo(
    () => (slip.gate === "spec" ? ((slip.data as SpecData | null)?.questions ?? []) : []),
    [slip],
  );
  const seenShots = useMemo(() => shotsOf(slip.gate, slip.data), [slip]);
  const copyWays = useMemo(() => (change?.copy ? waysOf(change.copy) : []), [change]);

  const [selectedTo, setSelectedTo] = useState<CopyTo | undefined>(() => copyWays[0]?.to);
  const [picked, setPicked] = useState<number[]>(() =>
    questions.map((q) => (q.answer ? Math.max(q.options.indexOf(q.answer), 0) : q.recommended)),
  );
  const [showFullText, setShowFullText] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);

  const sendingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Keep selected copy target valid if available options update.
  const activeTo = useMemo(() => {
    if (copyWays.length === 0) return undefined;
    if (selectedTo && copyWays.some((w) => w.to === selectedTo)) return selectedTo;
    return copyWays[0].to;
  }, [copyWays, selectedTo]);

  const dismiss = useCallback(() => {
    if (sendingRef.current) return;
    onClose();
  }, [onClose]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || sendingRef.current) return;
      e.preventDefault();
      if (rejecting) {
        setRejecting(false);
        setRefused(null);
      } else {
        dismiss();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [rejecting, dismiss]);

  const submitAnswer = async (
    approved: boolean,
    extra: { readonly scope?: "once" | "chat"; readonly to?: CopyTo } = {},
  ) => {
    if (sendingRef.current) return;

    const trimmedReason = reason.trim();
    if (!approved && reasonRequired(slip) && trimmedReason === "") {
      setRefused("Pick a quick reason or describe what should change.");
      return;
    }

    const hasCustomQuestion =
      approved &&
      questions.length > 0 &&
      picked.some((choiceIdx, i) => choiceIdx !== questions[i]?.recommended);
    const output =
      hasCustomQuestion && slip.data
        ? {
            ...slip.data,
            questions: questions.map((q, i) => ({
              ...q,
              answer: q.options[picked[i]] ?? q.options[q.recommended],
            })),
          }
        : undefined;

    sendingRef.current = true;
    setSending(true);
    setRefused(null);

    try {
      const res = await onAnswer({
        approved,
        ...(!approved && trimmedReason ? { reason: trimmedReason } : {}),
        ...(output !== undefined ? { output } : {}),
        ...(extra.scope !== undefined ? { scope: extra.scope } : {}),
        ...(extra.to !== undefined ? { to: extra.to } : {}),
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        onClose();
      } else {
        setRefused(res.error);
      }
    } catch (err) {
      if (mountedRef.current) {
        setRefused(err instanceof Error && err.message ? err.message : "Could not send decision.");
      }
    } finally {
      sendingRef.current = false;
      if (mountedRef.current) setSending(false);
    }
  };

  const who = slipWho(slip, feature ? [feature] : []);
  const subtitle =
    slip.kind === "gate"
      ? feature?.title || `Whole team (${slip.channel})`
      : slip.kind === "change"
        ? change?.copy
          ? `One agent, ${change.copy.branch}`
          : "One agent"
        : tool
          ? `${tool.tool} (${tool.tier === "exec" ? "command" : "write"})`
          : "One agent";

  const hasStructuredGate = tasks.length > 0 || criteria.length > 0;
  const needsReason = reasonRequired(slip);
  const canSendReject = !sending && (!needsReason || reason.trim() !== "");

  return (
    <div className="m-sheet-backdrop" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <button
        type="button"
        className="m-sheet-scrim"
        aria-label="Close slip"
        tabIndex={-1}
        disabled={sending}
        onClick={dismiss}
      />

      <div className="m-sheet slip-sheet" aria-busy={sending}>
        <div className="slip-sheet-head">
          <Face name={who} size={36} state="need" />
          <div className="slip-head-copy">
            <h2 id={titleId}>{slipTitle(slip)}</h2>
            <p className="slip-sub">{subtitle}</p>
          </div>
          <button
            type="button"
            className="btn-icon"
            aria-label="Close"
            disabled={sending}
            onClick={dismiss}
          >
            <Icon name="x" />
          </button>
        </div>

        <div className="slip-sheet-body">
          {/* Change slip (One agent) */}
          {slip.kind === "change" && change && (
            <>
              <p className="slip-sub">{checksNote(change)}</p>

              {change.checks.length > 0 && (
                <div className="slip-checks">
                  {change.checks.map((c) => (
                    <span key={c.name} className={c.ok === false ? "slip-check bad" : "slip-check"}>
                      <Icon
                        name={
                          c.ok === true ? "circle-check" : c.ok === false ? "circle-x" : "circle"
                        }
                      />
                      {checkText(c)}
                    </span>
                  ))}
                </div>
              )}

              {change.held.length > 0 && (
                <div>
                  <p className="slip-sub">Held for you:</p>
                  <ul className="slip-list">
                    {change.held.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}

              {change.hints.length > 0 && (
                <div>
                  <p className="slip-sub">Notes:</p>
                  <ul className="slip-list">
                    {change.hints.map((hint) => (
                      <li key={hint}>{hint}</li>
                    ))}
                  </ul>
                </div>
              )}

              {change.copy && change.copy.clash.length > 0 && (
                <p className="slip-sub">
                  Also changed in your folder: {change.copy.clash.join(", ")}
                </p>
              )}

              {loadDiff && change.files.length > 0 ? (
                <VerticalDiff files={change.files} loadDiff={loadDiff} />
              ) : (
                <pre className="slip-text">{slip.text}</pre>
              )}
            </>
          )}

          {slip.kind === "change" && !change && <pre className="slip-text">{slip.text}</pre>}

          {/* Gate slip (Whole team) */}
          {slip.kind === "gate" && (
            <>
              {tasks.length > 0 && (
                <ol className="slip-plan">
                  {tasks.map((task) => (
                    <li key={task.id}>
                      <Face name={task.role} size={32} />
                      <div className="slip-plan-copy">
                        <strong>{roleName(task.role)}</strong>
                        <span>{task.text}</span>
                      </div>
                    </li>
                  ))}
                </ol>
              )}

              {criteria.length > 0 && (
                <ol className="slip-list">
                  {criteria.map((criterion) => (
                    <li key={criterion}>{criterion}</li>
                  ))}
                </ol>
              )}

              {hasStructuredGate ? (
                <>
                  <button
                    type="button"
                    className="slip-toggle"
                    aria-expanded={showFullText}
                    onClick={() => setShowFullText((v) => !v)}
                  >
                    <Icon name={showFullText ? "chevron-down" : "chevron-right"} />
                    {showFullText ? "Hide full text" : "Show full text"}
                  </button>
                  {showFullText && <pre className="slip-text">{slip.text}</pre>}
                </>
              ) : (
                <pre className="slip-text">{slip.text}</pre>
              )}

              {questions.length > 0 && (
                <ol className="slip-qs">
                  {questions.map((q, qIdx) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: SpecData.questions have no stable id; picked tracks by position
                    <li key={qIdx}>
                      <span>{q.question}</span>
                      <div className="slip-opts" role="radiogroup" aria-label={q.question}>
                        {q.options.map((opt, oIdx) => (
                          // biome-ignore lint/a11y/useSemanticElements: styled 1-tap toggle pill matching desktop SlipCard radio semantics
                          <button
                            // biome-ignore lint/suspicious/noArrayIndexKey: options are strings indexed by picked[qIdx]
                            key={oIdx}
                            type="button"
                            role="radio"
                            className="slip-opt"
                            aria-checked={picked[qIdx] === oIdx}
                            disabled={sending}
                            onClick={() =>
                              setPicked((cur) => cur.map((val, k) => (k === qIdx ? oIdx : val)))
                            }
                          >
                            {opt}
                            {oIdx === q.recommended ? " (Recommended)" : ""}
                          </button>
                        ))}
                      </div>
                    </li>
                  ))}
                </ol>
              )}

              {seenShots && seenShots.shots.length > 0 && loadShot && (
                <SlipShots seen={seenShots} loadShot={loadShot} />
              )}
            </>
          )}

          {/* Tool slip */}
          {slip.kind === "tool" && (
            <pre className="slip-code">{tool ? tool.detail : slip.text}</pre>
          )}
        </div>

        <div className="slip-sheet-foot">
          {refused && (
            <div className="slip-err" role="alert">
              <Icon name="triangle-alert" />
              <span>{refused}</span>
            </div>
          )}

          {rejecting ? (
            <>
              <section className="slip-presets" aria-label="Quick reasons">
                {REJECT_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className={reason.trim() === preset ? "slip-preset is-active" : "slip-preset"}
                    disabled={sending}
                    onClick={() => {
                      setReason(preset);
                      setRefused(null);
                    }}
                  >
                    {preset}
                  </button>
                ))}
              </section>

              <label className="sr-only" htmlFor={reasonId}>
                {tool ? "Why deny this step" : "What should change"}
              </label>
              <input
                id={reasonId}
                type="text"
                placeholder={tool ? "Optional note for the agent…" : "What should change?"}
                value={reason}
                disabled={sending}
                onChange={(e) => {
                  setReason(e.target.value);
                  setRefused(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && canSendReject) {
                    e.preventDefault();
                    void submitAnswer(false);
                  }
                }}
              />

              <div className="slip-actions">
                <button
                  type="button"
                  className="slip-btn-reject"
                  disabled={sending}
                  onClick={() => {
                    setRejecting(false);
                    setRefused(null);
                  }}
                >
                  Back
                </button>
                <button
                  type="button"
                  className="slip-btn-approve"
                  disabled={!canSendReject}
                  onClick={() => void submitAnswer(false)}
                >
                  {sending ? "Sending…" : tool ? "Deny step" : "Send changes"}
                </button>
              </div>
            </>
          ) : slip.kind === "tool" ? (
            <>
              <div className="slip-actions">
                <button
                  type="button"
                  className="slip-btn-reject"
                  disabled={sending}
                  onClick={() => {
                    setRejecting(true);
                    setRefused(null);
                  }}
                >
                  Deny
                </button>
                <button
                  type="button"
                  className="slip-btn-approve"
                  disabled={sending}
                  onClick={() => void submitAnswer(true, { scope: "once" })}
                >
                  {sending ? "Sending…" : "Approve once"}
                </button>
              </div>
              <button
                type="button"
                className="slip-btn-reject"
                disabled={sending}
                onClick={() => void submitAnswer(true, { scope: "chat" })}
              >
                Approve {tool?.tool ?? "this tool"} for this chat
              </button>
            </>
          ) : (
            <>
              {copyWays.length > 0 && (
                <div className="slip-ways">
                  <span className="slip-sub">Put changes:</span>
                  <div className="slip-opts" role="radiogroup" aria-label="Where to put changes">
                    {copyWays.map((way) => (
                      // biome-ignore lint/a11y/useSemanticElements: styled 1-tap destination pill
                      <button
                        key={way.to}
                        type="button"
                        role="radio"
                        className="slip-opt"
                        aria-checked={activeTo === way.to}
                        title={way.label}
                        disabled={sending}
                        onClick={() => setSelectedTo(way.to)}
                      >
                        {copyPillLabel(way.to, change?.copy?.pr?.ref)}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="slip-actions">
                <button
                  type="button"
                  className="slip-btn-reject"
                  disabled={sending}
                  onClick={() => {
                    setRejecting(true);
                    setRefused(null);
                  }}
                >
                  Reject
                </button>
                <button
                  type="button"
                  className="slip-btn-approve"
                  disabled={sending}
                  onClick={() => void submitAnswer(true, activeTo ? { to: activeTo } : {})}
                >
                  {sending ? "Sending…" : "Approve"}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
