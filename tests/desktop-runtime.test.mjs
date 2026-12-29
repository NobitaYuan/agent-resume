import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import test from "node:test";
import { adapterLaunch, discoverAgents, findAgentExecutable } from "../build/desktop/main/agent-runtime.cjs";
import {
  decodePermission, decodeUpdate, modelOptions, modelRequest, sessionOptions, settingRequest,
} from "../build/desktop/main/acp-protocol.cjs";

test("model selection supports grouped config and legacy ACP models without trusting malformed options", () => {
  const options = modelOptions({ configOptions: [null, {
    category: "model", id: "inference", currentValue: "a",
    options: [{ options: [null, { value: "a", name: "Model A" }, { value: 1 }] }, { value: "b" }],
  }] });
  assert.deepEqual(options.models, [{ id: "a", name: "Model A" }, { id: "b", name: "b" }]);
  assert.deepEqual(modelRequest("s", "b", options.configId), {
    method: "session/set_config_option", params: { sessionId: "s", configId: "inference", value: "b" },
  });
  const legacy = modelOptions({ models: { currentModelId: "a", availableModels: [{ modelId: "a" }] } });
  assert.deepEqual(legacy.models, [{ id: "a", name: "a" }]);
  assert.deepEqual(modelRequest("s", "a", legacy.configId), {
    method: "session/set_model", params: { sessionId: "s", modelId: "a" },
  });
});

test("ACP options retain allowed values and descriptions across grouped permissions, effort and speed", () => {
  const config = sessionOptions({
    modes: { currentModeId: "legacy", availableModes: [{ id: "legacy" }] },
    configOptions: [
      { id: "mode", name: "Permissions", category: "mode", type: "select", currentValue: "read-only", options: [
        { group: "sandbox-modes", options: [{ value: "read-only", description: "Ask before writing" }] },
        { group: "permission-profiles", options: [{ value: "permission-profile:custom", name: "Custom" }] },
      ] },
      { id: "collaboration_mode", type: "select", currentValue: "plan", options: [{ value: "plan" }] },
      { id: "effort", type: "select", currentValue: "low", options: [{ value: "low" }, { value: "high" }] },
      { id: "fast", type: "select", currentValue: "off", options: [{ value: "off" }, { value: "on" }] },
      { id: "ultracode", type: "boolean", currentValue: false },
      { id: "unknown", type: "extension", currentValue: "hidden", options: [{ value: "hidden" }] },
      { id: "broken", type: "select", currentValue: "a", options: [{ value: 5 }, null] },
    ],
  });
  assert.deepEqual(config.settings.map(s => s.kind), ["permission", "other", "effort", "speed", "other"]);
  assert.equal(config.settings[0].choices[0].description, "Ask before writing");
  assert.equal(settingRequest("s", config, "mode", "legacy"), undefined);
  assert.deepEqual(settingRequest("s", config, "mode", "permission-profile:custom"), {
    method: "session/set_config_option", params: { sessionId: "s", configId: "mode", value: "permission-profile:custom" },
  });
  assert.deepEqual(settingRequest("s", config, "fast", "on").params, { sessionId: "s", configId: "fast", value: "on" });
  assert.deepEqual(settingRequest("s", config, "ultracode", "on").params,
    { sessionId: "s", configId: "ultracode", type: "boolean", value: true });
  assert.equal(decodeUpdate({ sessionUpdate: "config_option_update", configOptions: null }), undefined);
});

test("unexpected chunk types, hidden reasoning and malformed permission choices are ignored", () => {
  for (const sessionUpdate of ["agent_thought_chunk", "user_message_chunk", "future_event"]) {
    assert.equal(decodeUpdate({ sessionUpdate, content: { type: "text", text: "private" } }), undefined);
  }
  assert.equal(decodeUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: {} } }), undefined);
  assert.equal(decodePermission({ toolCall: {}, options: [null, { optionId: "allow" }] }), undefined);
  const approval = decodePermission({
    toolCall: { kind: "edit", locations: [{ path: "resume.json" }], rawInput: { nested: { githubKey: "secret" } } },
    options: [{ optionId: "cancel", kind: "reject_once", name: "拒绝" }],
  });
  assert.deepEqual(approval.paths, ["resume.json"]);
  assert.doesNotMatch(approval.detail, /secret/);
});

test("ACP tools distinguish review decisions, process errors, and missing result metadata", () => {
  const decode = data => decodeUpdate({ sessionUpdate: "tool_call_update", toolCallId: "process", status: "failed", ...data });
  for (const [outcome, expected] of [["denied", "denied"], ["aborted", "interrupted"], ["timedOut", "interrupted"], ["approved", "done"]]) {
    const event = decode({ toolCallId: "guardian_assessment:1",
      rawInput: { targetItemId: "cmd", review: { status: outcome, rationale: "合成权限规则" } } });
    assert.equal(event.reviewFor, "cmd");
    assert.equal(event.status, expected);
    if (outcome === "denied") assert.equal(event.toolDetail, "合成权限规则");
  }
  const error = decode({
    title: "command --token private-fixture",
    content: [{ type: "content", content: { type: "text", text: "app runtime provisioning service is unavailable; private-fixture" } }],
    _meta: { terminal_exit: { exit_code: 3 } },
  });
  assert.match(error.toolDetail, /应用运行时.*退出码 3/);
  assert.doesNotMatch(JSON.stringify(error), /private-fixture/);
  assert.equal(decode({ rawOutput: { exit_code: null, stdout: "data" } }).toolDetail, undefined);
  const missing = decode({ rawOutput: [{ type: "text", text: "ENOENT: private-fixture" }] });
  assert.match(missing.toolDetail, /找不到/);
  assert.doesNotMatch(JSON.stringify(missing), /private-fixture/);
  assert.equal(decode({ status: "cancelled" }).status, "interrupted");
  assert.equal(decode({ status: "declined" }).status, "denied");
});

async function setup(t) {
  const temp = await realpath(tmpdir());
  const home = await mkdtemp(join(temp, "AgentResume 测试 CLI "));
  t.after(async () => {
    assert.equal(dirname(home), temp);
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  });
  const system = { home, env: { ProgramFiles: join(home, "Program Files") }, arch: "x64", platform: "win32" };
  const fixture = async (file, content = "MZ fixture") => {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content, { mode: 0o755 });
    return file;
  };
  return { home, system, fixture };
}

function setEnv(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
}

test("Windows discovery finds native Codex and Claude without PATH or running npm scripts", async t => {
  const { home, system, fixture } = await setup(t);
  const node = join(system.env.ProgramFiles, "nodejs");
  await fixture(join(node, "codex.cmd"), "");
  await fixture(join(home, ".local/bin/claude.exe"), "unfinished install");
  assert.equal(await findAgentExecutable("codex", system), undefined);
  assert.equal(await findAgentExecutable("claude", system), undefined);

  const codex = await fixture(join(node, "node_modules/@openai/codex/node_modules/@openai/codex-win32-x64",
    "vendor/x86_64-pc-windows-msvc/bin/codex.exe"));
  const claude = await fixture(join(home, ".local/bin/claude.exe"));
  assert.equal(await findAgentExecutable("codex", system), codex);
  assert.equal(await findAgentExecutable("claude", system), claude);
});

test("Windows PATH order, quoted entries, npm .bin and explicit overrides", async t => {
  const { home, system, fixture } = await setup(t);
  const modules = join(home, "安装 位置", "node_modules");
  const bin = join(modules, ".bin");
  const other = join(home, "other");
  system.env.Path = ";.;relative;\"" + bin + "\";" + other;
  await fixture(join(bin, "claude.ps1"), "");
  const npm = await fixture(join(modules, "@anthropic-ai/claude-code/bin/claude.exe"));
  const standalone = await fixture(join(other, "claude.exe"));
  assert.equal(await findAgentExecutable("claude", system), npm);
  system.env.CLAUDE_CODE_EXECUTABLE = standalone;
  assert.equal(await findAgentExecutable("claude", system), standalone);
});

test("Unix searches user installations when launched without a shell", async t => {
  const { home, system, fixture } = await setup(t);
  const codex = await fixture(join(home, ".local/bin/codex"));
  for (const platform of ["linux", "darwin"]) {
    assert.equal(await findAgentExecutable("codex", { ...system, platform }), codex);
  }
});

test("discovery only returns status and launch preserves CLI settings without parent session flags", async t => {
  setEnv(t, {
    CODEX_PATH: process.execPath, CLAUDE_CODE_EXECUTABLE: process.execPath, CLAUDECODE: "1",
    CODEX_THREAD_ID: "outer", CODEX_HOME: "test-home", NODE_OPTIONS: "--trace-warnings",
  });
  const results = await discoverAgents();
  assert.deepEqual(results.map(item => item.provider), ["codex", "claude"]);
  for (const info of results) {
    assert.equal(info.available, true);
    assert.deepEqual(Object.keys(info).sort(), ["available", "detail", "provider"]);
    assert.equal(info.detail.includes(process.execPath), false);
    const { command, args, env, protocol } = await adapterLaunch(info.provider);
    assert.equal(command, process.execPath);
    assert.equal(args.length, 1);
    if (info.provider === "codex") {
      assert.equal(protocol, "codex");
      assert.deepEqual(args, ["app-server"]);
      assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
      assert.equal(env.CODEX_PATH, undefined);
    } else {
      assert.equal(protocol, "acp");
      assert.ok(args[0].endsWith(join("dist", "index.js")));
      assert.equal(env.ELECTRON_RUN_AS_NODE, "1");
      assert.equal(env.CLAUDE_CODE_EXECUTABLE, process.execPath);
    }
    assert.equal(env.CODEX_HOME, "test-home");
    assert.ok(env.PATH.split(delimiter).every(isAbsolute));
    assert.ok(env.PATH.split(delimiter).includes(dirname(process.execPath)));
    for (const key of ["CODEX_THREAD_ID", "CLAUDECODE", "NODE_OPTIONS"]) assert.equal(env[key], undefined);
  }
  assert.equal(process.env.CODEX_THREAD_ID, "outer");
  assert.equal(process.env.CLAUDECODE, "1");
});

test("a standalone Codex server drops the host registration but retains native policy and tools", async t => {
  const settings = {
    CODEX_HOME: "fixture-home",
    CODEX_PERMISSION_PROFILE: "fixture-profile",
    CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY: "fixture-sandbox",
    CODEX_APP_RUNTIME_CLI_PATH: "fixture-runtime",
    CODEX_MCP_NODE_PATH: "fixture-node",
    CODEX_POWERSHELL_PATH: "fixture-shell",
  };
  setEnv(t, { ...settings, CODEX_PATH: process.execPath, CODEX_WINDOWS_REGISTERED_CORE: "1" });
  const { env } = await adapterLaunch("codex");
  assert.equal(env.CODEX_WINDOWS_REGISTERED_CORE, undefined);
  for (const [key, value] of Object.entries(settings)) assert.equal(env[key], value, key);
  assert.equal(process.env.CODEX_WINDOWS_REGISTERED_CORE, "1");
});

test("packaged Codex skips even a stale ACP bundle and Claude still needs its adapter", async t => {
  const { home, fixture } = await setup(t);
  setEnv(t, { CODEX_PATH: process.execPath, CLAUDE_CODE_EXECUTABLE: process.execPath });
  process.resourcesPath = join(home, "resources");
  t.after(() => { delete process.resourcesPath; });
  await fixture(join(process.resourcesPath, "adapters/codex.mjs"), "");
  assert.deepEqual((await adapterLaunch("codex")).args, ["app-server"]);
  assert.deepEqual((await discoverAgents()).map(agent => agent.available), [true, false]);
  await assert.rejects(adapterLaunch("claude"), /适配器缺失/);
});
