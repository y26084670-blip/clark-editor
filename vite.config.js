import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import { libavAssets } from "@clark/action-recording/vite";
import { examplesAssetsPlugin } from "./scripts/serve-examples-assets.mjs";
import { readFileSync } from "node:fs";

const serverWizard = "ClarkServerInstall.html";

function publishedUpdates() {
  const feed = JSON.parse(readFileSync(new URL("./data/updates/changes.json", import.meta.url), "utf8"));
  // Editors append tips to the shared journal. Both clients display feed order.
  if (Array.isArray(feed.recommendations)) feed.recommendations.reverse();
  return JSON.stringify(feed, null, 2) + "\n";
}

export default defineConfig({
  build: {
    rolldownOptions: {
      output: {
        // Keep the wizard bookmarkable while retaining Vite's normal asset hashes.
        assetFileNames: ({ names }) =>
          names.includes(serverWizard) ? serverWizard : "assets/[name]-[hash].[ext]",
      },
    },
  },
  plugins: [solid(), libavAssets(), examplesAssetsPlugin(), {
    name: "clark-server-wizard-redirects",
    generateBundle() {
      // Old Editor tabs and bookmarks still use the URLs from 5.4.4 and 5.4.5.
      const target = `../${serverWizard}`;
      const source = `<!doctype html>
<html lang="ru"><head>
<meta charset="utf-8">
<meta http-equiv="refresh" content="0;url=${target}">
<title>Установка сервера CLARK</title>
</head><body><a href="${target}">Открыть мастер установки сервера</a></body></html>
`;
      for (const hash of ["HcYBkXFy", "D8ar5dRg"]) {
        this.emitFile({ type: "asset", fileName: `assets/ClarkServerInstall-${hash}.html`, source });
      }
    },
  }, {
    name: "clark-updates",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.split("?")[0] !== "/updates.json") return next();
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.end(publishedUpdates());
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "updates.json",
        source: publishedUpdates() });
    },
  }, {
    name: "third-party-notices",
    generateBundle() {
      // This project uses .generated as publicDir, so public/ is not copied.
      this.emitFile({ type: "asset", fileName: "third-party-notices.txt",
        source: readFileSync(new URL("./public/third-party-notices.txt", import.meta.url), "utf8") });
    },
  }],
  publicDir: ".generated",
  server: { host: "127.0.0.1", port: 5173, strictPort: true },
  preview: { host: "127.0.0.1", port: 4173, strictPort: true },
});
