import { useState } from "react";
import type { Shots, SlipKind } from "../../../src/core/wire.ts";
import { slipBrief } from "../slips.ts";
import Icon from "./Icon.tsx";

/** The screenshots a gate's `data` carries (only a done or bugs gate has any). */
export const shotsOf = (gate: string | null, data?: object | null) =>
  gate === "done" || gate === "bugs" ? (data as Shots | null | undefined) : null;

export function GateShots({ seen }: { seen: Shots }) {
  return (
    <div className="ask-shots">
      {seen.shots.map((s) => {
        const src = `/api/features/${seen.feature}/shots/${s.name}`;
        return (
          <a key={s.name} href={src} target="_blank" rel="noreferrer" title="Open the screenshot">
            <img src={src} alt={s.note || s.name} loading="lazy" />
            <span>{s.note || s.name}</span>
          </a>
        );
      })}
    </div>
  );
}

/** A slip in the transcript, as a receipt: one line that says what was asked, and opens into its text; the live slip
 *  (SlipCard) is where it is signed. */
export default function GateRecord(p: {
  kind: SlipKind;
  gate: string | null;
  text: string;
  data?: object | null;
  id?: number;
}) {
  const [open, setOpen] = useState(false);
  const seen = shotsOf(p.gate, p.data);
  return (
    <div className="receipt" data-row={p.id}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="file-pen" />
        {slipBrief(p)}
        <Icon name="chevron-right" />
      </button>
      {open && (
        <>
          <pre>{p.text}</pre>
          {seen && <GateShots seen={seen} />}
        </>
      )}
    </div>
  );
}
