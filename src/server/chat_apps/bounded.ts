export const MAX_CACHE_ENTRIES = 500;

export function dropOldest(
  cache: Set<string> | Map<string, unknown>,
  maxEntries: number = MAX_CACHE_ENTRIES,
): void {
  const oldest: IteratorResult<string> = cache.keys().next();
  if (cache.size > maxEntries && !oldest.done) cache.delete(oldest.value);
}

export function rememberBounded(set: Set<string>, key: string): void {
  set.add(key);
  dropOldest(set);
}

export class DirectMessageCache {
  private readonly chats = new Map<string, string>();
  private readonly openChat: (user: string) => Promise<string>;

  constructor(openChat: (user: string) => Promise<string>) {
    this.openChat = openChat;
  }

  clear(): void {
    this.chats.clear();
  }

  remember(user: string, chat: string): void {
    this.chats.set(user, chat);
    dropOldest(this.chats);
  }

  async chatOf(user: string): Promise<string> {
    const known: string | undefined = this.chats.get(user);
    if (known !== undefined) return known;
    const chat: string = await this.openChat(user);
    this.remember(user, chat);
    return chat;
  }
}
