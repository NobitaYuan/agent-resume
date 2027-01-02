// Compare a specific unpacked app with the most recent local desktop build.
// Electron runs as Node to read ASAR files. Never execute the app being checked.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const executable = process.argv[2] || process.env.AGENTRESUME_TEST_EXE;

if (!executable) {
  console.error("请指定解包版可执行文件的路径，或设置 AGENTRESUME_TEST_EXE。");
  process.exitCode = 1;
} else if (!process.versions.electron) {
  const run = spawnSync(require("electron"), [fileURLToPath(import.meta.url), resolve(executable)], {
    windowsHide: true, stdio: "inherit", env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
} else {
  inspect(resolve(executable));
}

function inspect(exe) {
  if (!existsSync(exe) || !statSync(exe).isFile()) throw new Error("找不到所选的解包版可执行文件。");
  if (process.platform === "win32" && basename(exe).toLowerCase() !== require("../package.json").productName.toLowerCase() + ".exe") {
    throw new Error("请选择解包目录中的 AgentResume.exe。");
  }
  const root = dirname(exe);
  const resources = process.platform === "darwin" ? join(root, "..", "Resources") : join(root, "resources");
  const app = join(resources, "app.asar");
  const staged = resolve("build/desktop");
  const client = resolve("build/renderer/client");
  const pdf = dirname(require.resolve("pdfjs-dist/package.json"));
  const problems = [];
  let checked = 0;
  function compare(source, target, label) {
    if (!existsSync(source)) throw new Error("缺少本机构建文件 " + label + "，请重新构建并打包。");
    if (!existsSync(target) || !statSync(target).isFile()) problems.push("缺少 " + label);
    else if (!readFileSync(source).equals(readFileSync(target))) problems.push("内容不一致 " + label);
    checked++;
  }
  function tree(source, target, label) {
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      const next = [join(source, entry.name), join(target, entry.name), label + "/" + entry.name];
      if (entry.isDirectory()) tree(...next);
      else if (entry.isFile() && !entry.name.startsWith(".")) compare(...next);
    }
  }

  for (const area of ["main", "preload", "mcp"]) {
    const target = area === "mcp" ? resources : app;
    for (const file of readdirSync("desktop/" + area).filter(name => name.endsWith(".cts") || name === "agent-providers.json")) {
      const name = file.replace(/\.cts$/, ".cjs");
      compare(join(staged, area, name), join(target, area, name), area + "/" + name);
    }
  }
  compare(join(client, "_shell.html"), join(app, "client/_shell.html"), "client/_shell.html");
  for (const file of readdirSync(client).filter(name => /\.png$/.test(name) || ["logo.svg", "favicon.ico"].includes(name))) {
    compare(join(client, file), join(app, "client", file), "client/" + file);
  }
  for (const section of ["assets", "fonts/resume", "fonts/ui", "fonts/landing", "images", "template-snapshots"]) {
    tree(join(client, section), join(app, "client", section), "client/" + section);
  }
  for (const file of ["build/pdf.min.mjs", "build/pdf.worker.min.mjs", "LICENSE"]) {
    compare(join(pdf, file), join(resources, "pdfjs", file), "pdfjs/" + file);
  }
  for (const section of ["cmaps", "standard_fonts"]) {
    tree(join(pdf, section), join(resources, "pdfjs", section), "pdfjs/" + section);
  }
  for (const file of ["claude.mjs", "LICENSES.txt"]) {
    compare(join("build/adapters", file), join(resources, "adapters", file), "adapters/" + file);
  }
  compare("LICENSE", join(resources, "LICENSE"), "LICENSE");
  const notices = join(client, "client-licenses.json");
  compare(notices, join(resources, "client-licenses.json"), "client-licenses.json");
  const entries = JSON.parse(readFileSync(notices, "utf8"));
  if (!Array.isArray(entries) || !entries.length || entries.some(entry => !entry.name || !entry.version)) {
    throw new Error("客户端依赖清单缺少包名或版本，请检查桌面构建。");
  }
  // A byte match only proves that the generated inventory was shipped.
  // A dependency can declare an identifier without shipping a license file.
  const incomplete = entries.filter(entry => !entry.identifier || !entry.text);
  if (incomplete.length) {
    console.warn(`客户端 ${entries.length} 项依赖中有 ${incomplete.length} 项缺少许可标识或原文，分发前请核对 client-licenses.json。`);
  }

  if (problems.length) {
    console.error("解包版有 " + problems.length + " 项文件缺失或不匹配，请核对所选版本和最近一次构建。");
    for (const problem of problems.slice(0, 8)) console.error(problem);
    process.exitCode = 1;
  } else {
    console.log("已核对 " + checked + " 个文件，所选桌面包与本次构建一致。");
  }
}
