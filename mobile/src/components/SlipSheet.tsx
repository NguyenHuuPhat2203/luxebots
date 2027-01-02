import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  ChangeData,
  ChangeDiffBody,
  CopyTo,
  FeatureSummary,
  Question,
  Shots,
  SlipMessage,
  SpecData,
  ToolData,
} from "../../../src/core/wire.ts";
import type { CallResult } from "../../../ui/src/api.ts";
import { checkText, roleName } from "../../../ui/src/format.ts";
import {
  changeOf,
  checksNote,
  criteriaOf,
  planOf,
  reasonRequired,
  slipRole,
  slipTitle,
  toolOf,
  waysOf,
} from "../../../ui/src/slips.ts";
import { REJECT_PRESETS } from "../dispatch.ts";
import type { SlipAnswerInput } from "../session.ts";
import Face from "./Face.tsx";
import Icon, { type IconName } from "./Icon.tsx";
import VerticalDiff from "./VerticalDiff.tsx";

export interface SlipSheetProps {
  readonly slip: SlipMessage;
  readonly feature?: FeatureSummary | null;
  readonly loadDiff?: (file: string) => Promise<CallResult<ChangeDiffBody>>;
  readonly loadShot?: (
    fid: string,
    name: string,
    signal?: AbortSignal,
  ) => Promise<CallResult<Blob>>;
  readonly onAnswer: (answer: SlipAnswerInput) => Promise<CallResult<{ note: string }>>;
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

function checkIconName(passed: boolean | null): IconName {
  if (passed === true) return "circle-check";
  return passed === false ? "circle-x" : "circle";
}

function slipSubtitleOf(
  slip: SlipMessage,
  feature: FeatureSummary | null | undefined,
  change: ChangeData | null,
  tool: ToolData | null,
): string {
  if (slip.kind === "gate") return feature?.title || `Whole team (${slip.channel})`;
  if (slip.kind === "change")
    return change?.copy ? `One agent, ${change.copy.branch}` : "One agent";
  if (tool) return `${tool.tool} (${tool.tier === "exec" ? "command" : "write"})`;
  return "One agent";
}

function SlipShots(props: {
  readonly seen: Shots;
  readonly loadShot: (fid: string, name: string, signal?: AbortSignal) => Promise<CallResult<Blob>>;
}): ReactNode {
  const { seen, loadShot } = props;
  const seenRef = useRef(seen);
  seenRef.current = seen;
  const shotsKey = `${seen.feature}|${seen.shots.map((shot) => `${shot.name}:${shot.note}`).join("|")}`;

  const [shots, setShots] = useState<readonly LoadedShot[]>((): readonly LoadedShot[] =>
    seen.shots.map((shot) => ({ name: shot.name, note: shot.note, url: null, error: null })),
  );

  useEffect(() => {
    void shotsKey;
    const current = seenRef.current;
    const controller = new AbortController();
    const createdUrls: string[] = [];
    let cancelled = false;

    setShots(
      current.shots.map((shot) => ({ name: shot.name, note: shot.note, url: null, error: null })),
    );

    void Promise.all(
      current.shots.map(async (shot): Promise<LoadedShot> => {
        const res = await loadShot(current.feature, shot.name, controller.signal);
        if (cancelled) return { name: shot.name, note: shot.note, url: null, error: null };
        if (!res.ok) return { name: shot.name, note: shot.note, url: null, error: res.error };
        const url = URL.createObjectURL(res.body);
        createdUrls.push(url);
        return { name: shot.name, note: shot.note, url, error: null };
      }),
    ).then((loaded): void => {
      if (!cancelled) setShots(loaded);
    });

    return (): void => {
      cancelled = true;
      controller.abort();
      for (const url of createdUrls) URL.revokeObjectURL(url);
    };
  }, [shotsKey, loadShot]);

  if (shots.length === 0) return null;

  return (
    <section className="slip-shots" aria-label="QA screenshots">
      {shots.map(
        (shot): ReactNode => (
          <figure key={shot.name} className="slip-shot">
            {shot.url && <img src={shot.url} alt={shot.note || shot.name} />}
            {!shot.url && <p className="slip-sub">{shot.error ?? "Loading screenshot…"}</p>}
            <figcaption>{shot.note || shot.name}</figcaption>
          </figure>
        ),
      )}
    </section>
  );
}

function ChangeSlipBody(props: {
  readonly slip: SlipMessage;
  readonly change: ChangeData | null;
  readonly loadDiff?: (file: string) => Promise<CallResult<ChangeDiffBody>>;
}): ReactNode {
  const { slip, change, loadDiff } = props;
  if (!change) return <pre className="slip-text">{slip.text}</pre>;
  return (
    <>
      <p className="slip-sub">{checksNote(change)}</p>
      {change.checks.length > 0 && (
        <div className="slip-checks">
          {change.checks.map(
            (check): ReactNode => (
              <span
                key={check.name}
                className={check.ok === false ? "slip-check bad" : "slip-check"}
              >
                <Icon name={checkIconName(check.ok)} />
                {checkText(check)}
              </span>
            ),
          )}
        </div>
      )}
      {change.held.length > 0 && (
        <div>
          <p className="slip-sub">Held for you:</p>
          <ul className="slip-list">
            {change.held.map(
              (item): ReactNode => (
                <li key={item}>{item}</li>
              ),
            )}
          </ul>
        </div>
      )}
      {change.hints.length > 0 && (
        <div>
          <p className="slip-sub">Notes:</p>
          <ul className="slip-list">
            {change.hints.map(
              (hint): ReactNode => (
                <li key={hint}>{hint}</li>
              ),
            )}
          </ul>
        </div>
      )}
      {change.copy && change.copy.clash.length > 0 && (
        <p className="slip-sub">Also changed in your folder: {change.copy.clash.join(", ")}</p>
      )}
      {loadDiff && change.files.length > 0 ? (
        <VerticalDiff files={change.files} loadDiff={loadDiff} />
      ) : (
        <pre className="slip-text">{slip.text}</pre>
      )}
    </>
  );
}

function GateQuestionsList(props: {
  readonly questions: readonly Question[];
  readonly picked: readonly number[];
  readonly sending: boolean;
  readonly onPick: (questionIdx: number, optionIdx: number) => void;
}): ReactNode {
  if (props.questions.length === 0) return null;
  let questionNumber = 0;
  return (
    <ol className="slip-qs">
      {props.questions.map((question): ReactNode => {
        const qIdx = questionNumber++;
        let optionNumber = 0;
        return (
          <li key={`${qIdx}:${question.question}`}>
            <span>{question.question}</span>
            <fieldset className="slip-opts" style={{ border: 0, padding: 0, margin: 0 }}>
              <legend className="sr-only">{question.question}</legend>
              {question.options.map((opt): ReactNode => {
                const oIdx = optionNumber++;
                return (
                  <button
                    key={`${oIdx}:${opt}`}
                    type="button"
                    className="slip-opt"
                    aria-pressed={props.picked[qIdx] === oIdx}
                    disabled={props.sending}
                    onClick={(): void => props.onPick(qIdx, oIdx)}
                  >
                    {opt}
                    {oIdx === question.recommended ? " (Recommended)" : ""}
                  </button>
                );
              })}
            </fieldset>
          </li>
        );
      })}
    </ol>
  );
}

function GateSlipBody(props: {
  readonly slip: SlipMessage;
  readonly tasks: ReturnType<typeof planOf>;
  readonly criteria: readonly string[];
  readonly questions: readonly Question[];
  readonly picked: readonly number[];
  readonly seenShots: Shots | null;
  readonly showFullText: boolean;
  readonly sending: boolean;
  readonly loadShot?: (
    fid: string,
    name: string,
    signal?: AbortSignal,
  ) => Promise<CallResult<Blob>>;
  readonly onToggleFullText: () => void;
  readonly onPickQuestion: (qIdx: number, oIdx: number) => void;
}): ReactNode {
  const hasStructured = props.tasks.length > 0 || props.criteria.length > 0;
  return (
    <>
      {props.tasks.length > 0 && (
        <ol className="slip-plan">
          {props.tasks.map(
            (task): ReactNode => (
              <li key={task.id}>
                <Face name={task.role} size={32} />
                <div className="slip-plan-copy">
                  <strong>{roleName(task.role)}</strong>
                  <span>{task.text}</span>
                </div>
              </li>
            ),
          )}
        </ol>
      )}
      {props.criteria.length > 0 && (
        <ol className="slip-list">
          {props.criteria.map(
            (criterion): ReactNode => (
              <li key={criterion}>{criterion}</li>
            ),
          )}
        </ol>
      )}
      {hasStructured ? (
        <>
          <button
            type="button"
            className="slip-toggle"
            aria-expanded={props.showFullText}
            onClick={props.onToggleFullText}
          >
            <Icon name={props.showFullText ? "chevron-down" : "chevron-right"} />
            {props.showFullText ? "Hide full text" : "Show full text"}
          </button>
          {props.showFullText && <pre className="slip-text">{props.slip.text}</pre>}
        </>
      ) : (
        <pre className="slip-text">{props.slip.text}</pre>
      )}
      <GateQuestionsList
        questions={props.questions}
        picked={props.picked}
        sending={props.sending}
        onPick={props.onPickQuestion}
      />
      {props.seenShots && props.seenShots.shots.length > 0 && props.loadShot && (
        <SlipShots seen={props.seenShots} loadShot={props.loadShot} />
      )}
    </>
  );
}

function rejectButtonLabel(sending: boolean, isTool: boolean): string {
  if (sending) return "Sending…";
  return isTool ? "Deny step" : "Send changes";
}

function RejectFooter(props: {
  readonly reasonId: string;
  readonly isTool: boolean;
  readonly reason: string;
  readonly sending: boolean;
  readonly canSendReject: boolean;
  readonly onReasonChange: (value: string) => void;
  readonly onBack: () => void;
  readonly onSubmitReject: () => Promise<void>;
}): ReactNode {
  const rejectLabel = rejectButtonLabel(props.sending, props.isTool);
  return (
    <>
      <section className="slip-presets" aria-label="Quick reasons">
        {REJECT_PRESETS.map(
          (preset): ReactNode => (
            <button
              key={preset}
              type="button"
              className={props.reason.trim() === preset ? "slip-preset is-active" : "slip-preset"}
              disabled={props.sending}
              onClick={(): void => props.onReasonChange(preset)}
            >
              {preset}
            </button>
          ),
        )}
      </section>
      <label className="sr-only" htmlFor={props.reasonId}>
        {props.isTool ? "Why deny this step" : "What should change"}
      </label>
      <input
        id={props.reasonId}
        type="text"
        placeholder={props.isTool ? "Optional note for the agent…" : "What should change?"}
        value={props.reason}
        disabled={props.sending}
        onChange={(event: ChangeEvent<HTMLInputElement>): void =>
          props.onReasonChange(event.target.value)
        }
        onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>): void => {
          if (event.key === "Enter" && props.canSendReject) {
            event.preventDefault();
            void props.onSubmitReject();
          }
        }}
      />
      <div className="slip-actions">
        <button
          type="button"
          className="slip-btn-reject"
          disabled={props.sending}
          onClick={props.onBack}
        >
          Back
        </button>
        <button
          type="button"
          className="slip-btn-approve"
          disabled={!props.canSendReject}
          onClick={(): void => void props.onSubmitReject()}
        >
          {rejectLabel}
        </button>
      </div>
    </>
  );
}

function SlipFooterActions(props: {
  readonly slip: SlipMessage;
  readonly tool: ToolData | null;
  readonly copyWays: readonly { readonly label: string; readonly to: CopyTo }[];
  readonly activeTo: CopyTo | undefined;
  readonly prRef: string | undefined;
  readonly sending: boolean;
  readonly onSelectTo: (to: CopyTo) => void;
  readonly onStartReject: () => void;
  readonly onSubmit: (
    approved: boolean,
    extra?: { readonly scope?: "once" | "chat"; readonly to?: CopyTo },
  ) => Promise<void>;
}): ReactNode {
  if (props.slip.kind === "tool") {
    return (
      <>
        <div className="slip-actions">
          <button
            type="button"
            className="slip-btn-reject"
            disabled={props.sending}
            onClick={props.onStartReject}
          >
            Deny
          </button>
          <button
            type="button"
            className="slip-btn-approve"
            disabled={props.sending}
            onClick={(): void => void props.onSubmit(true, { scope: "once" })}
          >
            {props.sending ? "Sending…" : "Approve once"}
          </button>
        </div>
        <button
          type="button"
          className="slip-btn-reject"
          disabled={props.sending}
          onClick={(): void => void props.onSubmit(true, { scope: "chat" })}
        >
          Approve {props.tool?.tool ?? "this tool"} for this chat
        </button>
      </>
    );
  }
  return (
    <>
      {props.copyWays.length > 0 && (
        <div className="slip-ways">
          <span className="slip-sub">Put changes:</span>
          <fieldset className="slip-opts" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="sr-only">Where to put changes</legend>
            {props.copyWays.map(
              (way): ReactNode => (
                <button
                  key={way.to}
                  type="button"
                  className="slip-opt"
                  aria-pressed={props.activeTo === way.to}
                  title={way.label}
                  disabled={props.sending}
                  onClick={(): void => props.onSelectTo(way.to)}
                >
                  {copyPillLabel(way.to, props.prRef)}
                </button>
              ),
            )}
          </fieldset>
        </div>
      )}
      <div className="slip-actions">
        <button
          type="button"
          className="slip-btn-reject"
          disabled={props.sending}
          onClick={props.onStartReject}
        >
          Reject
        </button>
        <button
          type="button"
          className="slip-btn-approve"
          disabled={props.sending}
          onClick={(): void =>
            void props.onSubmit(true, props.activeTo ? { to: props.activeTo } : {})
          }
        >
          {props.sending ? "Sending…" : "Approve"}
        </button>
      </div>
    </>
  );
}

function buildQuestionOutput(
  slip: SlipMessage,
  questions: readonly Question[],
  picked: readonly number[],
  approved: boolean,
): object | undefined {
  if (!approved || questions.length === 0 || !slip.data) return undefined;
  const hasCustom = picked.some((choiceIdx, i) => choiceIdx !== questions[i]?.recommended);
  if (!hasCustom) return undefined;
  return {
    ...slip.data,
    questions: questions.map((question, i) => ({
      ...question,
      answer: question.options[picked[i]] ?? question.options[question.recommended],
    })),
  };
}

async function sendSlipAnswer(
  onAnswer: SlipSheetProps["onAnswer"],
  payload: SlipAnswerInput,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
  try {
    const res = await onAnswer(payload);
    return res.ok ? { ok: true } : { ok: false, error: res.error };
  } catch (caught) {
    const msg =
      caught instanceof Error && caught.message ? caught.message : "Could not send decision.";
    return { ok: false, error: msg };
  }
}

function buildSlipAnswerPayload(
  approved: boolean,
  trimmedReason: string,
  output: object | undefined,
  extra: { readonly scope?: "once" | "chat"; readonly to?: CopyTo },
): SlipAnswerInput {
  return {
    approved,
    ...(!approved && trimmedReason ? { reason: trimmedReason } : {}),
    ...(output !== undefined ? { output } : {}),
    ...(extra.scope !== undefined ? { scope: extra.scope } : {}),
    ...(extra.to !== undefined ? { to: extra.to } : {}),
  };
}

function useSlipEscapeKey(
  sendingRef: { readonly current: boolean },
  rejecting: boolean,
  onCancelReject: () => void,
  onDismiss: () => void,
): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || sendingRef.current) return;
      event.preventDefault();
      if (rejecting) onCancelReject();
      else onDismiss();
    };
    window.addEventListener("keydown", onKeyDown);
    return (): void => window.removeEventListener("keydown", onKeyDown);
  }, [sendingRef, rejecting, onCancelReject, onDismiss]);
}

function useSlipSheetController(props: SlipSheetProps): {
  readonly change: ChangeData | null;
  readonly tool: ToolData | null;
  readonly tasks: ReturnType<typeof planOf>;
  readonly criteria: readonly string[];
  readonly questions: readonly Question[];
  readonly seenShots: Shots | null;
  readonly copyWays: readonly { readonly label: string; readonly to: CopyTo }[];
  readonly activeTo: CopyTo | undefined;
  readonly picked: readonly number[];
  readonly showFullText: boolean;
  readonly rejecting: boolean;
  readonly reason: string;
  readonly sending: boolean;
  readonly refused: string | null;
  readonly canSendReject: boolean;
  readonly setSelectedTo: (to: CopyTo) => void;
  readonly toggleFullText: () => void;
  readonly pickQuestion: (qIdx: number, oIdx: number) => void;
  readonly startReject: () => void;
  readonly cancelReject: () => void;
  readonly updateReason: (value: string) => void;
  readonly dismiss: () => void;
  readonly submitAnswer: (
    approved: boolean,
    extra?: { readonly scope?: "once" | "chat"; readonly to?: CopyTo },
  ) => Promise<void>;
} {
  const { slip, onAnswer, onClose } = props;
  const change = changeOf(slip);
  const tool = toolOf(slip);
  const tasks = useMemo(() => planOf(slip), [slip]);
  const criteria = useMemo((): string[] => criteriaOf(slip), [slip]);
  const questions = useMemo(
    (): readonly Question[] =>
      slip.gate === "spec" ? ((slip.data as SpecData | null)?.questions ?? []) : [],
    [slip],
  );
  const seenShots = useMemo((): Shots | null => shotsOf(slip.gate, slip.data), [slip]);
  const copyWays = useMemo(() => (change?.copy ? waysOf(change.copy) : []), [change]);

  const [selectedTo, setSelectedTo] = useState<CopyTo | undefined>(
    (): CopyTo | undefined => copyWays[0]?.to,
  );
  const [picked, setPicked] = useState<number[]>((): number[] =>
    questions.map((question) =>
      question.answer
        ? Math.max(question.options.indexOf(question.answer), 0)
        : question.recommended,
    ),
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
    return (): void => {
      mountedRef.current = false;
    };
  }, []);

  const activeTo = useMemo((): CopyTo | undefined => {
    if (copyWays.length === 0) return undefined;
    if (selectedTo && copyWays.some((way) => way.to === selectedTo)) return selectedTo;
    return copyWays[0].to;
  }, [copyWays, selectedTo]);

  const dismiss = useCallback((): void => {
    if (!sendingRef.current) onClose();
  }, [onClose]);
  const cancelReject = useCallback((): void => {
    setRejecting(false);
    setRefused(null);
  }, []);
  useSlipEscapeKey(sendingRef, rejecting, cancelReject, dismiss);

  const submitAnswer = async (
    approved: boolean,
    extra: { readonly scope?: "once" | "chat"; readonly to?: CopyTo } = {},
  ): Promise<void> => {
    if (sendingRef.current) return;
    const trimmedReason = reason.trim();
    if (!approved && reasonRequired(slip) && trimmedReason === "") {
      setRefused("Pick a quick reason or describe what should change.");
      return;
    }
    const output = buildQuestionOutput(slip, questions, picked, approved);
    sendingRef.current = true;
    setSending(true);
    setRefused(null);
    const res = await sendSlipAnswer(
      onAnswer,
      buildSlipAnswerPayload(approved, trimmedReason, output, extra),
    );
    sendingRef.current = false;
    if (!mountedRef.current) return;
    setSending(false);
    if (res.ok) onClose();
    else setRefused(res.error);
  };

  return {
    change,
    tool,
    tasks,
    criteria,
    questions,
    seenShots,
    copyWays,
    activeTo,
    picked,
    showFullText,
    rejecting,
    reason,
    sending,
    refused,
    canSendReject: !sending && (!reasonRequired(slip) || reason.trim() !== ""),
    setSelectedTo,
    toggleFullText: (): void => setShowFullText((value) => !value),
    pickQuestion: (qIdx: number, oIdx: number): void =>
      setPicked((cur) => cur.map((val, idx) => (idx === qIdx ? oIdx : val))),
    startReject: (): void => {
      setRejecting(true);
      setRefused(null);
    },
    cancelReject,
    updateReason: (value: string): void => {
      setReason(value);
      setRefused(null);
    },
    dismiss,
    submitAnswer,
  };
}

export default function SlipSheet(props: SlipSheetProps): ReactNode {
  const { slip, feature, loadDiff, loadShot } = props;
  const titleId = useId();
  const reasonId = useId();
  const ctrl = useSlipSheetController(props);
  const who = slipRole(slip, feature ? [feature] : []);

  return (
    <div className="m-sheet-backdrop" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <button
        type="button"
        className="m-sheet-scrim"
        aria-label="Close slip"
        tabIndex={-1}
        disabled={ctrl.sending}
        onClick={ctrl.dismiss}
      />

      <div className="m-sheet slip-sheet" aria-busy={ctrl.sending}>
        <div className="slip-sheet-head">
          <Face name={who} size={36} state="need" />
          <div className="slip-head-copy">
            <h2 id={titleId}>{slipTitle(slip)}</h2>
            <p className="slip-sub">{slipSubtitleOf(slip, feature, ctrl.change, ctrl.tool)}</p>
          </div>
          <button
            type="button"
            className="btn-icon"
            aria-label="Close"
            disabled={ctrl.sending}
            onClick={ctrl.dismiss}
          >
            <Icon name="x" />
          </button>
        </div>

        <div className="slip-sheet-body">
          {slip.kind === "change" && (
            <ChangeSlipBody slip={slip} change={ctrl.change} loadDiff={loadDiff} />
          )}
          {slip.kind === "gate" && (
            <GateSlipBody
              slip={slip}
              tasks={ctrl.tasks}
              criteria={ctrl.criteria}
              questions={ctrl.questions}
              picked={ctrl.picked}
              seenShots={ctrl.seenShots}
              showFullText={ctrl.showFullText}
              sending={ctrl.sending}
              loadShot={loadShot}
              onToggleFullText={ctrl.toggleFullText}
              onPickQuestion={ctrl.pickQuestion}
            />
          )}
          {slip.kind === "tool" && (
            <pre className="slip-code">{ctrl.tool ? ctrl.tool.detail : slip.text}</pre>
          )}
        </div>

        <div className="slip-sheet-foot">
          {ctrl.refused && (
            <div className="slip-err" role="alert">
              <Icon name="triangle-alert" />
              <span>{ctrl.refused}</span>
            </div>
          )}

          {ctrl.rejecting ? (
            <RejectFooter
              reasonId={reasonId}
              isTool={ctrl.tool !== null}
              reason={ctrl.reason}
              sending={ctrl.sending}
              canSendReject={ctrl.canSendReject}
              onReasonChange={ctrl.updateReason}
              onBack={ctrl.cancelReject}
              onSubmitReject={(): Promise<void> => ctrl.submitAnswer(false)}
            />
          ) : (
            <SlipFooterActions
              slip={slip}
              tool={ctrl.tool}
              copyWays={ctrl.copyWays}
              activeTo={ctrl.activeTo}
              prRef={ctrl.change?.copy?.pr?.ref}
              sending={ctrl.sending}
              onSelectTo={ctrl.setSelectedTo}
              onStartReject={ctrl.startReject}
              onSubmit={ctrl.submitAnswer}
            />
          )}
        </div>
      </div>
    </div>
  );
}
