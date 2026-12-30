/** The people Slack's bot talks to: the name Slack gives each, the DM each has with the bot, and the images they attach. */
import { type Attachment, asImageType } from "../../core/domain.ts";
import type { WebApi } from "../../integrations/slack_bot.ts";
import { isOSError, type Json, OperatingSystemError } from "../../std/compat.ts";
import { MAX_ATTACHMENTS, MAX_IMAGE_BYTES } from "../images.ts";
import type { SFile } from "./slack_channels.ts";

export class SlackPeople {
  private readonly api: () => WebApi;
  /** `slack:`, the chats' prefix */
  private readonly prefix: string;
  private readonly names = new Map<string, string>(); // user -> the name Slack gave
  private readonly dms = new Map<string, string>(); // user -> the chat of their DM

  constructor(prefix: string, api: () => WebApi) {
    this.prefix = prefix;
    this.api = api;
  }

  /** A new bot, or none: a DM channel belongs to one bot, and the names are its workspace's. */
  clear(): void {
    this.names.clear();
    this.dms.clear();
  }

  /** A message in a DM is that user's DM with the bot. */
  inDm(user: string, chat: string): void {
    this.dms.set(user, chat);
  }

  /** The name Slack gives `user` (`users.info`, scope users:read): kept once found; the id when it cannot be. */
  async name(user: string): Promise<string> {
    const known = this.names.get(user);
    if (known !== undefined) return known;
    try {
      const u = ((await this.api().call("users.info", { user })) as { user?: Json }).user ?? {};
      const profile = (u.profile ?? {}) as { display_name?: string };
      const name = String(u.real_name || profile.display_name || user);
      this.names.set(user, name);
      return name;
    } catch (e) {
      if (!isOSError(e)) throw e;
      return user;
    }
  }

  /** The chat of `user`'s DM with the bot: opened once, then remembered. */
  async dm(user: string): Promise<string> {
    let chat = this.dms.get(user);
    if (chat === undefined) {
      const opened = (await this.api().call("conversations.open", { users: user })) as {
        channel: { id: string };
      };
      chat = this.prefix + opened.channel.id;
      this.dms.set(user, chat);
    }
    return chat;
  }

  /** The images among `files`, downloaded (a guest takes `MAX_IMAGES` at most); one too large is refused in words. */
  async images(files: readonly SFile[], guest: boolean): Promise<Attachment[]> {
    const out: Attachment[] = [];
    const most = guest ? MAX_ATTACHMENTS : Number.POSITIVE_INFINITY;
    for (const f of files) {
      if (out.length >= most) break;
      const mediaType = asImageType(f.mimetype);
      if (mediaType === null || !f.url_private_download) continue;
      if ((f.size ?? 0) > MAX_IMAGE_BYTES)
        throw new OperatingSystemError("an image of 5 MB at most, please");
      const raw = await this.api().download(f.url_private_download, undefined, MAX_IMAGE_BYTES);
      if (raw.byteLength > MAX_IMAGE_BYTES)
        throw new OperatingSystemError("an image of 5 MB at most, please");
      out.push({ mediaType, data: Buffer.from(raw).toString("base64") });
    }
    return out;
  }
}
