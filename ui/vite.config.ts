import { cpSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/** What pdf.js reads by name while it runs: fonts, character maps and decoders a PDF may need. */
const pdfExtras = {
  name: "pdf-extras",
  writeBundle: () => {
    for (const dir of ["cmaps", "standard_fonts", "wasm", "iccs"])
      cpSync(`node_modules/pdfjs-dist/${dir}`, `dist/assets/pdfjs/${dir}`, { recursive: true });
  },
};

export default defineConfig({
  plugins: [react(), pdfExtras],
  build: { outDir: "dist", emptyOutDir: true },
  server: { proxy: { "/api": `http://127.0.0.1:${process.env.API_PORT ?? 8765}` } },
});
