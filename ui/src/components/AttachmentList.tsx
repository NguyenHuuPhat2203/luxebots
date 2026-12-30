import { PDF, type Pic } from "../composer.ts";
import Icon from "./Icon.tsx";

/** What is attached to the message, with an × button each: an image as a 48px thumbnail, a PDF by its name. */
export default function Thumbs(p: { images: readonly Pic[]; remove: (at: number) => void }) {
  return (
    <ul className="thumbs">
      {p.images.map((s, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the same image may be attached twice, and the list only ever drops one
        <li key={`${s.name}-${i}`}>
          {s.media_type === PDF ? (
            <span title={s.name}>
              <Icon name="file" />
              <b>{s.name}</b>
            </span>
          ) : (
            <img src={`data:${s.media_type};base64,${s.data}`} alt={s.name} />
          )}
          <button type="button" aria-label={`Remove ${s.name}`} onClick={() => p.remove(i)}>
            <Icon name="x" />
          </button>
        </li>
      ))}
    </ul>
  );
}
