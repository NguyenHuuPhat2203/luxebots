import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App, { type Theme } from "./App.tsx";
import "./styles/tokens.css";
import "./styles/mobile.css";

declare global {
  interface ImportMeta {
    readonly env: {
      readonly PROD: boolean;
    };
  }
}

function readInitialTheme(): Theme {
  try {
    return window.localStorage.getItem("theme-pick") === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

const initialTheme: Theme = readInitialTheme();
document.documentElement.dataset.theme = initialTheme;

const themeColorMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
if (themeColorMeta) {
  themeColorMeta.content = initialTheme === "light" ? "#e2ddd1" : "#161513";
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <App initialTheme={initialTheme} />
    </StrictMode>,
  );
}

if (import.meta.env.PROD && "serviceWorker" in navigator && window.isSecureContext) {
  const register = (): void => {
    void navigator.serviceWorker.register("/sw.js").catch((): undefined => undefined);
  };
  if (document.readyState === "complete") {
    register();
  } else {
    window.addEventListener("load", register, { once: true });
  }
}
