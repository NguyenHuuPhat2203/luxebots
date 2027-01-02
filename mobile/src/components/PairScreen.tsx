import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import type { PairingPayload } from "../../../src/core/wire.ts";
import type { KeyVault } from "../keystore.ts";
import { detectDeviceLabel, formatPairingError } from "../pair.ts";
import { type CompletePairingResult, completePairing } from "../transport.ts";
import Icon from "./Icon.tsx";

export type PairedDeviceResult = Extract<CompletePairingResult, { readonly ok: true }>;

export interface PairScreenProps {
  /** Decoded pairing payload from `#pair=` or a pasted link, or `null` if malformed. */
  readonly payload: PairingPayload | null;
  readonly vault: KeyVault;
  /** Called immediately once the ECDH handshake succeeds and the key is saved in IndexedDB. */
  readonly onPaired: (result: PairedDeviceResult) => void;
  readonly onOpenProjects: () => void;
  readonly onPasteLink: () => void;
  readonly onCancel: () => void;
}

function defaultDeviceLabel(): string {
  return detectDeviceLabel(typeof navigator !== "undefined" ? navigator.userAgent : "");
}

/**
 * End-to-end pairing screen: confirms the target computer, completes the ECDH P-256 handshake on
 * one tap, and displays the 6-character SAS verification code to compare against the computer.
 */
export default function PairScreen(p: PairScreenProps) {
  const labelId = useId();
  const [deviceName, setDeviceName] = useState<string>(defaultDeviceLabel);
  const [pairing, setPairing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paired, setPaired] = useState<PairedDeviceResult | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  if (p.payload === null) {
    return (
      <div className="m-screen">
        <header className="m-head with-back">
          <button
            type="button"
            className="btn-icon"
            aria-label="Back to computers"
            onClick={p.onCancel}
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
              <button type="button" className="btn-accent" onClick={p.onPasteLink}>
                <Icon name="copy" />
                Paste pairing link
              </button>
              <button type="button" className="btn-ghost" onClick={p.onCancel}>
                Back to computers
              </button>
            </div>
          </section>
        </main>
      </div>
    );
  }

  const payload = p.payload;

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pairing || paired) return;
    setPairing(true);
    setError(null);
    try {
      const result = await completePairing({
        payload,
        deviceName: deviceName.trim() || defaultDeviceLabel(),
        vault: p.vault,
      });
      if (!mountedRef.current) return;
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setPaired(result);
      p.onPaired(result);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(formatPairingError(err));
    } finally {
      if (mountedRef.current) {
        setPairing(false);
      }
    }
  };

  if (paired) {
    return (
      <div className="m-screen">
        <header className="m-head">
          <div className="m-head-title">
            <h1>Paired</h1>
            <span className="m-head-sub">{paired.host}</span>
          </div>
        </header>

        <main className="m-body">
          <section className="m-pair-done" aria-label="Verification code">
            <div className="m-pair-done-head">
              <Icon name="circle-check" className="m-pair-done-icon" />
              <div className="m-pair-done-copy">
                <h2>Paired with {paired.host}</h2>
                <p className="m-pair-url">{paired.url}</p>
              </div>
            </div>

            <div className="m-sas-plate">
              <code className="m-sas-code">{paired.sas}</code>
            </div>

            <p className="m-pair-verify-lead">Confirm this code matches your computer.</p>
            <p className="m-field-hint">
              If the code on your computer is different, revoke this device in Desktop Settings
              right away.
            </p>
          </section>
        </main>

        <div className="m-foot-cta">
          <button type="button" className="btn-accent" onClick={p.onOpenProjects}>
            Open projects
          </button>
        </div>
      </div>
    );
  }

  return (
    <form className="m-screen" onSubmit={(e) => void handleSubmit(e)} noValidate>
      <header className="m-head with-back">
        <button
          type="button"
          className="btn-icon"
          aria-label="Back to computers"
          disabled={pairing}
          onClick={p.onCancel}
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
            onChange={(e) => {
              setDeviceName(e.target.value);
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
