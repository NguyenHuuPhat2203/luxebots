/**
 * Which chats are analysis tasks: their agent works as a data analyst (the `analyst` persona, no crew), straight in the
 * project's folder, since data is often what git ignores and a copy of the code would lack it. Picked with the chat's first
 * message, for as long as the chat is there. Kept in `<project>/analyses.json`.
 */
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

  /** The chat was deleted. */
  drop(chat: string): void {
    if (this.chats.delete(chat)) writeJson(this.file, [...this.chats]);
  }
}
