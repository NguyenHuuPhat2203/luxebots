import type { Project } from "../project.ts";
import type { Account, BotFile } from "./bot_file.ts";
import type { Hub } from "./hub.ts";

export type PressRight = "stranger" | "member" | "answerer";

export class BotAccess<Id extends string | number> {
  private readonly botFile: BotFile<Id>;
  private readonly hub: Hub;

  constructor(botFile: BotFile<Id>, hub: Hub) {
    this.botFile = botFile;
    this.hub = hub;
  }

  get company(): boolean {
    return this.hub.serverUser !== undefined;
  }

  allowed(id: Id): boolean {
    return this.botFile.allow.includes(id);
  }

  owns(id: Id): boolean {
    return this.botFile.owner === id;
  }

  mappedUser(id: Id): Account | null {
    return this.accountOf(String(id));
  }

  isUnmapped(id: Id): boolean {
    return this.company && this.mappedUser(id) === null;
  }

  canAnswerSlip(id: Id, project?: Project): boolean {
    if (!this.company) return this.owns(id);
    const account: Account | null = this.mappedUser(id);
    if (account === null) return false;
    return project === undefined || project.user === account.name;
  }

  pressRightOf(id: Id): PressRight {
    if (!this.allowed(id)) return "stranger";
    return this.canAnswerSlip(id) ? "answerer" : "member";
  }

  chatBelongsTo(chat: string, serverUser: string): boolean {
    const appId: string | undefined = this.botFile.chats[chat];
    return appId !== undefined && this.accountOf(appId)?.name === serverUser;
  }

  private accountOf(appId: string): Account | null {
    if (!this.hub.serverUser) return null;
    const name: string | undefined = this.botFile.users[appId];
    return name ? this.hub.serverUser(name) : null;
  }
}
