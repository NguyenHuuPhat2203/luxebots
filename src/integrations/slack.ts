import {
  errorText,
  InvalidValueError,
  isSystemFailure,
  networkFailureText,
  SystemFailureError,
} from "../std/errors.ts";
import { CALL_TIMEOUT_MS } from "../std/web_call.ts";
import { escapeHtmlText } from "./chat_transport.ts";

const WEBHOOK_PREFIX = "https://hooks.slack.com/services/";
const ANSWER_CHARS = 200;

export function checkedWebhook(url: string): string {
  if (!url.startsWith(WEBHOOK_PREFIX)) {
    throw new InvalidValueError(
      `not a Slack incoming webhook (those start with ${WEBHOOK_PREFIX})`,
    );
  }
  return url;
}

export async function postNote(
  url: string,
  text: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  let response: Response;
  try {
    response = await fetchFn(checkedWebhook(url), {
      method: "POST",
      body: JSON.stringify({ text: escapeHtmlText(text) }),
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof InvalidValueError) throw error;
    throw new SystemFailureError(`Slack unreachable: ${networkFailureText(error)}`);
  }
  const answer: string = (await response.text()).trim().slice(0, ANSWER_CHARS);
  if (!response.ok) {
    throw new SystemFailureError(`Slack answered ${response.status} ${answer}`.trim());
  }
}

export type Post = (url: string, text: string) => Promise<void>;

export interface Delivery {
  readonly send: Post;
  readonly url: string;
  readonly text: string;
  readonly onFailure: (why: string) => void;
}

export async function deliver({ send, url, text, onFailure }: Delivery): Promise<void> {
  try {
    await send(url, text);
  } catch (error) {
    if (!(isSystemFailure(error) || error instanceof InvalidValueError)) throw error;
    onFailure(errorText(error));
  }
}

export interface Connection {
  readonly send: Post;
  readonly url: string;
  readonly hello: string;
}

export async function connect({ send, url, hello }: Connection): Promise<string> {
  await send(checkedWebhook(url), hello);
  return url;
}
