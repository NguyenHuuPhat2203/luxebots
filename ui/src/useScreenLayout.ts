import { useCallback, useMemo } from "react";
import { CHAT } from "./middle_tabs";
import { chatOnly } from "./pane_layout";
import type { Figures } from "./useFigures";
import { useCtrlKey } from "./useCtrlKey";
import type { PanesApi } from "./usePanes";
import type { Workspace } from "./useWorkspace";

export type ScreenLayout = {
  screen: PanesApi;
  chatPaneLayout: PanesApi;
  tools: { on: boolean; toggle: () => void } | null;
  isGitShown: boolean;
};

export function useScreenLayout(
  { panes, show, tabs, hasFiles }: Workspace,
  isFresh: boolean,
  figures: Figures,
): ScreenLayout {
  const isGitShown = panes.visible.has("git");
  const isDrawn = panes.visible.has("canvas") && !!figures.figures?.length;
  const hasNothingBeside = !isGitShown && !isDrawn && !panes.visible.has("files");
  const isAlone = isFresh && !panes.narrow && hasNothingBeside;
  const canToggle = !isAlone || hasFiles;
  const isOn = panes.tools && !isAlone;
  const toggle = useCallback(
    (): void => (isAlone ? show("files") : panes.toggleTools()),
    [isAlone, show, panes],
  );
  useCtrlKey("\\", () => {
    if (canToggle) toggle();
  });
  const tools = useMemo(() => (canToggle ? { on: isOn, toggle } : null), [canToggle, isOn, toggle]);
  const screen = useMemo(
    () => (isAlone ? { ...panes, view: chatOnly(panes.view) } : panes),
    [isAlone, panes],
  );
  const chatPaneLayout = useMemo(() => {
    const visible = new Set(panes.visible);
    if (tabs.active !== CHAT) visible.delete("chat");
    return { ...panes, show, visible };
  }, [panes, show, tabs.active]);
  return useMemo(
    () => ({ screen, chatPaneLayout, tools, isGitShown }),
    [screen, chatPaneLayout, tools, isGitShown],
  );
}
