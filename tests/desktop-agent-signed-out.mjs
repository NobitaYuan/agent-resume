// Explicit Windows check against installed CLIs. Only request the model
// catalog. No prompt, resume, saved credentials or interactive login.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { readAgentCatalog } from "../build/desktop/main/agent-catalog.cjs";
import { loginRequired } from "../build/desktop/main/agent-errors.cjs";
import { adapterLaunch } from "../build/desktop/main/agent-runtime.cjs";

for (const provider of ["codex", "claude"]) {
  test(provider + " catalog reports a missing login with an empty Windows profile", {
    skip: process.platform !== "win32",
    timeout: 60_000,
  }, async t => {
    const launch = await adapterLaunch(provider);
    const temp = await realpath(tmpdir());
    const home = await mkdtemp(join(temp, "AgentResume 空白用户 "));
    t.after(async () => {
      assert.equal(dirname(home), temp);
      await rm(home, { recursive: true, force: true, maxRetries: 5 });
    });

    // Allow only paths needed for native execution. In particular never
    // inherit API keys, managed endpoints, agent settings or session IDs.
    const env = {
      HOME: home, USERPROFILE: home, TEMP: home, TMP: home,
      APPDATA: join(home, "Roaming"), LOCALAPPDATA: join(home, "Local"),
      CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1",
    };
    for (const [key, value] of Object.entries(launch.env)) {
      if (/^(?:SystemRoot|windir|ComSpec|Path|PathExt|ProgramFiles|ProgramFiles\(x86\)|CLAUDE_CODE_EXECUTABLE|CLAUDE_CODE_GIT_BASH_PATH)$/i.test(key)) {
        env[key] = value;
      }
    }
    for (const dir of [env.APPDATA, env.LOCALAPPDATA, env.CODEX_HOME, env.CLAUDE_CONFIG_DIR]) await mkdir(dir);
    await writeFile(join(env.CODEX_HOME, "config.toml"), 'cli_auth_credentials_store = "file"\n');
    const exe = process.env.AGENTRESUME_TEST_EXE;
    if (provider === "claude" && exe) {
      launch.args = [join(dirname(resolve(exe)), "resources", "adapters", "claude.mjs")];
    }
    const signal = AbortSignal.timeout(45_000);
    await assert.rejects(
      readAgentCatalog(provider, undefined, signal, async () => ({ ...launch, env })),
      { message: loginRequired(provider).message },
    );
  });
}
