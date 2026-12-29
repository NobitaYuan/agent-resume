// Opt in with node tests/desktop-codex-command.mjs after pnpm desktop:build.
// Exercises the native shell in the driver's environment without a thread or model.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

function failureCategory(detail) {
  if (/runtime provisioning service|refusing helper fallback/i.test(detail)) return "runtime unavailable";
  if (/denied|forbidden|permission/i.test(detail)) return "access denied";
  if (/sandbox/i.test(detail)) return "sandbox error";
  if (/timed out|timeout/i.test(detail)) return "timeout";
  return "command failed";
}

async function check(cwd, marker) {
  const { adapterLaunch } = await import("../build/desktop/main/agent-runtime.cjs");
  const { command: executable, args, env } = await adapterLaunch("codex");
  const command = process.platform === "win32"
    ? [join(env.SystemRoot || "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe"),
      "-NoProfile", "-NonInteractive", "-Command", "Get-Content -LiteralPath ./sample.txt -Raw"]
    : ["cat", "sample.txt"];
  const child = spawn(executable, args, {
    cwd, env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
  });
  const closed = new Promise(resolve => child.once("close", resolve));
  let failure = "app-server disconnected";
  child.once("error", () => { failure = "app-server unavailable"; });
  child.stdin.on("error", () => child.kill());
  const timeout = setTimeout(() => { failure = "timeout"; child.kill(); }, 45_000);
  const send = message => child.stdin.write(JSON.stringify(message) + "\n");
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  try {
    send({ id: 1, method: "initialize", params: {
      clientInfo: { name: "AgentResume", version: "0.1.0" }, capabilities: { experimentalApi: true },
    } });
    let expected = 1;
    for await (const line of lines) {
      const response = JSON.parse(line);
      if (response.method || response.id !== expected) continue;
      if (response.error) return failureCategory(response.error.message);
      if (expected === 1) {
        expected = 2;
        send({ method: "initialized" });
        send({ id: 2, method: "command/exec", params: {
          command, cwd, timeoutMs: 20_000, sandboxPolicy: { type: "readOnly", networkAccess: false },
        } });
        continue;
      }
      const { exitCode, stdout, stderr } = response.result;
      if (exitCode !== 0) return failureCategory(stderr);
      return stdout.trim() === marker ? null : "unexpected output";
    }
    return failure;
  } finally {
    clearTimeout(timeout);
    child.stdin.end();
    const stop = setTimeout(() => child.kill(), 2500);
    await closed;
    clearTimeout(stop);
  }
}

async function main() {
  const cwd = await mkdtemp(join(await realpath(tmpdir()), "AgentResume command "));
  const file = join(cwd, "sample.txt");
  const marker = randomUUID();
  try {
    await writeFile(file, marker);
    return await check(cwd, marker);
  } finally {
    await unlink(file);
    await rmdir(cwd);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const failure = await main().catch(() => "setup, protocol or cleanup failure");
  if (failure) {
    console.error("Codex command/exec FAIL:", failure);
    process.exitCode = 1;
  } else {
    console.log("Codex command/exec PASS (read-only, synthetic file)");
  }
}
