import { type ReactNode, useEffect, useState } from "react";
import type { ChannelMessage, FigureVersion } from "../../../src/core/wire.ts";
import { Loader, touches } from "../change_view.ts";
import type { Draft } from "../composer.ts";
import { fileAt, tagOf } from "../useFileText.ts";
import FigureView from "./FigureView.tsx";

/** A picture of the project, as the Canvas shows a figure: zoom, and notes on it that go to the chat's agent. It is
 *  drawn again when the agent writes it again. */
export default function PictureFile(p: {
  chat: string;
  file: string;
  /** the switch to the file's text; null: it has none */
  views: ReactNode;
  subscribe: (fn: (m: ChannelMessage) => void) => () => void;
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
  const figure: FigureVersion = {
    id: null,
    chat,
    title: file.slice(file.lastIndexOf("/") + 1),
    of: file,
    file,
    kind: "image",
    script: null,
    data: [],
    url: `${fileAt("picture", chat, file)}&v=${encodeURIComponent(tag)}`,
    hand: null,
    drawn: null,
    at: 0,
  };
  return (
    <FigureView
      stack={{ key: `${chat}|${file}`, versions: [figure], last: figure }}
      shown={figure.url}
      others={[]}
      titles={{}}
      onOpen={() => {}}
      canvas={false}
      views={p.views}
      onChanged={() => {}}
      onSend={p.onSend}
    />
  );
}
