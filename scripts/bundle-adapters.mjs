import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
const output = "build/adapters";
const claude = dirname(require.resolve("@agentclientprotocol/claude-agent-acp/package.json"));
await mkdir(output, { recursive: true });

// Only Claude Code uses a bundled ACP adapter. Codex runs its own app-server.
const { metafile } = await build({
  entryPoints: [join(claude, "dist/index.js")],
  outfile: join(output, "claude.mjs"),
  platform: "node",
  format: "esm",
  target: "node22",
  bundle: true,
  metafile: true,
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
});

// Keep the licenses of the packages included in the Claude bundle. esbuild
// uses forward slashes in its input paths, including on Windows.
const packages = new Set();
for (const input of Object.keys(metafile.inputs)) {
  const root = input.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0];
  if (root) packages.add(root);
}
const notices = await Promise.all([...packages].map(async root => {
  const { name, version } = require(resolve(root, "package.json"));
  const license = await readFile(join(root, "LICENSE"), "utf8")
    .catch(() => readFile(join(root, "LICENSE.md"), "utf8"));
  return `${name} ${version}\n${license}`;
}));
await writeFile(join(output, "LICENSES.txt"), notices.join("\n\n"));
