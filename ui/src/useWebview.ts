import { type RefObject, useCallback, useRef, useState } from "react";

export type WebviewElement = HTMLElement & {
  src: string;
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  reload(): void;
  executeJavaScript(code: string): Promise<unknown>;
  capturePage(): Promise<{ toDataURL(): string }>;
};

type NavigationEvent = Event & { url: string; isMainFrame?: boolean };
type TitleEvent = Event & { title: string };
type LoadFailureEvent = Event & {
  errorCode: number;
  errorDescription: string;
  isMainFrame: boolean;
  validatedURL: string;
};

const ERR_ABORTED = -3;

export type WebviewHandlers = {
  onMoved: (moved: { url?: string; title?: string }) => void;
  onAddress: (url: string) => void;
  onPageReady: () => void;
};

export type Webview = {
  element: RefObject<WebviewElement | null>;
  attach: (element: HTMLElement | null) => void;
  loadError: string;
  canGo: { back: boolean; forward: boolean };
};

type Listeners = {
  handlers: RefObject<WebviewHandlers>;
  setCanGo: (canGo: Webview["canGo"]) => void;
  setLoadError: (error: string) => void;
};

function listen(view: WebviewElement, { handlers, setCanGo, setLoadError }: Listeners): void {
  const onNavigate = (event: Event): void => {
    const { url, isMainFrame = true } = event as NavigationEvent;
    if (!isMainFrame || !/^https?:/.test(url)) return;
    handlers.current.onMoved({ url });
    handlers.current.onAddress(url);
    setCanGo({ back: view.canGoBack(), forward: view.canGoForward() });
  };
  view.addEventListener("did-navigate", onNavigate);
  view.addEventListener("did-navigate-in-page", onNavigate);
  view.addEventListener("page-title-updated", (event) =>
    handlers.current.onMoved({ title: (event as TitleEvent).title }),
  );
  view.addEventListener("dom-ready", () => handlers.current.onPageReady());
  view.addEventListener("did-start-loading", () => setLoadError(""));
  view.addEventListener("did-fail-load", (event) => {
    const { errorCode, errorDescription, isMainFrame, validatedURL } = event as LoadFailureEvent;
    if (isMainFrame && errorCode !== ERR_ABORTED)
      setLoadError(`${validatedURL} did not load (${errorDescription}).`);
  });
}

export function useWebview(handlers: WebviewHandlers): Webview {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const element = useRef<WebviewElement | null>(null);
  const [loadError, setLoadError] = useState("");
  const [canGo, setCanGo] = useState({ back: false, forward: false });
  const attach = useCallback((attached: HTMLElement | null): void => {
    const view = attached as WebviewElement | null;
    element.current = view;
    if (view) listen(view, { handlers: handlersRef, setCanGo, setLoadError });
  }, []);
  return { element, attach, loadError, canGo };
}
