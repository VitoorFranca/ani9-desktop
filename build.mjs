// Bundles main and the three preloads with esbuild (CommonJS for Electron), so
// the packaged app needs no node_modules, and copies the static pages.
import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync } from "node:fs";

const common = {
  bundle: true,
  sourcemap: true,
  logLevel: "warning",
  platform: "node",
  format: "cjs",
  external: ["electron"],
};
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });
await Promise.all([
  build({
    ...common,
    entryPoints: ["src/main/index.ts"],
    outfile: "dist/main.js",
    target: "node22",
    // Only a test build names a feed of releases (a server on this Mac, see updates.ts › testFeed).
    define: { __ANI9_UPDATE_FEED__: JSON.stringify(process.env.ANI9_UPDATE_FEED ?? "") },
  }),
  // Sandboxed preloads: Chromium, not Node.
  build({ ...common, entryPoints: ["src/preload/index.ts"], outfile: "dist/preload.js", target: "chrome140" }),
  build({ ...common, entryPoints: ["src/preload/aviso.ts"], outfile: "dist/aviso-preload.js", target: "chrome140" }),
  build({ ...common, entryPoints: ["src/preload/island.ts"], outfile: "dist/ilha-preload.js", target: "chrome140" }),
]);
cpSync("static", "dist/static", { recursive: true });
console.log("build pronto em dist/");
