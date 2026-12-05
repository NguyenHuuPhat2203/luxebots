import { settingsLine } from "../lines.ts";
import { TabStatus, useResource, useRun } from "../shared.tsx";
import type { RoleSetting, SettingsStatus } from "../../../src/core/wire.ts";
import { APPROVALS, CACHES } from "../types.ts";

const pick = (v: string | null | undefined) => v || "default";
/** The stored value is always a choice, even one the list no longer offers. */
const withCurrent = (list: string[], cur: string) =>
  list.includes(cur) || cur === "default" ? list : [...list, cur];

/** Per-role model and effort, and the prompt cache's lifetime: each change sends the `/settings` line the chat takes. */
export default function Models({ onFlows }: { onFlows: () => void }) {
  const { data, error, loading, load } = useResource<SettingsStatus>("/api/settings");
  const { busy, reply, run } = useRun("/api/settings", load);
  const row = (r: RoleSetting, d: SettingsStatus) => {
    const model = pick(r.model);
    const effort = pick(r.effort);
    const models = withCurrent([...d.models, ...(r.reader ? d.readers : [])], model);
    return (
      <tr key={r.name}>
        <td>
          {r.name}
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
                {m}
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
            {withCurrent(d.efforts, effort).map((x) => (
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
            Default means the model chosen in the composer. OpenAI and Google only read, so only
            roles that only read can use them.
          </p>
          <table className="grid">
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
            <small>how long conversations stay cached</small>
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
            <small>spec, plan, code, review, gates; old features wait while it is off</small>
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
                  {a.mode}
                </option>
              ))}
            </select>
            <small>
              the chat's developer asks you before:{" "}
              {APPROVALS.find((a) => a.mode === data.approval)?.asks}
            </small>
          </label>
          <label className="inline">
            Watchdog
            <select
              aria-label="Watchdog"
              value={data.watchdog ?? "off"}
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
              {withCurrent(data.models, data.watchdog ?? data.models[0]).map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            <small>
              a cheap reviewer reads the developer's turn as it runs: a note goes to you, a concern
              to the developer too, a blocker to your bell
            </small>
          </label>
        </>
      )}
      <TabStatus error={error} loading={loading} reply={busy ? "working…" : reply} />
    </div>
  );
}
