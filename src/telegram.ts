/**
 * Telegram's Bot API, as much of it as a chat needs: calls, a file download, and the markdown
 * agents write turned into the HTML Telegram shows. The token is the secret (whoever holds it
 * is the bot): it stays out of every error.
 */

export const API = "https://api.telegram.org";
export const LIMIT = 3500; // characters per message; Telegram takes 4096 after its own parsing

/** Python's `OSError`: why a call failed. */
export class OSError extends Error {
  override name = "OSError";
}

/** Why a network call failed, without the URL (it holds the token). */
function reason(e: unknown): string {
  return (e as { cause?: { message?: string } }).cause?.message ?? (e as Error).message;
}

export class Bot {
  private token: string;

  constructor(token: string) {
    this.token = token;
  }

  /**
   * `method`'s `result`, `params` as Telegram names them (`getUpdates` has its own
   * `timeout`); `wait` = seconds before giving up. OSError says why it failed, in
   * Telegram's words when it answered (`Unauthorized`, `chat not found`).
   */
  // biome-ignore lint/suspicious/noExplicitAny: Telegram's `result` is whatever the method returns
  async call(method: string, wait = 30, params: Record<string, unknown> = {}): Promise<any> {
    let res: Response;
    try {
      res = await fetch(`${API}/bot${this.token}/${method}`, {
        method: "POST",
        body: JSON.stringify(params),
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(wait * 1000),
      });
    } catch (e) {
      throw new OSError(`Telegram unreachable: ${reason(e)}`);
    }
    if (!res.ok) {
      let said = "";
      try {
        said = (JSON.parse(await res.text()) as { description?: string }).description ?? "";
      } catch {
        said = "";
      }
      throw new OSError(`Telegram answered ${res.status} ${said}`.trim());
    }
    return ((await res.json()) as { result: unknown }).result;
  }

  async download(fileId: string): Promise<Uint8Array> {
    const file = await this.call("getFile", 30, { file_id: fileId });
    try {
      const res = await fetch(`${API}/file/bot${this.token}/${file.file_path}`, {
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(res.statusText);
      return new Uint8Array(await res.arrayBuffer());
    } catch (e) {
      throw new OSError(`Telegram file not downloaded: ${reason(e)}`);
    }
  }
}

const W = "[\\p{L}\\p{N}_]";
const FENCE = /```[\p{L}\p{N}_+-]*\n?(.*?)```/su;
const CODE = /`([^`\n]+)`/u;
const BOLD = /\*\*(\S(?:.*?\S)?)\*\*/gu;
const ITALIC = new RegExp(
  `(?<!${W}|\\*)([*_])([^\\s*_](?:[^*_\\n]*?[^\\s*_])?)\\1(?!${W}|\\*)`,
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
export function html(md: string): string {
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

/**
 * `text` in messages of at most `limit` characters, cut at a line end when one is near.
 * ponytail: a cut inside a code block shows its fences as text; split by block if it shows.
 */
export function pieces(text: string, limit = LIMIT): string[] {
  const out: string[] = [];
  while (text.length > limit) {
    let cut = text.lastIndexOf("\n", limit - 1);
    if (cut < Math.floor(limit / 2)) cut = -1;
    cut = cut > 0 ? cut + 1 : limit;
    out.push(text.slice(0, cut));
    text = text.slice(cut);
  }
  return text.trim().length > 0 ? [...out, text] : out;
}
