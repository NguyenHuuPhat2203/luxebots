import { cpSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin, type UserConfig } from "vite";
import { DEFAULT_PORT } from "../src/core/defaults.ts";

const PDFJS_FOLDERS_READ_BY_NAME: readonly string[] = ["cmaps", "standard_fonts", "wasm", "iccs"];

const copyPdfjsRuntimeFiles: Plugin = {
  name: "copy-pdfjs-runtime-files",
  writeBundle: (): void => {
    for (const folder of PDFJS_FOLDERS_READ_BY_NAME) {
      const target = `dist/assets/pdfjs/${folder}`;
      cpSync(`node_modules/pdfjs-dist/${folder}`, target, { recursive: true });
    }
  },
};

const ACCESS_KEY: string | undefined = process.env.LUXEBOTS_ACCESS_KEY;

const config: UserConfig = {
  plugins: [react(), copyPdfjsRuntimeFiles],
  build: { outDir: "dist", emptyOutDir: true },
  server: {
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${process.env.API_PORT ?? DEFAULT_PORT}`,
        headers: ACCESS_KEY ? { authorization: `Bearer ${ACCESS_KEY}` } : {},
      },
    },
  },
};

export default defineConfig(config);
