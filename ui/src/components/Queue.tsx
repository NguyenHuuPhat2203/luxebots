import type { ReactNode } from "react";
import type { QueueCard } from "../../../src/core/wire.ts";
import { PAUSE_TEXT, type Queue, type Sent } from "../dock.ts";
import Icon from "./Icon.tsx";

type QueueCardsProps = {
  queue: Queue;
  onPromote: (id: string) => void;
  onEdit: (id: string) => void;
  onTakeBack: (id: string) => void;
  onDelete: (id: string) => void;
  onNext: () => void;
  turnRuns: boolean;
};

export default function QueueCards({
  queue,
  onPromote,
  onEdit,
  onTakeBack,
  onDelete,
  onNext,
  turnRuns,
}: QueueCardsProps): ReactNode {
  const { follow: followUps, steer: steers, paused } = queue;
  if (!followUps.length && !steers.length) return null;
  return (
    <section className="queue" aria-label="Queued messages">
      {paused && (
        <p className="queue-paused" role="status">
          <span>{PAUSE_TEXT[paused]}</span>
          <button
            type="button"
            title={
              turnRuns
                ? "Run the queue again: the next message goes when this turn ends"
                : undefined
            }
            onClick={onNext}
          >
            {turnRuns ? "Resume" : "Send next"}
          </button>
        </p>
      )}
      <ul>
        {steers.map(
          (steer): ReactNode => (
            <SteerCard key={steer.id} steer={steer} onTakeBack={onTakeBack} />
          ),
        )}
        {followUps.map(
          (followUp): ReactNode => (
            <FollowUpCard
              key={followUp.id}
              followUp={followUp}
              onPromote={onPromote}
              onEdit={onEdit}
              onDelete={onDelete}
            />
          ),
        )}
      </ul>
    </section>
  );
}

type QueuedBodyProps = { text: string; imageCount: number };

function QueuedBody({ text, imageCount }: QueuedBodyProps): ReactNode {
  return (
    <>
      <span className="queue-text">{text || "(no words, only files)"}</span>
      {imageCount > 0 && (
        <span className="queue-images">
          <Icon name="paperclip" />
          {imageCount}
        </span>
      )}
    </>
  );
}

type SteerCardProps = { steer: Sent; onTakeBack: (id: string) => void };

function SteerCard({ steer, onTakeBack }: SteerCardProps): ReactNode {
  return (
    <li className="steer">
      <QueuedBody text={steer.text} imageCount={steer.images.length} />
      <span className="queue-tag">
        {steer.reached ? "with the developer" : "waiting for the developer"}
      </span>
      <button
        type="button"
        className="ghost"
        aria-label="Take back"
        title={
          steer.reached
            ? "The developer has it: it can no longer be taken back"
            : "Take it back into the composer (Alt+Up)"
        }
        disabled={steer.reached || steer.taking}
        onClick={(): void => onTakeBack(steer.id)}
      >
        <Icon name="pencil" />
      </button>
    </li>
  );
}

type FollowUpCardProps = {
  followUp: QueueCard;
  onPromote: (id: string) => void;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
};

function FollowUpCard({ followUp, onPromote, onEdit, onDelete }: FollowUpCardProps): ReactNode {
  return (
    <li>
      <QueuedBody text={followUp.text} imageCount={followUp.images} />
      <span className="queue-tag">after this turn</span>
      <button
        type="button"
        className="ghost"
        title="Send it into the running turn now"
        onClick={(): void => onPromote(followUp.id)}
      >
        Steer now
      </button>
      <button
        type="button"
        className="ghost"
        aria-label="Edit"
        title="Edit: back to the composer (Alt+Up)"
        onClick={(): void => onEdit(followUp.id)}
      >
        <Icon name="pencil" />
      </button>
      <button
        type="button"
        className="ghost"
        aria-label="Delete"
        title="Delete"
        onClick={(): void => onDelete(followUp.id)}
      >
        <Icon name="trash-2" />
      </button>
    </li>
  );
}
