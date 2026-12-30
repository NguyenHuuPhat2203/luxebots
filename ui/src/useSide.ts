import { useCallback, useMemo, useState } from "react";
import { useCtrlKey } from "./useCtrlKey";
import { useStoredText } from "./useStored";

export type Side = { open: boolean; toggle: () => void; leave: () => void };

export function useSide(narrow: boolean): Side {
  const [kept, keep] = useStoredText("side", "on");
  const [drawer, setDrawer] = useState(false);
  const open = narrow ? drawer : kept !== "off";
  const toggle = useCallback(
    (): void => (narrow ? setDrawer(!open) : keep(open ? "off" : "on")),
    [narrow, open, keep],
  );
  const leave = useCallback(() => setDrawer(false), []);
  useCtrlKey("b", toggle);
  return useMemo(() => ({ open, toggle, leave }), [open, toggle, leave]);
}
