import { useState } from "react";
import type { McpServerView, McpStatus } from "../../../src/core/wire.ts";
import { TabStatus, useResource, useRun } from "../shared.tsx";
import FieldForm from "./FieldForm.tsx";

/** What a server is for, in words: its roles and whether a read-only role may have it. */
function forWhom(s: McpServerView): string {
  const roles = s.roles === "all" ? "every role that writes" : s.roles.join(", ");
  return s.reads ? `${roles}, and read-only roles` : roles;
}

/** One server: switch, roles, reads, secret (headers or environment) and drop. The value of the secret goes in through `/secret set` (POST /api/secrets) and is never shown again. */
function Server(p: {
  s: McpServerView;
  busy: string;
  run: (command: string, key?: string) => Promise<boolean>;
  label: (key: string, text: string) => string;
  keep: ReturnType<typeof useRun>;
}) {
  const { s, busy, run, label, keep } = p;
  const kind = s.type === "stdio" ? "Environment" : "Headers";
  return (
    <li>
      <span>
        {s.name} <small>{s.on ? "on" : "off"}</small>
      </span>
      <small>
        <code>{s.type}</code> {s.target}
      </small>
      <small>For {forWhom(s)}.</small>
      <small>
        {kind} {s.secret_set ? "set" : "not set"} · <code>{s.secret}</code>
      </small>
      <div>
        <button
          type="button"
          disabled={!!busy}
          onClick={() => run(`/mcp ${s.on ? "off" : "on"} ${s.name}`, `toggle ${s.name}`)}
        >
          {label(`toggle ${s.name}`, s.on ? "Turn off" : "Turn on")}
        </button>
        <button
          type="button"
          disabled={!!busy}
          onClick={() => run(`/mcp reads ${s.name} ${s.reads ? "off" : "on"}`, `reads ${s.name}`)}
        >
          {label(`reads ${s.name}`, s.reads ? "Not read-only" : "It only reads")}
        </button>
        <button
          type="button"
          disabled={!!busy}
          onClick={() =>
            confirm(`Drop ${s.name} and its ${kind.toLowerCase()}?`) &&
            run(`/mcp drop ${s.name}`, `drop ${s.name}`)
          }
        >
          {label(`drop ${s.name}`, "Drop")}
        </button>
      </div>
      <FieldForm
        fields={[
          { label: `Roles of ${s.name}`, placeholder: "software-engineer, ui-engineer or all" },
        ]}
        submit={label(`roles ${s.name}`, "Set roles")}
        busy={!!busy}
        send={([roles]) =>
          run(
            `/mcp roles ${s.name} ${roles
              .split(/[\s,]+/)
              .filter(Boolean)
              .join(",")}`,
            `roles ${s.name}`,
          )
        }
      />
      <FieldForm
        fields={[
          {
            label: `${kind} of ${s.name} (JSON)`,
            placeholder: s.type === "stdio" ? '{"API_KEY": "…"}' : '{"Authorization": "Bearer …"}',
            type: "password",
          },
        ]}
        submit={keep.label(`set ${s.secret}`, s.secret_set ? "Replace" : "Keep")}
        busy={!!keep.busy}
        send={([value]) => keep.run(`/secret set ${s.secret} ${value}`, `set ${s.secret}`)}
      >
        {s.secret_set && (
          <button
            type="button"
            disabled={!!keep.busy}
            onClick={() => keep.run(`/secret drop ${s.secret}`, `drop ${s.secret}`)}
          >
            {keep.label(`drop ${s.secret}`, `Drop ${kind.toLowerCase()}`)}
          </button>
        )}
      </FieldForm>
    </li>
  );
}

/** Your own MCP servers for the agents (Settings › Connections): list, add, switch, roles, drop. Headers and environments
 *  are secrets: they go in through POST /api/secrets under a name the card shows (also listed in Keys & tokens once set). */
export default function McpCard() {
  const { data, error, loading, load } = useResource<McpStatus>("/api/mcp", 2000);
  const { busy, reply, run, label } = useRun("/api/mcp", load);
  const keep = useRun("/api/secrets", load);
  const [sse, setSse] = useState(false);
  return (
    <section className="card">
      <h3>
        MCP servers{" "}
        {data && (
          <small>
            {data.servers.length} of {data.limit}
          </small>
        )}
      </h3>
      {data && (
        <>
          <p className="note">
            Tool servers of your own for the agents: a program luxebots starts, or an address it
            calls. Only Claude's agents get them (not a role on a Codex or Antigravity model), the
            roles you name, and never a guest in a chat app. Their tools wait for your OK as the
            approval mode says, and a change applies from the next run. A server that only reads may
            also go to roles that only read.
          </p>
          <ul className="card-list">
            {data.servers.length === 0 && <li className="none">No MCP servers yet.</li>}
            {data.servers.map((s) => (
              <Server
                key={s.name}
                s={s}
                busy={busy || keep.busy}
                run={run}
                label={label}
                keep={keep}
              />
            ))}
          </ul>
          <h4>Add a program</h4>
          <FieldForm
            fields={[
              { label: "Name", placeholder: "Name (a-z, 0-9, _ -)" },
              { label: "Command and arguments", placeholder: "npx -y @acme/files /path" },
            ]}
            submit={label("add local", "Add")}
            busy={!!busy}
            send={([name, command]) => run(`/mcp add ${name} ${command}`, "add local")}
          />
          <h4>Add an address</h4>
          <FieldForm
            fields={[
              { label: "Name of the address", placeholder: "Name (a-z, 0-9, _ -)" },
              { label: "Address", placeholder: "https://example.com/mcp" },
            ]}
            submit={label("add remote", "Add")}
            busy={!!busy}
            send={([name, url]) =>
              run(`/mcp add ${name} --url ${url}${sse ? " --sse" : ""}`, "add remote")
            }
          >
            <label>
              <input type="checkbox" checked={sse} onChange={(e) => setSse(e.target.checked)} /> SSE
            </label>
          </FieldForm>
        </>
      )}
      <TabStatus error={error} loading={loading} reply={reply || keep.reply} />
    </section>
  );
}
