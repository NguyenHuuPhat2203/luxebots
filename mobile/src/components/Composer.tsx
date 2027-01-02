import {
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import type { QueueCard, QueuedMessage, QueuePause, QueueView } from "../../../src/core/wire.ts";
import type { CallResult } from "../../../ui/src/api.ts";
import { checkFile, joinDraft, type Pic } from "../../../ui/src/composer.ts";
import { PAUSE_TEXT } from "../../../ui/src/dock.ts";
import Icon from "./Icon.tsx";

const MAX_ATTACHMENTS = 4;
const IMAGE_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

interface AttachedPic {
  readonly id: number;
  readonly pic: Pic;
}

export interface ComposerDraft {
  readonly text: string;
  readonly images: readonly Pic[];
  readonly kind?: "steer" | "follow_up";
  readonly id?: string;
}

export interface RestoredDraft {
  readonly n: number;
  readonly text: string;
  readonly images: readonly Pic[];
}

export interface ComposerProps {
  readonly turnRuns: boolean;
  readonly queue: QueueView | null;
  readonly restored?: RestoredDraft | null;
  readonly disabled?: boolean;
  readonly onSend: (draft: ComposerDraft) => Promise<CallResult<{ ok: true }>>;
  readonly onStop: () => Promise<void>;
  readonly onTakeQueue: (id: string) => Promise<QueuedMessage | null>;
  readonly onCancelQueue: (id: string) => Promise<void>;
  readonly onResumeQueue: () => Promise<void>;
}

function imageFilesOf(files: FileList | null): File[] {
  return Array.from(files ?? []).filter((file) => file.type.startsWith("image/"));
}

function readPicFile(file: File): Promise<Pic> {
  return new Promise((resolve, reject): void => {
    const reader = new FileReader();
    reader.onload = (): void =>
      resolve({
        mediaType: file.type,
        data: String(reader.result).replace(/^data:[^,]*,/, ""),
        name: file.name,
      });
    reader.onerror = (): void => reject(reader.error ?? new Error("Could not read image."));
    reader.readAsDataURL(file);
  });
}

function newClientId(): string {
  return globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 8);
}

function resizeTextarea(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
}

function composerPlaceholder(turnRuns: boolean, queueNext: boolean): string {
  if (!turnRuns) return "Message agent…";
  return queueNext ? "Queue a follow-up…" : "Steer while running…";
}

function sendAriaLabel(turnRuns: boolean, queueNext: boolean): string {
  if (!turnRuns) return "Send message";
  return queueNext ? "Queue follow-up" : "Steer turn";
}

function queueResumeLabel(resuming: boolean, turnRuns: boolean): string {
  if (resuming) return "Resuming…";
  return turnRuns ? "Resume" : "Send next";
}

function deliveryKindOf(
  turnRuns: boolean,
  isCommand: boolean,
  queueNext: boolean,
): "steer" | "follow_up" | undefined {
  if (!turnRuns || isCommand) return undefined;
  return queueNext ? "follow_up" : "steer";
}

function QueueStrip(props: {
  readonly cards: readonly QueueCard[];
  readonly paused: QueuePause | null;
  readonly turnRuns: boolean;
  readonly resuming: boolean;
  readonly busyQueueId: string | null;
  readonly onResume: () => Promise<void>;
  readonly onTake: (id: string) => Promise<void>;
  readonly onCancel: (id: string) => Promise<void>;
}): ReactNode {
  if (props.cards.length === 0 && props.paused === null) return null;
  const resumeLabel = queueResumeLabel(props.resuming, props.turnRuns);
  return (
    <section className="m-queue-strip" aria-label="Queued follow-ups">
      {props.paused !== null && (
        <div className="m-queue-paused" role="status">
          <span>{PAUSE_TEXT[props.paused]}</span>
          <button
            type="button"
            className="btn-accent"
            disabled={props.resuming}
            onClick={(): void => void props.onResume()}
          >
            {resumeLabel}
          </button>
        </div>
      )}
      {props.cards.map((card): ReactNode => {
        const busy = props.busyQueueId === card.id;
        return (
          <div key={card.id} className="m-queue-item">
            <span className="m-queue-text">{card.text || "(images only)"}</span>
            {card.images > 0 && (
              <span className="m-queue-img" title={`${card.images} images`}>
                <Icon name="image" />
                {card.images}
                <span className="sr-only"> images</span>
              </span>
            )}
            <button
              type="button"
              className="btn-icon"
              aria-label="Edit queued message"
              disabled={busy}
              onClick={(): void => void props.onTake(card.id)}
            >
              <Icon name="pencil" />
            </button>
            <button
              type="button"
              className="btn-icon"
              aria-label="Remove queued message"
              disabled={busy}
              onClick={(): void => void props.onCancel(card.id)}
            >
              <Icon name="x" />
            </button>
          </div>
        );
      })}
    </section>
  );
}

function AttachedThumbList(props: {
  readonly attached: readonly AttachedPic[];
  readonly sending: boolean;
  readonly onRemove: (id: number) => void;
}): ReactNode {
  if (props.attached.length === 0) return null;
  return (
    <ul className="m-thumbs" aria-label="Attached images">
      {props.attached.map(
        (item): ReactNode => (
          <li key={item.id}>
            <img src={`data:${item.pic.mediaType};base64,${item.pic.data}`} alt={item.pic.name} />
            <button
              type="button"
              className="m-thumb-rm"
              aria-label={`Remove ${item.pic.name}`}
              disabled={props.sending}
              onClick={(): void => props.onRemove(item.id)}
            >
              <Icon name="x" />
            </button>
          </li>
        ),
      )}
    </ul>
  );
}

async function sendComposerDraft(
  onSend: ComposerProps["onSend"],
  draft: ComposerDraft,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
  try {
    const res = await onSend(draft);
    return res.ok ? { ok: true } : { ok: false, error: res.error };
  } catch (caught) {
    const msg =
      caught instanceof Error && caught.message ? caught.message : "Could not send message.";
    return { ok: false, error: msg };
  }
}

function useComposerQueueActions(
  props: Pick<ComposerProps, "onStop" | "onTakeQueue" | "onCancelQueue" | "onResumeQueue">,
  mountedRef: { readonly current: boolean },
  picCounterRef: { current: number },
  textareaRef: { readonly current: HTMLTextAreaElement | null },
  setText: (updater: (cur: string) => string) => void,
  setAttached: (updater: (cur: AttachedPic[]) => AttachedPic[]) => void,
  setError: (value: string | null) => void,
): {
  readonly stopping: boolean;
  readonly busyQueueId: string | null;
  readonly resuming: boolean;
  readonly handleStop: () => Promise<void>;
  readonly handleTakeCard: (id: string) => Promise<void>;
  readonly handleCancelCard: (id: string) => Promise<void>;
  readonly handleResume: () => Promise<void>;
} {
  const [stopping, setStopping] = useState(false);
  const [busyQueueId, setBusyQueueId] = useState<string | null>(null);
  const [resuming, setResuming] = useState(false);

  const handleStop = async (): Promise<void> => {
    if (stopping) return;
    setStopping(true);
    setError(null);
    try {
      await props.onStop();
    } finally {
      if (mountedRef.current) setStopping(false);
    }
  };

  const handleTakeCard = async (id: string): Promise<void> => {
    if (busyQueueId) return;
    setBusyQueueId(id);
    setError(null);
    try {
      const item = await props.onTakeQueue(id);
      if (!mountedRef.current || !item) return;
      if (item.text) {
        setText((cur) => joinDraft(item.text, cur));
        requestAnimationFrame((): void => resizeTextarea(textareaRef.current));
      }
      if (item.images.length > 0) {
        const incoming = item.images.map((img) => ({
          id: ++picCounterRef.current,
          pic: { mediaType: img.mediaType, data: img.data, name: img.name ?? "image" },
        }));
        setAttached((cur) => {
          const room = Math.max(0, MAX_ATTACHMENTS - cur.length);
          return room > 0 ? [...cur, ...incoming.slice(0, room)] : cur;
        });
      }
      textareaRef.current?.focus();
    } finally {
      if (mountedRef.current) setBusyQueueId(null);
    }
  };

  const handleCancelCard = async (id: string): Promise<void> => {
    if (busyQueueId) return;
    setBusyQueueId(id);
    setError(null);
    try {
      await props.onCancelQueue(id);
    } finally {
      if (mountedRef.current) setBusyQueueId(null);
    }
  };

  const handleResume = async (): Promise<void> => {
    if (resuming) return;
    setResuming(true);
    setError(null);
    try {
      await props.onResumeQueue();
    } finally {
      if (mountedRef.current) setResuming(false);
    }
  };

  return {
    stopping,
    busyQueueId,
    resuming,
    handleStop,
    handleTakeCard,
    handleCancelCard,
    handleResume,
  };
}

function useComposerAttachments(
  mountedRef: { readonly current: boolean },
  picCounterRef: { current: number },
  attached: readonly AttachedPic[],
  setAttached: (updater: (cur: AttachedPic[]) => AttachedPic[]) => void,
  setError: (value: string | null) => void,
): (event: ChangeEvent<HTMLInputElement>) => Promise<void> {
  const attachedCountRef = useRef(0);
  attachedCountRef.current = attached.length;
  const inFlightReadsRef = useRef(0);

  return async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const files = imageFilesOf(event.target.files);
    event.target.value = "";
    if (files.length === 0) return;

    let problemText: string | null = null;
    const valid: File[] = [];
    const baseCount = attachedCountRef.current + inFlightReadsRef.current;
    for (const file of files) {
      const problem = checkFile(file, baseCount + valid.length);
      if (problem) problemText = problem;
      else valid.push(file);
    }
    setError(problemText);
    if (valid.length === 0) return;

    inFlightReadsRef.current += valid.length;
    try {
      const pics = await Promise.all(valid.map(readPicFile));
      if (!mountedRef.current) return;
      const incoming = pics.map((pic) => ({ id: ++picCounterRef.current, pic }));
      setAttached((cur) => {
        const room = Math.max(0, MAX_ATTACHMENTS - cur.length);
        return room === 0 ? cur : [...cur, ...incoming.slice(0, room)];
      });
    } catch {
      if (mountedRef.current) setError("Could not read one of the selected images.");
    } finally {
      inFlightReadsRef.current = Math.max(0, inFlightReadsRef.current - valid.length);
    }
  };
}

function useComposerController(props: ComposerProps): {
  readonly text: string;
  readonly attached: readonly AttachedPic[];
  readonly queueNext: boolean;
  readonly sending: boolean;
  readonly stopping: boolean;
  readonly busyQueueId: string | null;
  readonly resuming: boolean;
  readonly error: string | null;
  readonly hasDraft: boolean;
  readonly showStopAsPrimary: boolean;
  readonly fileInputRef: { readonly current: HTMLInputElement | null };
  readonly textareaRef: { readonly current: HTMLTextAreaElement | null };
  readonly setText: (value: string) => void;
  readonly setError: (value: string | null) => void;
  readonly toggleQueueNext: () => void;
  readonly removeAttachment: (id: number) => void;
  readonly handleAttach: (event: ChangeEvent<HTMLInputElement>) => Promise<void>;
  readonly submitDraft: () => Promise<void>;
  readonly handleStop: () => Promise<void>;
  readonly handleTakeCard: (id: string) => Promise<void>;
  readonly handleCancelCard: (id: string) => Promise<void>;
  readonly handleResume: () => Promise<void>;
} {
  const { turnRuns, restored, disabled = false, onSend } = props;
  const [text, setText] = useState("");
  const [attached, setAttached] = useState<AttachedPic[]>([]);
  const [queueNext, setQueueNext] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const picCounterRef = useRef(0);
  const lastRestoredRef = useRef(0);
  const sendingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return (): void => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!turnRuns) setQueueNext(false);
  }, [turnRuns]);

  useEffect(() => {
    if (!restored || restored.n <= lastRestoredRef.current) return;
    lastRestoredRef.current = restored.n;
    if (restored.text) {
      setText((cur) => joinDraft(restored.text, cur));
      requestAnimationFrame((): void => resizeTextarea(textareaRef.current));
    }
    if (restored.images.length > 0) {
      const incoming = restored.images.map((pic) => ({ id: ++picCounterRef.current, pic }));
      setAttached((cur) => {
        const room = Math.max(0, MAX_ATTACHMENTS - cur.length);
        return room > 0 ? [...cur, ...incoming.slice(0, room)] : cur;
      });
    }
  }, [restored]);

  const queueActions = useComposerQueueActions(
    props,
    mountedRef,
    picCounterRef,
    textareaRef,
    setText,
    setAttached,
    setError,
  );
  const handleAttach = useComposerAttachments(
    mountedRef,
    picCounterRef,
    attached,
    setAttached,
    setError,
  );

  const trimmed = text.trim();
  const hasDraft = trimmed !== "" || attached.length > 0;
  const showStopAsPrimary = turnRuns && !hasDraft;
  const canSendNow = !disabled && !sending && hasDraft;

  const submitDraft = async (): Promise<void> => {
    if (!canSendNow || sendingRef.current) return;
    if (trimmed.startsWith("/") && attached.length > 0) {
      setError("Commands cannot include images.");
      return;
    }
    const kind = deliveryKindOf(turnRuns, trimmed.startsWith("/"), queueNext);
    sendingRef.current = true;
    setSending(true);
    setError(null);
    const res = await sendComposerDraft(onSend, {
      text: trimmed,
      images: attached.map((item) => item.pic),
      ...(kind ? { kind, id: newClientId() } : {}),
    });
    sendingRef.current = false;
    if (!mountedRef.current) return;
    setSending(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setText("");
    setAttached([]);
    if (textareaRef.current) textareaRef.current.style.height = "auto";
  };

  return {
    text,
    attached,
    queueNext,
    sending,
    ...queueActions,
    error,
    hasDraft,
    showStopAsPrimary,
    fileInputRef,
    textareaRef,
    setText,
    setError,
    toggleQueueNext: (): void => setQueueNext((value) => !value),
    removeAttachment: (id: number): void => {
      setAttached((cur) => cur.filter((item) => item.id !== id));
      setError(null);
    },
    handleAttach,
    submitDraft,
  };
}

function ComposerPrimaryButton(props: {
  readonly showStop: boolean;
  readonly stopping: boolean;
  readonly sending: boolean;
  readonly disabled: boolean;
  readonly hasDraft: boolean;
  readonly turnRuns: boolean;
  readonly queueNext: boolean;
  readonly onStop: () => Promise<void>;
}): ReactNode {
  if (props.showStop) {
    return (
      <button
        type="button"
        className="m-send-btn btn-danger"
        aria-label="Stop running turn"
        disabled={props.stopping}
        onClick={(): void => void props.onStop()}
      >
        <Icon name="square" />
      </button>
    );
  }
  return (
    <button
      type="submit"
      className="m-send-btn btn-accent"
      aria-label={sendAriaLabel(props.turnRuns, props.queueNext)}
      disabled={props.disabled || props.sending || !props.hasDraft}
    >
      <Icon
        name={props.sending ? "loader-circle" : "arrow-up"}
        className={props.sending ? "icon-spin" : undefined}
      />
    </button>
  );
}

export default function Composer(props: ComposerProps): ReactNode {
  const { turnRuns, queue, disabled = false } = props;
  const ctrl = useComposerController(props);

  return (
    <>
      <QueueStrip
        cards={queue?.cards ?? []}
        paused={queue?.paused ?? null}
        turnRuns={turnRuns}
        resuming={ctrl.resuming}
        busyQueueId={ctrl.busyQueueId}
        onResume={ctrl.handleResume}
        onTake={ctrl.handleTakeCard}
        onCancel={ctrl.handleCancelCard}
      />

      <form
        className="m-composer"
        onSubmit={(event: FormEvent<HTMLFormElement>): void => {
          event.preventDefault();
          void ctrl.submitDraft();
        }}
        noValidate
      >
        {ctrl.error && (
          <div className="m-banner err" role="alert">
            <Icon name="triangle-alert" />
            <span>{ctrl.error}</span>
          </div>
        )}

        <AttachedThumbList
          attached={ctrl.attached}
          sending={ctrl.sending}
          onRemove={ctrl.removeAttachment}
        />

        {turnRuns && (
          <div className="m-composer-bar">
            <button
              type="button"
              className={ctrl.queueNext ? "m-composer-chip is-active" : "m-composer-chip"}
              aria-pressed={ctrl.queueNext}
              disabled={ctrl.sending}
              onClick={ctrl.toggleQueueNext}
            >
              <Icon name="clock" />
              {ctrl.queueNext ? "Queue after turn" : "Steer immediately"}
            </button>
            {ctrl.hasDraft && (
              <button
                type="button"
                className="m-composer-chip btn-danger"
                disabled={ctrl.stopping}
                onClick={(): void => void ctrl.handleStop()}
              >
                <Icon name="square" />
                {ctrl.stopping ? "Stopping…" : "Stop"}
              </button>
            )}
          </div>
        )}

        <div className="m-composer-row">
          <input
            ref={ctrl.fileInputRef}
            type="file"
            hidden
            multiple
            accept={IMAGE_TYPES.join(",")}
            onChange={(event: ChangeEvent<HTMLInputElement>): void => void ctrl.handleAttach(event)}
          />
          <button
            type="button"
            className="btn-icon"
            aria-label="Attach images"
            disabled={disabled || ctrl.sending || ctrl.attached.length >= MAX_ATTACHMENTS}
            onClick={(): void => ctrl.fileInputRef.current?.click()}
          >
            <Icon name="image" />
          </button>

          <textarea
            ref={ctrl.textareaRef}
            className="m-composer-input"
            rows={1}
            aria-label="Message"
            placeholder={composerPlaceholder(turnRuns, ctrl.queueNext)}
            value={ctrl.text}
            disabled={disabled || ctrl.sending}
            onChange={(event: ChangeEvent<HTMLTextAreaElement>): void => {
              ctrl.setText(event.target.value);
              ctrl.setError(null);
              resizeTextarea(event.target);
            }}
            onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>): void => {
              if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                event.preventDefault();
                void ctrl.submitDraft();
              }
            }}
          />

          <ComposerPrimaryButton
            showStop={ctrl.showStopAsPrimary}
            stopping={ctrl.stopping}
            sending={ctrl.sending}
            disabled={disabled}
            hasDraft={ctrl.hasDraft}
            turnRuns={turnRuns}
            queueNext={ctrl.queueNext}
            onStop={ctrl.handleStop}
          />
        </div>
      </form>
    </>
  );
}
