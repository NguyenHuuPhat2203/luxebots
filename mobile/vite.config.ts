import { cpSync, createReadStream, existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const sharedAssetsDir = path.resolve(rootDir, "../ui/public/assets");

const MIME_TYPES: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
};

function sharedUiAssets(): Plugin {
  return {
    name: "shared-ui-assets",
    configureServer(server) {
      server.middlewares.use("/assets", (req, res, next) => {
        const cleanUrl = (req.url ?? "/").split("?")[0];
        const rel = decodeURIComponent(cleanUrl).replace(/^\/+/, "");
        const target = path.resolve(sharedAssetsDir, rel);
        if (!target.startsWith(`${sharedAssetsDir}${path.sep}`)) return next();
        if (!existsSync(target) || !statSync(target).isFile()) return next();
        const ext = path.extname(target).toLowerCase();
        res.setHeader("Content-Type", MIME_TYPES[ext] ?? "application/octet-stream");
        createReadStream(target).pipe(res);
      });
    },
    closeBundle() {
      if (!existsSync(sharedAssetsDir)) return;
      cpSync(sharedAssetsDir, path.resolve(rootDir, "dist/assets"), { recursive: true });
    },
  };
}

export default defineConfig({
  plugins: [react(), sharedUiAssets()],
  build: { outDir: "dist", emptyOutDir: true },
  server: { fs: { allow: [".."] } },
});
