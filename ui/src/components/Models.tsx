import { roleName } from "../format.ts";
import { money } from "../format";
import { modelNamed, nameOfModel } from "../model_pick.ts";
import { useModels } from "../useModels.ts";
import { settingsLine } from "../command_lines.ts";
import { TabStatus, useResource, useRun } from "../shared.tsx";
import type { RoleSetting, SettingsStatus } from "../../../src/core/wire.ts";
import { APPROVALS, CACHES, COSTS, DAILIES, PARALLELS } from "../types.ts";

const pick = (v: string | number | null | undefined) => String(v || "default");
/** The stored value is always a choice, even one the list no longer offers. */
const withCurrent = (list: string[], cur: string) =>
  list.includes(cur) || cur === "default" ? list : [...list, cur];

/** Per-role model and effort, and the prompt cache's lifetime: each change sends the `/settings` line the chat takes. */
export default function Models({ onFlows }: { onFlows: () => void }) {
  const { data, error, loading, load } = useResource<SettingsStatus>("/api/settings");
  const { busy, reply, run } = useRun("/api/settings", load);
  const { models: claude } = useModels();
  /** What a select holds for the stored `model`: the row of its newest for a short name (`haiku`). */
  const idOf = (model: string) => modelNamed(claude, model)?.id ?? model;
  const ids = claude.map((m) => m.id);
  const row = (r: RoleSetting, d: SettingsStatus) => {
    const model = idOf(pick(r.model));
    const effort = pick(r.effort);
    const models = withCurrent([...ids, ...(r.reader ? d.readers : [])], model);
    return (
      <tr key={r.name}>
        <td>
          {r.subagent ? r.name : roleName(r.name)}
          {r.subagent && <small> subagent</small>}
        </td>
        <td>
          <select
            aria-label={`${r.name} model`}
            value={model}
            disabled={!!busy}
            onChange={(e) => run(settingsLine(r.name, e.target.value, effort), r.name)}
          >
            <option value="default">default</option>
            {models.map((m) => (
              <option key={m} value={m}>
                {nameOfModel(claude, m)}
              </option>
            ))}
          </select>
        </td>
        <td>
          <select
            aria-label={`${r.name} effort`}
            value={effort}
            disabled={!!busy || model === "default"}
            title={model === "default" ? "Pick a model first" : ""}
            onChange={(e) => run(settingsLine(r.name, model, e.target.value), r.name)}
          >
            <option value="default">default</option>
            {withCurrent(modelNamed(claude, model)?.efforts ?? d.efforts, effort).map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
        </td>
      </tr>
    );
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
            <tbody>{data.roles.map((r) => row(r, data))}</tbody>
          </table>
          <label className="inline">
            Cache
            <select
              aria-label="Prompt cache lifetime"
              value={pick(data.cache)}
              disabled={!!busy}
              onChange={(e) => run(`/settings cache ${e.target.value}`, "cache")}
            >
              {withCurrent(CACHES, pick(data.cache)).map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <small>how long a conversation stays cached</small>
          </label>
          <label className="inline">
            Feature flow
            <select
              aria-label="Feature flow"
              value={data.flows ? "on" : "off"}
              disabled={!!busy}
              onChange={(e) => void run(`/settings flows ${e.target.value}`, "flows").then(onFlows)}
            >
              <option value="off">off</option>
              <option value="on">on</option>
            </select>
            <small>spec, plan, code, review behind your gates; off pauses old features</small>
          </label>
          <label className="inline">
            Feature cost
            <select
              aria-label="Feature cost limit"
              value={pick(data.cost)}
              disabled={!!busy}
              onChange={(e) => run(`/settings cost ${e.target.value}`, "cost")}
            >
              {withCurrent(COSTS, pick(data.cost)).map((c) => (
                <option key={c} value={c}>
                  {c === "default" ? "default ($50)" : `$${c}`}
                </option>
              ))}
            </select>
            <small>a feature that costs more halts, until you retry it</small>
          </label>
          <label className="inline">
            Daily budget
            <select
              aria-label="Daily budget"
              value={String(data.daily ?? "off")}
              disabled={!!busy}
              onChange={(e) => run(`/settings daily ${e.target.value}`, "daily")}
            >
              <option value="off">no limit</option>
              {withCurrent(DAILIES, String(data.daily ?? DAILIES[0])).map((c) => (
                <option key={c} value={c}>
                  ${c}
                </option>
              ))}
            </select>
            <small>
              all agents together; {money(data.spent_today, 2)} today. Over it features wait until
              tomorrow, chats are refused
            </small>
          </label>
          <label className="inline">
            Agents at once
            <select
              aria-label="Agents at once"
              value={pick(data.parallel)}
              disabled={!!busy}
              onChange={(e) => run(`/settings parallel ${e.target.value}`, "parallel")}
            >
              {withCurrent(PARALLELS, pick(data.parallel)).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <small>features wait their turn; a chat takes a place but never waits</small>
          </label>
          <label className="inline">
            Tool approval
            <select
              aria-label="Tool approval"
              value={data.approval}
              disabled={!!busy}
              onChange={(e) => run(`/settings approval ${e.target.value}`, "approval")}
            >
              {APPROVALS.map((a) => (
                <option key={a.mode} value={a.mode}>
                  {a.name}
                </option>
              ))}
            </select>
            <small>
              for a task of one agent; a whole team runs its commands without asking, between the
              steps you approve
            </small>
          </label>
          <label className="inline">
            Watchdog
            <select
              aria-label="Watchdog"
              value={idOf(data.watchdog ?? "off")}
              disabled={!!busy}
              onChange={(e) =>
                run(
                  e.target.value === "off"
                    ? "/settings watchdog off"
                    : `/settings watchdog on ${e.target.value}`,
                  "watchdog",
                )
              }
            >
              <option value="off">off</option>
              {(data.watchdog ? withCurrent(ids, idOf(data.watchdog)) : ids).map((m) => (
                <option key={m} value={m}>
                  {nameOfModel(claude, m)}
                </option>
              ))}
            </select>
            <small>a cheap model reviews each turn as it runs and warns you</small>
          </label>
        </>
      )}
      <TabStatus error={error} loading={loading} reply={busy ? "working…" : reply} />
    </div>
  );
}
