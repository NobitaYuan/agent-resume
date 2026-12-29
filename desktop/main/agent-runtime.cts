import { constants } from "node:fs";
import { access, open, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import type { AgentInfo, AgentProvider } from "../bridge.cjs";
import { AgentFailure } from "./agent-errors.cjs";
import type { AdapterLaunch } from "./agent-rpc.cjs";
import agents from "./agent-providers.json";

async function file(path: string) {
  return stat(path).then(result => result.isFile(), () => false);
}

async function executable(path: string, windows: boolean) {
  if (!await file(path)) return false;
  try {
    if (!windows) {
      await access(path, constants.X_OK);
      return true;
    }
    // An incomplete npm install may leave a text placeholder named claude.exe.
    if (!/\.exe$/i.test(path)) return false;
    const handle = await open(path, "r");
    try {
      const { buffer } = await handle.read(Buffer.alloc(2));
      return buffer.toString() === "MZ";
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

type System = { env: NodeJS.ProcessEnv; home: string; platform: NodeJS.Platform; arch: string };

function directories({ env, home, platform }: System) {
  const windows = platform === "win32";
  const paths = (env.PATH || env.Path || "").split(windows ? ";" : ":");
  paths.push(join(home, ".local/bin"), join(home, ".claude/local"), join(home, ".volta/bin"), join(home, ".bun/bin"));
  if (env.PNPM_HOME) paths.push(env.PNPM_HOME);
  if (env.npm_config_prefix) paths.push(join(env.npm_config_prefix, windows ? "" : "bin"));
  if (windows) {
    const local = env.LOCALAPPDATA || join(home, "AppData/Local");
    paths.push(join(env.APPDATA || join(home, "AppData/Roaming"), "npm"), join(local, "pnpm"),
      join(local, "Programs/nodejs"), join(local, "Microsoft/WinGet/Links"),
      join(env.ProgramFiles || "C:\\Program Files", "nodejs"), join(home, "scoop/shims"));
    if (env.NVM_SYMLINK) paths.push(env.NVM_SYMLINK);
  } else {
    paths.push(join(home, ".npm-global/bin"), "/opt/homebrew/bin", "/usr/local/bin",
      "/usr/bin", "/home/linuxbrew/.linuxbrew/bin", "/snap/bin");
  }
  // Empty/relative PATH entries could resolve inside the user's resume folder.
  return paths.map(path => path.trim().replace(/^"(.*)"$/, "$1")).filter(isAbsolute);
}

// Never run a Windows npm shim through cmd/PowerShell. Resolve the package
// beside a global shim or above node_modules/.bin, including pnpm symlinks.
async function npmExecutable(provider: AgentProvider, root: string, { platform, arch }: System) {
  const windows = platform === "win32";
  const scope = provider === "codex" ? "@openai" : "@anthropic-ai";
  const name = provider === "codex" ? "codex" : "claude-code";
  const pkg = await realpath(join(root, scope, name)).catch(() => null);
  if (!pkg) return;
  const native = name + "-" + platform + "-" + arch;
  const roots = [join(pkg, "node_modules", scope, native), join(dirname(pkg), native), pkg];
  const binary = windows ? provider + ".exe" : provider;
  const target = windows ? "pc-windows-msvc" : platform === "darwin" ? "apple-darwin" : "unknown-linux-musl";
  const triple = (arch === "arm64" ? "aarch64" : "x86_64") + "-" + target;
  for (const dir of roots) {
    const paths = provider === "codex"
      ? ["bin", "codex"].map(sub => join(dir, "vendor", triple, sub, binary))
      : [join(dir, "bin", binary), join(dir, binary)];
    for (const path of paths) if (await executable(path, windows)) return path;
  }
}

export async function findAgentExecutable(provider: AgentProvider, system: System = {
  env: process.env, home: homedir(), platform: process.platform, arch: process.arch,
}) {
  const windows = system.platform === "win32";
  const override = system.env[agents[provider].variable];
  if (override && isAbsolute(override) && await executable(override, windows)) return override;
  const paths = directories(system);
  if (windows && override && isAbsolute(override) && /\.(cmd|ps1)$/i.test(override)) {
    paths.unshift(dirname(override));
  }
  for (const dir of new Set(paths)) {
    const command = join(dir, provider);
    if (windows) {
      if (await executable(command + ".exe", true)) return command + ".exe";
      if (!await file(command + ".cmd") && !await file(command + ".ps1")) continue;
      const root = basename(dir) === ".bin" ? dirname(dir) : join(dir, "node_modules");
      const path = await npmExecutable(provider, root, system);
      if (path) return path;
    } else if (await executable(command, false)) {
      const target = await realpath(command).catch(() => command);
      const modules = target.lastIndexOf("/node_modules/");
      if (modules >= 0) {
        const path = await npmExecutable(provider, target.slice(0, modules + "/node_modules".length), system);
        if (path) return path;
      }
      return command;
    }
  }
}

async function adapterPath(provider: AgentProvider) {
  // Electron sets defaultApp for "electron .". Plain Node can run the same
  // discovery code in tests without importing Electron or starting a process.
  const runtime = process as NodeJS.Process & { defaultApp?: boolean; resourcesPath?: string };
  let entry: string;
  if (runtime.resourcesPath && !runtime.defaultApp) {
    entry = join(runtime.resourcesPath, "adapters", provider + ".mjs");
  } else {
    try {
      const manifest = require.resolve("@agentclientprotocol/" + agents[provider].adapter + "/package.json");
      entry = join(dirname(manifest), "dist/index.js");
    } catch {
      return;
    }
  }
  if (await file(entry)) return entry;
}

async function inspectAgent(provider: AgentProvider) {
  const cli = await findAgentExecutable(provider);
  const adapter = agents[provider].adapter ? await adapterPath(provider) : null;
  const name = agents[provider].name;
  const detail = !cli ? "未找到 " + name + "，请安装后重试。"
    : adapter === undefined ? name + " 适配器缺失，请重新安装应用。"
    : "已检测到本机 " + name;
  return { cli, adapter, detail };
}

export async function discoverAgents(): Promise<AgentInfo[]> {
  return Promise.all((Object.keys(agents) as AgentProvider[]).map(async provider => {
    const { cli, adapter, detail } = await inspectAgent(provider);
    return { provider, available: Boolean(cli && adapter !== undefined), detail };
  }));
}

export async function adapterLaunch(provider: AgentProvider): Promise<AdapterLaunch> {
  const { cli, adapter, detail } = await inspectAgent(provider);
  if (!cli || adapter === undefined) throw new AgentFailure(detail);
  // A terminal opened by another Agent can carry its session identity. Keep
  // user configuration/authentication, but never reuse an enclosing session.
  const env = { ...process.env };
  const omit = new Set([
    "NODE_OPTIONS", "NODE_PATH", "ELECTRON_RUN_AS_NODE", "CLAUDE_AGENT_LOGS", "APP_SERVER_LOGS",
    "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ID", "CODEX_INTERNAL_ORIGINATOR_OVERRIDE",
    "CODEX_APP_TOOLS_PIPE_PATH", "CODEX_MCP_PARENT_PID", "CODEX_MCP_PARENT_BINDING", "CODEX_SHELL",
    "CODEX_SESSION_ID", "CODEX_THREAD_ID", "CODEX_TOOL_CALL_ID", "CODEX_CI", agents[provider].variable,
  ]);
  // The standalone CLI starts its own app-server. Inheriting the desktop
  // host's registration makes even read-only commands expect its private
  // runtime provisioning service. Keep the user's sandbox and profile intact.
  if (provider === "codex") omit.add("CODEX_WINDOWS_REGISTERED_CORE");
  for (const key of Object.keys(env)) if (omit.has(key.toUpperCase())) delete env[key];
  // GUI processes can inherit a shorter PATH. Keep existing absolute paths in
  // order and include local installation directories for native MCP commands.
  const search = directories({ env, home: homedir(), platform: process.platform, arch: process.arch });
  for (const key of Object.keys(env)) {
    if (key === "PATH" || (process.platform === "win32" && key.toUpperCase() === "PATH")) delete env[key];
  }
  env.PATH = [...new Set([...search, dirname(cli)])].join(delimiter);
  if (adapter === null) return { command: cli, args: ["app-server"], env, protocol: "codex" };
  env.ELECTRON_RUN_AS_NODE = "1";
  env[agents[provider].variable] = cli;
  return { command: process.execPath, args: [adapter], env, protocol: "acp" };
}
