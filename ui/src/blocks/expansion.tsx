import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { type Expansion, ExpansionStore } from "./expansion_store.ts";

const NOTHING_EXPANDS: Expansion = {
  isOpen: (): boolean => false,
  open: (): void => {},
  subscribe: (): (() => void) => (): void => {},
};
const ExpansionContext = createContext<Expansion>(NOTHING_EXPANDS);
export const useExpandApi = (): Expansion => useContext(ExpansionContext);

export function useExpand(key: string): { open: boolean; expand: () => void } {
  const expansion = useExpandApi();
  const open = useSyncExternalStore(expansion.subscribe, (): boolean => expansion.isOpen(key));
  const expand = useCallback((): void => expansion.open(key), [expansion, key]);
  return { open, expand };
}

export function useAnyExpanded(keys: readonly string[]): boolean {
  const expansion = useExpandApi();
  return useSyncExternalStore(expansion.subscribe, (): boolean => keys.some(expansion.isOpen));
}

type ExpandProviderProps = { children: ReactNode; isListening?: boolean };

export function ExpandProvider({ children, isListening = true }: ExpandProviderProps): ReactNode {
  const [store] = useState((): ExpansionStore => new ExpansionStore());
  useEffect((): (() => void) | undefined => {
    if (!isListening) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      const isCtrlOnly = event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
      if (!isCtrlOnly || event.key.toLowerCase() !== "o") return;
      event.preventDefault();
      store.toggleAll();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return (): void => window.removeEventListener("keydown", onKeyDown, true);
  }, [store, isListening]);
  return <ExpansionContext.Provider value={store}>{children}</ExpansionContext.Provider>;
}
