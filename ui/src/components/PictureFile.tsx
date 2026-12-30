import type { ReactNode } from "react";
import type { ChannelMessage, FigureVersion } from "../../../src/core/wire.ts";
import type { Draft } from "../composer.ts";
import { useFileTag } from "../useFileTag.ts";
import { fileAt } from "../useFileText.ts";
import FigureView from "./FigureView.tsx";

type PictureFileProps = {
  chat: string;
  file: string;
  views: ReactNode;
  subscribe: (listener: (message: ChannelMessage) => void) => () => void;
  onSend: (draft: Draft) => void;
};

const nothing = (): void => undefined;

export default function PictureFile(props: PictureFileProps): ReactNode {
  const { chat, file, views, subscribe, onSend } = props;
  const { tag, why } = useFileTag({ chat, file, subscribe });
  if (tag === null || why)
    return (
      <p className="work-none file-none" role="status">
        {why || "Loading…"}
      </p>
    );
  const figure: FigureVersion = {
    id: null,
    chat,
    title: file.slice(file.lastIndexOf("/") + 1),
    figureKey: file,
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
      onOpen={nothing}
      isCanvas={false}
      views={views}
      onChanged={nothing}
      onSend={onSend}
    />
  );
}
