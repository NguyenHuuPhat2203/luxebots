import type { Pic } from "../compose.ts";
import Icon from "./Icon.tsx";

/** The images attached to the message, as 48px thumbnails with an × button each. */
export default function Thumbs(p: { images: readonly Pic[]; remove: (at: number) => void }) {
  return (
    <ul className="thumbs">
      {p.images.map((s, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the same image may be attached twice, and the list only ever drops one
        <li key={`${s.name}-${i}`}>
          <img src={`data:${s.media_type};base64,${s.data}`} alt={s.name} />
          <button type="button" aria-label={`Remove ${s.name}`} onClick={() => p.remove(i)}>
            <Icon name="x" />
          </button>
        </li>
      ))}
    </ul>
  );
}
