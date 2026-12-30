import { rmSync } from "node:fs";
import path from "node:path";
import type { ShellWatch } from "../core/domain.ts";
import { type ShadowWindow, type ShellChange, ShellChangeWatcher } from "../repo/shadow.ts";
import { errorText } from "../std/compat.ts";

export type ShellFile = ShellChange & { replace: boolean };

export interface ShellWindowHost {
  folderOf(chat: string): string;
  isTurnRunning(chat: string): boolean;
  stampBeforeFirstWrite(chat: string): string | undefined;
  keepShellFiles(chat: string, files: ShellFile[], stampBefore: string | undefined): void;
  notify(chat: string, text: string): Promise<void>;
}

interface OpenWindow {
  chat: string;
  folder: string;
  window: ShadowWindow;
  isBackground: boolean;
  stampBefore: string | undefined;
  keptByFileToolWhileOpen: Set<string>;
}

interface CommandStart {
  chat: string;
  commandId: string;
  isBackground: boolean;
}

export class ShellWindows {
  private readonly stateDir: string;
  private readonly repoDir: string;
  private readonly host: ShellWindowHost;
  private readonly shadows = new Map<string, ShellChangeWatcher>();
  private readonly windows = new Map<string, OpenWindow>();
  private readonly foldersThatMayHaveGrown = new Set<string>();
  private readonly lastShellWarning = new Map<string, string>();

  constructor(stateDir: string, repoDir: string, host: ShellWindowHost) {
    this.stateDir = stateDir;
    this.repoDir = repoDir;
    this.host = host;
  }

  watch(chat: string): ShellWatch {
    return {
      before: (commandId: string, { isBackground }: { isBackground: boolean }): Promise<void> =>
        this.guarded(chat, () => this.openWindow({ chat, commandId, isBackground })),
      after: (commandId: string, { ended } = { ended: false }): Promise<void> =>
        this.guarded(chat, async () => {
          if (ended || this.windows.get(commandId)?.isBackground === false) {
            await this.release(commandId);
          }
        }),
    };
  }

  noteKeptByFileTool(chat: string, files: string[]): void {
    for (const open of this.windows.values()) {
      if (open.chat !== chat) continue;
      for (const file of files) open.keptByFileToolWhileOpen.add(file);
    }
  }

  openCommandOf(chat: string): string | undefined {
    for (const [commandId, open] of this.windows) if (open.chat === chat) return commandId;
    return undefined;
  }

  async release(commandId: string): Promise<void> {
    const open = this.windows.get(commandId);
    if (open === undefined) return;
    this.windows.delete(commandId);
    this.foldersThatMayHaveGrown.add(open.folder);
    const files: ShellChange[] = await open.window.close();
    if (files.length === 0) return;
    this.host.keepShellFiles(
      open.chat,
      files.map((changed) => ({
        ...changed,
        replace: open.keptByFileToolWhileOpen.has(changed.file),
      })),
      open.stampBefore,
    );
  }

  async settle(chat: string): Promise<void> {
    const folder: string = this.host.folderOf(chat);
    if (this.windows.size > 0 || !this.foldersThatMayHaveGrown.delete(folder)) return;
    await this.guarded(chat, async () => {
      await this.shadows.get(folder)?.settle();
    });
  }

  dropCopy(folder: string): void {
    if (folder === this.repoDir) return;
    this.shadows.delete(folder);
    this.foldersThatMayHaveGrown.delete(folder);
    rmSync(this.shadowDir(folder), { recursive: true, force: true });
  }

  async guarded(chat: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      const why = `shell changes not kept: ${errorText(error)}`;
      if (why !== this.lastShellWarning.get(chat)) await this.host.notify(chat, why);
      this.lastShellWarning.set(chat, why);
    }
  }

  private async openWindow({ chat, commandId, isBackground }: CommandStart): Promise<void> {
    const stampBefore: string | undefined = this.host.stampBeforeFirstWrite(chat);
    const folder: string = this.host.folderOf(chat);
    const window = await this.shadowOf(folder).open(chat);
    if (window === null) return;
    if (!this.host.isTurnRunning(chat)) {
      await window.close();
      return;
    }
    this.windows.set(commandId, {
      chat,
      folder,
      window,
      isBackground,
      stampBefore,
      keptByFileToolWhileOpen: new Set<string>(),
    });
  }

  private shadowDir(folder: string): string {
    const name: string = folder === this.repoDir ? "shadow" : `shadow-${path.basename(folder)}`;
    return path.join(this.stateDir, name);
  }

  private shadowOf(folder: string): ShellChangeWatcher {
    let shadow = this.shadows.get(folder);
    if (shadow === undefined) {
      shadow = new ShellChangeWatcher(this.shadowDir(folder), folder);
      this.shadows.set(folder, shadow);
    }
    return shadow;
  }
}
