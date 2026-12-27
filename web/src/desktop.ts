// What the desktop app lends the page (`desktop/preload.cjs`); a browser has none of it.
import type { Theme } from "./shared";

declare global {
  interface Window {
    luxebotsApp?: {
      /** the window back on screen, from behind the others or closed */
      show(): void;
      /** a folder picked in the system's own dialog; null: none */
      pickFolder(): Promise<string | null>;
      /** the window's own buttons take the theme's colours */
      theme(name: Theme): void;
    };
  }
}

export const desktop = window.luxebotsApp;
