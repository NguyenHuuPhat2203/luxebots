import type { Attachment } from "../../core/domain.ts";
import type { WebApi } from "../../integrations/slack_bot.ts";
import { isSystemFailure } from "../../std/errors.ts";
import { MAX_IMAGE_BYTES } from "../images.ts";
import { DirectMessageCache, dropOldest } from "./bounded.ts";
import { type AttachedFile, downloadImages } from "./image_download.ts";
import type { SlackFile } from "./slack_channels.ts";

type UsersInfoReply = {
  user?: { real_name?: string; profile?: { display_name?: string } };
};

export class SlackPeople {
  private readonly api: () => WebApi;
  private readonly prefix: string;
  private readonly names = new Map<string, string>();
  private readonly directMessages: DirectMessageCache = new DirectMessageCache(
    (user: string): Promise<string> => this.openDirectMessage(user),
  );

  constructor(prefix: string, api: () => WebApi) {
    this.prefix = prefix;
    this.api = api;
  }

  clear(): void {
    this.names.clear();
    this.directMessages.clear();
  }

  inDm(user: string, chat: string): void {
    this.directMessages.remember(user, chat);
  }

  async name(user: string): Promise<string> {
    const known: string | undefined = this.names.get(user);
    if (known !== undefined) return known;
    try {
      const reply = (await this.api().call("users.info", { user })) as UsersInfoReply;
      const name = String(reply.user?.real_name || reply.user?.profile?.display_name || user);
      this.names.set(user, name);
      dropOldest(this.names);
      return name;
    } catch (error) {
      if (!isSystemFailure(error)) throw error;
      return user;
    }
  }

  directMessageOf(user: string): Promise<string> {
    return this.directMessages.chatOf(user);
  }

  private async openDirectMessage(user: string): Promise<string> {
    const opened = (await this.api().call("conversations.open", { users: user })) as {
      channel: { id: string };
    };
    return this.prefix + opened.channel.id;
  }

  images(files: readonly SlackFile[], guest: boolean): Promise<Attachment[]> {
    const attached = files.map(
      (file: SlackFile): AttachedFile => ({
        mediaType: file.mimetype,
        url: file.url_private_download,
        sizeBytes: file.size,
      }),
    );
    return downloadImages(attached, {
      guest,
      oversize: "refuse",
      download: (url: string): Promise<Uint8Array> =>
        this.api().download(url, { limit: MAX_IMAGE_BYTES }),
    });
  }
}
