import { useEffect, useRef, useState } from "react";
import Icon from "./Icon.tsx";
import { call } from "../api.ts";
import { ago, useDismiss } from "../shared.tsx";
import type { Chat, FeatureSummary, Hit } from "../../../src/core/wire.ts";

/** The snippet with each match in <mark> (case-insensitive, any script). */
function marked(text: string, q: string) {
  const at = text.toLowerCase().indexOf(q.toLowerCase());
  if (at < 0 || !q) return text;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + q.length)}</mark>
      {text.slice(at + q.length)}
    </>
  );
}

/** Search over every chat and feature of the open project. `open(chat, id)` shows the chat
 *  that owns the hit and, if the line is on screen, jumps to it. A new `ping` (a bare /search) opens the box. */
export default function Search(p: {
  chats: Chat[];
  features: FeatureSummary[];
  open: (chat: string, id: number) => void;
  ping: object | null;
}) {
  const [shown, setShown] = useState(false);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const close = () => setShown(false);

  useDismiss(shown, box, close);
  useEffect(() => void (p.ping && setShown(true)), [p.ping]); // a bare /search

  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) return setHits([]);
    let stale = false;
    const t = setTimeout(async () => {
      const r = await call<Hit[]>(`/api/search?q=${encodeURIComponent(text)}`);
      if (r.ok && !stale) setHits(r.body);
    }, 250);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [q]);

  const feature = (id: string) => p.features.find((f) => f.id === id);
  const owner = (h: Hit) =>
    h.channel === "" || h.channel.includes(":") ? h.channel : (feature(h.channel)?.chat ?? "");
  const where = (h: Hit) => {
    const f = feature(h.channel);
    const title = f
      ? f.title || f.id
      : p.chats.find((c) => c.id === h.channel)?.title || "Untitled chat";
    return [title, h.role].filter(Boolean).join(" · ");
  };

  return (
    <div className="pop" ref={box}>
      <button
        type="button"
        title="Search chats"
        aria-label="Search chats"
        aria-expanded={shown}
        onClick={() => (shown ? close() : setShown(true))}
      >
        <Icon name="search" />
      </button>
      {shown && (
        <div className="pop-panel search">
          <input
            // biome-ignore lint/a11y/noAutofocus: the popover opens on the human's click and its one field takes focus
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search every chat and feature"
            aria-label="Search"
          />
          <ul className="pop-list">
            {q.trim().length >= 2 && hits.length === 0 && <li className="none">No match.</li>}
            {hits.map((h) => (
              <li key={h.id}>
                <button
                  type="button"
                  onClick={() => {
                    close();
                    p.open(owner(h), h.id);
                  }}
                >
                  <span>{marked(h.text, q.trim())}</span>
                  <small>{where(h)}</small>
                  {h.at && <time>{ago(h.at)}</time>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
