import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import type { PairingPayload } from "../../../src/core/wire.ts";
import { type Machine, MachineError } from "../machines.ts";
import { parsePairingLink } from "../transport.ts";
import Icon from "./Icon.tsx";

export interface MachineModalProps {
  /** Machine being edited or re-paired, or `null` when pairing a new computer. */
  readonly machine: Machine | null;
  /** When set to `"pair"` with an existing machine, opens straight to the paste-link view. */
  readonly initialMode?: "edit" | "pair";
  readonly onClose: () => void;
  readonly onPairPayload: (payload: PairingPayload) => void;
  readonly onRename: (id: string, name: string) => void | Promise<void>;
  readonly onRemove: (id: string) => void | Promise<void>;
}

type ModalPhase = "idle" | "saving" | "removing" | "pasting";
type ModalMode = "pair" | "edit";

function friendlyMachineError(err: unknown): string {
  if (err instanceof MachineError) {
    if (err.message === "machine name cannot be empty") {
      return "Enter a name for this computer.";
    }
    return err.message;
  }
  if (err instanceof Error && err.message) return err.message;
  return "Could not save computer.";
}

function invalidPairingLinkMessage(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return "Paste a pairing link from Desktop Settings › Connections › Mobile access.";
  }
  if (trimmed.includes("?pair=")) {
    return "Pairing links use a #pair= fragment, not a query parameter. Copy a fresh link from Desktop Settings.";
  }
  return "Not a valid pairing link. Copy the pairing link from Desktop Settings › Connections › Mobile access.";
}

/** Bottom sheet for pasting a pairing link or renaming, re-pairing, and removing a computer. */
export default function MachineModal(p: MachineModalProps) {
  const hasMachine = p.machine !== null;
  const titleId = useId();
  const linkId = useId();
  const nameId = useId();

  const [mode, setMode] = useState<ModalMode>(
    hasMachine && p.initialMode !== "pair" ? "edit" : "pair",
  );
  const [link, setLink] = useState("");
  const [name, setName] = useState(p.machine?.name ?? "");
  const [phase, setPhase] = useState<ModalPhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const canPaste =
    typeof navigator !== "undefined" && typeof navigator.clipboard?.readText === "function";
  const isBusy = phase !== "idle";

  const { onClose } = p;
  const dismiss = useCallback(() => {
    if (isBusy) return;
    onClose();
  }, [isBusy, onClose]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isBusy) {
        e.preventDefault();
        dismiss();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isBusy, dismiss]);

  const submitLink = (raw: string) => {
    const parsed = parsePairingLink(raw);
    if (!parsed) {
      setError(invalidPairingLinkMessage(raw));
      return;
    }
    setError(null);
    p.onPairPayload(parsed);
  };

  const handlePaste = async () => {
    if (isBusy || !canPaste) return;
    setPhase("pasting");
    setError(null);
    try {
      const text = await navigator.clipboard.readText();
      if (!mountedRef.current) return;
      setPhase("idle");
      const trimmed = text.trim();
      if (trimmed === "") {
        setError("Clipboard is empty. Copy a pairing link from Desktop Settings first.");
        return;
      }
      setLink(trimmed);
      const parsed = parsePairingLink(trimmed);
      if (parsed) {
        p.onPairPayload(parsed);
      } else {
        setError(invalidPairingLinkMessage(trimmed));
      }
    } catch {
      if (!mountedRef.current) return;
      setPhase("idle");
      setError("Could not read clipboard. Tap the box and paste the pairing link manually.");
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isBusy) return;

    if (mode === "pair") {
      submitLink(link);
      return;
    }

    if (!p.machine) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("Enter a name for this computer.");
      return;
    }
    setPhase("saving");
    setError(null);
    try {
      await p.onRename(p.machine.id, trimmedName);
      if (mountedRef.current) p.onClose();
    } catch (err) {
      if (mountedRef.current) {
        setError(friendlyMachineError(err));
        setPhase("idle");
      }
    }
  };

  const handleRemove = async () => {
    if (!p.machine || isBusy) return;
    setPhase("removing");
    setError(null);
    try {
      await p.onRemove(p.machine.id);
      if (mountedRef.current) p.onClose();
    } catch (err) {
      if (mountedRef.current) {
        setError(friendlyMachineError(err));
        setPhase("idle");
      }
    }
  };

  const title =
    mode === "edit" ? "Edit computer" : p.machine ? `Pair ${p.machine.name}` : "Pair computer";

  const submitLabel =
    phase === "saving"
      ? "Saving…"
      : phase === "removing"
        ? "Removing…"
        : mode === "edit"
          ? "Save changes"
          : "Continue";

  return (
    <div className="m-sheet-backdrop" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <button
        type="button"
        className="m-sheet-scrim"
        aria-label="Close dialog"
        tabIndex={-1}
        disabled={isBusy}
        onClick={dismiss}
      />

      <form className="m-sheet" onSubmit={(e) => void handleSubmit(e)} noValidate>
        <div className="m-sheet-head">
          <h2 id={titleId}>{title}</h2>
          <button
            type="button"
            className="btn-icon"
            aria-label="Close"
            disabled={isBusy}
            onClick={dismiss}
          >
            <Icon name="x" />
          </button>
        </div>

        <div className="m-sheet-body">
          {mode === "pair" ? (
            <>
              <p className="m-field-hint">
                Open Settings › Connections › Mobile access on your computer, then scan the QR code
                with your camera or paste the pairing link below.
              </p>

              <div className="m-field">
                <div className="m-field-row">
                  <label className="m-field-label" htmlFor={linkId}>
                    Pairing link
                  </label>
                  {canPaste && (
                    <button
                      type="button"
                      className="m-paste-btn"
                      disabled={isBusy}
                      onClick={() => void handlePaste()}
                    >
                      <Icon name="copy" />
                      {phase === "pasting" ? "Pasting…" : "Paste"}
                    </button>
                  )}
                </div>
                <textarea
                  id={linkId}
                  rows={3}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="https://…/#pair=…"
                  value={link}
                  disabled={isBusy}
                  onChange={(e) => {
                    setLink(e.target.value);
                    setError(null);
                  }}
                />
              </div>

              {error && (
                <div className="m-banner err" role="alert">
                  <Icon name="triangle-alert" />
                  <span>{error}</span>
                </div>
              )}
            </>
          ) : (
            p.machine && (
              <>
                <div className="m-field">
                  <span className="m-field-label">Address</span>
                  <p className="m-field-mono">{p.machine.url}</p>
                </div>

                <div className="m-field">
                  <span className="m-field-label">Pairing</span>
                  <div className="m-pair-status-row">
                    {p.machine.device_id !== null && p.machine.sas ? (
                      <code className="m-sas-pill" title="Verification code">
                        {p.machine.sas}
                      </code>
                    ) : (
                      <span className="m-field-hint">Not paired yet</span>
                    )}
                    <button
                      type="button"
                      className={p.machine.device_id === null ? "btn-accent" : undefined}
                      disabled={isBusy}
                      onClick={() => {
                        setError(null);
                        setLink("");
                        setMode("pair");
                      }}
                    >
                      <Icon name="plug" />
                      {p.machine.device_id === null ? "Pair" : "Re-pair"}
                    </button>
                  </div>
                </div>

                <div className="m-field">
                  <label className="m-field-label" htmlFor={nameId}>
                    Name
                  </label>
                  <input
                    id={nameId}
                    type="text"
                    autoComplete="off"
                    placeholder="Computer name"
                    value={name}
                    disabled={isBusy}
                    onChange={(e) => {
                      setName(e.target.value);
                      setError(null);
                    }}
                  />
                </div>

                {error && (
                  <div className="m-banner err" role="alert">
                    <Icon name="triangle-alert" />
                    <span>{error}</span>
                  </div>
                )}

                <div className="m-danger-zone">
                  {!confirmRemove ? (
                    <button
                      type="button"
                      className="btn-danger"
                      disabled={isBusy}
                      onClick={() => setConfirmRemove(true)}
                    >
                      <Icon name="trash-2" />
                      Remove computer
                    </button>
                  ) : (
                    <>
                      <p className="m-field-hint">
                        Remove {p.machine.name} and its encryption key from this phone? Your
                        projects on that computer stay untouched.
                      </p>
                      <div className="m-danger-row">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setConfirmRemove(false)}
                        >
                          Keep
                        </button>
                        <button
                          type="button"
                          className="btn-danger"
                          disabled={isBusy}
                          onClick={() => void handleRemove()}
                        >
                          {phase === "removing" ? "Removing…" : "Remove"}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </>
            )
          )}
        </div>

        <div className="m-sheet-foot">
          {mode === "pair" && hasMachine && p.initialMode !== "pair" ? (
            <button
              type="button"
              className="btn-ghost"
              disabled={isBusy}
              onClick={() => {
                setError(null);
                setMode("edit");
              }}
            >
              Back
            </button>
          ) : (
            <button type="button" className="btn-ghost" disabled={isBusy} onClick={dismiss}>
              Cancel
            </button>
          )}
          <button
            type="submit"
            className="btn-accent grow"
            disabled={isBusy || (mode === "pair" && link.trim() === "")}
          >
            {submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
