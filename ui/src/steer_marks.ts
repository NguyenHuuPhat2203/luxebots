export type Marks = Readonly<Record<string, "read" | "back">>;
export const NO_MARKS: Marks = {};

export const markRead = (marks: Marks, id: string): Marks =>
  marks[id] ? marks : { ...marks, [id]: "read" };

export const markBack = (marks: Marks, ids: readonly string[]): Marks =>
  ids.length ? { ...marks, ...Object.fromEntries(ids.map((id) => [id, "back"])) } : marks;

export const unsteered = (message: {
  type: string;
  client?: string;
  told?: boolean;
}): string | null =>
  message.type === "human" && message.client && !message.told ? message.client : null;

export function steerNote(
  message: { told?: boolean; client?: string },
  marks: Marks,
  waiting: ReadonlySet<string>,
): string | null {
  const { told, client } = message;
  if (!told) return null;
  const mark = client === undefined ? undefined : marks[client];
  if (mark === "read") return "steered into the running turn";
  if (mark === "back") return "taken back before the developer read it";
  return client !== undefined && waiting.has(client)
    ? "waiting for the developer"
    : "sent while the developer worked";
}
