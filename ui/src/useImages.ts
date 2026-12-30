import { useCallback, useRef, useState } from "react";
import { checkFile, type Pic } from "./composer";

// the web's tsconfig predates `Promise.withResolvers`, so the executor form
const readPic = (f: File) =>
  new Promise<Pic>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () =>
      resolve({
        media_type: f.type,
        data: String(r.result).replace(/^data:[^,]*,/, ""),
        name: f.name,
      });
    r.onerror = () => reject(r.error);
    r.readAsDataURL(f);
  });

/** The images and PDFs attached to the message being typed, and why the last one was refused (`note`, empty when none was).
 *  `add` checks the files against the limits and reads them; the limit counts the images attached plus those still being
 *  read, so a second `add` before the first is read cannot go over it. */
export function useImages() {
  const [images, setImages] = useState<Pic[]>([]);
  const [note, setNote] = useState("");
  const held = useRef(0); // images attached plus those being read: what the limit counts
  const add = useCallback(async (list: File[]) => {
    let err = "";
    const ok: File[] = [];
    for (const f of list) {
      const why = checkFile(f, held.current + ok.length);
      if (why) err = why;
      else ok.push(f);
    }
    setNote(err);
    held.current += ok.length; // reserved now, so a second add before these are read counts them
    try {
      const pics = await Promise.all(ok.map(readPic));
      setImages((cur) => [...cur, ...pics]);
    } catch {
      held.current -= ok.length;
      setNote("A file could not be read.");
    }
  }, []);
  /** Images that were attached here once (an Edit, Esc or Alt+Up gives them back) join the ones attached. */
  const restore = useCallback((pics: readonly Pic[]) => {
    held.current += pics.length;
    setImages((cur) => [...cur, ...pics]);
  }, []);
  const remove = useCallback((at: number) => {
    held.current -= 1;
    setImages((cur) => cur.filter((_, i) => i !== at));
  }, []);
  /** The message was sent: the attached images go; those still being read stay counted. */
  const clear = () => {
    held.current -= images.length;
    setImages([]);
  };
  const clearNote = useCallback(() => setNote(""), []);
  return { images, note, add, restore, remove, clear, clearNote };
}
