import {
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { PairingPayload } from "../../../src/core/wire.ts";
import type { KeyVault } from "../keystore.ts";
import { detectDeviceLabel, formatPairingError } from "../pair.ts";
import { type CompletePairingResult, completePairing } from "../transport.ts";
import Icon from "./Icon.tsx";

export type PairedDeviceResult = Extract<CompletePairingResult, { readonly ok: true }>;

export interface PairScreenProps {
  readonly payload: PairingPayload | null;
  readonly vault: KeyVault;
  readonly onPaired: (result: PairedDeviceResult) => void;
  readonly onOpenProjects: () => void;
  readonly onPasteLink: () => void;
  readonly onCancel: () => void;
}

function defaultDeviceLabel(): string {
  return detectDeviceLabel(typeof navigator !== "undefined" ? navigator.userAgent : "");
}

function InvalidPairView(props: {
  readonly onPasteLink: () => void;
  readonly onCancel: () => void;
}): ReactNode {
  return (
    <div className="m-screen">
      <header className="m-head with-back">
        <button
          type="button"
          className="btn-icon"
          aria-label="Back to computers"
          onClick={props.onCancel}
        >
          <Icon name="chevron-left" />
        </button>
        <div className="m-head-title">
          <h1>Pair computer</h1>
        </div>
      </header>
      <main className="m-body">
        <section className="m-empty" aria-label="Invalid pairing link">
          <h2>Invalid pairing link</h2>
          <p>
            This pairing link is incomplete or corrupted. On your computer, open Settings ›
            Connections › Mobile access and scan a fresh QR code or copy a new pairing link.
          </p>
          <div className="m-pair-acts">
            <button type="button" className="btn-accent" onClick={props.onPasteLink}>
              <Icon name="copy" />
              Paste pairing link
            </button>
            <button type="button" className="btn-ghost" onClick={props.onCancel}>
              Back to computers
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}

function PairedDoneView(props: {
  readonly paired: PairedDeviceResult;
  readonly onOpenProjects: () => void;
}): ReactNode {
  return (
    <div className="m-screen">
      <header className="m-head">
        <div className="m-head-title">
          <h1>Paired</h1>
          <span className="m-head-sub">{props.paired.host}</span>
        </div>
      </header>
      <main className="m-body">
        <section className="m-pair-done" aria-label="Verification code">
          <div className="m-pair-done-head">
            <Icon name="circle-check" className="m-pair-done-icon" />
            <div className="m-pair-done-copy">
              <h2>Paired with {props.paired.host}</h2>
              <p className="m-pair-url">{props.paired.url}</p>
            </div>
          </div>
          <div className="m-sas-plate">
            <code className="m-sas-code">{props.paired.sas}</code>
          </div>
          <p className="m-pair-verify-lead">Confirm this code matches your computer.</p>
          <p className="m-field-hint">
            If the code on your computer is different, revoke this device in Desktop Settings right
            away.
          </p>
        </section>
      </main>
      <div className="m-foot-cta">
        <button type="button" className="btn-accent" onClick={props.onOpenProjects}>
          Open projects
        </button>
      </div>
    </div>
  );
}

async function runPairingAttempt(
  payload: PairingPayload,
  deviceName: string,
  vault: KeyVault,
): Promise<
  | { readonly ok: true; readonly result: PairedDeviceResult }
  | { readonly ok: false; readonly error: string }
> {
  try {
    const result = await completePairing({
      payload,
      deviceName: deviceName.trim() || defaultDeviceLabel(),
      vault,
    });
    return result.ok ? { ok: true, result } : { ok: false, error: result.error };
  } catch (caught) {
    return { ok: false, error: formatPairingError(caught) };
  }
}

export default function PairScreen(props: PairScreenProps): ReactNode {
  const labelId = useId();
  const [deviceName, setDeviceName] = useState<string>(defaultDeviceLabel);
  const [pairing, setPairing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paired, setPaired] = useState<PairedDeviceResult | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return (): void => {
      mountedRef.current = false;
    };
  }, []);

  if (props.payload === null) {
    return <InvalidPairView onPasteLink={props.onPasteLink} onCancel={props.onCancel} />;
  }
  if (paired) {
    return <PairedDoneView paired={paired} onOpenProjects={props.onOpenProjects} />;
  }

  const payload = props.payload;
  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (pairing || paired) return;
    setPairing(true);
    setError(null);
    const attempt = await runPairingAttempt(payload, deviceName, props.vault);
    if (!mountedRef.current) return;
    setPairing(false);
    if (!attempt.ok) {
      setError(attempt.error);
      return;
    }
    setPaired(attempt.result);
    props.onPaired(attempt.result);
  };

  return (
    <form
      className="m-screen"
      onSubmit={(event: FormEvent<HTMLFormElement>): void => void handleSubmit(event)}
      noValidate
    >
      <header className="m-head with-back">
        <button
          type="button"
          className="btn-icon"
          aria-label="Back to computers"
          disabled={pairing}
          onClick={props.onCancel}
        >
          <Icon name="chevron-left" />
        </button>
        <div className="m-head-title">
          <h1>Pair computer</h1>
        </div>
      </header>

      <main className="m-body">
        <section className="m-pair-target" aria-label="Computer details">
          <h2>{payload.name}</h2>
          <p className="m-pair-url">{payload.url}</p>
        </section>

        <div className="m-field">
          <label className="m-field-label" htmlFor={labelId}>
            Device label
          </label>
          <input
            id={labelId}
            type="text"
            autoComplete="off"
            placeholder="iPhone"
            value={deviceName}
            disabled={pairing}
            onChange={(event: ChangeEvent<HTMLInputElement>): void => {
              setDeviceName(event.target.value);
              setError(null);
            }}
          />
          <p className="m-field-hint">
            Shown in Desktop Settings on {payload.name} so you can tell devices apart.
          </p>
        </div>

        {error && (
          <div className="m-banner err" role="alert">
            <Icon name="triangle-alert" />
            <span>{error}</span>
          </div>
        )}
      </main>

      <div className="m-foot-cta">
        <button type="submit" className="btn-accent" disabled={pairing}>
          <Icon
            name={pairing ? "loader-circle" : "plug"}
            className={pairing ? "icon-spin" : undefined}
          />
          {pairing ? "Pairing…" : "Pair this phone"}
        </button>
      </div>
    </form>
  );
}
