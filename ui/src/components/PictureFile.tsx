import { type ReactNode, useEffect, useState } from "react";
import type { ChannelMsg, Figure } from "../../../src/core/wire.ts";
import { Loader, touches } from "../changes.ts";
import type { Draft } from "../compose.ts";
import { fileAt } from "../useFileText.ts";
import FigureView from "./FigureView.tsx";

/** What the server says the file is now: its etag, asked without reading the file. */
async function tagOf(url: string): Promise<string> {
  const stop = new AbortController();
  const r = await fetch(url, { cache: "no-store", signal: stop.signal });
  const why = r.ok ? "" : ((await r.json()) as { error: string }).error;
  stop.abort();
  if (why) throw new Error(why);
  return r.headers.get("etag") ?? "";
}

/** A picture or a PDF of the project, as the Canvas shows a figure: zoom, and notes on it that go to the chat's agent. It is
 *  drawn again when the agent writes it again. */
export default function PictureFile(p: {
  chat: string;
  file: string;
  /** the switch to the file's text; null: it has none */
  views: ReactNode;
  subscribe: (fn: (m: ChannelMsg) => void) => () => void;
  onSend: (draft: Draft) => void;
}) {
  const { chat, file, subscribe } = p;
  const [tag, setTag] = useState<string | null>(null);
  const [why, setWhy] = useState("");
  useEffect(() => {
    const l = new Loader<string>(
      () => tagOf(fileAt("picture", chat, file)),
      (now) => {
        setWhy("");
        setTag(now);
      },
      setWhy,
    );
    l.poke();
    const off = subscribe((m) => {
      if (touches(m, chat)) l.poke();
    });
    return () => {
      off();
      l.stop();
    };
  }, [chat, file, subscribe]);
  if (tag === null || why)
    return (
      <p className="work-none fl-none" role="status">
        {why || "Loading…"}
      </p>
    );
  const figure: Figure = {
    id: null,
    chat,
    title: file.slice(file.lastIndexOf("/") + 1),
    of: file,
    file,
    kind: /\.pdf$/i.test(file) ? "pdf" : "image",
    script: null,
    data: [],
    url: `${fileAt("picture", chat, file)}&v=${encodeURIComponent(tag)}`,
    at: 0,
  };
  return (
    <FigureView
      stack={{ key: `${chat}|${file}`, versions: [figure], last: figure }}
      shown={figure.url}
      others={[]}
      titles={{}}
      onOpen={() => {}}
      onAll={null}
      views={p.views}
      onRemoved={() => {}}
      onSend={p.onSend}
    />
  );
}
