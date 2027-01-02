import { mkdirSync } from "node:fs";
import path from "node:path";
import { AntigravityBrain, googleRoute } from "../brains/antigravity.ts";
import { ClaudeAuth } from "../brains/auth.ts";
import { type Brain, ByModel } from "../brains/brain.ts";
import { ClaudeBrain } from "../brains/claude.ts";
import { ClaudeModels } from "../brains/claude_models.ts";
import { CodexBrain, openaiRoute } from "../brains/codex.ts";
import { Meter, Metered } from "../brains/meter.ts";
import type { Toolkit } from "../core/domain.ts";
import { GitConfig } from "../core/git_config.ts";
import { homeDir } from "../core/home.ts";
import { McpConfig } from "../core/mcp.ts";
import { MobileDevices } from "../core/mobile.ts";
import { luxebotsView, ownRelease } from "../core/release.ts";
import { Secrets } from "../core/secrets.ts";
import { DEFAULT_PARALLEL, type RemoteConfig, Settings } from "../core/settings.ts";
import type { Users } from "../core/users.ts";
import type { LuxebotsView } from "../core/wire.ts";
import { INBOX_CHAT, Inbox } from "../mail/inbox.ts";
import { Slots } from "../std/aio.ts";
import { MachineUsage } from "../std/processes.ts";
import type { ChatBridge } from "./chat_apps/chat_bridge.ts";
import { DiscordChat } from "./chat_apps/discord_chat.ts";
import type { Hub } from "./chat_apps/hub.ts";
import { SlackChat } from "./chat_apps/slack_chat.ts";
import { TelegramChat } from "./chat_apps/telegram_chat.ts";
import { EditorEndpoint } from "./editor/endpoint.ts";
import { type EditorTools, NO_TOOLS } from "./editor/tools.ts";
import type { RemotePolicy } from "./http.ts";
import { LocalAccess } from "./local_access.ts";
import type { Project, Shared } from "./project.ts";
import { Projects } from "./projects.ts";
import { type App, type AppOptions, createApp } from "./server.ts";

type Bridge = ChatBridge<string | number>;

export interface Personal {
  readonly repo: string;
  readonly inbox: ((note: (text: string) => void, brain: Brain) => Inbox) | null;
  readonly bots: ((hub: Hub) => Bridge[]) | null;
  readonly git: GitConfig | null;
  readonly mcp: McpConfig | null;
  readonly mobile?: MobileDevices | null;
}

export interface Parts {
  readonly auth: ClaudeAuth;
  readonly brain: Brain;
  readonly users: Users | null;
  readonly personal: Personal | null;
  readonly bots?: (hub: Hub) => Bridge[];
  readonly editorTools?: EditorTools;
  readonly secrets?: Secrets;
  readonly access?: LocalAccess;
  readonly luxebots?: () => LuxebotsView;
  readonly models?: ClaudeModels;
  readonly remoteOrigins?: readonly string[];
}

export interface Composed {
  readonly app: App;
  readonly projects: Projects;
}

export type ComposeOptions = Pick<AppOptions, "period" | "light" | "remote">;

export function effectiveRemote(saved: RemoteConfig, extra: readonly string[]): RemoteConfig {
  if (extra.length === 0) return saved;
  return { on: true, origins: [...new Set([...(saved.on ? saved.origins : []), ...extra])] };
}

interface Install {
  readonly nothing: Toolkit | null;
  readonly defaultParallel: number;
  readonly usage: MachineUsage | null;
  readonly hubAccess: Pick<Hub, "serverUser" | "noToolsKit">;
  readonly isAdmin: (name: string) => boolean;
  readonly appAccess: Pick<AppOptions, "keyholders">;
}

function companyInstall(users: Users): Install {
  return {
    nothing: NO_TOOLS,
    defaultParallel: Number.POSITIVE_INFINITY,
    usage: null,
    hubAccess: {
      serverUser: (name: string) => users.all().find((user) => user.name === name) ?? null,
      noToolsKit: NO_TOOLS,
    },
    isAdmin: (name: string) => users.all().some((user) => user.name === name && user.admin),
    appAccess: { keyholders: users },
  };
}

function personalInstall(access: LocalAccess): Install {
  return {
    nothing: null,
    defaultParallel: DEFAULT_PARALLEL,
    usage: new MachineUsage(),
    hubAccess: {},
    isAdmin: () => false,
    appAccess: { keyholders: access },
  };
}

interface HubDependencies {
  readonly projects: Projects;
  readonly install: Install;
  readonly auth: ClaudeAuth;
}

function hubOf({ projects, install, auth }: HubDependencies): Hub {
  const chosenByUser = new Map<string, string>();
  const currentProject = (user: string = ""): Project => {
    if (projects.remote) return projects.shownTo(user);
    const chosen: string | undefined = chosenByUser.get(user);
    const isListed: boolean = chosen !== undefined && projects.workspacesOf(user).includes(chosen);
    return projects.projectOf(user, isListed ? (chosen ?? null) : null);
  };
  return {
    currentProject,
    projects: (): Project[] => projects.builtProjects(),
    command: async (
      project: Project,
      text: string,
      chat: string,
      options?: { admin?: boolean },
    ): Promise<void> => {
      await project.commands.run(text, {
        chat,
        kit: install.nothing,
        admin: options?.admin ?? true,
        via: "app",
      });
    },
    knownRepos: (user: string = ""): string[] => projects.workspacesOf(user),
    switchRepo: (workspace: string, user: string = ""): void => {
      chosenByUser.set(user, workspace);
      projects.showInWebUi(projects.projectOf(user, workspace));
    },
    loggedIn: () => auth.loggedIn(),
    changed: () => projects.connectionsChanged(install.isAdmin),
    ...install.hubAccess,
  };
}

function remotePolicyOf(
  parts: Parts,
  options: ComposeOptions,
  settings: Settings,
): RemotePolicy | undefined {
  if (parts.users !== null) return undefined;
  const extraOrigins: readonly string[] = parts.remoteOrigins ?? [];
  return options.remote ?? ((): RemoteConfig => effectiveRemote(settings.remote(), extraOrigins));
}

export function compose(parts: Parts, options: ComposeOptions = {}): Composed {
  const { auth, users, personal, editorTools } = parts;
  const secrets: Secrets = parts.secrets ?? Secrets.inHome(homeDir());
  const install: Install = users
    ? companyInstall(users)
    : personalInstall(parts.access ?? LocalAccess.inStore(secrets));
  const settings: Settings = new Settings(path.join(homeDir(), "settings.json"));
  const meter: Meter = new Meter({
    file: path.join(homeDir(), "spend.json"),
    daily: (): number | null => settings.dailyLimit(),
  });
  const brain: Brain = new Metered(parts.brain, meter);
  const inbox: Inbox | null =
    personal?.inbox?.((text) => projects.shownTo("").channels.alert(INBOX_CHAT, text), brain) ??
    null;
  const apps = new Map<string, Bridge>();
  const luxebots: () => LuxebotsView = parts.luxebots ?? ((): LuxebotsView => luxebotsView());
  const remotePolicy: RemotePolicy | undefined = remotePolicyOf(parts, options, settings);
  const shared: Shared = {
    auth,
    inbox,
    git: personal?.git ?? null,
    mcp: personal?.mcp ?? null,
    mobile: personal?.mobile ?? null,
    remotePolicy,
    secrets,
    apps,
    nothing: install.nothing,
    editorKit: (chat: string) => editor.toolkitOf(chat),
    slots: new Slots(() => settings.parallel() ?? install.defaultParallel),
    meter,
    models: parts.models ?? new ClaudeModels(auth),
    usage: install.usage,
    luxebots,
  };
  const projects: Projects = new Projects(brain, shared, personal?.repo ?? null);
  const botFactory: ((hub: Hub) => Bridge[]) | null = parts.bots ?? personal?.bots ?? null;
  for (const bridge of botFactory?.(hubOf({ projects, install, auth })) ?? []) {
    apps.set(bridge.name, bridge);
  }
  const editor: EditorEndpoint = new EditorEndpoint(
    { projects, loggedIn: () => auth.loggedIn(), nothing: install.nothing },
    { tools: editorTools ?? "mcp" },
  );
  if (personal) projects.projectOf("", "");
  const context = { ...shared, projects };
  return {
    app: createApp(context, editor, { ...install.appAccess, ...options, remote: remotePolicy }),
    projects,
  };
}

interface Identity {
  readonly root: string;
  readonly auth: ClaudeAuth;
  readonly ledger: string;
}

function identityOf(secrets: Secrets): Identity {
  const root: string = homeDir();
  return {
    root,
    auth: new ClaudeAuth(path.join(root, "claude"), { secrets }),
    ledger: path.join(root, "session_costs.json"),
  };
}

interface PersonalBase {
  readonly root: string;
  readonly auth: ClaudeAuth;
  readonly mcp: McpConfig;
  readonly brain: Brain;
}

function personalBaseOf(secrets: Secrets): PersonalBase {
  const { root, auth, ledger } = identityOf(secrets);
  const mcp: McpConfig = new McpConfig(path.join(root, "mcp.json"), secrets);
  const claude: ClaudeBrain = new ClaudeBrain({
    env: () => auth.runEnv(),
    cli: auth.cli,
    ledger,
    mcp,
  });
  const brain: Brain = new ByModel(claude, [
    openaiRoute(new CodexBrain(secrets)),
    googleRoute(new AntigravityBrain(root, secrets)),
  ]);
  return { root, auth, mcp, brain };
}

export function serverParts(
  users: Users,
  secrets: Secrets,
  editorTools: EditorTools | undefined,
): Parts {
  const { root, auth, ledger } = identityOf(secrets);
  const claude: ClaudeBrain = new ClaudeBrain({
    env: () => auth.runEnv(),
    cli: auth.cli,
    disk: false,
    ledger,
  });
  const brain: Brain = new ByModel(claude, [openaiRoute(null), googleRoute(null)]);
  return {
    auth,
    brain,
    users,
    personal: null,
    bots: (hub: Hub) => [new SlackChat(root, hub, { secrets })],
    editorTools,
    secrets,
    luxebots: ownRelease(),
  };
}

export interface ChatPartsOptions {
  readonly secrets: Secrets;
  readonly access: LocalAccess;
  readonly repo: string;
  readonly editorTools: EditorTools | undefined;
}

export function chatParts({ secrets, access, repo, editorTools }: ChatPartsOptions): Parts {
  const { auth, mcp, brain } = personalBaseOf(secrets);
  return {
    auth,
    brain,
    users: null,
    personal: { repo, inbox: null, bots: null, git: null, mcp, mobile: null },
    editorTools,
    secrets,
    access,
  };
}

export function personalParts(secrets: Secrets, editorTools: EditorTools | undefined): Parts {
  const { root, auth, mcp, brain } = personalBaseOf(secrets);
  const repo: string = path.join(process.cwd(), "workspaces");
  mkdirSync(repo, { recursive: true });
  const personal: Personal = {
    repo,
    inbox: (note: (text: string) => void, metered: Brain) =>
      new Inbox(root, metered, note, { secrets }),
    bots: (hub: Hub) => [
      new TelegramChat(root, hub, { secrets }),
      new DiscordChat(root, hub, { secrets }),
      new SlackChat(root, hub, { secrets }),
    ],
    git: new GitConfig(path.join(root, "git.json"), { secrets }),
    mcp,
    mobile: new MobileDevices({ file: path.join(root, "mobile.json"), secrets }),
  };
  return {
    auth,
    brain,
    users: null,
    personal,
    editorTools,
    secrets,
    luxebots: ownRelease(),
  };
}
