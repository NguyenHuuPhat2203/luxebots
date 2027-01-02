import {
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Mode, SettingsStatus, StatusBody } from "../../../src/core/wire.ts";
import type { lobbyBody } from "../../../ui/src/api.ts";
import { checkFile, type Pic } from "../../../ui/src/composer.ts";
import { repoName } from "../../../ui/src/dock.ts";
import { ALIASES, EFFORT_PICKS, type TaskLocation } from "../../../ui/src/types.ts";
import {
  buildDispatchPayload,
  DEFAULT_DISPATCH_PICK,
  type DispatchDefaults,
  type DispatchPick,
  newMobileChatId,
} from "../dispatch.ts";
import type { FleetSnapshot } from "../fleet.ts";
import Icon from "./Icon.tsx";

const IMAGE_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const MAX_ATTACHMENTS = 4;

export type DispatchBody = ReturnType<typeof lobbyBody>;

export interface DispatchSubmission {
  readonly machineId: string;
  readonly repo: string;
  readonly chat: string;
  readonly body: DispatchBody;
}

export type DispatchResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

export interface ScopedStatus {
  readonly machineId: string;
  readonly status: StatusBody;
}

export interface QuickDispatchProps {
  readonly fleet: FleetSnapshot;
  readonly initialMachineId?: string | null;
  readonly initialRepo?: string | null;
  readonly status?: ScopedStatus | null;
  readonly settings?: SettingsStatus | null;
  readonly defaults?: DispatchDefaults;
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

function targetKey(machineId: string, repo: string): string {
  return JSON.stringify([machineId, repo]);
}

function capitalize(word: string): string {
  if (!word) return "Auto";
  return word[0].toUpperCase() + word.slice(1);
}

function modelLabel(id: string): string {
  if (id === "auto") return "Auto";
  return ALIASES.includes(id) ? capitalize(id) : id;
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

function initialFallbackTarget(
  fleet: FleetSnapshot,
  initialMachineId: string,
  initialRepo: string,
  scopedStatus?: ScopedStatus | null,
): DispatchTarget | null {
  const match = fleet.machines.find((snap) => snap.machine.id === initialMachineId);
  if (!match) return null;
  const liveForInitial =
    scopedStatus && scopedStatus.machineId === initialMachineId ? scopedStatus.status : null;
  return {
    key: targetKey(initialMachineId, initialRepo),
    machineId: match.machine.id,
    machineName: match.machine.name,
    repo: initialRepo,
    status: liveForInitial ?? match.status,
    online: match.health !== "offline" || liveForInitial !== null,
  };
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
      const key = targetKey(snap.machine.id, row.project);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        machineId: snap.machine.id,
        machineName: snap.machine.name,
        repo: row.project,
        status: snap.status,
        online: true,
      });
    }
  }

  if (initialMachineId && initialRepo && !seen.has(targetKey(initialMachineId, initialRepo))) {
    const fallback = initialFallbackTarget(fleet, initialMachineId, initialRepo, scopedStatus);
    if (fallback) out.unshift(fallback);
  }
  return out;
}

function modeHintText(
  flowsDisabled: boolean,
  effectiveMode: Mode,
  effectivePlace: TaskLocation,
): string {
  if (flowsDisabled) {
    return "Whole team is turned off on this computer. Turn on Flows in desktop Settings to use it.";
  }
  if (effectiveMode === "team") {
    return "The team plans, codes, and tests. You approve the requirements, the plan, and the result.";
  }
  return effectivePlace === "copy"
    ? "One agent works in its own git copy. Your folder changes only when you approve."
    : "One agent works directly in the project folder.";
}

function resolveRepoStatus(
  selected: DispatchTarget | null,
  scopedMachineStatus: StatusBody | null,
): StatusBody | null {
  if (!selected) return null;
  if (scopedMachineStatus && scopedMachineStatus.project === selected.repo)
    return scopedMachineStatus;
  if (selected.status && selected.status.project === selected.repo) return selected.status;
  return null;
}

function TargetSelector(props: {
  readonly targetId: string;
  readonly targets: readonly DispatchTarget[];
  readonly effectiveKey: string;
  readonly selected: DispatchTarget | null;
  readonly sending: boolean;
  readonly onSelect: (chosen: DispatchTarget) => void;
}): ReactNode {
  const { selected } = props;
  const selectedOffline = selected !== null && !selected.online;
  return (
    <div className="m-field">
      <label className="m-field-label" htmlFor={props.targetId}>
        Target
      </label>
      {props.targets.length === 0 ? (
        <div className="m-banner warn" role="status">
          <Icon name="triangle-alert" />
          <span>
            No online computers with projects are available. Return to Computers and refresh.
          </span>
        </div>
      ) : (
        <div className="m-select-wrap">
          <select
            id={props.targetId}
            value={props.effectiveKey}
            disabled={props.sending}
            onChange={(event: ChangeEvent<HTMLSelectElement>): void => {
              const chosen = props.targets.find((item) => item.key === event.target.value);
              if (chosen) props.onSelect(chosen);
            }}
          >
            {props.targets.map(
              (target): ReactNode => (
                <option key={target.key} value={target.key}>
                  {target.machineName} / {repoName(target.repo)}
                  {target.online ? "" : " (Offline)"}
                </option>
              ),
            )}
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
  );
}

function ModeAndPlaceFields(props: {
  readonly modeGroupName: string;
  readonly placeGroupName: string;
  readonly effectiveMode: Mode;
  readonly effectivePlace: TaskLocation;
  readonly flowsDisabled: boolean;
  readonly copiesDisabled: boolean;
  readonly sending: boolean;
  readonly onUpdatePick: (patch: Partial<DispatchPick>) => void;
}): ReactNode {
  const hint = modeHintText(props.flowsDisabled, props.effectiveMode, props.effectivePlace);
  return (
    <>
      <div className="m-field">
        <span className="m-field-label">Who</span>
        <fieldset className="m-seg">
          <legend className="sr-only">Who works on this task</legend>
          <label>
            <input
              type="radio"
              name={props.modeGroupName}
              value="one"
              checked={props.effectiveMode === "one"}
              disabled={props.sending}
              onChange={(): void => props.onUpdatePick({ mode: "one" })}
            />
            <span>One agent</span>
          </label>
          <label>
            <input
              type="radio"
              name={props.modeGroupName}
              value="team"
              checked={props.effectiveMode === "team"}
              disabled={props.sending || props.flowsDisabled}
              onChange={(): void => props.onUpdatePick({ mode: "team" })}
            />
            <span>Whole team</span>
          </label>
        </fieldset>
        <p className="m-field-hint">{hint}</p>
      </div>

      {props.effectiveMode === "one" && (
        <div className="m-field">
          <span className="m-field-label">Where</span>
          <fieldset className="m-seg">
            <legend className="sr-only">Where the agent works</legend>
            <label>
              <input
                type="radio"
                name={props.placeGroupName}
                value="copy"
                checked={props.effectivePlace === "copy"}
                disabled={props.sending || props.copiesDisabled}
                onChange={(): void => props.onUpdatePick({ place: "copy" })}
              />
              <span>Own copy</span>
            </label>
            <label>
              <input
                type="radio"
                name={props.placeGroupName}
                value="folder"
                checked={props.effectivePlace === "folder"}
                disabled={props.sending}
                onChange={(): void => props.onUpdatePick({ place: "folder" })}
              />
              <span>In folder</span>
            </label>
          </fieldset>
          {props.copiesDisabled && (
            <p className="m-field-hint">
              This folder is not a git repository, so the agent works directly in the folder.
            </p>
          )}
        </div>
      )}
    </>
  );
}

function ModelAndEffortFields(props: {
  readonly modelId: string;
  readonly effortId: string;
  readonly model: string;
  readonly effort: string;
  readonly modelOptions: readonly string[];
  readonly effortOptions: readonly string[];
  readonly sending: boolean;
  readonly onUpdatePick: (patch: Partial<DispatchPick>) => void;
}): ReactNode {
  return (
    <div className="m-select-row">
      <div className="m-field">
        <label className="m-field-label" htmlFor={props.modelId}>
          Model
        </label>
        <div className="m-select-wrap">
          <select
            id={props.modelId}
            value={props.model}
            disabled={props.sending}
            onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
              props.onUpdatePick({ model: event.target.value })
            }
          >
            {props.modelOptions.map(
              (id): ReactNode => (
                <option key={id} value={id}>
                  {modelLabel(id)}
                </option>
              ),
            )}
          </select>
          <Icon name="chevron-down" />
        </div>
      </div>

      <div className="m-field">
        <label className="m-field-label" htmlFor={props.effortId}>
          Effort
        </label>
        <div className="m-select-wrap">
          <select
            id={props.effortId}
            value={props.effort}
            disabled={props.sending}
            onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
              props.onUpdatePick({ effort: event.target.value })
            }
          >
            {props.effortOptions.map(
              (id): ReactNode => (
                <option key={id} value={id}>
                  {capitalize(id)}
                </option>
              ),
            )}
          </select>
          <Icon name="chevron-down" />
        </div>
      </div>
    </div>
  );
}

function useDispatchTargets(props: QuickDispatchProps): {
  readonly targets: readonly DispatchTarget[];
  readonly selected: DispatchTarget | null;
  readonly pinTarget: (chosen: DispatchTarget) => void;
} {
  const onlineTargets = useMemo(
    (): readonly DispatchTarget[] =>
      buildOnlineTargets(props.fleet, props.initialMachineId, props.initialRepo, props.status),
    [props.fleet, props.initialMachineId, props.initialRepo, props.status],
  );

  const initialTarget = useMemo((): DispatchTarget | null => {
    if (props.initialMachineId && props.initialRepo) {
      const preferred = targetKey(props.initialMachineId, props.initialRepo);
      const match = onlineTargets.find((item) => item.key === preferred);
      if (match) return match;
    }
    return onlineTargets[0] ?? null;
  }, [props.initialMachineId, props.initialRepo, onlineTargets]);

  const [pinnedTarget, setPinnedTarget] = useState<PinnedTarget | null>((): PinnedTarget | null =>
    initialTarget
      ? {
          key: initialTarget.key,
          machineId: initialTarget.machineId,
          machineName: initialTarget.machineName,
          repo: initialTarget.repo,
        }
      : null,
  );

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
    if (onlineTargets.some((item) => item.key === pinnedTarget.key)) return onlineTargets;

    const machineSnap = props.fleet.machines.find(
      (snap) => snap.machine.id === pinnedTarget.machineId,
    );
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
  }, [onlineTargets, pinnedTarget, props.fleet.machines]);

  const selected = useMemo((): DispatchTarget | null => {
    if (pinnedTarget) {
      const match = targets.find((item) => item.key === pinnedTarget.key);
      if (match) return match;
    }
    return initialTarget ?? targets[0] ?? null;
  }, [pinnedTarget, targets, initialTarget]);

  const pinTarget = (chosen: DispatchTarget): void => {
    setPinnedTarget({
      key: chosen.key,
      machineId: chosen.machineId,
      machineName: chosen.machineName,
      repo: chosen.repo,
    });
  };

  return { targets, selected, pinTarget };
}

function useDispatchAttachments(setError: (value: string | null) => void): {
  readonly attached: readonly AttachedPic[];
  readonly handleAttach: (event: ChangeEvent<HTMLInputElement>) => Promise<void>;
  readonly removeAttached: (id: number) => void;
} {
  const [attached, setAttached] = useState<AttachedPic[]>([]);
  const picCounterRef = useRef(0);
  const heldAttachmentsRef = useRef(0);
  const removedPicIdsRef = useRef(new Set<number>());

  const handleAttach = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const files = imageFilesOf(event.target.files);
    event.target.value = "";
    if (files.length === 0) return;

    let problemText: string | null = null;
    const valid: File[] = [];
    for (const file of files) {
      const problem = checkFile(file, heldAttachmentsRef.current + valid.length);
      if (problem) problemText = problem;
      else valid.push(file);
    }
    setError(problemText);
    if (valid.length === 0) return;

    heldAttachmentsRef.current += valid.length;
    try {
      const pics = await Promise.all(valid.map(readPicFile));
      const incoming = pics.map((pic) => ({ id: ++picCounterRef.current, pic }));
      setAttached((cur) => {
        const room = Math.max(0, MAX_ATTACHMENTS - cur.length);
        return room === 0 ? cur : [...cur, ...incoming.slice(0, room)];
      });
    } catch {
      heldAttachmentsRef.current = Math.max(0, heldAttachmentsRef.current - valid.length);
      setError("Could not read one of the selected images.");
    }
  };

  const removeAttached = (id: number): void => {
    if (removedPicIdsRef.current.has(id)) return;
    removedPicIdsRef.current.add(id);
    heldAttachmentsRef.current = Math.max(0, heldAttachmentsRef.current - 1);
    setAttached((cur) => cur.filter((item) => item.id !== id));
    setError(null);
  };

  return { attached, handleAttach, removeAttached };
}

function StatusBanners(props: {
  readonly selectedOffline: boolean;
  readonly targetStatus: StatusBody | null;
  readonly machineName: string;
}): ReactNode {
  if (props.selectedOffline || !props.targetStatus) return null;
  if (props.targetStatus.setup) {
    return (
      <div className="m-banner warn" role="status">
        <Icon name="triangle-alert" />
        <span>{props.targetStatus.setup}</span>
      </div>
    );
  }
  if (!props.targetStatus.loggedIn) {
    return (
      <div className="m-banner warn" role="status">
        <Icon name="triangle-alert" />
        <span>Sign in on {props.machineName} so agents can run.</span>
      </div>
    );
  }
  return null;
}

async function runDispatchCall(
  onDispatch: QuickDispatchProps["onDispatch"],
  submission: DispatchSubmission,
): Promise<DispatchResult> {
  try {
    return await onDispatch(submission);
  } catch (caught) {
    return {
      ok: false,
      error: caught instanceof Error && caught.message ? caught.message : "Could not send task.",
    };
  }
}

function buildOptionsList(base: readonly string[], current: string): readonly string[] {
  const list = ["auto", ...base.filter((id) => id !== "auto")];
  if (current && !list.includes(current)) list.push(current);
  return list;
}

function resolveTargetCapabilities(
  selected: DispatchTarget | null,
  scopedStatus: ScopedStatus | null | undefined,
  pick: DispatchPick,
): {
  readonly targetStatus: StatusBody | null;
  readonly flowsDisabled: boolean;
  readonly copiesDisabled: boolean;
  readonly effectiveMode: Mode;
  readonly effectivePlace: TaskLocation;
} {
  const scopedMachineStatus: StatusBody | null =
    selected && scopedStatus && scopedStatus.machineId === selected.machineId
      ? scopedStatus.status
      : null;
  const repoStatus = resolveRepoStatus(selected, scopedMachineStatus);
  const targetStatus: StatusBody | null =
    repoStatus ?? scopedMachineStatus ?? selected?.status ?? null;
  const flowsDisabled = targetStatus?.isTeamEnabled === false;
  const copiesDisabled = repoStatus?.canUseCopies === false;
  return {
    targetStatus,
    flowsDisabled,
    copiesDisabled,
    effectiveMode: flowsDisabled ? "one" : pick.mode,
    effectivePlace: copiesDisabled ? "folder" : pick.place,
  };
}

function useQuickDispatchController(props: QuickDispatchProps): {
  readonly targets: readonly DispatchTarget[];
  readonly selected: DispatchTarget | null;
  readonly pick: DispatchPick;
  readonly effectiveMode: Mode;
  readonly effectivePlace: TaskLocation;
  readonly flowsDisabled: boolean;
  readonly copiesDisabled: boolean;
  readonly modelOptions: readonly string[];
  readonly effortOptions: readonly string[];
  readonly targetStatus: StatusBody | null;
  readonly selectedOffline: boolean;
  readonly text: string;
  readonly attached: readonly AttachedPic[];
  readonly sending: boolean;
  readonly error: string | null;
  readonly canSubmit: boolean;
  readonly setText: (value: string) => void;
  readonly setError: (value: string | null) => void;
  readonly selectTarget: (chosen: DispatchTarget) => void;
  readonly updatePick: (patch: Partial<DispatchPick>) => void;
  readonly handleAttach: (event: ChangeEvent<HTMLInputElement>) => Promise<void>;
  readonly removeAttached: (id: number) => void;
  readonly handleSubmit: (event: FormEvent<HTMLFormElement>) => Promise<void>;
} {
  const onTargetChangeRef = useRef(props.onTargetChange);
  onTargetChangeRef.current = props.onTargetChange;

  const { targets, selected, pinTarget } = useDispatchTargets(props);
  const selectedMachineId = selected?.machineId ?? null;
  const selectedRepo = selected?.repo ?? null;

  const [pick, setPick] = useState<DispatchPick>(
    (): DispatchPick =>
      selectedMachineId && selectedRepo && props.defaults
        ? props.defaults.get(selectedMachineId, selectedRepo)
        : DEFAULT_DISPATCH_PICK,
  );
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { attached, handleAttach, removeAttached } = useDispatchAttachments(setError);

  useEffect(() => {
    if (!selectedMachineId || !selectedRepo) return;
    setPick(
      props.defaults ? props.defaults.get(selectedMachineId, selectedRepo) : DEFAULT_DISPATCH_PICK,
    );
    onTargetChangeRef.current?.(selectedMachineId, selectedRepo);
  }, [selectedMachineId, selectedRepo, props.defaults]);

  const caps = resolveTargetCapabilities(selected, props.status, pick);
  const modelOptions = useMemo(
    (): readonly string[] => buildOptionsList(ALIASES, pick.model),
    [pick.model],
  );
  const effortOptions = useMemo((): readonly string[] => {
    const fromSettings = props.settings?.efforts ?? [];
    return buildOptionsList(fromSettings.length > 0 ? fromSettings : EFFORT_PICKS, pick.effort);
  }, [props.settings, pick.effort]);

  const updatePick = (patch: Partial<DispatchPick>): void => {
    const next: DispatchPick = { ...pick, ...patch };
    setPick(next);
    if (selected && props.defaults) props.defaults.set(selected.machineId, selected.repo, next);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!selected?.online || sending) return;
    const effectivePick: DispatchPick = {
      mode: caps.effectiveMode,
      place: caps.effectivePlace,
      model: pick.model,
      effort: pick.effort,
    };
    const chat = newMobileChatId();
    const built = buildDispatchPayload({
      text,
      chat,
      pick: effectivePick,
      status: caps.targetStatus
        ? { isTeamEnabled: !caps.flowsDisabled, canUseCopies: !caps.copiesDisabled }
        : null,
      images: attached.map((item) => item.pic),
    });
    if (!built.ok) {
      setError(built.error);
      return;
    }
    props.defaults?.set(selected.machineId, selected.repo, effectivePick);
    setSending(true);
    setError(null);
    const result = await runDispatchCall(props.onDispatch, {
      machineId: selected.machineId,
      repo: selected.repo,
      chat,
      body: built.body,
    });
    if (!result.ok) {
      setError(result.error);
      setSending(false);
    }
  };

  return {
    targets,
    selected,
    pick,
    ...caps,
    modelOptions,
    effortOptions,
    selectedOffline: selected !== null && !selected.online,
    text,
    attached,
    sending,
    error,
    canSubmit:
      !sending &&
      selected !== null &&
      selected.online &&
      (text.trim() !== "" || attached.length > 0),
    setText,
    setError,
    selectTarget: (chosen: DispatchTarget): void => {
      pinTarget(chosen);
      setError(null);
    },
    updatePick,
    handleAttach,
    removeAttached,
    handleSubmit,
  };
}

export default function QuickDispatch(props: QuickDispatchProps): ReactNode {
  const targetId = useId();
  const modelId = useId();
  const effortId = useId();
  const promptId = useId();
  const modeGroupName = useId();
  const placeGroupName = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const ctrl = useQuickDispatchController(props);

  return (
    <form
      className="m-screen"
      onSubmit={(event: FormEvent<HTMLFormElement>): void => void ctrl.handleSubmit(event)}
      noValidate
    >
      <header className="m-head">
        <div className="m-head-title">
          <h1>New task</h1>
        </div>
        <div className="m-head-acts">
          <button
            type="button"
            className="btn-icon"
            aria-label="Close"
            disabled={ctrl.sending}
            onClick={props.onClose}
          >
            <Icon name="x" />
          </button>
        </div>
      </header>

      <main className="m-body">
        <TargetSelector
          targetId={targetId}
          targets={ctrl.targets}
          effectiveKey={ctrl.selected?.key ?? ""}
          selected={ctrl.selected}
          sending={ctrl.sending}
          onSelect={ctrl.selectTarget}
        />
        <ModeAndPlaceFields
          modeGroupName={modeGroupName}
          placeGroupName={placeGroupName}
          effectiveMode={ctrl.effectiveMode}
          effectivePlace={ctrl.effectivePlace}
          flowsDisabled={ctrl.flowsDisabled}
          copiesDisabled={ctrl.copiesDisabled}
          sending={ctrl.sending}
          onUpdatePick={ctrl.updatePick}
        />
        <ModelAndEffortFields
          modelId={modelId}
          effortId={effortId}
          model={ctrl.pick.model}
          effort={ctrl.pick.effort}
          modelOptions={ctrl.modelOptions}
          effortOptions={ctrl.effortOptions}
          sending={ctrl.sending}
          onUpdatePick={ctrl.updatePick}
        />
        <StatusBanners
          selectedOffline={ctrl.selectedOffline}
          targetStatus={ctrl.targetStatus}
          machineName={ctrl.selected?.machineName ?? "this computer"}
        />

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
            value={ctrl.text}
            disabled={ctrl.sending}
            onChange={(event: ChangeEvent<HTMLTextAreaElement>): void => {
              ctrl.setText(event.target.value);
              ctrl.setError(null);
              event.target.style.height = "auto";
              event.target.style.height = `${Math.min(event.target.scrollHeight, 260)}px`;
            }}
          />
        </div>

        {ctrl.attached.length > 0 && (
          <ul className="m-thumbs" aria-label="Attached images">
            {ctrl.attached.map(
              (item): ReactNode => (
                <li key={item.id}>
                  <img
                    src={`data:${item.pic.mediaType};base64,${item.pic.data}`}
                    alt={item.pic.name}
                  />
                  <button
                    type="button"
                    className="m-thumb-rm"
                    aria-label={`Remove ${item.pic.name}`}
                    disabled={ctrl.sending}
                    onClick={(): void => ctrl.removeAttached(item.id)}
                  >
                    <Icon name="x" />
                  </button>
                </li>
              ),
            )}
          </ul>
        )}

        {ctrl.error && (
          <div className="m-banner err" role="alert">
            <Icon name="triangle-alert" />
            <span>{ctrl.error}</span>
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
          onChange={(event: ChangeEvent<HTMLInputElement>): void => void ctrl.handleAttach(event)}
        />
        <button
          type="button"
          className="m-attach-btn"
          aria-label="Attach images"
          disabled={ctrl.sending || ctrl.attached.length >= MAX_ATTACHMENTS}
          onClick={(): void => fileInputRef.current?.click()}
        >
          <Icon name="image" />
          <span>
            {ctrl.attached.length > 0 ? `${ctrl.attached.length}/${MAX_ATTACHMENTS}` : "Image"}
          </span>
        </button>
        <button type="submit" className="btn-accent m-dispatch-send" disabled={!ctrl.canSubmit}>
          <Icon name="arrow-up" />
          <span>{ctrl.sending ? "Sending…" : "Send"}</span>
        </button>
      </footer>
    </form>
  );
}
