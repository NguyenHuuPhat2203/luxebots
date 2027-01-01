import { DEFAULT_PORT } from "../src/core/defaults.ts";

export const APP_ID: string = "dev.luxebots.app";
export const CHECKOUT_APP_ID: string = "dev.luxebots.dev";
export const ORIGIN: string = `http://127.0.0.1:${DEFAULT_PORT}`;
export const CORE_LISTENING: string = "listening";

export interface CoreListening {
  readonly state: string;
  readonly accessKey: string | null;
}
