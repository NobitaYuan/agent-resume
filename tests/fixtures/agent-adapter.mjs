// Offline ACP peer. The only subprocess it starts is the supplied local MCP
// transport. No real harness, model, credentials or native tools are used.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { relative } from "node:path";
import { createInterface } from "node:readline";

const provider = process.argv[2];
const append = provider === "codex";
let sessionId = "offline-" + provider;
const send = packet => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...packet }) + "\n");
const update = (item, id = sessionId) => send({ method: "session/update", params: { sessionId: id, update: item } });
const text = (part, id) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: part } }, id);
const auth = state => send({ method: "auth/status_update", params: {
  state, account: { name: "private-fixture", email: "private-fixture@example.test" },
} });
const pending = new Map();
let seq = 0;
let transport;
let loaded = false;
let resumeParams;
let fallback = !append;
let cancelling;
let model = "first";
let speed = "off";
let effort = "medium";
let mode = "read-only";
const select = (id, category, currentValue, values) => ({
  id, category, type: "select", currentValue, options: values.map(value => ({ value, name: value })),
});

function configOptions() {
  const options = [select("model", "model", model, ["first", "second"])];
  if (model === "first") {
    options.push(select("reasoning_effort", "thought_level", effort, ["low", "medium", "high"]));
    options.push(provider === "codex"
      ? select("fast-mode", "speed", speed, ["off", "fast", "ultrafast"])
      : { id: "fast", category: "speed", type: "boolean", currentValue: speed === "on" });
  }
  options.push(select("mode", "mode", mode, ["read-only", "workspace-write"]));
  return options;
}

function callMcp(method, params) {
  return new Promise((resolve, reject) => {
    if (!transport || transport.exitCode !== null || transport.stdin.destroyed) return reject(new Error("closed"));
    const id = ++seq;
    pending.set(id, { resolve, reject });
    transport.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

async function mount(server) {
  assert.match(server.name, /^agentresume_[a-f0-9]{12}$/);
  assert.equal(server.command, process.execPath);
  const env = Object.fromEntries(server.env.map(({ name, value }) => [name, value]));
  transport = spawn(server.command, server.args, {
    windowsHide: true, stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, ...env },
  });
  transport.stdin.on("error", () => {});
  transport.once("close", () => {
    for (const item of pending.values()) item.reject(new Error("closed"));
    pending.clear();
  });
  createInterface({ input: transport.stdout }).on("line", line => {
    const { result, id } = JSON.parse(line);
    pending.get(id)?.resolve(result);
    pending.delete(id);
  });
  const init = await callMcp("initialize", { protocolVersion: "2025-06-18" });
  assert.equal(init.serverInfo.name, server.name);
  const { tools } = await callMcp("tools/list", {});
  assert.deepEqual(tools.map(tool => tool.name), ["commit-resume", "import-resume", "read-document"]);
  assert.equal(tools[0].name, "commit-resume");
  assert.ok(tools[0].inputSchema.properties.changes);
}

function permission(kind, path) {
  return new Promise(resolve => {
    const id = "approval-" + ++seq;
    pending.set(id, { resolve, reject: resolve });
    send({ method: "session/request_permission", id, params: {
      sessionId, toolCall: { kind, title: "材料操作", rawInput: { path, token: "hidden-sample" } },
      options: [{ optionId: "yes", kind: "allow_once", name: "允许一次" },
        { optionId: "no", kind: "reject_once", name: "拒绝" }],
    } });
  });
}

const commit = description => callMcp("tools/call", { name: "commit-resume", arguments: {
  changes: [{ op: "update", section: "projects", id: "p2", fields: { description } }],
} });

async function documentPrompt(command, prefix) {
  const invoke = (name, args) => callMcp("tools/call", { name, arguments: args });
  const source = "原件/旧简历.md";
  if (command === "核对扫描页") {
    const path = "扫描件.pdf";
    assert.ok(prefix.includes(JSON.stringify([path])));
    const image = await invoke("read-document", { path, format: "image", startPage: 3 });
    assert.equal(image.isError, false);
    assert.deepEqual(image.content.map(block => block.type), ["text", "image"]);
    assert.equal(image.content[0].text, "第 3 页（共 3 页）");
    assert.equal(image.content[1].mimeType, "image/jpeg");
    const jpeg = Buffer.from(image.content[1].data, "base64");
    assert.equal(jpeg.readUInt16BE(0), 0xffd8);
    assert.equal(jpeg.readUInt16BE(jpeg.length - 2), 0xffd9);
    const rejected = await invoke("read-document", { path, format: "image", startPage: 4 });
    assert.equal(rejected.isError, true);
    assert.match(rejected.content[0].text, /共 3 页/);
    return text("已收到第三页图片");
  }
  if (command === "首发参数") return text(JSON.stringify({ model, mode }));
  if (command === "导入结构错误") {
    const result = await invoke("import-resume", { basic: { name: "不得写入" }, projects: [{ description: [42] }] });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /projects\[0\]\.description\[0\]/);
    return text("原内容已保留");
  }
  assert.ok(prefix.includes(JSON.stringify([source])));
  assert.ok(!prefix.includes("fixture-body"));
  const read = args => invoke("read-document", args);
  const result = await read({ path: source });
  assert.equal(result.isError, false);
  const markdown = result.content[0].text;
  assert.match(markdown, /fixture-body/);
  if (command === "只核对原文") {
    const foreign = process.env.TEST_FOREIGN_DOCUMENT;
    for (const request of [
      { path: foreign }, { path: relative(process.cwd(), foreign).replaceAll("\\", "/") },
      { path: source, startPage: 1 }, { path: "resume.json" }, { path: source, directory: foreign },
    ]) {
      const rejected = await read(request);
      assert.equal(rejected.isError, true);
      assert.doesNotMatch(rejected.content[0].text, /fixture-foreign|fixture-body/);
    }
    return text("已只读核对原件");
  }
  assert.equal(command, "整份导入原文");
  const [, name, project, task] = markdown.match(/^# (.+)\n## (.+)\n- (.+)\n/);
  const saved = await invoke("import-resume", { basic: { name }, projects: [{ name: project, description: [task] }] });
  assert.equal(saved.isError, false);
  assert.match(saved.content[0].text, /已保存.*项目经历/);
  // Keep the turn open until the parent has observed the save and preview.
  await permission("read", "后续复核.md");
  text("原文已导入");
}

async function prompt(parts) {
  const command = parts.at(-1).text;
  const prefix = parts.slice(0, -1).map(part => part.text).join("");
  if (command.startsWith("/")) assert.equal(parts.length, 1);
  else {
    assert.equal(prefix.includes("先读取最新 resume.json"), fallback);
    assert.equal(prefix.includes("严禁直接写入 resume.json"), !transport);
    fallback = false;
  }
  text("错误会话", "other");
  if (process.env.TEST_FOREIGN_DOCUMENT) return documentPrompt(command, prefix);
  if (process.env.TEST_COMMANDS && command.startsWith("/")) {
    assert.deepEqual(parts, [{ type: "text", text: "/project:review 保留格式" }]);
    update({ sessionUpdate: "available_commands_update", availableCommands: [] });
    update({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "foreign" }] }, "other");
    return text("原生命令已收到");
  }
  if (process.env.TEST_PROMPT_MARKERS) {
    // Report only known test markers, never the prompt or the transcript.
    if (command === "/help") return text("帮助命令回复");
    const markers = JSON.parse(process.env.TEST_PROMPT_MARKERS);
    return text(JSON.stringify(markers.filter(marker => prefix.includes(marker))));
  }
  if (command === "工具状态") {
    const start = (toolCallId, title) => update({ sessionUpdate: "tool_call", toolCallId, title, status: "in_progress" });
    const end = (toolCallId, status, rawOutput) => update({ sessionUpdate: "tool_call_update", toolCallId, status, rawOutput });
    start("read", "读取项目");
    start("guardian_assessment:1", "Guardian Review");
    end("guardian_assessment:1", "failed", {
      targetItemId: "read", review: { status: "denied", rationale: "素材超出本次授权范围。 token=private-fixture" },
      action: { command: "private-command" },
    });
    end("read", "failed", { exit_code: null });
    start("allowed", "读取示例");
    end("guardian_assessment:2", "completed", { targetItemId: "allowed", review: { status: "approved" } });
    end("allowed", "failed", { exit_code: 7, stdout: "hidden-sample" });
    start("pending", "整理素材");
    text("工具状态测试完成");
  } else if (command === "修改项目") {
    text("开始");
    text("处理");
    assert.equal((await permission("edit", "resume.json")).outcome.outcome, "cancelled");
    const decision = await permission("read", "说明.md");
    if (decision.outcome.optionId !== "yes") throw new Error("approval");
    const toolCallId = "tool-1";
    update({ sessionUpdate: "tool_call", toolCallId, kind: "other", title: "commit-resume", status: "in_progress" });
    const result = await commit("<p>更新项目</p>");
    assert.equal(result.isError, false);
    assert.match(result.content[0].text, /项目经历/);
    update({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    const next = await permission("read", "后续.md");
    assert.equal(next.outcome.optionId, "no");
    text("已完成");
  } else if (command === "校正") {
    text("检查中");
    const bad = await commit(123);
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /projects\[1\]\.description/);
    text("改正后");
    assert.equal((await commit("重新提交")).isError, false);
  } else if (command === "等待停止") {
    assert.equal((await commit("停止前")).isError, false);
    update({ sessionUpdate: "tool_call", toolCallId: "stopped", title: "等待授权", status: "in_progress" });
    await permission("read", "等待确认.md");
    return;
  } else if (command === "提前结束") {
    // Deliberately finish the ACP turn without awaiting the MCP reply.
    void commit("迟到的写入").catch(() => {});
    await permission("read", "结束本轮.md");
  } else text((loaded ? "已恢复" : "新建") + (transport ? "可提交" : "只讨论"));
}

async function handle({ method, id, params, result }) {
  if (!method) {
    pending.get(id)?.resolve(result);
    pending.delete(id);
    return;
  }
  const reply = result => send({ id, result });
  if (method === "initialize") {
    assert.equal(params.protocolVersion, 1);
    if (process.env.TEST_INITIAL_AUTH) auth(process.env.TEST_INITIAL_AUTH);
    const sessionCapabilities = { systemPrompt: append };
    if (process.env.TEST_RESUME) sessionCapabilities.resume = {};
    return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities } });
  }
  if (method === "session/cancel") {
    // Try one late request via the original channel. Report only whether
    // writing was refused, even if the transport was already disconnected.
    cancelling = commit("过期提交").then(response => response.isError, () => true)
      .then(blocked => writeFile(process.env.CANCEL_RESULT, String(blocked)));
    return;
  }
  if (method === "session/new" || method === "session/load" || method === "session/resume") {
    assert.equal(relative(process.cwd(), params.cwd), "");
    assert.equal(params.configOptions, undefined);
    if (append) {
      assert.equal(params.systemPrompt.mode, "append");
      assert.match(params.systemPrompt.content[0].text, /commit-resume/);
      if (params.mcpServers.length) assert.ok(params.systemPrompt.content[0].text.includes(params.mcpServers[0].name));
    } else assert.equal(params.systemPrompt, undefined);
    loaded = method !== "session/new";
    if (process.env.TEST_DISTINCT_SESSIONS) {
      const prefix = "offline-" + provider + "-";
      if (loaded) assert.ok(params.sessionId.startsWith(prefix));
      sessionId = loaded ? params.sessionId : prefix + randomUUID();
    }
    if (loaded) {
      assert.equal(params.sessionId, sessionId);
      if (method === "session/resume") {
        assert.ok(process.env.TEST_RESUME);
        assert.equal(resumeParams, undefined);
        resumeParams = params;
        if (process.env.TEST_RESUME === "unsupported") return send({ id, error: {
          code: -32601, message: "Method not found",
        } });
      } else {
        if (process.env.TEST_RESUME) {
          assert.equal(process.env.TEST_RESUME, "unsupported");
          assert.deepEqual(params, resumeParams);
        }
        text("历史回放");
      }
      if (process.env.TEST_LOAD_ERROR === "busy") return send({ id, error: {
        code: -32600, message: "Invalid request hidden-sample",
        data: { reason: "thread_active_writer", detail: "private-fixture" },
      } });
      if (process.env.TEST_LOAD_ERROR === "missing") return send({ id, error: {
        code: -32002, message: "Session not found", data: { sessionId },
      } });
    }
    if (params.mcpServers.length) await mount(params.mcpServers[0]);
    if (loaded && transport) assert.equal((await commit("重放提交")).isError, true);
    if (process.env.TEST_COMMANDS) {
      // Real ACP adapters can publish commands before replying to new/load.
      update({ sessionUpdate: "available_commands_update", availableCommands: loaded
        ? [{ name: "restored", description: "恢复后的命令" }]
        : [
          { name: "/project:review", description: "检查项目", input: { hint: "项目名" }, _meta: { hidden: true } },
          { name: "project:review" }, { name: "/" }, { name: "invalid name" }, null,
        ] });
      update({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "foreign" }] }, "other");
    }
    if (process.env.TEST_LEGACY_MODES) return reply({ sessionId, modes: {
      currentModeId: "default", availableModes: [{ id: "default" }, { id: "plan" }, { id: "auto" }],
    } });
    return reply({ sessionId, configOptions: configOptions() });
  }
  assert.equal(params.sessionId, sessionId);
  if (method === "session/set_mode") {
    assert.ok(process.env.TEST_LEGACY_MODES);
    assert.deepEqual(Object.keys(params).sort(), ["modeId", "sessionId"]);
    if (params.modeId === "auto") update({ sessionUpdate: "current_mode_update", currentModeId: "default" });
    return reply({});
  }
  if (method === "session/set_config_option") {
    const { configId, value } = params;
    assert.ok(configOptions().some(option => option.id === configId));
    if (configId === "model") {
      if (process.env.TEST_MODEL_ERROR) return send({ id, error: { code: -32001, message: "model unavailable" } });
      model = value;
      mode = "read-only";
    } else if (configId === "mode") {
      if (process.env.TEST_FOREIGN_DOCUMENT) assert.equal(model, "second", "select the requested model before its explicit settings");
      else assert.equal(model, "first", "the client must not replay the old mode after a model change");
      mode = value;
    } else if (configId === "fast-mode") {
      // The live push can arrive before an older RPC result (or replace it).
      const stale = configOptions();
      speed = value;
      update({ sessionUpdate: "config_option_update", configOptions: configOptions() });
      return reply({ configOptions: stale });
    } else if (configId === "fast") {
      assert.equal(params.type, "boolean");
      assert.equal(typeof value, "boolean");
      speed = value ? "on" : "off";
    } else if (configId === "reasoning_effort") {
      assert.equal((await commit("配置请求期间禁止保存")).isError, true);
      assert.equal((await permission("read", "配置期间.md")).outcome.outcome, "cancelled");
      text("不属于对话的内容");
      effort = value === "high" ? "medium" : value;
    }
    return reply({ configOptions: configOptions() });
  }
  assert.equal(method, "session/prompt");
  const command = params.prompt.at(-1).text;
  if (command === "清空档位") update({ sessionUpdate: "config_option_update", configOptions: [] });
  if (command.startsWith("auth:")) auth(command.slice(5));
  if (command === "登录异常") {
    return send({ id, error: { code: -32000, message: "unauthorized hidden-sample" } });
  }
  await prompt(params.prompt);
  reply({ stopReason: "end_turn" });
}

const input = createInterface({ input: process.stdin });
input.on("line", line => {
  handle(JSON.parse(line)).catch(error => {
    if (!cancelling) throw error;
  });
});
input.on("close", async () => {
  await cancelling;
  transport?.stdin.end();
});
