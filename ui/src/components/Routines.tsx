import { type FormEvent, type ReactNode, useState, type ChangeEvent } from "react";
import type { RoutineStatus } from "../../../src/core/wire.ts";
import { commandLine, DAYS, KINDS, type Kind, routineLine, type When } from "../command_lines.ts";
import { money } from "../format.ts";
import { type CardAction, TabStatus, useResource, useRun } from "../shared.tsx";
import { ALIASES } from "../types.ts";
import FieldForm from "./FieldForm.tsx";

type KindField = { label: string; isRequired: boolean };

const ROUTINE_MODELS: readonly string[] = ["default", ...ALIASES];
const KIND_FIELD: Record<Kind, KindField | null> = {
  custom: { label: "What to look at", isRequired: true },
  cleanup: null,
  report: { label: "How to write it (optional)", isRequired: false },
  news: { label: "Topic", isRequired: true },
  memory: null,
};
const DEFAULT_SCHEDULE: When = {
  every: "daily",
  day: "mon",
  time: "09:00",
  count: "30",
  unit: "m",
};
const SCHEDULE_KINDS: readonly When["every"][] = ["daily", "weekly", "every"];
const INTERVAL_UNITS: readonly { unit: When["unit"]; label: string }[] = [
  { unit: "m", label: "minutes" },
  { unit: "h", label: "hours" },
];
const ISO_MINUTE_LENGTH: number = "2000-01-01T00:00".length;

function isoMinute(iso: string): string {
  return iso ? iso.slice(0, ISO_MINUTE_LENGTH).replace("T", " ") : "never";
}

function nextRunText({ paused, nextRun }: RoutineStatus): string {
  if (paused || !nextRun) return "none";
  return new Date(nextRun) <= new Date() ? "due" : isoMinute(nextRun);
}

export default function Routines(): ReactNode {
  const { data, error, loading, load } = useResource<RoutineStatus[]>("/api/routines");
  const action = useRun("/api/routines", load);
  return (
    <div className="tab">
      {data && data.length === 0 && <p className="note">No routines yet.</p>}
      {data?.map(
        (routine): ReactNode => (
          <RoutineCard key={routine.id} routine={routine} action={action} />
        ),
      )}
      {data && <AddRoutineCard action={action} />}
      <TabStatus error={error} loading={loading} reply={action.reply} />
    </div>
  );
}

type RoutineCardProps = { routine: RoutineStatus; action: CardAction };

function RoutineCard({ routine, action }: RoutineCardProps): ReactNode {
  return (
    <section className="card">
      <h3>
        {routine.id} <small>{routine.kind}</small>
        {routine.paused && <small>paused</small>}
      </h3>
      {KIND_FIELD[routine.kind] !== null && <p className="note">{routine.prompt}</p>}
      <dl className="facts">
        <dt>Schedule</dt>
        <dd>{routine.when}</dd>
        <dt>Model</dt>
        <dd>{routine.model}</dd>
        <dt>Slack</dt>
        <dd>{routine.slack ? "on" : "off"}</dd>
        <dt>Last run</dt>
        <dd>{isoMinute(routine.lastRun)}</dd>
        <dt>Next run</dt>
        <dd>{nextRunText(routine)}</dd>
        <dt>Cost</dt>
        <dd>{money(routine.costUsd, 3)}</dd>
      </dl>
      <RoutineButtons routine={routine} action={action} />
      <SlackForm routine={routine} action={action} />
    </section>
  );
}

function RoutineButtons({ routine, action }: RoutineCardProps): ReactNode {
  const { busy, run, label } = action;
  const { id, paused } = routine;
  const deleteRoutine = (): void => {
    if (confirm(`Delete routine ${id}?`)) void run(commandLine("/routine", "rm", id), `rm ${id}`);
  };
  return (
    <div className="row">
      <button
        type="button"
        disabled={!!busy}
        onClick={(): void => void run(commandLine("/routine", "run", id), `run ${id}`)}
      >
        {label(`run ${id}`, "Run now")}
      </button>
      <button
        type="button"
        disabled={!!busy}
        onClick={(): void =>
          void run(commandLine("/routine", paused ? "resume" : "pause", id), `pause ${id}`)
        }
      >
        {label(`pause ${id}`, paused ? "Resume" : "Pause")}
      </button>
      <button type="button" disabled={!!busy} onClick={deleteRoutine}>
        {label(`rm ${id}`, "Delete")}
      </button>
    </div>
  );
}

function SlackForm({ routine, action }: RoutineCardProps): ReactNode {
  const { busy, run, label } = action;
  const { id, slack } = routine;
  return (
    <FieldForm
      fields={[
        {
          label: `Slack webhook for ${id}`,
          placeholder: "Slack webhook URL",
          type: "password",
        },
      ]}
      submit={label(`slack ${id}`, "Set Slack")}
      busy={!!busy}
      send={([url]: string[]): Promise<boolean> =>
        run(commandLine("/routine", "slack", id, url), `slack ${id}`)
      }
    >
      {slack && (
        <button
          type="button"
          disabled={!!busy}
          onClick={(): void => void run(commandLine("/routine", "slack", id, "off"), `slack ${id}`)}
        >
          Off
        </button>
      )}
    </FieldForm>
  );
}

function AddRoutineCard({ action }: { action: CardAction }): ReactNode {
  const { busy, run, label } = action;
  const [kind, setKind] = useState<Kind>("custom");
  const [when, setWhen] = useState<When>(DEFAULT_SCHEDULE);
  const [model, setModel] = useState("default");
  const [prompt, setPrompt] = useState("");
  const field = KIND_FIELD[kind];
  const isReady = !field?.isRequired || prompt.trim() !== "";
  const add = async (): Promise<void> => {
    if (isReady && (await run(routineLine(kind, when, model, prompt), "add"))) setPrompt("");
  };
  const chooseKind = (value: string): void => setKind(KINDS.find((k) => k === value) ?? kind);
  return (
    <section className="card">
      <h3>Add routine</h3>
      <form
        className="add"
        onSubmit={(event: FormEvent): void => {
          event.preventDefault();
          void add();
        }}
      >
        <select
          aria-label="Kind"
          value={kind}
          onChange={(event: ChangeEvent<HTMLSelectElement>): void => chooseKind(event.target.value)}
        >
          {KINDS.map(
            (option): ReactNode => (
              <option key={option} value={option}>
                {option}
              </option>
            ),
          )}
        </select>
        <ScheduleFields
          when={when}
          onChange={(change: Partial<When>): void => setWhen({ ...when, ...change })}
        />
        <select
          aria-label="Model"
          value={model}
          onChange={(event: ChangeEvent<HTMLSelectElement>): void => setModel(event.target.value)}
        >
          {ROUTINE_MODELS.map(
            (option): ReactNode => (
              <option key={option} value={option}>
                {option}
              </option>
            ),
          )}
        </select>
        {field && (
          <input
            aria-label={field.label}
            placeholder={field.label}
            value={prompt}
            onChange={(event: ChangeEvent<HTMLInputElement>): void => setPrompt(event.target.value)}
          />
        )}
        <button className="primary" type="submit" disabled={!!busy || !isReady}>
          {label("add", "Add")}
        </button>
      </form>
    </section>
  );
}

type ScheduleFieldsProps = { when: When; onChange: (change: Partial<When>) => void };

function ScheduleFields({ when, onChange }: ScheduleFieldsProps): ReactNode {
  return (
    <>
      <select
        aria-label="Schedule"
        value={when.every}
        onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
          onChange({ every: SCHEDULE_KINDS.find((every) => every === event.target.value) })
        }
      >
        {SCHEDULE_KINDS.map(
          (every): ReactNode => (
            <option key={every} value={every}>
              {every}
            </option>
          ),
        )}
      </select>
      {when.every === "weekly" && (
        <select
          aria-label="Day"
          value={when.day}
          onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
            onChange({ day: event.target.value })
          }
        >
          {DAYS.map(
            (day): ReactNode => (
              <option key={day} value={day}>
                {day}
              </option>
            ),
          )}
        </select>
      )}
      {when.every === "every" ? (
        <IntervalFields when={when} onChange={onChange} />
      ) : (
        <input
          type="time"
          aria-label="Time"
          value={when.time}
          onChange={(event: ChangeEvent<HTMLInputElement>): void =>
            onChange({ time: event.target.value })
          }
        />
      )}
    </>
  );
}

function IntervalFields({ when, onChange }: ScheduleFieldsProps): ReactNode {
  return (
    <>
      <input
        type="number"
        min={1}
        aria-label="Every"
        value={when.count}
        onChange={(event: ChangeEvent<HTMLInputElement>): void =>
          onChange({ count: event.target.value })
        }
      />
      <select
        aria-label="Unit"
        value={when.unit}
        onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
          onChange({ unit: event.target.value === "h" ? "h" : "m" })
        }
      >
        {INTERVAL_UNITS.map(
          ({ unit, label }): ReactNode => (
            <option key={unit} value={unit}>
              {label}
            </option>
          ),
        )}
      </select>
    </>
  );
}
