import { useEffect, useRef, useState } from "react";
import type { ChangeDiffBody } from "../../src/core/wire.ts";
import { Latest, request } from "./api.ts";
import { diffLines } from "./blocks.ts";
import { follow, type LineNote, numbered, type Row } from "./change_view.ts";

export type OpenDiff = {
  file: string;
  revision: string;
  body: ChangeDiffBody | null;
  rows: Row[];
  error: string;
};

type ChangeDiffRequest = {
  chat: string;
  file: string;
  revision: string;
  keepNotes: (next: (notes: LineNote[]) => LineNote[]) => void;
};

export function useChangeDiff({
  chat,
  file,
  revision,
  keepNotes,
}: ChangeDiffRequest): OpenDiff | null {
  const [diff, setDiff] = useState<OpenDiff | null>(null);
  const latest = useRef(new Latest());
  useEffect(() => {
    const isLive = latest.current.start();
    if (file === "") return setDiff(null);
    const query = `chat=${encodeURIComponent(chat)}&file=${encodeURIComponent(file)}`;
    void request<ChangeDiffBody>(`/api/changes/diff?${query}`).then((reply) => {
      if (!isLive()) return;
      const rows = reply.ok ? numbered(diffLines(reply.body.diff)) : [];
      if (reply.ok) keepNotes((notes) => follow(notes, file, rows));
      const body = reply.ok ? reply.body : null;
      setDiff({ file, revision, body, rows, error: reply.ok ? "" : reply.error });
    });
    return () => void latest.current.start();
  }, [chat, file, revision, keepNotes]);
  return diff;
}
