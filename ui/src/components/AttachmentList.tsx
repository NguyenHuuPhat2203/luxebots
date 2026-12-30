import type { ReactNode } from "react";
import { PDF, type Pic } from "../composer.ts";
import Icon from "./Icon.tsx";

type AttachmentListProps = { images: readonly Pic[]; onRemove: (index: number) => void };

function keyedByName(images: readonly Pic[]): { key: string; image: Pic }[] {
  const seen = new Map<string, number>();
  return images.map((image) => {
    const occurrence = (seen.get(image.name ?? "") ?? 0) + 1;
    seen.set(image.name ?? "", occurrence);
    return { key: `${image.name}-${occurrence}`, image };
  });
}

export default function AttachmentList({ images, onRemove }: AttachmentListProps): ReactNode {
  return (
    <ul className="thumbnails">
      {keyedByName(images).map(({ key, image }, i) => (
        <li key={key}>
          {image.mediaType === PDF ? (
            <span title={image.name}>
              <Icon name="file" />
              <b>{image.name}</b>
            </span>
          ) : (
            <img src={`data:${image.mediaType};base64,${image.data}`} alt={image.name} />
          )}
          <button
            type="button"
            aria-label={`Remove ${image.name}`}
            onClick={(): void => onRemove(i)}
          >
            <Icon name="x" />
          </button>
        </li>
      ))}
    </ul>
  );
}
