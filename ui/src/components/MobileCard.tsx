import {
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import type {
  MobileDeviceView,
  MobileStatus,
  PairingStartBody,
  SettingsStatus,
} from "../../../src/core/wire.ts";
import { post, request } from "../api.ts";
import { mobileRenameLine, mobileUrlLine, remoteLine } from "../command_lines.ts";
import { count } from "../format.ts";
import {
  CARD_POLL_MS,
  type CardAction,
  TabStatus,
  timeAgo,
  useOpen,
  useResource,
  useRun,
} from "../shared.tsx";
import Icon from "./Icon.tsx";

const SECONDS_PER_MINUTE = 60;
const MS_PER_SECOND = 1000;
const COPY_FEEDBACK_MS = 2000;
const QR_SIZE_PX = 200;

function formatCountdown(seconds: number): string {
  const mins = Math.floor(seconds / SECONDS_PER_MINUTE);
  const secs = seconds % SECONDS_PER_MINUTE;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function concreteOriginOf(origins: readonly string[]): string | null {
  const hit = origins.find((origin) => {
    const trimmed = origin.trim();
    return trimmed !== "" && trimmed !== "*";
  });
  return hit ? hit.trim() : null;
}

function parseOrigins(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function summaryStateOf(settings: SettingsStatus | null, mobile: MobileStatus | null): string {
  if (!settings) return "";
  if (!settings.remote.on) return "off";
  if (!mobile) return "on";
  return `on · ${count(mobile.devices.length, "device")}`;
}

function missingRequirements(
  settings: SettingsStatus,
  mobile: MobileStatus,
  concreteOrigin: string | null,
): string[] {
  const missing: string[] = [];
  if (!settings.remote.on) missing.push("turn on remote access");
  if (!mobile.public_url) missing.push("save this computer's HTTPS URL");
  if (!concreteOrigin) missing.push("add a concrete mobile web origin (not *)");
  return missing;
}

type UrlFormProps = {
  readonly publicUrl: string;
  readonly savedUrl: string | null;
  readonly busy: boolean;
  readonly mobileRun: CardAction;
  readonly onDraftChange: (value: string) => void;
  readonly onSave: () => Promise<void>;
  readonly onClear: () => Promise<void>;
};

function UrlForm({
  publicUrl,
  savedUrl,
  busy,
  mobileRun,
  onDraftChange,
  onSave,
  onClear,
}: UrlFormProps): ReactNode {
  const canSave = publicUrl.trim() !== "";
  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void onSave();
  };
  return (
    <>
      <h4>This computer's HTTPS URL</h4>
      <form onSubmit={handleSubmit}>
        <input
          type="url"
          autoComplete="off"
          placeholder="https://your-computer.tailnet.ts.net"
          aria-label="This computer's HTTPS URL"
          value={publicUrl}
          onChange={(event: ChangeEvent<HTMLInputElement>): void =>
            onDraftChange(event.target.value)
          }
        />
        <button type="submit" disabled={busy || !canSave}>
          {mobileRun.label("url", savedUrl ? "Save URL" : "Set URL")}
        </button>
        {savedUrl && (
          <button type="button" disabled={busy} onClick={(): void => void onClear()}>
            {mobileRun.label("clear-url", "Clear")}
          </button>
        )}
      </form>
    </>
  );
}

type OriginsFormProps = {
  readonly origins: string;
  readonly remoteOn: boolean;
  readonly busy: boolean;
  readonly settingsRun: CardAction;
  readonly onDraftChange: (value: string) => void;
  readonly onSave: () => Promise<void>;
  readonly onTurnOff: () => void;
};

function OriginsForm({
  origins,
  remoteOn,
  busy,
  settingsRun,
  onDraftChange,
  onSave,
  onTurnOff,
}: OriginsFormProps): ReactNode {
  const canSave = parseOrigins(origins).length > 0;
  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void onSave();
  };
  return (
    <>
      <h4>Allowed mobile web origin</h4>
      <form onSubmit={handleSubmit}>
        <input
          type="text"
          autoComplete="off"
          placeholder="https://mobile.example.com"
          aria-label="Allowed mobile web origins"
          value={origins}
          onChange={(event: ChangeEvent<HTMLInputElement>): void =>
            onDraftChange(event.target.value)
          }
        />
        <button type="submit" disabled={busy || !canSave}>
          {settingsRun.label("save", remoteOn ? "Save" : "Turn on")}
        </button>
        {remoteOn && (
          <button type="button" disabled={busy} onClick={onTurnOff}>
            {settingsRun.label("off", "Turn off")}
          </button>
        )}
      </form>
    </>
  );
}

type PairingBlockProps = {
  readonly pairing: PairingStartBody | null;
  readonly secondsLeft: number;
  readonly copied: boolean;
  readonly copyError: string;
  readonly busy: boolean;
  readonly canPair: boolean;
  readonly startingPair: boolean;
  readonly missing: readonly string[];
  readonly mobile: MobileStatus;
  readonly now: number;
  readonly onStart: () => Promise<void>;
  readonly onClose: () => void;
  readonly onCopy: () => Promise<void>;
};

function ActivePairingView({
  pairing,
  secondsLeft,
  copied,
  copyError,
  onCopy,
  onClose,
}: Pick<PairingBlockProps, "secondsLeft" | "copied" | "copyError" | "onCopy" | "onClose"> & {
  readonly pairing: PairingStartBody;
}): ReactNode {
  return (
    <div className="mobile-qr">
      <div className="mobile-qr-frame">
        <img
          src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(pairing.qr_svg)}`}
          alt="QR code to pair your phone"
          width={QR_SIZE_PX}
          height={QR_SIZE_PX}
        />
      </div>
      <div className="mobile-qr-meta">
        <p className="note">
          <Icon name="clock" /> Expires in{" "}
          <code aria-live="off">{formatCountdown(secondsLeft)}</code>
        </p>
        <p className="note">
          Scan with your phone camera or copy the pairing link. Waiting for your phone to finish…
        </p>
        <div className="mobile-actions">
          <button type="button" onClick={(): void => void onCopy()}>
            <Icon name={copied ? "check" : "copy"} />
            {copied ? "Copied" : "Copy pairing link"}
          </button>
          <button type="button" className="ghost" onClick={onClose}>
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
  );
}

function PairingBlock(props: PairingBlockProps): ReactNode {
  const { pairing, secondsLeft, busy, canPair, startingPair, missing, mobile, now } = props;
  if (pairing && secondsLeft > 0) {
    return (
      <ActivePairingView
        pairing={pairing}
        secondsLeft={secondsLeft}
        copied={props.copied}
        copyError={props.copyError}
        onCopy={props.onCopy}
        onClose={props.onClose}
      />
    );
  }
  if (pairing) {
    return (
      <div className="mobile-qr" role="status">
        <div className="mobile-qr-meta">
          <p className="note">
            <Icon name="clock" /> QR code expired (00:00). Generate a new QR code to pair your
            phone.
          </p>
          <div className="mobile-actions">
            <button
              type="button"
              className="primary"
              disabled={busy || !canPair}
              onClick={(): void => void props.onStart()}
            >
              <Icon name="refresh-cw" />
              {startingPair ? "Generating…" : "Generate new QR"}
            </button>
            <button type="button" className="ghost" onClick={props.onClose}>
              Close
            </button>
          </div>
        </div>
      </div>
    );
  }
  const ticketSecondsLeft =
    mobile.pairing_expires_at !== null
      ? Math.max(0, Math.ceil((mobile.pairing_expires_at - now) / MS_PER_SECOND))
      : 0;
  return (
    <>
      <div className="mobile-actions">
        <button
          type="button"
          className="primary"
          disabled={busy || !canPair}
          onClick={(): void => void props.onStart()}
        >
          {startingPair ? "Starting…" : "Pair new phone"}
        </button>
      </div>
      {missing.length > 0 && <p className="note">To pair a phone, {missing.join("; ")}.</p>}
      {mobile.pairing_active && mobile.pairing_expires_at !== null && (
        <p className="note">
          A pairing ticket is active ({formatCountdown(ticketSecondsLeft)} left). Click Pair new
          phone to display a fresh QR code here.
        </p>
      )}
    </>
  );
}

type DeviceRowProps = {
  readonly device: MobileDeviceView;
  readonly isNew: boolean;
  readonly isConfirming: boolean;
  readonly isRenaming: boolean;
  readonly revoking: boolean;
  readonly renameDraft: string;
  readonly busy: boolean;
  readonly mobileRun: CardAction;
  readonly onRenameDraftChange: (value: string) => void;
  readonly onSaveRename: (id: string) => Promise<void>;
  readonly onStartRename: (device: MobileDeviceView) => void;
  readonly onCancelRename: () => void;
  readonly onStartRevoke: (id: string) => void;
  readonly onCancelRevoke: () => void;
  readonly onConfirmRevoke: (id: string) => Promise<void>;
};

function DeviceRow(props: DeviceRowProps): ReactNode {
  const { device, isNew, isConfirming, isRenaming, revoking, renameDraft, busy, mobileRun } = props;
  const seenText =
    device.last_seen_at === null
      ? "never seen"
      : `last seen ${timeAgo(device.last_seen_at / MS_PER_SECOND)}`;
  const canSaveRename = renameDraft.trim() !== "";
  const handleRenameSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void props.onSaveRename(device.id);
  };
  return (
    <li className={isNew ? "mobile-device-new" : undefined}>
      <span className="mobile-device-head">
        <span>{device.name}</span>
        <code className="mobile-sas" title="6-character verification code">
          {device.sas}
        </code>
        {isNew && <small>just paired</small>}
      </span>
      <small>
        {seenText} · paired {timeAgo(device.created_at / MS_PER_SECOND)}
      </small>
      {isRenaming ? (
        <form onSubmit={handleRenameSubmit}>
          <input
            type="text"
            autoComplete="off"
            aria-label={`New name for ${device.name}`}
            value={renameDraft}
            onChange={(event: ChangeEvent<HTMLInputElement>): void =>
              props.onRenameDraftChange(event.target.value)
            }
          />
          <button type="submit" disabled={busy || !canSaveRename}>
            {mobileRun.label(`rename ${device.id}`, "Save")}
          </button>
          <button type="button" className="ghost" disabled={busy} onClick={props.onCancelRename}>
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
                onClick={(): void => void props.onConfirmRevoke(device.id)}
              >
                {revoking ? "Revoking…" : "Confirm revoke"}
              </button>
              <button
                type="button"
                className="ghost"
                disabled={busy}
                onClick={props.onCancelRevoke}
              >
                Cancel
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={(): void => props.onStartRename(device)}
              >
                Rename
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={(): void => props.onStartRevoke(device.id)}
              >
                Revoke
              </button>
            </>
          )}
        </div>
      )}
    </li>
  );
}

type JustPairedBannerProps = {
  readonly device: MobileDeviceView;
  readonly onDismiss: () => void;
};

function JustPairedBanner({ device, onDismiss }: JustPairedBannerProps): ReactNode {
  return (
    <div className="mobile-sas-card" role="status">
      <strong>
        <Icon name="circle-check" /> Phone paired: {device.name}
      </strong>
      <p className="note">
        Compare this 6-character code with the verification code shown on your phone:
      </p>
      <div className="mobile-sas-row">
        <code className="mobile-sas">{device.sas}</code>
        <button type="button" className="ghost" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    </div>
  );
}

type MobileCardState = {
  readonly settings: SettingsStatus;
  readonly mobile: MobileStatus;
  readonly settingsRun: CardAction;
  readonly mobileRun: CardAction;
  readonly reloadSettings: () => Promise<void>;
  readonly reloadMobile: () => Promise<void>;
  readonly setActionError: (value: string) => void;
  readonly setActionNotice: (value: string) => void;
};

type MobileCardController = {
  readonly publicUrl: string;
  readonly origins: string;
  readonly pairing: PairingStartBody | null;
  readonly startingPair: boolean;
  readonly justPaired: MobileDeviceView | null;
  readonly now: number;
  readonly copied: boolean;
  readonly copyError: string;
  readonly confirmRevokeId: string | null;
  readonly revokingId: string | null;
  readonly renamingId: string | null;
  readonly renameDraft: string;
  readonly busy: boolean;
  readonly canPair: boolean;
  readonly secondsLeft: number;
  readonly missing: readonly string[];
  readonly setUrlDraft: (value: string | null) => void;
  readonly setOriginsDraft: (value: string | null) => void;
  readonly setJustPaired: (value: MobileDeviceView | null) => void;
  readonly setConfirmRevokeId: (value: string | null) => void;
  readonly setRenamingId: (value: string | null) => void;
  readonly setRenameDraft: (value: string) => void;
  readonly clearFeedback: () => void;
  readonly saveUrl: () => Promise<void>;
  readonly clearUrl: () => Promise<void>;
  readonly saveOrigins: () => Promise<void>;
  readonly startPairing: () => Promise<void>;
  readonly closePairing: () => void;
  readonly copyPairUrl: () => Promise<void>;
  readonly revokeDevice: (id: string) => Promise<void>;
  readonly saveRename: (id: string) => Promise<void>;
};

function useMobileCardPairing(
  mobile: MobileStatus,
  concreteOrigin: string | null,
  busy: boolean,
  canPair: boolean,
  reloadMobile: () => Promise<void>,
  clearFeedback: () => void,
  setActionError: (value: string) => void,
  setActionNotice: (value: string) => void,
): {
  readonly pairing: PairingStartBody | null;
  readonly startingPair: boolean;
  readonly justPaired: MobileDeviceView | null;
  readonly now: number;
  readonly copied: boolean;
  readonly copyError: string;
  readonly secondsLeft: number;
  readonly setJustPaired: (value: MobileDeviceView | null) => void;
  readonly startPairing: () => Promise<void>;
  readonly closePairing: () => void;
  readonly copyPairUrl: () => Promise<void>;
} {
  const [pairing, setPairing] = useState<PairingStartBody | null>(null);
  const [startingPair, setStartingPair] = useState(false);
  const [justPaired, setJustPaired] = useState<MobileDeviceView | null>(null);
  const [now, setNow] = useState((): number => Date.now());
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState("");
  const knownIdsRef = useRef<Set<string>>(new Set());
  const copyTimerRef = useRef(0);

  useEffect(() => (): void => clearTimeout(copyTimerRef.current), []);

  const tickActive = Boolean(pairing || mobile.pairing_active);
  useEffect(() => {
    if (!tickActive) return;
    setNow(Date.now());
    const id = window.setInterval((): void => setNow(Date.now()), MS_PER_SECOND);
    return (): void => clearInterval(id);
  }, [tickActive]);

  useEffect(() => {
    if (!pairing) return;
    const arrived = mobile.devices.find((device) => !knownIdsRef.current.has(device.id));
    if (!arrived) return;
    setPairing(null);
    setJustPaired(arrived);
    setCopied(false);
    setCopyError("");
    setActionNotice("");
  }, [pairing, mobile.devices, setActionNotice]);

  const secondsLeft = pairing
    ? Math.max(0, Math.ceil((pairing.expires_at - now) / MS_PER_SECOND))
    : 0;

  const startPairing = async (): Promise<void> => {
    if (busy || !canPair) return;
    clearFeedback();
    setCopied(false);
    setCopyError("");
    setJustPaired(null);
    const baseline = new Set(mobile.devices.map((device) => device.id));
    setStartingPair(true);
    const reply = await post<PairingStartBody>(
      "/api/mobile/pair/start",
      concreteOrigin ? { mobile_origin: concreteOrigin } : {},
    );
    setStartingPair(false);
    if (!reply.ok) {
      setActionError(reply.error);
      return;
    }
    knownIdsRef.current = baseline;
    setNow(Date.now());
    setPairing(reply.body);
    void reloadMobile();
  };

  const closePairing = (): void => {
    setPairing(null);
    setCopied(false);
    setCopyError("");
  };

  const copyPairUrl = async (): Promise<void> => {
    if (!pairing) return;
    setCopyError("");
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(pairing.pair_url);
      setCopied(true);
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout((): void => setCopied(false), COPY_FEEDBACK_MS);
    } catch {
      setCopied(false);
      setCopyError("Could not copy to clipboard — copy the link manually or scan the QR code.");
    }
  };

  return {
    pairing,
    startingPair,
    justPaired,
    now,
    copied,
    copyError,
    secondsLeft,
    setJustPaired,
    startPairing,
    closePairing,
    copyPairUrl,
  };
}

function useMobileCardController(props: MobileCardState): MobileCardController {
  const { settings, mobile, settingsRun, mobileRun, setActionError, setActionNotice } = props;
  const [urlDraft, setUrlDraft] = useState<string | null>(null);
  const [originsDraft, setOriginsDraft] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  const clearFeedback = (): void => {
    setActionError("");
    setActionNotice("");
  };

  const concreteOrigin = concreteOriginOf(settings.remote.origins);
  const canPair = Boolean(settings.remote.on && mobile.public_url && concreteOrigin);
  const baseBusy = Boolean(settingsRun.busy || mobileRun.busy || revokingId);

  const pairState = useMobileCardPairing(
    mobile,
    concreteOrigin,
    baseBusy,
    canPair,
    props.reloadMobile,
    clearFeedback,
    setActionError,
    setActionNotice,
  );
  const busy = baseBusy || pairState.startingPair;
  const publicUrl = urlDraft ?? mobile.public_url ?? "";
  const origins = originsDraft ?? settings.remote.origins.join(", ");
  const missing = missingRequirements(settings, mobile, concreteOrigin);

  const saveUrl = async (): Promise<void> => {
    if (publicUrl.trim() === "") return;
    clearFeedback();
    if (await mobileRun.run(mobileUrlLine(publicUrl), "url")) {
      await props.reloadMobile();
      setUrlDraft(null);
    }
  };

  const clearUrl = async (): Promise<void> => {
    clearFeedback();
    if (await mobileRun.run(mobileUrlLine(""), "clear-url")) {
      await props.reloadMobile();
      setUrlDraft(null);
    }
  };

  const saveOrigins = async (): Promise<void> => {
    const parsed = parseOrigins(origins);
    if (parsed.length === 0) return;
    clearFeedback();
    if (await settingsRun.run(remoteLine(true, parsed), "save")) {
      await props.reloadSettings();
      setOriginsDraft(null);
    }
  };

  const revokeDevice = async (id: string): Promise<void> => {
    if (busy) return;
    clearFeedback();
    setRevokingId(id);
    const reply = await request<{ ok: true; status: MobileStatus }>(
      `/api/mobile/devices/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
    setRevokingId(null);
    if (!reply.ok) {
      setActionError(reply.error);
      return;
    }
    setConfirmRevokeId(null);
    if (pairState.justPaired?.id === id) pairState.setJustPaired(null);
    if (renamingId === id) setRenamingId(null);
    setActionNotice("Revoked device.");
    await props.reloadMobile();
  };

  const saveRename = async (id: string): Promise<void> => {
    if (renameDraft.trim() === "") return;
    clearFeedback();
    if (await mobileRun.run(mobileRenameLine(id, renameDraft), `rename ${id}`)) {
      setRenamingId(null);
      setRenameDraft("");
    }
  };

  return {
    ...pairState,
    publicUrl,
    origins,
    confirmRevokeId,
    revokingId,
    renamingId,
    renameDraft,
    busy,
    canPair,
    missing,
    setUrlDraft,
    setOriginsDraft,
    setConfirmRevokeId,
    setRenamingId,
    setRenameDraft,
    clearFeedback,
    saveUrl,
    clearUrl,
    saveOrigins,
    revokeDevice,
    saveRename,
  };
}

function MobileCardBody(props: MobileCardState): ReactNode {
  const { settings, mobile, settingsRun, mobileRun } = props;
  const ctrl = useMobileCardController(props);

  return (
    <>
      <p className="note">
        Pair your phone end-to-end over HTTPS (for example,{" "}
        <code>tailscale serve https / http://127.0.0.1:8765</code>). Desktop routes stay
        loopback-only; paired phones only reach encrypted <code>/api/mobile/*</code> routes.
      </p>
      <UrlForm
        publicUrl={ctrl.publicUrl}
        savedUrl={mobile.public_url}
        busy={ctrl.busy}
        mobileRun={mobileRun}
        onDraftChange={ctrl.setUrlDraft}
        onSave={ctrl.saveUrl}
        onClear={ctrl.clearUrl}
      />
      <OriginsForm
        origins={ctrl.origins}
        remoteOn={settings.remote.on}
        busy={ctrl.busy}
        settingsRun={settingsRun}
        onDraftChange={ctrl.setOriginsDraft}
        onSave={ctrl.saveOrigins}
        onTurnOff={(): void => {
          ctrl.clearFeedback();
          void settingsRun.run(remoteLine(false, []), "off");
        }}
      />
      <h4>Pair a phone</h4>
      {ctrl.justPaired && (
        <JustPairedBanner
          device={ctrl.justPaired}
          onDismiss={(): void => ctrl.setJustPaired(null)}
        />
      )}
      <PairingBlock
        pairing={ctrl.pairing}
        secondsLeft={ctrl.secondsLeft}
        copied={ctrl.copied}
        copyError={ctrl.copyError}
        busy={ctrl.busy}
        canPair={ctrl.canPair}
        startingPair={ctrl.startingPair}
        missing={ctrl.missing}
        mobile={mobile}
        now={ctrl.now}
        onStart={ctrl.startPairing}
        onClose={ctrl.closePairing}
        onCopy={ctrl.copyPairUrl}
      />
      <h4>Paired devices {mobile.devices.length > 0 && <small>{mobile.devices.length}</small>}</h4>
      <ul className="card-list">
        {mobile.devices.length === 0 && <li className="none">No paired devices yet.</li>}
        {mobile.devices.map(
          (device): ReactNode => (
            <DeviceRow
              key={device.id}
              device={device}
              isNew={ctrl.justPaired?.id === device.id}
              isConfirming={ctrl.confirmRevokeId === device.id}
              isRenaming={ctrl.renamingId === device.id}
              revoking={ctrl.revokingId === device.id}
              renameDraft={ctrl.renameDraft}
              busy={ctrl.busy}
              mobileRun={mobileRun}
              onRenameDraftChange={ctrl.setRenameDraft}
              onSaveRename={ctrl.saveRename}
              onStartRename={(chosen: MobileDeviceView): void => {
                ctrl.setConfirmRevokeId(null);
                ctrl.setRenamingId(chosen.id);
                ctrl.setRenameDraft(chosen.name);
              }}
              onCancelRename={(): void => {
                ctrl.setRenamingId(null);
                ctrl.setRenameDraft("");
              }}
              onStartRevoke={(id: string): void => {
                ctrl.setRenamingId(null);
                ctrl.setConfirmRevokeId(id);
              }}
              onCancelRevoke={(): void => ctrl.setConfirmRevokeId(null)}
              onConfirmRevoke={ctrl.revokeDevice}
            />
          ),
        )}
      </ul>
    </>
  );
}

export default function MobileCard(): ReactNode {
  const card = useOpen();
  const poll = card.open ? CARD_POLL_MS : 0;
  const settings = useResource<SettingsStatus>("/api/settings", poll);
  const mobile = useResource<MobileStatus>("/api/mobile", poll);
  const [actionError, setActionError] = useState("");
  const [actionNotice, setActionNotice] = useState("");

  const reloadAll = (): void => {
    void settings.load();
    void mobile.load();
  };
  const settingsRun = useRun("/api/settings", reloadAll);
  const mobileRun = useRun("/api/mobile", reloadAll);

  if (settings.gone || mobile.gone) return null;

  const summaryState = summaryStateOf(settings.data, mobile.data);

  return (
    <details className="card" {...card.props}>
      <summary>
        <h3>Mobile access {settings.data && <small>{summaryState}</small>}</h3>
      </summary>
      {settings.data && mobile.data && (
        <MobileCardBody
          settings={settings.data}
          mobile={mobile.data}
          settingsRun={settingsRun}
          mobileRun={mobileRun}
          reloadSettings={settings.load}
          reloadMobile={mobile.load}
          setActionError={setActionError}
          setActionNotice={setActionNotice}
        />
      )}
      <TabStatus
        error={actionError || settings.error || mobile.error}
        loading={settings.loading || mobile.loading}
        reply={actionNotice || mobileRun.reply || settingsRun.reply}
      />
    </details>
  );
}
