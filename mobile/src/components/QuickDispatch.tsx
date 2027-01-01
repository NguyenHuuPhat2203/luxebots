import {
  type ChangeEvent,
  type FormEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type { SettingsStatus, StatusBody } from "../../../src/core/wire.ts";
import type { lobbyBody } from "../../../ui/src/api.ts";
import { checkImage, IMAGE_TYPES, imageFiles, type Pic } from "../../../ui/src/compose.ts";
import { repoName } from "../../../ui/src/dock.ts";
import { EFFORTS, MODELS, type Mode, type Place } from "../../../ui/src/types.ts";
import {
  buildDispatchPayload,
  DEFAULT_DISPATCH_PICK,
  type DispatchDefaults,
  type DispatchPick,
  newMobileChatId,
} from "../dispatch.ts";
import type { FleetSnapshot } from "../fleet.ts";
import Icon from "./Icon.tsx";

export type DispatchBody = ReturnType<typeof lobbyBody>;

export interface DispatchSubmission {
  readonly machineId: string;
  readonly repo: string;
  readonly chat: string;
  readonly body: DispatchBody;
}

export type DispatchResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

/** Machine-scoped live status so two computers sharing a repo path never collide. */
export interface ScopedStatus {
  readonly machineId: string;
  readonly status: StatusBody;
}

export interface QuickDispatchProps {
  readonly fleet: FleetSnapshot;
  readonly initialMachineId?: string | null;
  readonly initialRepo?: string | null;
  /** Optional machine-scoped live status for the selected target. */
  readonly status?: ScopedStatus | null;
  /** Available models and efforts from `GET /api/settings` on the selected machine. */
  readonly settings?: SettingsStatus | null;
  /** Persistent per-(machine, repo) defaults store. */
  readonly defaults?: DispatchDefaults;
  /** Notifies the shell when the selected `(machineId, repo)` changes so it can load settings/status. */
  readonly onTargetChange?: (machineId: string, repo: string) => void;
  readonly onDispatch: (submission: DispatchSubmission) => Promise<DispatchResult>;
  readonly onClose: () => void;
}

interface DispatchTarget {
  readonly key: string;
  readonly machineId: string;
  readonly machineName: string;
  readonly repo: string;
  readonly status: StatusBody | null;
  readonly online: boolean;
  readonly removed?: boolean;
}

interface PinnedTarget {
  readonly key: string;
  readonly machineId: string;
  readonly machineName: string;
  readonly repo: string;
}

interface AttachedPic {
  readonly id: number;
  readonly pic: Pic;
}

const MAX_ATTACHMENTS = 4;

function targetKey(machineId: string, repo: string): string {
  return JSON.stringify([machineId, repo]);
}

function modelLabel(id: string): string {
  if (id === "auto") return "Auto";
  const known = MODELS.find((m) => m.id === id);
  if (known) return known.label[0].toUpperCase() + known.label.slice(1);
  return id;
}

function effortLabel(id: string): string {
  if (!id) return "Auto";
  return id[0].toUpperCase() + id.slice(1);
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

function buildOnlineTargets(
  fleet: FleetSnapshot,
  initialMachineId?: string | null,
  initialRepo?: string | null,
  scopedStatus?: ScopedStatus | null,
): readonly DispatchTarget[] {
  const out: DispatchTarget[] = [];
  const seen = new Set<string>();

  for (const snap of fleet.machines) {
    if (snap.health !== "online") continue;
    for (const row of snap.projects) {
      const key = targetKey(snap.machine.id, row.repo);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        machineId: snap.machine.id,
        machineName: snap.machine.name,
        repo: row.repo,
        status: snap.status,
        online: true,
      });
    }
  }

  if (initialMachineId && initialRepo) {
    const key = targetKey(initialMachineId, initialRepo);
    if (!seen.has(key)) {
      const match = fleet.machines.find((snap) => snap.machine.id === initialMachineId);
      const liveForInitial =
        scopedStatus && scopedStatus.machineId === initialMachineId ? scopedStatus.status : null;
      if (match) {
        out.unshift({
          key,
          machineId: match.machine.id,
          machineName: match.machine.name,
          repo: initialRepo,
          status: liveForInitial ?? match.status,
          online: match.health !== "offline" || liveForInitial !== null,
        });
      }
    }
  }

  return out;
}

/** Screen 3: Low-typing phone composer with 1-tap target, mode/place chips, model/effort selects, and image attach. */
export default function QuickDispatch(p: QuickDispatchProps) {
  const targetId = useId();
  const modelId = useId();
  const effortId = useId();
  const promptId = useId();
  const modeGroupName = useId();
  const placeGroupName = useId();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const picCounterRef = useRef(0);
  const heldAttachmentsRef = useRef(0);
  const removedPicIdsRef = useRef(new Set<number>());
  const onTargetChangeRef = useRef(p.onTargetChange);
  onTargetChangeRef.current = p.onTargetChange;

  const onlineTargets = useMemo(
    () => buildOnlineTargets(p.fleet, p.initialMachineId, p.initialRepo, p.status),
    [p.fleet, p.initialMachineId, p.initialRepo, p.status],
  );

  const initialTarget = useMemo(() => {
    if (p.initialMachineId && p.initialRepo) {
      const preferred = targetKey(p.initialMachineId, p.initialRepo);
      const match = onlineTargets.find((t) => t.key === preferred);
      if (match) return match;
    }
    return onlineTargets[0] ?? null;
  }, [p.initialMachineId, p.initialRepo, onlineTargets]);

  const [pinnedTarget, setPinnedTarget] = useState<PinnedTarget | null>(() =>
    initialTarget
      ? {
          key: initialTarget.key,
          machineId: initialTarget.machineId,
          machineName: initialTarget.machineName,
          repo: initialTarget.repo,
        }
      : null,
  );

  // Pin the initial target once available so background fleet polls never silently re-route drafts.
  useEffect(() => {
    if (pinnedTarget !== null || !initialTarget) return;
    setPinnedTarget({
      key: initialTarget.key,
      machineId: initialTarget.machineId,
      machineName: initialTarget.machineName,
      repo: initialTarget.repo,
    });
  }, [pinnedTarget, initialTarget]);

  const targets = useMemo((): readonly DispatchTarget[] => {
    if (!pinnedTarget) return onlineTargets;
    if (onlineTargets.some((t) => t.key === pinnedTarget.key)) return onlineTargets;

    const machineSnap = p.fleet.machines.find((snap) => snap.machine.id === pinnedTarget.machineId);
    const preserved: DispatchTarget = {
      key: pinnedTarget.key,
      machineId: pinnedTarget.machineId,
      machineName: machineSnap?.machine.name ?? pinnedTarget.machineName,
      repo: pinnedTarget.repo,
      status: machineSnap?.status ?? null,
      online: false,
      removed: machineSnap === undefined,
    };
    return [preserved, ...onlineTargets];
  }, [onlineTargets, pinnedTarget, p.fleet.machines]);

  const selected = useMemo(() => {
    if (pinnedTarget) {
      const match = targets.find((t) => t.key === pinnedTarget.key);
      if (match) return match;
    }
    return initialTarget ?? targets[0] ?? null;
  }, [pinnedTarget, targets, initialTarget]);

  const effectiveKey = selected?.key ?? "";
  const selectedMachineId = selected?.machineId ?? null;
  const selectedRepo = selected?.repo ?? null;

  const [pick, setPick] = useState<DispatchPick>(() =>
    selectedMachineId && selectedRepo && p.defaults
      ? p.defaults.get(selectedMachineId, selectedRepo)
      : DEFAULT_DISPATCH_PICK,
  );
  const [text, setText] = useState("");
  const [attached, setAttached] = useState<AttachedPic[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedMachineId || !selectedRepo) return;
    const saved = p.defaults
      ? p.defaults.get(selectedMachineId, selectedRepo)
      : DEFAULT_DISPATCH_PICK;
    setPick(saved);
    onTargetChangeRef.current?.(selectedMachineId, selectedRepo);
  }, [selectedMachineId, selectedRepo, p.defaults]);

  const scopedMachineStatus: StatusBody | null =
    selected && p.status && p.status.machineId === selected.machineId ? p.status.status : null;
  const repoStatus: StatusBody | null =
    selected && scopedMachineStatus && scopedMachineStatus.repo === selected.repo
      ? scopedMachineStatus
      : selected?.status && selected.status.repo === selected.repo
        ? selected.status
        : null;
  const targetStatus: StatusBody | null =
    repoStatus ?? scopedMachineStatus ?? selected?.status ?? null;

  const flowsDisabled = targetStatus?.flows === false;
  const copiesDisabled = repoStatus?.copies === false;
  const effectiveMode: Mode = flowsDisabled ? "one" : pick.mode;
  const effectivePlace: Place = copiesDisabled ? "folder" : pick.place;

  const modelOptions = useMemo(() => {
    const fromSettings = p.settings?.models ?? [];
    const base = fromSettings.length > 0 ? fromSettings : MODELS.map((m) => m.id);
    const list = ["auto", ...base.filter((id) => id !== "auto")];
    if (pick.model && !list.includes(pick.model)) list.push(pick.model);
    return list;
  }, [p.settings, pick.model]);

  const effortOptions = useMemo(() => {
    const fromSettings = p.settings?.efforts ?? [];
    const base = fromSettings.length > 0 ? fromSettings : EFFORTS.filter((e) => e !== "auto");
    const list = ["auto", ...base.filter((id) => id !== "auto")];
    if (pick.effort && !list.includes(pick.effort)) list.push(pick.effort);
    return list;
  }, [p.settings, pick.effort]);

  const updatePick = (patch: Partial<DispatchPick>) => {
    const next: DispatchPick = { ...pick, ...patch };
    setPick(next);
    if (selected && p.defaults) {
      p.defaults.set(selected.machineId, selected.repo, next);
    }
  };

  const resizeTextarea = (el: HTMLTextAreaElement) => {
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 260)}px`;
  };

  const handleAttach = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = imageFiles(e.target.files);
    e.target.value = "";
    if (files.length === 0) return;

    let err: string | null = null;
    const valid: File[] = [];
    for (const file of files) {
      const problem = checkImage(file, heldAttachmentsRef.current + valid.length);
      if (problem) err = problem;
      else valid.push(file);
    }
    setError(err);
    if (valid.length === 0) return;

    heldAttachmentsRef.current += valid.length;
    try {
      const pics = await Promise.all(valid.map(readPicFile));
      const incoming = pics.map((pic) => ({ id: ++picCounterRef.current, pic }));
      setAttached((cur) => {
        const room = Math.max(0, MAX_ATTACHMENTS - cur.length);
        if (room === 0) return cur;
        return [...cur, ...incoming.slice(0, room)];
      });
    } catch {
      heldAttachmentsRef.current = Math.max(0, heldAttachmentsRef.current - valid.length);
      setError("Could not read one of the selected images.");
    }
  };

  const removeAttached = (id: number) => {
    if (removedPicIdsRef.current.has(id)) return;
    removedPicIdsRef.current.add(id);
    heldAttachmentsRef.current = Math.max(0, heldAttachmentsRef.current - 1);
    setAttached((cur) => cur.filter((item) => item.id !== id));
    setError(null);
  };

  const selectedOffline = selected !== null && !selected.online;
  const canSubmit =
    !sending && selected !== null && selected.online && (text.trim() !== "" || attached.length > 0);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!selected?.online || sending) return;

    const effectivePick: DispatchPick = {
      mode: effectiveMode,
      place: effectivePlace,
      model: pick.model,
      effort: pick.effort,
    };

    const chat = newMobileChatId();
    const built = buildDispatchPayload({
      text,
      chat,
      pick: effectivePick,
      status: targetStatus ? { flows: !flowsDisabled, copies: !copiesDisabled } : null,
      images: attached.map((item) => item.pic),
    });

    if (!built.ok) {
      setError(built.error);
      return;
    }

    p.defaults?.set(selected.machineId, selected.repo, effectivePick);
    setSending(true);
    setError(null);

    try {
      const result = await p.onDispatch({
        machineId: selected.machineId,
        repo: selected.repo,
        chat,
        body: built.body,
      });
      if (!result.ok) {
        setError(result.error);
        setSending(false);
      }
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Could not send task.");
      setSending(false);
    }
  };

  const modeHint = flowsDisabled
    ? "Whole team is turned off on this computer. Turn on Flows in desktop Settings to use it."
    : effectiveMode === "team"
      ? "The team plans, codes, and tests. You approve the requirements, the plan, and the result."
      : effectivePlace === "copy"
        ? "One agent works in its own git copy. Your folder changes only when you approve."
        : "One agent works directly in the project folder.";

  return (
    <form className="m-screen" onSubmit={(e) => void handleSubmit(e)} noValidate>
      <header className="m-head">
        <div className="m-head-title">
          <h1>New task</h1>
        </div>
        <div className="m-head-acts">
          <button
            type="button"
            className="btn-icon"
            aria-label="Close"
            disabled={sending}
            onClick={p.onClose}
          >
            <Icon name="x" />
          </button>
        </div>
      </header>

      <main className="m-body">
        <div className="m-field">
          <label className="m-field-label" htmlFor={targetId}>
            Target
          </label>
          {targets.length === 0 ? (
            <div className="m-banner warn" role="status">
              <Icon name="triangle-alert" />
              <span>
                No online computers with projects are available. Return to Computers and refresh.
              </span>
            </div>
          ) : (
            <div className="m-select-wrap">
              <select
                id={targetId}
                value={effectiveKey}
                disabled={sending}
                onChange={(e) => {
                  const chosen = targets.find((t) => t.key === e.target.value);
                  if (chosen) {
                    setPinnedTarget({
                      key: chosen.key,
                      machineId: chosen.machineId,
                      machineName: chosen.machineName,
                      repo: chosen.repo,
                    });
                  }
                  setError(null);
                }}
              >
                {targets.map((target) => (
                  <option key={target.key} value={target.key}>
                    {target.machineName} / {repoName(target.repo)}
                    {target.online ? "" : " (Offline)"}
                  </option>
                ))}
              </select>
              <Icon name="chevron-down" />
            </div>
          )}
          {selectedOffline && selected && (
            <div className="m-banner err" role="alert">
              <Icon name="triangle-alert" />
              <span>
                {selected.removed
                  ? `${selected.machineName} was removed. Choose another computer to send this task.`
                  : `${selected.machineName} is currently offline. Wait for it to reconnect or choose another target.`}
              </span>
            </div>
          )}
        </div>

        <div className="m-field">
          <span className="m-field-label">Who</span>
          <fieldset className="m-seg">
            <legend className="sr-only">Who works on this task</legend>
            <label>
              <input
                type="radio"
                name={modeGroupName}
                value="one"
                checked={effectiveMode === "one"}
                disabled={sending}
                onChange={() => updatePick({ mode: "one" })}
              />
              <span>One agent</span>
            </label>
            <label>
              <input
                type="radio"
                name={modeGroupName}
                value="team"
                checked={effectiveMode === "team"}
                disabled={sending || flowsDisabled}
                onChange={() => updatePick({ mode: "team" })}
              />
              <span>Whole team</span>
            </label>
          </fieldset>
          <p className="m-field-hint">{modeHint}</p>
        </div>

        {effectiveMode === "one" && (
          <div className="m-field">
            <span className="m-field-label">Where</span>
            <fieldset className="m-seg">
              <legend className="sr-only">Where the agent works</legend>
              <label>
                <input
                  type="radio"
                  name={placeGroupName}
                  value="copy"
                  checked={effectivePlace === "copy"}
                  disabled={sending || copiesDisabled}
                  onChange={() => updatePick({ place: "copy" })}
                />
                <span>Own copy</span>
              </label>
              <label>
                <input
                  type="radio"
                  name={placeGroupName}
                  value="folder"
                  checked={effectivePlace === "folder"}
                  disabled={sending}
                  onChange={() => updatePick({ place: "folder" })}
                />
                <span>In folder</span>
              </label>
            </fieldset>
            {copiesDisabled && (
              <p className="m-field-hint">
                This folder is not a git repository, so the agent works directly in the folder.
              </p>
            )}
          </div>
        )}

        <div className="m-select-row">
          <div className="m-field">
            <label className="m-field-label" htmlFor={modelId}>
              Model
            </label>
            <div className="m-select-wrap">
              <select
                id={modelId}
                value={pick.model}
                disabled={sending}
                onChange={(e) => updatePick({ model: e.target.value })}
              >
                {modelOptions.map((id) => (
                  <option key={id} value={id}>
                    {modelLabel(id)}
                  </option>
                ))}
              </select>
              <Icon name="chevron-down" />
            </div>
          </div>

          <div className="m-field">
            <label className="m-field-label" htmlFor={effortId}>
              Effort
            </label>
            <div className="m-select-wrap">
              <select
                id={effortId}
                value={pick.effort}
                disabled={sending}
                onChange={(e) => updatePick({ effort: e.target.value })}
              >
                {effortOptions.map((id) => (
                  <option key={id} value={id}>
                    {effortLabel(id)}
                  </option>
                ))}
              </select>
              <Icon name="chevron-down" />
            </div>
          </div>
        </div>

        {!selectedOffline && targetStatus?.setup && (
          <div className="m-banner warn" role="status">
            <Icon name="triangle-alert" />
            <span>{targetStatus.setup}</span>
          </div>
        )}

        {!selectedOffline && targetStatus && !targetStatus.setup && !targetStatus.logged_in && (
          <div className="m-banner warn" role="status">
            <Icon name="triangle-alert" />
            <span>Sign in on {selected?.machineName ?? "this computer"} so agents can run.</span>
          </div>
        )}

        <div className="m-field">
          <label className="m-field-label" htmlFor={promptId}>
            Task
          </label>
          <textarea
            ref={textareaRef}
            id={promptId}
            className="m-prompt"
            rows={4}
            placeholder="Describe the task…"
            value={text}
            disabled={sending}
            onChange={(e) => {
              setText(e.target.value);
              setError(null);
              resizeTextarea(e.target);
            }}
          />
        </div>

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

        {error && (
          <div className="m-banner err" role="alert">
            <Icon name="triangle-alert" />
            <span>{error}</span>
          </div>
        )}
      </main>

      <footer className="m-dispatch-foot">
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
          className="m-attach-btn"
          aria-label="Attach images"
          disabled={sending || attached.length >= MAX_ATTACHMENTS}
          onClick={() => fileInputRef.current?.click()}
        >
          <Icon name="image" />
          <span>{attached.length > 0 ? `${attached.length}/${MAX_ATTACHMENTS}` : "Image"}</span>
        </button>

        <button type="submit" className="btn-accent m-dispatch-send" disabled={!canSubmit}>
          <Icon name="arrow-up" />
          <span>{sending ? "Sending…" : "Send"}</span>
        </button>
      </footer>
    </form>
  );
}
