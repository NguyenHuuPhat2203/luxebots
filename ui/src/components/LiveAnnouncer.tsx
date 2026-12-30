import { type ReactNode, useEffect, useState } from "react";
import { spoken } from "../blocks.ts";
import type { Subscribe } from "../shared.tsx";

const MAX_SPOKEN_CHARS: number = 300;

type LiveAnnouncerProps = { chat: string; subscribe: Subscribe };

export default function LiveAnnouncer({ chat, subscribe }: LiveAnnouncerProps): ReactNode {
  const [announcement, setAnnouncement] = useState({ text: "", arrivals: 0 });
  useEffect(
    () =>
      subscribe((message) => {
        if (message.channel !== chat) return;
        const text = spoken(message);
        if (text)
          setAnnouncement(({ arrivals }) => ({
            text: text.slice(0, MAX_SPOKEN_CHARS),
            arrivals: arrivals + 1,
          }));
      }),
    [subscribe, chat],
  );
  return (
    <p className="screen-reader-only" role="status">
      {announcement.text}
      {announcement.arrivals % 2 === 0 ? "" : "\u200b"}
    </p>
  );
}
