import type { Theme } from "./shared";

declare global {
  interface Window {
    luxebotsApp?: {
      show(): void;
      pickFolder(): Promise<string | null>;
      theme(name: Theme): void;
    };
  }
}

export const desktop: Window["luxebotsApp"] = window.luxebotsApp;
