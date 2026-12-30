import { ATTACH_LIMITS } from "../composer.ts";

/** The notes under the composer: why no agent can run (`setup`), why a file was refused (an alert), else the limits once one is attached, and
 *  what a waiting tool call asks (`slip`; `denying`: Enter denies it and sends the text). */
export default function ComposerNotes(p: {
  setup: string | null;
  note: string;
  hasImages: boolean;
  slip: { tool: string } | null;
  denying: boolean;
}) {
  return (
    <>
      {p.setup && (
        <p className="note" role="alert">
          {p.setup}
        </p>
      )}
      {(p.note || p.hasImages) && (
        <p className="note" role={p.note ? "alert" : undefined}>
          {p.note || ATTACH_LIMITS}
        </p>
      )}
      {p.slip && (
        <p className="note">
          {p.denying
            ? "Enter: Deny and send message"
            : `Waiting for your approval of ${p.slip.tool}: Ctrl+Enter approves, Esc denies`}
        </p>
      )}
    </>
  );
}
