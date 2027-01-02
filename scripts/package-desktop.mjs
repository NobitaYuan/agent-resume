import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import electron from "electron";
import { build, DIR_TARGET, Platform } from "electron-builder";
import "./bundle-adapters.mjs";

// The compiled shell needs only built-in modules. Staging it separately keeps
// Web server dependencies and project files out of the desktop distribution.
const require = createRequire(import.meta.url);
const { productName } = require("../package.json");
const preview = process.argv.slice(2).find(arg => arg === "--preview" || arg.startsWith("--preview="));
const label = preview?.split("=")[1] ?? "preview";
if (!/^[a-z0-9-]+$/.test(label)) throw new Error("Invalid preview label");
await writeFile("build/desktop/package.json", JSON.stringify({
  name: "agent-resume", productName, main: "main/index.cjs",
  description: "AgentResume desktop development build", version: "0.0.0-dev",
}, null, 2));

await build({
  targets: Platform.current().createTarget(DIR_TARGET),
  publish: "never",
  config: {
    appId: "app.agentresume.desktop",
    productName,
    directories: {
      app: "build/desktop",
      output: preview ? `build/release-${label}` : "build/release",
    },
    electronVersion: require("electron/package.json").version,
    electronDist: process.platform === "darwin" ? undefined : dirname(electron),
    win: { icon: "public/icon.png" },
    extraResources: [
      { from: "LICENSE", to: "LICENSE" },
      { from: "build/renderer/client/client-licenses.json", to: "client-licenses.json" },
      {
        from: dirname(require.resolve("pdfjs-dist/package.json")), to: "pdfjs",
        filter: ["build/pdf.min.mjs", "build/pdf.worker.min.mjs", "cmaps/**/*", "standard_fonts/**/*", "LICENSE"],
      },
      { from: "build/adapters", to: "adapters", filter: ["claude.mjs", "LICENSES.txt"] },
      { from: "build/desktop/mcp", to: "mcp", filter: ["*.cjs"] },
    ],
    // No Node dependencies at runtime. Avoid falling back to the Web project.
    beforeBuild: async () => false,
    files: [
      "main/**/*.cjs", "main/agent-providers.json", "preload/**/*.cjs",
      {
        from: "../renderer/client", to: "client",
        filter: [
          "_shell.html", "assets/**/*", "fonts/resume/**/*", "fonts/ui/**/*", "fonts/landing/**/*",
          "images/**/*", "template-snapshots/**/*", "*.png", "logo.svg", "favicon.ico",
        ],
      },
    ],
  },
});
