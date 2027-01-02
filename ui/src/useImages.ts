import { useCallback, useMemo, useRef, useState } from "react";
import { checkFile, type Pic } from "./composer";

const readPic = (file: File): Promise<Pic> =>
  new Promise<Pic>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (): void =>
      resolve({
        mediaType: file.type,
        data: String(reader.result).replace(/^data:[^,]*,/, ""),
        name: file.name,
      });
    reader.onerror = (): void => reject(reader.error);
    reader.readAsDataURL(file);
  });

export type Images = {
  images: Pic[];
  note: string;
  add: (list: File[]) => Promise<void>;
  restore: (attachments: readonly Pic[]) => void;
  remove: (index: number) => void;
  clear: () => void;
  clearNote: () => void;
};

type Accepted = { files: File[]; refusal: string };

function accept(list: readonly File[], held: number): Accepted {
  let refusal = "";
  const files: File[] = [];
  for (const file of list) {
    const why = checkFile(file, held + files.length);
    if (why) refusal = why;
    else files.push(file);
  }
  return { files, refusal };
}

export function useImages(): Images {
  const [images, setImages] = useState<Pic[]>([]);
  const [note, setNote] = useState("");
  const held = useRef(0);
  const add = useCallback(async (list: File[]): Promise<void> => {
    const { files, refusal } = accept(list, held.current);
    setNote(refusal);
    held.current += files.length;
    try {
      const attachments = await Promise.all(files.map(readPic));
      setImages((current) => [...current, ...attachments]);
    } catch {
      held.current -= files.length;
      setNote("A file could not be read.");
    }
  }, []);
  const restore = useCallback((attachments: readonly Pic[]): void => {
    held.current += attachments.length;
    setImages((current) => [...current, ...attachments]);
  }, []);
  const remove = useCallback((index: number): void => {
    held.current -= 1;
    setImages((current) => current.filter((_, position) => position !== index));
  }, []);
  const clear = useCallback((): void => {
    held.current -= images.length;
    setImages([]);
  }, [images]);
  const clearNote = useCallback(() => setNote(""), []);
  return useMemo(
    () => ({ images, note, add, restore, remove, clear, clearNote }),
    [images, note, add, restore, remove, clear, clearNote],
  );
}
