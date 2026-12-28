import { useCallback, useState } from "react";
import { useCtrlKey } from "./usePanes";
import { useStoredText } from "./useStored";

/** Whether the task list is on screen, kept across reloads; on a narrow screen it is a drawer over the chat, shut until
 *  asked for and again once a chat was picked (`leave`). Ctrl+B flips it from anywhere. */
export function useSide(narrow: boolean) {
  const [kept, keep] = useStoredText("side", "on");
  const [drawer, setDrawer] = useState(false);
  const open = narrow ? drawer : kept !== "off";
  const toggle = useCallback(
    () => (narrow ? setDrawer(!open) : keep(open ? "off" : "on")),
    [narrow, open, keep],
  );
  const leave = useCallback(() => setDrawer(false), []);
  useCtrlKey("b", toggle);
  return { open, toggle, leave };
}
