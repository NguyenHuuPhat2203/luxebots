import type { ReactNode } from "react";
import type { PdfJumps } from "../usePdfJumps.ts";
import Icon, { type IconName } from "./Icon.tsx";

const TAKE_LOOKS: Record<PdfTake, { label: string; icon: IconName }> = {
  word: { label: "Word", icon: "whole-word" },
  paragraph: { label: "Paragraph", icon: "pilcrow" },
};
const TAKES: readonly PdfTake[] = ["word", "paragraph"];

export type PdfTake = "word" | "paragraph";

type PdfFootProps = {
  jumps: Pick<PdfJumps, "returnPosition" | "goBack">;
  take: string;
  setTake: (take: PdfTake) => void;
};

export default function PdfFoot({ jumps, take, setTake }: PdfFootProps): ReactNode {
  const { returnPosition, goBack } = jumps;
  return (
    <div className="pdf-foot">
      {returnPosition === null ? (
        <p>Click to ask about it, or hold the button and drag over the words you mean.</p>
      ) : (
        <button type="button" onClick={goBack}>
          <Icon name="chevron-left" /> Back to page {Math.floor(returnPosition) + 1}
        </button>
      )}
      <fieldset className="segmented" aria-label="What the mouse takes">
        {TAKES.map((option) => (
          <label key={option}>
            <input type="radio" checked={take === option} onChange={(): void => setTake(option)} />
            <Icon name={TAKE_LOOKS[option].icon} />
            {TAKE_LOOKS[option].label}
          </label>
        ))}
      </fieldset>
    </div>
  );
}
