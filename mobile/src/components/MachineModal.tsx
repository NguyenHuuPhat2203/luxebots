import {
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { PairingPayload } from "../../../src/core/wire.ts";
import { type Machine, MachineError } from "../machines.ts";
import { parsePairingLink } from "../transport.ts";
import Icon from "./Icon.tsx";

export interface MachineModalProps {
  readonly machine: Machine | null;
  readonly initialMode?: "edit" | "pair";
  readonly onClose: () => void;
  readonly onPairPayload: (payload: PairingPayload) => void;
  readonly onRename: (id: string, name: string) => void | Promise<void>;
  readonly onRemove: (id: string) => void | Promise<void>;
}

type ModalPhase = "idle" | "saving" | "removing" | "pasting";
type ModalMode = "pair" | "edit";

function friendlyMachineError(error: unknown): string {
  if (error instanceof MachineError) {
    return error.message === "machine name cannot be empty"
      ? "Enter a name for this computer."
      : error.message;
  }
  return error instanceof Error && error.message ? error.message : "Could not save computer.";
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

function modalTitleOf(mode: ModalMode, machine: Machine | null): string {
  if (mode === "edit") return "Edit computer";
  return machine ? `Pair ${machine.name}` : "Pair computer";
}

function submitLabelOf(phase: ModalPhase, mode: ModalMode): string {
  if (phase === "saving") return "Saving…";
  if (phase === "removing") return "Removing…";
  return mode === "edit" ? "Save changes" : "Continue";
}

function PairLinkFields(props: {
  readonly linkId: string;
  readonly link: string;
  readonly error: string | null;
  readonly canPaste: boolean;
  readonly isBusy: boolean;
  readonly pasting: boolean;
  readonly onChange: (value: string) => void;
  readonly onPaste: () => Promise<void>;
}): ReactNode {
  return (
    <>
      <p className="m-field-hint">
        Open Settings › Connections › Mobile access on your computer, then scan the QR code with
        your camera or paste the pairing link below.
      </p>
      <div className="m-field">
        <div className="m-field-row">
          <label className="m-field-label" htmlFor={props.linkId}>
            Pairing link
          </label>
          {props.canPaste && (
            <button
              type="button"
              className="m-paste-btn"
              disabled={props.isBusy}
              onClick={(): void => void props.onPaste()}
            >
              <Icon name="copy" />
              {props.pasting ? "Pasting…" : "Paste"}
            </button>
          )}
        </div>
        <textarea
          id={props.linkId}
          rows={3}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="https://…/#pair=…"
          value={props.link}
          disabled={props.isBusy}
          onChange={(event: ChangeEvent<HTMLTextAreaElement>): void =>
            props.onChange(event.target.value)
          }
        />
      </div>
      {props.error && (
        <div className="m-banner err" role="alert">
          <Icon name="triangle-alert" />
          <span>{props.error}</span>
        </div>
      )}
    </>
  );
}

function EditMachineFields(props: {
  readonly machine: Machine;
  readonly nameId: string;
  readonly name: string;
  readonly error: string | null;
  readonly isBusy: boolean;
  readonly removing: boolean;
  readonly confirmRemove: boolean;
  readonly onNameChange: (value: string) => void;
  readonly onStartRepair: () => void;
  readonly onToggleConfirmRemove: (next: boolean) => void;
  readonly onRemove: () => Promise<void>;
}): ReactNode {
  const { machine } = props;
  return (
    <>
      <div className="m-field">
        <span className="m-field-label">Address</span>
        <p className="m-field-mono">{machine.url}</p>
      </div>
      <div className="m-field">
        <span className="m-field-label">Pairing</span>
        <div className="m-pair-status-row">
          {machine.device_id !== null && machine.sas ? (
            <code className="m-sas-pill" title="Verification code">
              {machine.sas}
            </code>
          ) : (
            <span className="m-field-hint">Not paired yet</span>
          )}
          <button
            type="button"
            className={machine.device_id === null ? "btn-accent" : undefined}
            disabled={props.isBusy}
            onClick={props.onStartRepair}
          >
            <Icon name="plug" />
            {machine.device_id === null ? "Pair" : "Re-pair"}
          </button>
        </div>
      </div>
      <div className="m-field">
        <label className="m-field-label" htmlFor={props.nameId}>
          Name
        </label>
        <input
          id={props.nameId}
          type="text"
          autoComplete="off"
          placeholder="Computer name"
          value={props.name}
          disabled={props.isBusy}
          onChange={(event: ChangeEvent<HTMLInputElement>): void =>
            props.onNameChange(event.target.value)
          }
        />
      </div>
      {props.error && (
        <div className="m-banner err" role="alert">
          <Icon name="triangle-alert" />
          <span>{props.error}</span>
        </div>
      )}
      <div className="m-danger-zone">
        {!props.confirmRemove ? (
          <button
            type="button"
            className="btn-danger"
            disabled={props.isBusy}
            onClick={(): void => props.onToggleConfirmRemove(true)}
          >
            <Icon name="trash-2" />
            Remove computer
          </button>
        ) : (
          <>
            <p className="m-field-hint">
              Remove {machine.name} and its encryption key from this phone? Your projects on that
              computer stay untouched.
            </p>
            <div className="m-danger-row">
              <button
                type="button"
                disabled={props.isBusy}
                onClick={(): void => props.onToggleConfirmRemove(false)}
              >
                Keep
              </button>
              <button
                type="button"
                className="btn-danger"
                disabled={props.isBusy}
                onClick={(): void => void props.onRemove()}
              >
                {props.removing ? "Removing…" : "Remove"}
              </button>
            </div>
          </>
        )}
      </div>
    </>
  );
}

async function readClipboardLink(): Promise<
  { readonly ok: true; readonly trimmed: string } | { readonly ok: false; readonly error: string }
> {
  try {
    const text = await navigator.clipboard.readText();
    const trimmed = text.trim();
    if (trimmed === "") {
      return {
        ok: false,
        error: "Clipboard is empty. Copy a pairing link from Desktop Settings first.",
      };
    }
    return { ok: true, trimmed };
  } catch {
    return {
      ok: false,
      error: "Could not read clipboard. Tap the box and paste the pairing link manually.",
    };
  }
}

function useModalDismiss(isBusy: boolean, onClose: () => void): () => void {
  const dismiss = useCallback((): void => {
    if (!isBusy) onClose();
  }, [isBusy, onClose]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !isBusy) {
        event.preventDefault();
        dismiss();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return (): void => window.removeEventListener("keydown", onKeyDown);
  }, [isBusy, dismiss]);

  return dismiss;
}

function useMachineModalState(props: MachineModalProps): {
  readonly mode: ModalMode;
  readonly link: string;
  readonly name: string;
  readonly phase: ModalPhase;
  readonly error: string | null;
  readonly confirmRemove: boolean;
  readonly canPaste: boolean;
  readonly isBusy: boolean;
  readonly setMode: (next: ModalMode) => void;
  readonly setLink: (value: string) => void;
  readonly setName: (value: string) => void;
  readonly setError: (value: string | null) => void;
  readonly setConfirmRemove: (next: boolean) => void;
  readonly dismiss: () => void;
  readonly handlePaste: () => Promise<void>;
  readonly handleSubmit: (event: FormEvent<HTMLFormElement>) => Promise<void>;
  readonly handleRemove: () => Promise<void>;
} {
  const hasMachine = props.machine !== null;
  const [mode, setMode] = useState<ModalMode>(
    hasMachine && props.initialMode !== "pair" ? "edit" : "pair",
  );
  const [link, setLink] = useState("");
  const [name, setName] = useState(props.machine?.name ?? "");
  const [phase, setPhase] = useState<ModalPhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return (): void => {
      mountedRef.current = false;
    };
  }, []);

  const canPaste =
    typeof navigator !== "undefined" && typeof navigator.clipboard?.readText === "function";
  const isBusy = phase !== "idle";
  const dismiss = useModalDismiss(isBusy, props.onClose);

  const handlePaste = async (): Promise<void> => {
    if (isBusy || !canPaste) return;
    setPhase("pasting");
    setError(null);
    const clip = await readClipboardLink();
    if (!mountedRef.current) return;
    setPhase("idle");
    if (!clip.ok) {
      setError(clip.error);
      return;
    }
    setLink(clip.trimmed);
    const parsed = parsePairingLink(clip.trimmed);
    if (parsed) props.onPairPayload(parsed);
    else setError(invalidPairingLinkMessage(clip.trimmed));
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (isBusy) return;
    if (mode === "pair") {
      const parsed = parsePairingLink(link);
      if (!parsed) setError(invalidPairingLinkMessage(link));
      else {
        setError(null);
        props.onPairPayload(parsed);
      }
      return;
    }
    if (!props.machine) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("Enter a name for this computer.");
      return;
    }
    setPhase("saving");
    setError(null);
    try {
      await props.onRename(props.machine.id, trimmedName);
      if (mountedRef.current) props.onClose();
    } catch (caught) {
      if (mountedRef.current) {
        setError(friendlyMachineError(caught));
        setPhase("idle");
      }
    }
  };

  const handleRemove = async (): Promise<void> => {
    if (!props.machine || isBusy) return;
    setPhase("removing");
    setError(null);
    try {
      await props.onRemove(props.machine.id);
      if (mountedRef.current) props.onClose();
    } catch (caught) {
      if (mountedRef.current) {
        setError(friendlyMachineError(caught));
        setPhase("idle");
      }
    }
  };

  return {
    mode,
    link,
    name,
    phase,
    error,
    confirmRemove,
    canPaste,
    isBusy,
    setMode,
    setLink,
    setName,
    setError,
    setConfirmRemove,
    dismiss,
    handlePaste,
    handleSubmit,
    handleRemove,
  };
}

export default function MachineModal(props: MachineModalProps): ReactNode {
  const hasMachine = props.machine !== null;
  const titleId = useId();
  const linkId = useId();
  const nameId = useId();
  const ctrl = useMachineModalState(props);

  return (
    <div className="m-sheet-backdrop" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <button
        type="button"
        className="m-sheet-scrim"
        aria-label="Close dialog"
        tabIndex={-1}
        disabled={ctrl.isBusy}
        onClick={ctrl.dismiss}
      />
      <form
        className="m-sheet"
        onSubmit={(event: FormEvent<HTMLFormElement>): void => void ctrl.handleSubmit(event)}
        noValidate
      >
        <div className="m-sheet-head">
          <h2 id={titleId}>{modalTitleOf(ctrl.mode, props.machine)}</h2>
          <button
            type="button"
            className="btn-icon"
            aria-label="Close"
            disabled={ctrl.isBusy}
            onClick={ctrl.dismiss}
          >
            <Icon name="x" />
          </button>
        </div>

        <div className="m-sheet-body">
          {ctrl.mode === "pair" ? (
            <PairLinkFields
              linkId={linkId}
              link={ctrl.link}
              error={ctrl.error}
              canPaste={ctrl.canPaste}
              isBusy={ctrl.isBusy}
              pasting={ctrl.phase === "pasting"}
              onChange={(value: string): void => {
                ctrl.setLink(value);
                ctrl.setError(null);
              }}
              onPaste={ctrl.handlePaste}
            />
          ) : (
            props.machine && (
              <EditMachineFields
                machine={props.machine}
                nameId={nameId}
                name={ctrl.name}
                error={ctrl.error}
                isBusy={ctrl.isBusy}
                removing={ctrl.phase === "removing"}
                confirmRemove={ctrl.confirmRemove}
                onNameChange={(value: string): void => {
                  ctrl.setName(value);
                  ctrl.setError(null);
                }}
                onStartRepair={(): void => {
                  ctrl.setError(null);
                  ctrl.setLink("");
                  ctrl.setMode("pair");
                }}
                onToggleConfirmRemove={ctrl.setConfirmRemove}
                onRemove={ctrl.handleRemove}
              />
            )
          )}
        </div>

        <div className="m-sheet-foot">
          {ctrl.mode === "pair" && hasMachine && props.initialMode !== "pair" ? (
            <button
              type="button"
              className="btn-ghost"
              disabled={ctrl.isBusy}
              onClick={(): void => {
                ctrl.setError(null);
                ctrl.setMode("edit");
              }}
            >
              Back
            </button>
          ) : (
            <button
              type="button"
              className="btn-ghost"
              disabled={ctrl.isBusy}
              onClick={ctrl.dismiss}
            >
              Cancel
            </button>
          )}
          <button
            type="submit"
            className="btn-accent grow"
            disabled={ctrl.isBusy || (ctrl.mode === "pair" && ctrl.link.trim() === "")}
          >
            {submitLabelOf(ctrl.phase, ctrl.mode)}
          </button>
        </div>
      </form>
    </div>
  );
}
