import type { ReactNode, ChangeEvent } from "react";
import type { ModelChoice, RoleSetting, SettingsStatus } from "../../../src/core/wire.ts";
import { commandLine, settingsLine } from "../command_lines.ts";
import { money, roleName } from "../format.ts";
import { modelNamed, nameOfModel } from "../model_pick.ts";
import { TabStatus, useResource, useRun } from "../shared.tsx";
import { APPROVALS, CACHES, COSTS, DAILIES, PARALLELS } from "../types.ts";
import { useModels } from "../useModels.ts";

type Choice = { value: string; label: string };

type SettingRow = {
  title: string;
  ariaLabel: string;
  key: string;
  value: string;
  choices: Choice[];
  commandOf: (value: string) => string;
  note: ReactNode;
};

const orDefault = (value: string | number | null | undefined): string => String(value || "default");

const withStoredChoice = (list: readonly string[], stored: string): readonly string[] =>
  list.includes(stored) || stored === "default" ? list : [...list, stored];

const choicesOf = (
  values: readonly string[],
  labelOf: (value: string) => string = (value: string): string => value,
): Choice[] => values.map((value: string): Choice => ({ value, label: labelOf(value) }));

const idOfModel = (models: readonly ModelChoice[], model: string): string =>
  modelNamed(models, model)?.id ?? model;

function cacheRow(data: SettingsStatus): SettingRow {
  const value = orDefault(data.cache);
  return {
    title: "Cache",
    ariaLabel: "Prompt cache lifetime",
    key: "cache",
    value,
    choices: choicesOf(withStoredChoice(CACHES, value)),
    commandOf: (picked: string): string => commandLine("/settings", "cache", picked),
    note: "how long a conversation stays cached",
  };
}

function flowsRow(data: SettingsStatus): SettingRow {
  return {
    title: "Feature flow",
    ariaLabel: "Feature flow",
    key: "flows",
    value: data.flows ? "on" : "off",
    choices: choicesOf(["off", "on"]),
    commandOf: (picked: string): string => commandLine("/settings", "flows", picked),
    note: "spec, plan, code, review behind your gates; off pauses old features",
  };
}

const costLabel = (value: string): string => (value === "default" ? "default ($50)" : `$${value}`);

function costRow(data: SettingsStatus): SettingRow {
  const value = orDefault(data.cost);
  return {
    title: "Feature cost",
    ariaLabel: "Feature cost limit",
    key: "cost",
    value,
    choices: choicesOf(withStoredChoice(COSTS, value), costLabel),
    commandOf: (picked: string): string => commandLine("/settings", "cost", picked),
    note: "a feature that costs more halts, until you retry it",
  };
}

function dailyRow(data: SettingsStatus): SettingRow {
  const stored = String(data.daily ?? DAILIES[0]);
  const limits = choicesOf(
    withStoredChoice(DAILIES, stored),
    (value: string): string => `$${value}`,
  );
  return {
    title: "Daily budget",
    ariaLabel: "Daily budget",
    key: "daily",
    value: String(data.daily ?? "off"),
    choices: [{ value: "off", label: "no limit" }, ...limits],
    commandOf: (picked: string): string => commandLine("/settings", "daily", picked),
    note: (
      <>
        all agents together; {money(data.spentToday, 2)} today. Over it features wait until
        tomorrow, chats are refused
      </>
    ),
  };
}

function parallelRow(data: SettingsStatus): SettingRow {
  const value = orDefault(data.parallel);
  return {
    title: "Agents at once",
    ariaLabel: "Agents at once",
    key: "parallel",
    value,
    choices: choicesOf(withStoredChoice(PARALLELS, value)),
    commandOf: (picked: string): string => commandLine("/settings", "parallel", picked),
    note: "features wait their turn; a chat takes a place but never waits",
  };
}

function approvalRow(data: SettingsStatus): SettingRow {
  return {
    title: "Tool approval",
    ariaLabel: "Tool approval",
    key: "approval",
    value: data.approval,
    choices: APPROVALS.map(
      (approval: (typeof APPROVALS)[number]): Choice => ({
        value: approval.mode,
        label: approval.name,
      }),
    ),
    commandOf: (picked: string): string => commandLine("/settings", "approval", picked),
    note: "for a task of one agent; a whole team runs its commands without asking, between the steps you approve",
  };
}

function watchdogRow(data: SettingsStatus, models: readonly ModelChoice[]): SettingRow {
  const ids = models.map((model: ModelChoice): string => model.id);
  const offered = data.watchdog ? withStoredChoice(ids, idOfModel(models, data.watchdog)) : ids;
  const named = choicesOf(offered, (id: string): string => nameOfModel(models, id));
  return {
    title: "Watchdog",
    ariaLabel: "Watchdog",
    key: "watchdog",
    value: idOfModel(models, data.watchdog ?? "off"),
    choices: [{ value: "off", label: "off" }, ...named],
    commandOf: (picked: string): string =>
      picked === "off"
        ? "/settings watchdog off"
        : commandLine("/settings", "watchdog", "on", picked),
    note: "a cheap model reviews each turn as it runs and warns you",
  };
}

const settingRows = (data: SettingsStatus, models: readonly ModelChoice[]): SettingRow[] => [
  cacheRow(data),
  flowsRow(data),
  costRow(data),
  dailyRow(data),
  parallelRow(data),
  approvalRow(data),
  watchdogRow(data, models),
];

type SettingSelectProps = {
  row: SettingRow;
  isBusy: boolean;
  onPick: (command: string, key: string) => void;
};

function SettingSelect({ row, isBusy, onPick }: SettingSelectProps): ReactNode {
  return (
    <label className="inline">
      {row.title}
      <select
        aria-label={row.ariaLabel}
        value={row.value}
        disabled={isBusy}
        onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
          onPick(row.commandOf(event.target.value), row.key)
        }
      >
        {row.choices.map(
          (choice: Choice): ReactNode => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ),
        )}
      </select>
      <small>{row.note}</small>
    </label>
  );
}

type RoleRowProps = {
  role: RoleSetting;
  settings: SettingsStatus;
  models: readonly ModelChoice[];
  isBusy: boolean;
  onPick: (command: string, key: string) => void;
};

function RoleRow({ role, settings, models, isBusy, onPick }: RoleRowProps): ReactNode {
  const model = idOfModel(models, orDefault(role.model));
  const effort = orDefault(role.effort);
  const ids = models.map((entry: ModelChoice): string => entry.id);
  const offered = withStoredChoice([...ids, ...(role.reader ? settings.readers : [])], model);
  const efforts = withStoredChoice(modelNamed(models, model)?.efforts ?? settings.efforts, effort);
  return (
    <tr>
      <td>
        {role.subagent ? role.name : roleName(role.name)}
        {role.subagent && <small> subagent</small>}
      </td>
      <td>
        <select
          aria-label={`${role.name} model`}
          value={model}
          disabled={isBusy}
          onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
            onPick(settingsLine(role.name, event.target.value, effort), role.name)
          }
        >
          <option value="default">default</option>
          {offered.map(
            (id: string): ReactNode => (
              <option key={id} value={id}>
                {nameOfModel(models, id)}
              </option>
            ),
          )}
        </select>
      </td>
      <td>
        <select
          aria-label={`${role.name} effort`}
          value={effort}
          disabled={isBusy || model === "default"}
          title={model === "default" ? "Pick a model first" : ""}
          onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
            onPick(settingsLine(role.name, model, event.target.value), role.name)
          }
        >
          <option value="default">default</option>
          {efforts.map(
            (name: string): ReactNode => (
              <option key={name} value={name}>
                {name}
              </option>
            ),
          )}
        </select>
      </td>
    </tr>
  );
}

export default function Models({ onFlows }: { onFlows: () => void }): ReactNode {
  const { data, error, loading, load } = useResource<SettingsStatus>("/api/settings");
  const { busy, reply, run } = useRun("/api/settings", load);
  const { models } = useModels();
  const isBusy = !!busy;
  const pickRole = (command: string, key: string): void => void run(command, key);
  const pickSetting = (command: string, key: string): void => {
    const done = run(command, key);
    if (key === "flows") void done.then(onFlows);
  };
  return (
    <div className="tab">
      {data && (
        <>
          <p className="note">
            Default: the composer's model. The list is Claude Code's own. OpenAI and Google:
            read-only roles only.
          </p>
          <table className="grid models">
            <thead>
              <tr>
                <th>Role</th>
                <th>Model</th>
                <th>Effort</th>
              </tr>
            </thead>
            <tbody>
              {data.roles.map(
                (role: RoleSetting): ReactNode => (
                  <RoleRow
                    key={role.name}
                    role={role}
                    settings={data}
                    models={models}
                    isBusy={isBusy}
                    onPick={pickRole}
                  />
                ),
              )}
            </tbody>
          </table>
          {settingRows(data, models).map(
            (row: SettingRow): ReactNode => (
              <SettingSelect key={row.key} row={row} isBusy={isBusy} onPick={pickSetting} />
            ),
          )}
        </>
      )}
      <TabStatus error={error} loading={loading} reply={busy ? "working…" : reply} />
    </div>
  );
}
