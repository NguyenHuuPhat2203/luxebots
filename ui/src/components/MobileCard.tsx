// The Mobile access card of the Connections tab: remote HTTPS URL, allowed browser origin, 5-minute QR pairing with SAS verification, and paired device management.
import { useEffect, useRef, useState } from "react";
import type {
  MobileDeviceView,
  MobileStatus,
  PairingStartBody,
  SettingsStatus,
} from "../../../src/core/wire.ts";
import { call, post } from "../api.ts";
import { count } from "../fmt.ts";
import { mobileRenameLine, mobileUrlLine, remoteLine } from "../lines.ts";
import { ago, CARD_POLL_MS, TabStatus, useOpen, useResource, useRun } from "../shared.tsx";
import Icon from "./Icon.tsx";

function formatCountdown(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function concreteOriginOf(origins: readonly string[]): string | null {
  const hit = origins.find((o) => {
    const t = o.trim();
    return t !== "" && t !== "*";
  });
  return hit ? hit.trim() : null;
}

/** Remote mobile web access (Settings › Connections): configures this computer's public HTTPS URL and allowed
 *  mobile web origin, generates 5-minute single-use QR pairing codes (rendered as safe data-URI images, never
 *  dangerouslySetInnerHTML), displays 6-character SAS verification codes, and revokes paired devices. */
export default function MobileCard() {
  const card = useOpen();
  const poll = card.open ? CARD_POLL_MS : 0;
  const settings = useResource<SettingsStatus>("/api/settings", poll);
  const mobile = useResource<MobileStatus>("/api/mobile", poll);

  const reloadAll = () => {
    void settings.load();
    void mobile.load();
  };
  const settingsRun = useRun("/api/settings", reloadAll);
  const mobileRun = useRun("/api/mobile", reloadAll);

  const [urlDraft, setUrlDraft] = useState<string | null>(null);
  const [originsDraft, setOriginsDraft] = useState<string | null>(null);
  const [pairing, setPairing] = useState<PairingStartBody | null>(null);
  const [startingPair, setStartingPair] = useState(false);
  const [justPaired, setJustPaired] = useState<MobileDeviceView | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState("");
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionNotice, setActionNotice] = useState("");

  const knownIdsRef = useRef<Set<string>>(new Set());
  const copyTimerRef = useRef(0);

  useEffect(() => () => clearTimeout(copyTimerRef.current), []);

  const tickActive = Boolean(pairing || mobile.data?.pairing_active);
  useEffect(() => {
    if (!tickActive) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [tickActive]);

  useEffect(() => {
    if (!pairing || !mobile.data) return;
    const arrived = mobile.data.devices.find((d) => !knownIdsRef.current.has(d.id));
    if (!arrived) return;
    setPairing(null);
    setJustPaired(arrived);
    setCopied(false);
    setCopyError("");
    setActionNotice("");
  }, [pairing, mobile.data]);

  if (settings.gone || mobile.gone) return null;

  const busy = Boolean(settingsRun.busy || mobileRun.busy || startingPair || revokingId);

  const savedUrl = mobile.data?.public_url ?? "";
  const publicUrl = urlDraft ?? savedUrl;
  const urlCmd = mobileUrlLine(publicUrl);

  const savedOrigins = settings.data ? settings.data.remote.origins.join(", ") : "";
  const origins = originsDraft ?? savedOrigins;
  const originsCmd = remoteLine(true, origins);

  const concreteOrigin = settings.data ? concreteOriginOf(settings.data.remote.origins) : null;
  const canPair = Boolean(settings.data?.remote.on && mobile.data?.public_url && concreteOrigin);

  const summaryState = !settings.data
    ? ""
    : settings.data.remote.on
      ? mobile.data
        ? `on · ${count(mobile.data.devices.length, "device")}`
        : "on"
      : "off";

  const secondsLeft = pairing ? Math.max(0, Math.ceil((pairing.expires_at - now) / 1000)) : 0;

  const clearFeedback = () => {
    setActionError("");
    setActionNotice("");
  };

  const saveUrl = async () => {
    if (!urlCmd) return;
    clearFeedback();
    if (await mobileRun.run(urlCmd, "url")) {
      await mobile.load();
      setUrlDraft(null);
    }
  };

  const clearUrl = async () => {
    clearFeedback();
    if (await mobileRun.run("/mobile url clear", "clear-url")) {
      await mobile.load();
      setUrlDraft(null);
    }
  };

  const saveOrigins = async () => {
    if (!originsCmd) return;
    clearFeedback();
    if (await settingsRun.run(originsCmd, "save")) {
      await settings.load();
      setOriginsDraft(null);
    }
  };

  const startPairing = async () => {
    if (busy || !canPair) return;
    clearFeedback();
    setCopied(false);
    setCopyError("");
    setJustPaired(null);
    const baseline = new Set((mobile.data?.devices ?? []).map((d) => d.id));
    setStartingPair(true);
    const r = await post<PairingStartBody>(
      "/api/mobile/pair/start",
      concreteOrigin ? { mobile_origin: concreteOrigin } : {},
    );
    setStartingPair(false);
    if (!r.ok) {
      setActionError(r.error);
      return;
    }
    knownIdsRef.current = baseline;
    setNow(Date.now());
    setPairing(r.body);
    void mobile.load();
  };

  const closePairing = () => {
    setPairing(null);
    setCopied(false);
    setCopyError("");
  };

  const copyPairUrl = async () => {
    if (!pairing) return;
    setCopyError("");
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard unavailable");
      }
      await navigator.clipboard.writeText(pairing.pair_url);
      setCopied(true);
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
      setCopyError("Could not copy to clipboard — copy the link manually or scan the QR code.");
    }
  };

  const revokeDevice = async (id: string) => {
    if (busy) return;
    clearFeedback();
    setRevokingId(id);
    const r = await call<{ ok: true; status: MobileStatus }>(
      `/api/mobile/devices/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
    setRevokingId(null);
    if (!r.ok) {
      setActionError(r.error);
      return;
    }
    setConfirmRevokeId(null);
    if (justPaired?.id === id) setJustPaired(null);
    if (renamingId === id) setRenamingId(null);
    setActionNotice("Revoked device.");
    await mobile.load();
  };

  const saveRename = async (id: string) => {
    const cmd = mobileRenameLine(id, renameDraft);
    if (!cmd) return;
    clearFeedback();
    if (await mobileRun.run(cmd, `rename ${id}`)) {
      setRenamingId(null);
      setRenameDraft("");
    }
  };

  const missing: string[] = [];
  if (settings.data && mobile.data) {
    if (!settings.data.remote.on) missing.push("turn on remote access");
    if (!mobile.data.public_url) missing.push("save this computer's HTTPS URL");
    if (!concreteOrigin) missing.push("add a concrete mobile web origin (not *)");
  }

  return (
    <details className="card" {...card.props}>
      <summary>
        <h3>Mobile access {settings.data && <small>{summaryState}</small>}</h3>
      </summary>
      {settings.data && mobile.data && (
        <>
          <p className="note">
            Pair your phone end-to-end over HTTPS (for example,{" "}
            <code>tailscale serve https / http://127.0.0.1:8765</code>). Desktop routes stay
            loopback-only; paired phones only reach encrypted <code>/api/mobile/*</code> routes.
          </p>

          <h4>This computer's HTTPS URL</h4>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void saveUrl();
            }}
          >
            <input
              type="url"
              autoComplete="off"
              placeholder="https://your-computer.tailnet.ts.net"
              aria-label="This computer's HTTPS URL"
              value={publicUrl}
              onChange={(e) => setUrlDraft(e.target.value)}
            />
            <button type="submit" disabled={busy || !urlCmd}>
              {mobileRun.label("url", mobile.data.public_url ? "Save URL" : "Set URL")}
            </button>
            {mobile.data.public_url && (
              <button type="button" disabled={busy} onClick={() => void clearUrl()}>
                {mobileRun.label("clear-url", "Clear")}
              </button>
            )}
          </form>

          <h4>Allowed mobile web origin</h4>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void saveOrigins();
            }}
          >
            <input
              type="text"
              autoComplete="off"
              placeholder="https://mobile.example.com"
              aria-label="Allowed mobile web origins"
              value={origins}
              onChange={(e) => setOriginsDraft(e.target.value)}
            />
            <button type="submit" disabled={busy || !originsCmd}>
              {settingsRun.label("save", settings.data.remote.on ? "Save" : "Turn on")}
            </button>
            {settings.data.remote.on && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  clearFeedback();
                  void settingsRun.run(remoteLine(false, origins), "off");
                }}
              >
                {settingsRun.label("off", "Turn off")}
              </button>
            )}
          </form>

          <h4>Pair a phone</h4>
          {justPaired && (
            <div className="mobile-sas-card" role="status">
              <strong>
                <Icon name="circle-check" /> Phone paired: {justPaired.name}
              </strong>
              <p className="note">
                Compare this 6-character code with the verification code shown on your phone:
              </p>
              <div className="mobile-sas-row">
                <code className="mobile-sas">{justPaired.sas}</code>
                <button type="button" className="ghost" onClick={() => setJustPaired(null)}>
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {pairing ? (
            secondsLeft > 0 ? (
              <div className="mobile-qr">
                <div className="mobile-qr-frame">
                  <img
                    src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(pairing.qr_svg)}`}
                    alt="QR code to pair your phone"
                    width={200}
                    height={200}
                  />
                </div>
                <div className="mobile-qr-meta">
                  <p className="note">
                    <Icon name="clock" /> Expires in{" "}
                    <code aria-live="off">{formatCountdown(secondsLeft)}</code>
                  </p>
                  <p className="note">
                    Scan with your phone camera or copy the pairing link. Waiting for your phone to
                    finish…
                  </p>
                  <div className="mobile-actions">
                    <button type="button" onClick={() => void copyPairUrl()}>
                      <Icon name={copied ? "check" : "copy"} />
                      {copied ? "Copied" : "Copy pairing link"}
                    </button>
                    <button type="button" className="ghost" onClick={closePairing}>
                      Cancel
                    </button>
                  </div>
                  {copyError && (
                    <p className="tab-reply" role="alert">
                      {copyError}
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <div className="mobile-qr" role="status">
                <div className="mobile-qr-meta">
                  <p className="note">
                    <Icon name="clock" /> QR code expired (00:00). Generate a new QR code to pair
                    your phone.
                  </p>
                  <div className="mobile-actions">
                    <button
                      type="button"
                      className="primary"
                      disabled={busy || !canPair}
                      onClick={() => void startPairing()}
                    >
                      <Icon name="refresh-cw" />
                      {startingPair ? "Generating…" : "Generate new QR"}
                    </button>
                    <button type="button" className="ghost" onClick={closePairing}>
                      Close
                    </button>
                  </div>
                </div>
              </div>
            )
          ) : (
            <>
              <div className="mobile-actions">
                <button
                  type="button"
                  className="primary"
                  disabled={busy || !canPair}
                  onClick={() => void startPairing()}
                >
                  {startingPair ? "Starting…" : "Pair new phone"}
                </button>
              </div>
              {missing.length > 0 && <p className="note">To pair a phone, {missing.join("; ")}.</p>}
              {mobile.data.pairing_active && mobile.data.pairing_expires_at !== null && (
                <p className="note">
                  A pairing ticket is active (
                  {formatCountdown(
                    Math.max(0, Math.ceil((mobile.data.pairing_expires_at - now) / 1000)),
                  )}{" "}
                  left). Click Pair new phone to display a fresh QR code here.
                </p>
              )}
            </>
          )}

          <h4>
            Paired devices{" "}
            {mobile.data.devices.length > 0 && <small>{mobile.data.devices.length}</small>}
          </h4>
          <ul className="card-list">
            {mobile.data.devices.length === 0 && <li className="none">No paired devices yet.</li>}
            {mobile.data.devices.map((d) => {
              const isNew = justPaired?.id === d.id;
              const isConfirming = confirmRevokeId === d.id;
              const isRenaming = renamingId === d.id;
              return (
                <li key={d.id} className={isNew ? "mobile-device-new" : undefined}>
                  <span className="mobile-device-head">
                    <span>{d.name}</span>
                    <code className="mobile-sas" title="6-character verification code">
                      {d.sas}
                    </code>
                    {isNew && <small>just paired</small>}
                  </span>
                  <small>
                    {d.last_seen_at === null
                      ? "never seen"
                      : `last seen ${ago(d.last_seen_at / 1000)}`}{" "}
                    · paired {ago(d.created_at / 1000)}
                  </small>
                  {isRenaming ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void saveRename(d.id);
                      }}
                    >
                      <input
                        type="text"
                        autoComplete="off"
                        aria-label={`New name for ${d.name}`}
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                      />
                      <button type="submit" disabled={busy || !mobileRenameLine(d.id, renameDraft)}>
                        {mobileRun.label(`rename ${d.id}`, "Save")}
                      </button>
                      <button
                        type="button"
                        className="ghost"
                        disabled={busy}
                        onClick={() => {
                          setRenamingId(null);
                          setRenameDraft("");
                        }}
                      >
                        Cancel
                      </button>
                    </form>
                  ) : (
                    <div>
                      {isConfirming ? (
                        <>
                          <button
                            type="button"
                            className="mobile-danger"
                            disabled={busy}
                            onClick={() => void revokeDevice(d.id)}
                          >
                            {revokingId === d.id ? "Revoking…" : "Confirm revoke"}
                          </button>
                          <button
                            type="button"
                            className="ghost"
                            disabled={busy}
                            onClick={() => setConfirmRevokeId(null)}
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setConfirmRevokeId(null);
                              setRenamingId(d.id);
                              setRenameDraft(d.name);
                            }}
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setRenamingId(null);
                              setConfirmRevokeId(d.id);
                            }}
                          >
                            Revoke
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      <TabStatus
        error={actionError || settings.error || mobile.error}
        loading={settings.loading || mobile.loading}
        reply={actionNotice || mobileRun.reply || settingsRun.reply}
      />
    </details>
  );
}
