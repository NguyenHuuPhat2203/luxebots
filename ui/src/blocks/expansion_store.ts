export interface Expansion {
  readonly isOpen: (key: string) => boolean;
  readonly open: (...keys: string[]) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export class ExpansionStore implements Expansion {
  private isEveryBlockOpen: boolean = false;
  private openKeys: ReadonlySet<string> = new Set();
  private readonly listeners: Set<() => void> = new Set();

  readonly isOpen = (key: string): boolean => this.isEveryBlockOpen || this.openKeys.has(key);

  readonly open = (...keys: string[]): void => {
    this.openKeys = new Set([...this.openKeys, ...keys]);
    this.notify();
  };

  readonly toggleAll = (): void => {
    this.isEveryBlockOpen = !this.isEveryBlockOpen;
    this.openKeys = new Set();
    this.notify();
  };

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return (): void => {
      this.listeners.delete(listener);
    };
  };

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
