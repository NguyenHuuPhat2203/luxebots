import type { ReactNode } from "react";
import { ATTACH_LIMITS } from "../composer.ts";

type ComposerNotesProps = {
  setup: string | null;
  note: string;
  hasImages: boolean;
  slip: { tool: string } | null;
  denying: boolean;
};

export default function ComposerNotes({
  setup,
  note,
  hasImages,
  slip,
  denying,
}: ComposerNotesProps): ReactNode {
  return (
    <>
      {setup && (
        <p className="note" role="alert">
          {setup}
        </p>
      )}
      {(note || hasImages) && (
        <p className="note" role={note ? "alert" : undefined}>
          {note || ATTACH_LIMITS}
        </p>
      )}
      {slip && (
        <p className="note">
          {denying
            ? "Enter: Deny and send message"
            : `Waiting for your approval of ${slip.tool}: Ctrl+Enter approves, Esc denies`}
        </p>
      )}
    </>
  );
}
