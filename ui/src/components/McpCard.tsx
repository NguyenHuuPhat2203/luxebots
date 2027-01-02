import { type ReactNode, useState, type ChangeEvent } from "react";
import type { McpServerView, McpStatus } from "../../../src/core/wire.ts";
import { type CardAction, TabStatus, useCard, useRun } from "../shared.tsx";
import CommandButton from "./CommandButton.tsx";
import FieldForm from "./FieldForm.tsx";
import { commandLine } from "../command_lines.ts";

function audienceOf(server: McpServerView): string {
  const roles = server.roles === "all" ? "every role that writes" : server.roles.join(", ");
  return server.reads ? `${roles}, and read-only roles` : roles;
}

const secretKindOf = (server: McpServerView): string =>
  server.type === "stdio" ? "Environment" : "Headers";

type McpServerRowProps = {
  server: McpServerView;
  isBusy: boolean;
  commands: CardAction;
  secretCommands: CardAction;
};

function McpServerRow({ server, isBusy, commands, secretCommands }: McpServerRowProps): ReactNode {
  const kind = secretKindOf(server);
  return (
    <li>
      <span>
        {server.name} <small>{server.on ? "on" : "off"}</small>
      </span>
      <small>
        <code>{server.type}</code> {server.target}
      </small>
      <small>For {audienceOf(server)}.</small>
      <small>
        {kind} {server.secretSet ? "set" : "not set"} · <code>{server.secret}</code>
      </small>
      <ServerSwitches server={server} isBusy={isBusy} commands={commands} />
      <RolesForm server={server} isBusy={isBusy} commands={commands} />
      <SecretForm server={server} secretCommands={secretCommands} />
    </li>
  );
}

type ServerCommandsProps = { server: McpServerView; isBusy: boolean; commands: CardAction };

function ServerSwitches({ server, isBusy, commands }: ServerCommandsProps): ReactNode {
  const { name, on: isOn, reads } = server;
  return (
    <div>
      <CommandButton
        action={commands}
        command={commandLine("/mcp", isOn ? "off" : "on", name)}
        commandKey={`toggle ${name}`}
        text={isOn ? "Turn off" : "Turn on"}
        isDisabled={isBusy}
      />
      <CommandButton
        action={commands}
        command={commandLine("/mcp", "reads", name, reads ? "off" : "on")}
        commandKey={`reads ${name}`}
        text={reads ? "Not read-only" : "It only reads"}
        isDisabled={isBusy}
      />
      <CommandButton
        action={commands}
        command={commandLine("/mcp", "drop", name)}
        commandKey={`drop ${name}`}
        text="Drop"
        confirmText={`Drop ${name} and its ${secretKindOf(server).toLowerCase()}?`}
        isDisabled={isBusy}
      />
    </div>
  );
}

const rolesList = (typed: string): string =>
  typed
    .split(/[\s,]+/)
    .filter(Boolean)
    .join(",");

function RolesForm({ server, isBusy, commands }: ServerCommandsProps): ReactNode {
  const key = `roles ${server.name}`;
  return (
    <FieldForm
      fields={[
        { label: `Roles of ${server.name}`, placeholder: "software-engineer, ui-engineer or all" },
      ]}
      submit={commands.label(key, "Set roles")}
      busy={isBusy}
      send={([roles]: string[]): Promise<boolean> =>
        commands.run(commandLine("/mcp", "roles", server.name, rolesList(roles)), key)
      }
    />
  );
}

type SecretFormProps = { server: McpServerView; secretCommands: CardAction };

function SecretForm({ server, secretCommands }: SecretFormProps): ReactNode {
  const { name, secret, secretSet, type } = server;
  const kind = secretKindOf(server);
  return (
    <FieldForm
      fields={[
        {
          label: `${kind} of ${name} (JSON)`,
          placeholder: type === "stdio" ? '{"API_KEY": "…"}' : '{"Authorization": "Bearer …"}',
          type: "password",
        },
      ]}
      submit={secretCommands.label(`set ${secret}`, secretSet ? "Replace" : "Keep")}
      busy={!!secretCommands.busy}
      send={([value]: string[]): Promise<boolean> =>
        secretCommands.run(commandLine("/secret", "set", secret, value), `set ${secret}`)
      }
    >
      {secretSet && (
        <CommandButton
          action={secretCommands}
          command={commandLine("/secret", "drop", secret)}
          commandKey={`drop ${secret}`}
          text={`Drop ${kind.toLowerCase()}`}
        />
      )}
    </FieldForm>
  );
}

export default function McpCard(): ReactNode {
  const { props, data, error, gone, loading, load } = useCard<McpStatus>("/api/mcp");
  const commands = useRun("/api/mcp", load);
  const secretCommands = useRun("/api/secrets", load);
  if (gone) return null;
  return (
    <details className="card" {...props}>
      <summary>
        <h3>
          MCP servers{" "}
          {data && (
            <small>
              {data.servers.length} of {data.limit}
            </small>
          )}
        </h3>
      </summary>
      {data && <McpServers data={data} commands={commands} secretCommands={secretCommands} />}
      <TabStatus error={error} loading={loading} reply={commands.reply || secretCommands.reply} />
    </details>
  );
}

type McpServersProps = { data: McpStatus; commands: CardAction; secretCommands: CardAction };

function McpServers({ data, commands, secretCommands }: McpServersProps): ReactNode {
  const isBusy = !!(commands.busy || secretCommands.busy);
  return (
    <>
      <p className="note">
        Tool servers for Claude's agents in the roles you name (never a chat app's guest): a program
        luxebots starts, or an address. Their tools follow the approval mode; a change applies from
        the next run.
      </p>
      <ul className="card-list">
        {data.servers.length === 0 && <li className="none">No MCP servers yet.</li>}
        {data.servers.map(
          (server: McpServerView): ReactNode => (
            <McpServerRow
              key={server.name}
              server={server}
              isBusy={isBusy}
              commands={commands}
              secretCommands={secretCommands}
            />
          ),
        )}
      </ul>
      <AddServers commands={commands} />
    </>
  );
}

function AddServers({ commands }: { commands: CardAction }): ReactNode {
  const { busy, run, label } = commands;
  const [isSse, setIsSse] = useState(false);
  return (
    <>
      <h4>Add a program</h4>
      <FieldForm
        fields={[
          { label: "Name", placeholder: "Name (a-z, 0-9, _ -)" },
          { label: "Command and arguments", placeholder: "npx -y @acme/files /path" },
        ]}
        submit={label("add local", "Add")}
        busy={!!busy}
        send={([name, command]: string[]): Promise<boolean> =>
          run(commandLine("/mcp", "add", name, command), "add local")
        }
      />
      <h4>Add an address</h4>
      <FieldForm
        fields={[
          { label: "Name of the address", placeholder: "Name (a-z, 0-9, _ -)" },
          { label: "Address", placeholder: "https://example.com/mcp" },
        ]}
        submit={label("add remote", "Add")}
        busy={!!busy}
        send={([name, url]: string[]): Promise<boolean> =>
          run(commandLine("/mcp", "add", name, "--url", url, isSse ? "--sse" : ""), "add remote")
        }
      >
        <label>
          <input
            type="checkbox"
            checked={isSse}
            onChange={(event: ChangeEvent<HTMLInputElement>): void =>
              setIsSse(event.target.checked)
            }
          />{" "}
          SSE
        </label>
      </FieldForm>
    </>
  );
}
