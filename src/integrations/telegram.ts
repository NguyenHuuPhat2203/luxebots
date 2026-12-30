import { networkFailureText, SystemFailureError } from "../std/errors.ts";
import type { Json } from "../std/values.ts";
import { CALL_TIMEOUT_MS, readCapped } from "../std/web_call.ts";
import { escapeHtmlText } from "./chat_transport.ts";

const API = "https://api.telegram.org";
const DEFAULT_WAIT_S = 30;
const MS_PER_SECOND = 1000;
export const MESSAGE_CHARS = 3500;

interface TelegramAnswer {
  readonly result: unknown;
  readonly description: string;
}

interface TelegramFile {
  readonly file_path: string;
}

function telegramAnswerOf(body: unknown): TelegramAnswer {
  const answer: Json = typeof body === "object" && body !== null ? (body as Json) : {};
  return {
    result: answer.result,
    description: typeof answer.description === "string" ? answer.description : "",
  };
}

function telegramFileOf(result: unknown): TelegramFile {
  const file: Json = typeof result === "object" && result !== null ? (result as Json) : {};
  if (typeof file.file_path !== "string") {
    throw new SystemFailureError("Telegram file not downloaded: no file path in the answer");
  }
  return { file_path: file.file_path };
}

async function descriptionOf(response: Response): Promise<string> {
  try {
    return telegramAnswerOf(JSON.parse(await response.text())).description;
  } catch {
    return "";
  }
}

export class TelegramBot {
  private readonly token: string;
  private readonly fetchFn: typeof fetch;

  constructor(token: string, fetchFn: typeof fetch = fetch) {
    this.token = token;
    this.fetchFn = fetchFn;
  }

  async call(
    method: string,
    params: Record<string, unknown> = {},
    { timeoutS = DEFAULT_WAIT_S }: { timeoutS?: number } = {},
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchFn(`${API}/bot${this.token}/${method}`, {
        method: "POST",
        body: JSON.stringify(params),
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(timeoutS * MS_PER_SECOND),
      });
    } catch (error) {
      throw new SystemFailureError(`Telegram unreachable: ${networkFailureText(error)}`);
    }
    if (!response.ok) {
      const description: string = await descriptionOf(response);
      throw new SystemFailureError(`Telegram answered ${response.status} ${description}`.trim());
    }
    return telegramAnswerOf(await response.json()).result;
  }

  async download(
    fileId: string,
    { limit = Number.POSITIVE_INFINITY }: { limit?: number } = {},
  ): Promise<Uint8Array> {
    const file: TelegramFile = telegramFileOf(await this.call("getFile", { file_id: fileId }));
    try {
      const response: Response = await this.fetchFn(
        `${API}/file/bot${this.token}/${file.file_path}`,
        { signal: AbortSignal.timeout(CALL_TIMEOUT_MS) },
      );
      if (!response.ok) throw new Error(response.statusText);
      return await readCapped(response, limit);
    } catch (error) {
      throw new SystemFailureError(`Telegram file not downloaded: ${networkFailureText(error)}`);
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

function proseToHtml(prose: string): string {
  return prose
    .split(CODE)
    .map((piece, index) => {
      const escaped: string = escapeHtmlText(piece);
      if (index % 2) return `<code>${escaped}</code>`;
      return escaped.replace(BOLD, "<b>$1</b>").replace(ITALIC, "<i>$2</i>");
    })
    .join("");
}

export function markdownToTelegramHtml(markdown: string): string {
  return markdown
    .split(FENCE)
    .map((part, index) => (index % 2 ? `<pre>${escapeHtmlText(part)}</pre>` : proseToHtml(part)))
    .join("");
}
