import {
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import type { QueuedMsg, QueueView } from "../../../src/core/wire.ts";
import type { Called } from "../../../ui/src/api.ts";
import {
  checkImage,
  IMAGE_TYPES,
  imageFiles,
  joinDraft,
  type Pic,
} from "../../../ui/src/compose.ts";
import { PAUSE_TEXT } from "../../../ui/src/dock.ts";
import Icon from "./Icon.tsx";

const MAX_ATTACHMENTS = 4;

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
  readonly onSend: (draft: ComposerDraft) => Promise<Called<{ ok: true }>>;
  readonly onStop: () => Promise<void>;
  readonly onTakeQueue: (id: string) => Promise<QueuedMsg | null>;
  readonly onCancelQueue: (id: string) => Promise<void>;
  readonly onResumeQueue: () => Promise<void>;
}

function readPicFile(file: File): Promise<Pic> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve({
        media_type: file.type,
        data: String(reader.result).replace(/^data:[^,]*,/, ""),
        name: file.name,
      });
    reader.onerror = () => reject(reader.error ?? new Error("Could not read image."));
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

/**
 * Thumb-anchored chat composer docked above the keyboard via root `--vvh`,
 * supporting immediate steering, optional `Queue after` follow-ups, queued card management,
 * Stop, and bounded image attachments (`MAX_IMAGES` = 4, `MAX_IMAGE_BYTES` = 5 MB).
 */
export default function Composer(p: ComposerProps) {
  const {
    turnRuns,
    queue,
    restored,
    disabled = false,
    onSend,
    onStop,
    onTakeQueue,
    onCancelQueue,
    onResumeQueue,
  } = p;

  const [text, setText] = useState("");
  const [attached, setAttached] = useState<AttachedPic[]>([]);
  const [queueNext, setQueueNext] = useState(false);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [busyQueueId, setBusyQueueId] = useState<string | null>(null);
  const [resuming, setResuming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const picCounterRef = useRef(0);
  const attachedCountRef = useRef(0);
  attachedCountRef.current = attached.length;
  const inFlightReadsRef = useRef(0);
  const lastRestoredRef = useRef(0);
  const sendingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reset follow-up mode when no turn is running.
  useEffect(() => {
    if (!turnRuns) setQueueNext(false);
  }, [turnRuns]);

  // Restore drained steers/follow-ups back into the composer after Stop.
  useEffect(() => {
    if (!restored || restored.n <= lastRestoredRef.current) return;
    lastRestoredRef.current = restored.n;
    if (restored.text) {
      setText((cur) => joinDraft(restored.text, cur));
      requestAnimationFrame(() => resizeTextarea(textareaRef.current));
    }
    if (restored.images.length > 0) {
      const incoming = restored.images.map((pic) => ({ id: ++picCounterRef.current, pic }));
      setAttached((cur) => {
        const room = Math.max(0, MAX_ATTACHMENTS - cur.length);
        return room > 0 ? [...cur, ...incoming.slice(0, room)] : cur;
      });
    }
  }, [restored]);

  const handleAttach = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = imageFiles(e.target.files);
    e.target.value = "";
    if (files.length === 0) return;

    let err: string | null = null;
    const valid: File[] = [];
    const baseCount = attachedCountRef.current + inFlightReadsRef.current;
    for (const file of files) {
      const problem = checkImage(file, baseCount + valid.length);
      if (problem) err = problem;
      else valid.push(file);
    }
    setError(err);
    if (valid.length === 0) return;

    inFlightReadsRef.current += valid.length;
    try {
      const pics = await Promise.all(valid.map(readPicFile));
      if (!mountedRef.current) return;
      const incoming = pics.map((pic) => ({ id: ++picCounterRef.current, pic }));
      setAttached((cur) => {
        const room = Math.max(0, MAX_ATTACHMENTS - cur.length);
        if (room === 0) return cur;
        return [...cur, ...incoming.slice(0, room)];
      });
    } catch {
      if (mountedRef.current) setError("Could not read one of the selected images.");
    } finally {
      inFlightReadsRef.current = Math.max(0, inFlightReadsRef.current - valid.length);
    }
  };

  const removeAttached = (id: number) => {
    setAttached((cur) => cur.filter((item) => item.id !== id));
    setError(null);
  };

  const trimmed = text.trim();
  const hasDraft = trimmed !== "" || attached.length > 0;
  const showStopAsPrimary = turnRuns && !hasDraft;

  const submitDraft = async () => {
    if (disabled || sendingRef.current || sending || !hasDraft) return;
    if (trimmed.startsWith("/") && attached.length > 0) {
      setError("Commands cannot include images.");
      return;
    }

    const isCommand = trimmed.startsWith("/");
    const kind: "steer" | "follow_up" | undefined =
      turnRuns && !isCommand ? (queueNext ? "follow_up" : "steer") : undefined;

    sendingRef.current = true;
    setSending(true);
    setError(null);
    try {
      const res = await onSend({
        text: trimmed,
        images: attached.map((item) => item.pic),
        ...(kind ? { kind, id: newClientId() } : {}),
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        setText("");
        setAttached([]);
        if (textareaRef.current) textareaRef.current.style.height = "auto";
      } else {
        setError(res.error);
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error && err.message ? err.message : "Could not send message.");
      }
    } finally {
      sendingRef.current = false;
      if (mountedRef.current) setSending(false);
    }
  };

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void submitDraft();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      void submitDraft();
    }
  };

  const handleStop = async () => {
    if (stopping) return;
    setStopping(true);
    setError(null);
    try {
      await onStop();
    } finally {
      if (mountedRef.current) setStopping(false);
    }
  };

  const handleTakeCard = async (id: string) => {
    if (busyQueueId) return;
    setBusyQueueId(id);
    setError(null);
    try {
      const item = await onTakeQueue(id);
      if (!mountedRef.current || !item) return;
      if (item.text) {
        setText((cur) => joinDraft(item.text, cur));
        requestAnimationFrame(() => resizeTextarea(textareaRef.current));
      }
      if (item.images.length > 0) {
        const incoming = item.images.map((img) => ({
          id: ++picCounterRef.current,
          pic: { ...img, name: "image" },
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

  const handleCancelCard = async (id: string) => {
    if (busyQueueId) return;
    setBusyQueueId(id);
    setError(null);
    try {
      await onCancelQueue(id);
    } finally {
      if (mountedRef.current) setBusyQueueId(null);
    }
  };

  const handleResume = async () => {
    if (resuming) return;
    setResuming(true);
    setError(null);
    try {
      await onResumeQueue();
    } finally {
      if (mountedRef.current) setResuming(false);
    }
  };

  const queuedCards = queue?.cards ?? [];
  const queuePaused = queue?.paused ?? null;

  return (
    <>
      {(queuedCards.length > 0 || queuePaused !== null) && (
        <section className="m-queue-strip" aria-label="Queued follow-ups">
          {queuePaused !== null && (
            <div className="m-queue-paused" role="status">
              <span>{PAUSE_TEXT[queuePaused]}</span>
              <button
                type="button"
                className="btn-accent"
                disabled={resuming}
                onClick={() => void handleResume()}
              >
                {resuming ? "Resuming…" : turnRuns ? "Resume" : "Send next"}
              </button>
            </div>
          )}

          {queuedCards.map((card) => {
            const busy = busyQueueId === card.id;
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
                  onClick={() => void handleTakeCard(card.id)}
                >
                  <Icon name="pencil" />
                </button>
                <button
                  type="button"
                  className="btn-icon"
                  aria-label="Remove queued message"
                  disabled={busy}
                  onClick={() => void handleCancelCard(card.id)}
                >
                  <Icon name="x" />
                </button>
              </div>
            );
          })}
        </section>
      )}

      <form className="m-composer" onSubmit={handleSubmit} noValidate>
        {error && (
          <div className="m-banner err" role="alert">
            <Icon name="triangle-alert" />
            <span>{error}</span>
          </div>
        )}

        {attached.length > 0 && (
          <ul className="m-thumbs" aria-label="Attached images">
            {attached.map((item) => (
              <li key={item.id}>
                <img
                  src={`data:${item.pic.media_type};base64,${item.pic.data}`}
                  alt={item.pic.name}
                />
                <button
                  type="button"
                  className="m-thumb-rm"
                  aria-label={`Remove ${item.pic.name}`}
                  disabled={sending}
                  onClick={() => removeAttached(item.id)}
                >
                  <Icon name="x" />
                </button>
              </li>
            ))}
          </ul>
        )}

        {turnRuns && (
          <div className="m-composer-bar">
            <button
              type="button"
              className={queueNext ? "m-composer-chip is-active" : "m-composer-chip"}
              aria-pressed={queueNext}
              disabled={sending}
              onClick={() => setQueueNext((v) => !v)}
            >
              <Icon name="clock" />
              {queueNext ? "Queue after turn" : "Steer immediately"}
            </button>

            {hasDraft && (
              <button
                type="button"
                className="m-composer-chip btn-danger"
                disabled={stopping}
                onClick={() => void handleStop()}
              >
                <Icon name="square" />
                {stopping ? "Stopping…" : "Stop"}
              </button>
            )}
          </div>
        )}

        <div className="m-composer-row">
          <input
            ref={fileInputRef}
            type="file"
            hidden
            multiple
            accept={IMAGE_TYPES.join(",")}
            onChange={(e) => void handleAttach(e)}
          />
          <button
            type="button"
            className="btn-icon"
            aria-label="Attach images"
            disabled={disabled || sending || attached.length >= MAX_ATTACHMENTS}
            onClick={() => fileInputRef.current?.click()}
          >
            <Icon name="image" />
          </button>

          <textarea
            ref={textareaRef}
            className="m-composer-input"
            rows={1}
            aria-label="Message"
            placeholder={
              turnRuns
                ? queueNext
                  ? "Queue a follow-up…"
                  : "Steer while running…"
                : "Message agent…"
            }
            value={text}
            disabled={disabled || sending}
            onChange={(e) => {
              setText(e.target.value);
              setError(null);
              resizeTextarea(e.target);
            }}
            onKeyDown={handleKeyDown}
          />

          {showStopAsPrimary ? (
            <button
              type="button"
              className="m-send-btn btn-danger"
              aria-label="Stop running turn"
              disabled={stopping}
              onClick={() => void handleStop()}
            >
              <Icon name="square" />
            </button>
          ) : (
            <button
              type="submit"
              className="m-send-btn btn-accent"
              aria-label={
                turnRuns ? (queueNext ? "Queue follow-up" : "Steer turn") : "Send message"
              }
              disabled={disabled || sending || !hasDraft}
            >
              <Icon
                name={sending ? "loader-circle" : "arrow-up"}
                className={sending ? "icon-spin" : undefined}
              />
            </button>
          )}
        </div>
      </form>
    </>
  );
}
