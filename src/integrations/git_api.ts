import { stripVTControlCharacters } from "node:util";
import { errorText } from "../std/errors.ts";
import type { Json } from "../std/values.ts";
import { GitHostError, HostDownError, scrubToken } from "./git_contract.ts";

const HTTP_TIMEOUT_MS = 20_000;
const ERROR_BODY_CHARS = 300;
const LOG_BYTES = 64 * 1024;
const LOG_LINES = 60;
const LOG_CHARS = 4000;
const TOLD_JOBS = 3;
const GITHUB_ERROR_MARK = "##[error]";

export function objectOf(value: unknown, label: string): Json {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new GitHostError(`unexpected ${label} response`);
  }
  return value as Json;
}

export function optionalObjectOf(value: unknown): Json {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : {};
}

export function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function textOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

export function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function numberOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function httpUrlOf(value: unknown): string {
  const url: string = stringOf(value).trim();
  return /^https?:\/\//i.test(url) ? url : "";
}

export function withLineLocation(file: string | null, line: number | null, body: string): string {
  if (file === null) return body;
  const location: string = line === null ? file : `${file}:${line}`;
  return `\`${location}\`: ${body}`;
}

export interface FailedJob {
  readonly name: string;
  readonly steps: readonly string[];
  readonly url: string;
  readonly logPath: string;
}

export interface HostApiSettings {
  readonly name: string;
  readonly baseUrl: string;
  readonly headers: Record<string, string>;
  readonly token: string;
  readonly fetchFn: typeof fetch;
}

export class HostApi {
  private readonly settings: HostApiSettings;

  constructor(settings: HostApiSettings) {
    this.settings = settings;
  }

  async request(pathname: string, init: RequestInit = {}): Promise<unknown> {
    const response: Response = await this.send(pathname, init);
    if (!response.ok) throw await this.refusalOf(response);
    try {
      return await response.json();
    } catch (error) {
      throw new GitHostError(
        `${this.settings.name} invalid JSON: ${this.scrubbed(errorText(error))}`,
        response.status,
      );
    }
  }

  write(method: "POST" | "PUT" | "PATCH", pathname: string, payload: Json): Promise<unknown> {
    return this.request(pathname, { method, body: JSON.stringify(payload) });
  }

  async object(pathname: string, label: string): Promise<Json> {
    return objectOf(await this.request(pathname), label);
  }

  async list(pathname: string, label: string): Promise<unknown[]> {
    const data: unknown = await this.request(pathname);
    if (!Array.isArray(data)) throw new GitHostError(`unexpected ${label} response`);
    return data;
  }

  async jobReport(jobs: readonly FailedJob[]): Promise<string> {
    const reports: string[] = await Promise.all(
      jobs.slice(0, TOLD_JOBS).map((job) => this.toldJob(job)),
    );
    const others: string[] = jobs.slice(TOLD_JOBS).map((job) => job.name);
    if (others.length > 0) reports.push(`Also failed: ${others.join(", ")}`);
    return reports.join("\n\n");
  }

  private async toldJob(job: FailedJob): Promise<string> {
    const steps: string = job.steps.length > 0 ? ` at ${job.steps.join(", ")}` : "";
    const log: string = await this.logTail(job.logPath);
    const ending: string = log ? `. The end of its log:\n${log}` : "; its log could not be read";
    return `Job "${job.name}" failed${steps} (${job.url})${ending}`;
  }

  private scrubbed(text: string): string {
    return scrubToken(text, this.settings.token);
  }

  private async send(pathname: string, init: RequestInit): Promise<Response> {
    const { name, baseUrl, headers: signing, fetchFn } = this.settings;
    const headers: Headers = new Headers(signing);
    if (init.body !== undefined) headers.set("Content-Type", "application/json");
    try {
      return await fetchFn(`${baseUrl}${pathname}`, {
        ...init,
        headers,
        redirect: "error",
        signal: init.signal ?? AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
    } catch (error) {
      if (error instanceof Error && /redirect/i.test(errorText(error.cause))) {
        throw new GitHostError(
          `${new URL(baseUrl).host} answered with a redirect: the project moved, update the repo's remote`,
        );
      }
      throw new HostDownError(`${name} request failed: ${this.scrubbed(errorText(error))}`);
    }
  }

  private async refusalOf(response: Response): Promise<GitHostError> {
    const text: string = await textOrEmpty(response);
    const said: string = this.scrubbed(errorMessageOf(text).slice(0, ERROR_BODY_CHARS));
    const detail: string = said ? `: ${said}` : "";
    return new GitHostError(
      `${this.settings.name} HTTP ${response.status}${detail}`,
      response.status,
    );
  }

  private async logTail(pathname: string): Promise<string> {
    try {
      const response: Response = await this.fetchLog(pathname);
      if (!response.ok || response.body === null) return "";
      const tail: Buffer = await lastBytes(response.body, LOG_BYTES);
      return this.scrubbed(cleanLog(tail.toString("utf-8")));
    } catch {
      return "";
    }
  }

  private async fetchLog(pathname: string): Promise<Response> {
    const { baseUrl, headers, fetchFn } = this.settings;
    const signal: AbortSignal = AbortSignal.timeout(HTTP_TIMEOUT_MS);
    const response: Response = await fetchFn(`${baseUrl}${pathname}`, {
      headers,
      redirect: "manual",
      signal,
    });
    const location: string | null = response.headers.get("location");
    const isRedirect: boolean = response.status >= 300 && response.status < 400;
    if (isRedirect && location && /^https:\/\//i.test(location)) {
      return fetchFn(location, { redirect: "error", signal });
    }
    return response;
  }
}

async function textOrEmpty(response: Response): Promise<string> {
  try {
    return (await response.text()).trim();
  } catch {
    return "";
  }
}

async function lastBytes(body: AsyncIterable<Uint8Array>, limit: number): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size: number = 0;
  for await (const chunk of body) {
    chunks.push(chunk);
    size += chunk.byteLength;
    while (chunks.length > 1 && size - chunks[0].byteLength >= limit) {
      size -= chunks[0].byteLength;
      chunks.shift();
    }
  }
  return Buffer.concat(chunks).subarray(-limit);
}

function cleanLog(text: string): string {
  const lines: string[] = stripVTControlCharacters(text)
    .replace(/section_(?:start|end):\d+:[^\r\n]*\r?/g, "")
    .split(/\r\n|\n|\r/)
    .map((line) => line.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, "").trimEnd())
    .filter((line) => line !== "");
  return trimAfterLastError(lines).slice(-LOG_LINES).join("\n").slice(-LOG_CHARS);
}

function trimAfterLastError(lines: string[]): string[] {
  const lastError: number = lines.findLastIndex((line) => line.startsWith(GITHUB_ERROR_MARK));
  return lastError < 0 ? lines : lines.slice(0, lastError + 1);
}

function errorMessageOf(text: string): string {
  try {
    const { message } = optionalObjectOf(JSON.parse(text));
    return typeof message === "string" ? message : text;
  } catch {
    return text;
  }
}

export class JustReadRequests {
  private readonly payloads: Map<number, unknown> = new Map();

  keep(number: number, payload: unknown): void {
    this.payloads.set(number, payload);
  }

  async take(number: number, fetchPayload: () => Promise<unknown>): Promise<unknown> {
    const kept: unknown = this.payloads.get(number);
    this.payloads.delete(number);
    return kept ?? fetchPayload();
  }
}
