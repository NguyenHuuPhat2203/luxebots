/**
 * Telegram's Bot API, as much of it as a chat needs: calls, a file download, and the markdown
 * agents write turned into the HTML Telegram shows. The token is the secret (whoever holds it
 * is the bot): it stays out of every error.
 */
import { networkFailureText, OperatingSystemError } from "../std/compat.ts";
import { CALL_TIMEOUT_MS, readCapped } from "../std/web_call.ts";

const API = "https://api.telegram.org";
export const LIMIT = 3500; // characters per message; Telegram takes 4096 after its own parsing

export class TelegramBot {
  private readonly token: string;
  private readonly fetchFn: typeof fetch;

  constructor(token: string, fetchFn: typeof fetch = fetch) {
    this.token = token;
    this.fetchFn = fetchFn;
  }

  /**
   * `method`'s `result`, `params` as Telegram names them (`getUpdates` has its own
   * `timeout`); `wait` = seconds before giving up. OSError says why it failed, in
   * Telegram's words when it answered (`Unauthorized`, `chat not found`).
   */
  async call(method: string, wait = 30, params: Record<string, unknown> = {}): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetchFn(`${API}/bot${this.token}/${method}`, {
        method: "POST",
        body: JSON.stringify(params),
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(wait * 1000),
      });
    } catch (e) {
      throw new OperatingSystemError(`Telegram unreachable: ${networkFailureText(e)}`);
    }
    if (!res.ok) {
      let said = "";
      try {
        said = (JSON.parse(await res.text()) as { description?: string }).description ?? "";
      } catch {
        said = "";
      }
      throw new OperatingSystemError(`Telegram answered ${res.status} ${said}`.trim());
    }
    return ((await res.json()) as { result: unknown }).result;
  }

  /** The bytes of a file of Telegram; reading stops, with an error, past `limit` bytes. */
  async download(fileId: string, limit = Number.POSITIVE_INFINITY): Promise<Uint8Array> {
    const file = (await this.call("getFile", 30, { file_id: fileId })) as { file_path: string };
    try {
      const res = await this.fetchFn(`${API}/file/bot${this.token}/${file.file_path}`, {
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(res.statusText);
      return await readCapped(res, limit);
    } catch (e) {
      throw new OperatingSystemError(`Telegram file not downloaded: ${networkFailureText(e)}`);
    }
  }
}

const WORD_CHAR = "[\\p{L}\\p{N}_]";
const FENCE = /```[\p{L}\p{N}_+-]*\n?(.*?)```/su;
const CODE = /`([^`\n]+)`/u;
const BOLD = /\*\*(\S(?:.*?\S)?)\*\*/gu;
const ITALIC = new RegExp(
  `(?<!${WORD_CHAR}|\\*)([*_])([^\\s*_](?:[^*_\\n]*?[^\\s*_])?)\\1(?!${WORD_CHAR}|\\*)`,
  "gu",
);

/** `html.escape(s, quote=False)`. */
function escapeHtml(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * Markdown as Telegram HTML: code blocks, inline code, bold, italics. Only a pair that
 * opens and closes becomes a tag, so a reply cut mid-way (a draft) still parses.
 */
export function markdownToTelegramHtml(md: string): string {
  const out: string[] = [];
  md.split(FENCE).forEach((part, i) => {
    if (i % 2) {
      out.push(`<pre>${escapeHtml(part)}</pre>`);
      return;
    }
    part.split(CODE).forEach((raw, j) => {
      const bit = escapeHtml(raw);
      out.push(
        j % 2 ? `<code>${bit}</code>` : bit.replace(BOLD, "<b>$1</b>").replace(ITALIC, "<i>$2</i>"),
      );
    });
  });
  return out.join("");
}
