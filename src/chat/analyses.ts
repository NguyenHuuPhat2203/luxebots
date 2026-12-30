import { readJson, writeJson } from "../std/compat.ts";

export class Analyses {
  private readonly file: string;
  private readonly chats: Set<string>;

  constructor(file: string) {
    this.file = file;
    this.chats = new Set(readJson<string[]>(file, []));
  }

  has(chat: string): boolean {
    return this.chats.has(chat);
  }

  add(chat: string): void {
    if (this.chats.has(chat)) return;
    this.chats.add(chat);
    writeJson(this.file, [...this.chats]);
  }

  drop(chat: string): void {
    if (this.chats.delete(chat)) writeJson(this.file, [...this.chats]);
  }
}
