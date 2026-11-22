import { useState } from "react";
import { DAYS, KINDS, type Kind, routineLine, type When } from "./lines";
import { TabStatus, useResource, useRun } from "./shared";
import type { RoutineStatus } from "../../src/wire.ts";
import { MODELS } from "./types";

const ROUTINE_MODELS = ["default", ...MODELS.map((m) => m.alias)];
const WHAT: Record<Kind, string> = {
  custom: "What to look at",
  cleanup: "",
  report: "How to write it (optional)",
  news: "Topic",
  memory: "",
};
const NEW: When = { every: "daily", day: "mon", time: "09:00", n: "30", unit: "m" };
const stamp = (iso: string) => (iso ? iso.slice(0, 16).replace("T", " ") : "never");
/** "due" once the slot has passed; a paused routine has none. */
const next = (r: RoutineStatus) =>
  r.paused || !r.next_run ? "none" : new Date(r.next_run) <= new Date() ? "due" : stamp(r.next_run);

/** The project's scheduled runs, and the same `/routine …` lines the chat takes: Run now, Pause or Resume,
 *  Delete, a Slack webhook (kept only in the field until sent), and a form that builds an `add` line. */
export default function Routines() {
  const { data, error, loading, load } = useResource<RoutineStatus[]>("/api/routines");
  const { busy, reply, run, label } = useRun("/api/routines", load);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [kind, setKind] = useState<Kind>("custom");
  const [when, setWhen] = useState<When>(NEW);
  const [model, setModel] = useState("default");
  const [what, setWhat] = useState("");
  const ready = (kind !== "custom" && kind !== "news") || what.trim() !== "";
  const toSlack = (id: string) => {
    const url = (urls[id] ?? "").trim();
    if (!url) return;
    setUrls((u) => ({ ...u, [id]: "" }));
    run(`/routine slack ${id} ${url}`, `slack ${id}`);
  };
  const add = async () => {
    if (ready && (await run(routineLine(kind, when, model, what), "add"))) setWhat("");
  };
  const set = (w: Partial<When>) => setWhen({ ...when, ...w });
  return (
    <div className="tab">
      {data && data.length === 0 && <p className="note">No routines yet.</p>}
      {data?.map((r) => (
        <section key={r.id} className="card">
          <h3>
            {r.id} <small>{r.kind}</small>
            {r.paused && <small>paused</small>}
          </h3>
          {r.kind !== "cleanup" && r.kind !== "memory" && <p className="note">{r.prompt}</p>}
          <dl className="facts">
            <dt>Schedule</dt>
            <dd>{r.when}</dd>
            <dt>Model</dt>
            <dd>{r.model}</dd>
            <dt>Slack</dt>
            <dd>{r.slack ? "on" : "off"}</dd>
            <dt>Last run</dt>
            <dd>{stamp(r.last_run)}</dd>
            <dt>Next run</dt>
            <dd>{next(r)}</dd>
            <dt>Cost</dt>
            <dd>${r.cost_usd.toFixed(3)}</dd>
          </dl>
          <div className="row">
            <button
              type="button"
              disabled={!!busy}
              onClick={() => run(`/routine run ${r.id}`, `run ${r.id}`)}
            >
              {label(`run ${r.id}`, "Run now")}
            </button>
            <button
              type="button"
              disabled={!!busy}
              onClick={() =>
                run(`/routine ${r.paused ? "resume" : "pause"} ${r.id}`, `pause ${r.id}`)
              }
            >
              {label(`pause ${r.id}`, r.paused ? "Resume" : "Pause")}
            </button>
            <button
              type="button"
              disabled={!!busy}
              onClick={() =>
                confirm(`Delete routine ${r.id}?`) && run(`/routine rm ${r.id}`, `rm ${r.id}`)
              }
            >
              {label(`rm ${r.id}`, "Delete")}
            </button>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              toSlack(r.id);
            }}
          >
            <input
              type="password"
              autoComplete="off"
              placeholder="Slack webhook URL"
              aria-label={`Slack webhook for ${r.id}`}
              value={urls[r.id] ?? ""}
              onChange={(e) => setUrls({ ...urls, [r.id]: e.target.value })}
            />
            <button type="submit" disabled={!!busy}>
              {label(`slack ${r.id}`, "Set Slack")}
            </button>
            {r.slack && (
              <button
                type="button"
                disabled={!!busy}
                onClick={() => run(`/routine slack ${r.id} off`, `slack ${r.id}`)}
              >
                Off
              </button>
            )}
          </form>
        </section>
      ))}
      {data && (
        <section className="card">
          <h3>Add routine</h3>
          <form
            className="add"
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <select
              aria-label="Kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as Kind)}
            >
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
            <select
              aria-label="Schedule"
              value={when.every}
              onChange={(e) => set({ every: e.target.value as When["every"] })}
            >
              <option value="daily">daily</option>
              <option value="weekly">weekly</option>
              <option value="every">every</option>
            </select>
            {when.every === "weekly" && (
              <select
                aria-label="Day"
                value={when.day}
                onChange={(e) => set({ day: e.target.value })}
              >
                {DAYS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            )}
            {when.every === "every" ? (
              <>
                <input
                  type="number"
                  min={1}
                  aria-label="Every"
                  value={when.n}
                  onChange={(e) => set({ n: e.target.value })}
                />
                <select
                  aria-label="Unit"
                  value={when.unit}
                  onChange={(e) => set({ unit: e.target.value as When["unit"] })}
                >
                  <option value="m">minutes</option>
                  <option value="h">hours</option>
                </select>
              </>
            ) : (
              <input
                type="time"
                aria-label="Time"
                value={when.time}
                onChange={(e) => set({ time: e.target.value })}
              />
            )}
            <select aria-label="Model" value={model} onChange={(e) => setModel(e.target.value)}>
              {ROUTINE_MODELS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            {WHAT[kind] && (
              <input
                aria-label={WHAT[kind]}
                placeholder={WHAT[kind]}
                value={what}
                onChange={(e) => setWhat(e.target.value)}
              />
            )}
            <button className="primary" type="submit" disabled={!!busy || !ready}>
              {label("add", "Add")}
            </button>
          </form>
        </section>
      )}
      <TabStatus error={error} loading={loading} reply={reply} />
    </div>
  );
}
