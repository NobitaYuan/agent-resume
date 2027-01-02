// Offline Codex app-server peer. Commands and approvals are protocol events only.
// Its one real child is the test build of AgentResume's own MCP transport.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { relative } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const cwd = process.cwd();
const activityLog = process.env.TEST_ACTIVITY_LOG;
const model = "offline-model";
const developerInstructions = "保留虚构的原生业务规则";
const send = packet => process.stdout.write(JSON.stringify(packet) + "\n");
const notify = (method, params) => send({ method, params });
const sandbox = { type: "workspaceWrite", writableRoots: [], networkAccess: false,
  excludeTmpdirEnvVar: true, excludeSlashTmp: true };
let initialized = false;
let resumed = false;
let changedSkills = false;
let threadId, turn, approval, resolvedRequestId;
let mcp, mcpRequest = 0;
const pending = new Map();
const permissionKeys = ["approvalPolicy", "approvalsReviewer", "sandbox", "sandboxPolicy", "permissions"];

function callMcp(method, params) {
  return new Promise((resolve, reject) => {
    if (!mcp?.stdin.writable) return reject(new Error("MCP closed"));
    const id = ++mcpRequest;
    pending.set(id, { resolve, reject });
    mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

async function mount(config) {
  const key = Object.keys(config).find(key => key.startsWith("mcp_servers.agentresume_"));
  assert.ok(key);
  assert.equal(config.mcp_servers, undefined, "the per-thread overlay must not replace configured servers");
  const name = key.slice("mcp_servers.".length);
  const { command, args, env } = config[key];
  assert.equal(command, process.execPath);
  assert.equal(args[0], process.env.TEST_MCP_SCRIPT);
  mcp = spawn(command, args, {
    env: { ...process.env, ...env }, windowsHide: true, stdio: ["pipe", "pipe", "inherit"],
  });
  mcp.stdin.on("error", () => {});
  mcp.once("close", () => {
    for (const request of pending.values()) request.reject(new Error("MCP closed"));
    pending.clear();
  });
  createInterface({ input: mcp.stdout }).on("line", line => {
    const { id, result } = JSON.parse(line);
    pending.get(id)?.resolve(result);
    pending.delete(id);
  });
  const hello = await callMcp("initialize", { protocolVersion: "2025-06-18" });
  assert.equal(hello.serverInfo.name, name);
  const result = await callMcp("tools/list", {});
  assert.ok(result.tools.some(tool => tool.name === "commit-resume"));
}

const commit = description => callMcp("tools/call", {
  name: "commit-resume", arguments: {
    changes: [{ op: "update", section: "projects", id: "p2", fields: { description } }],
  },
});

function finish(status = "completed") {
  turn = { ...turn, status, completedAt: Math.floor(Date.now() / 1000) };
  if (activityLog) writeFileSync(activityLog + ".turn", JSON.stringify({ threadId, cwd, turn }));
  notify("turn/completed", { threadId, turn });
}

async function answer(first, second, phase = "final_answer") {
  const item = { type: "agentMessage", id: randomUUID(), phase, text: "" };
  const ids = { threadId, turnId: turn.id };
  notify("item/started", { ...ids, item, startedAtMs: Date.now() });
  const delta = text => notify("item/agentMessage/delta", { ...ids, itemId: item.id, delta: text });
  delta(first);
  await delay(20);
  delta(second);
  item.text = first + second;
  turn.items.push(item);
  notify("item/completed", { ...ids, item, completedAtMs: Date.now() });
  if (phase === "final_answer") finish();
}

async function activity(input) {
  const ids = { threadId, turnId: turn.id };
  turn.items.push({ type: "userMessage", id: randomUUID(), content: input });
  await answer("先查看", "项目复盘。", "commentary");
  for (const kind of ["started", "completed"]) {
    const event = {
      type: "subAgentActivity", id: randomUUID(), agentThreadId: "review-1",
      agentPath: "/root/interview_review", kind, model: null, reasoningEffort: null,
    };
    turn.items.push(event);
    notify("item/completed", { ...ids, item: event });
  }
  const item = {
    type: "commandExecution", id: randomUUID(), cwd, source: "agent", commandActions: [],
    command: "powershell.exe -NoProfile -Command \"Get-Content -LiteralPath 'C:\\Users\\Example\\AgentResume\\项目 复盘.md' -Encoding UTF8\"",
    status: "inProgress", exitCode: null, durationMs: null, aggregatedOutput: null,
  };
  notify("item/started", { ...ids, item });
  Object.assign(item, { status: "completed", exitCode: 0, durationMs: 153, aggregatedOutput: "虚构的原始输出" });
  turn.items.push(item);
  notify("item/completed", { ...ids, item });
  turn.durationMs = 80000;
  await answer("已查看", "项目复盘。");
}

function requestApproval(file = "review.md") {
  const item = {
    type: "commandExecution", id: randomUUID(), command: "Get-Content " + file,
    cwd, status: "inProgress", source: "agent", commandActions: [], exitCode: null, aggregatedOutput: null,
  };
  const ids = { threadId, turnId: turn.id, startedAtMs: Date.now() };
  notify("item/started", { ...ids, item });
  approval = { id: randomUUID(), item };
  send({ id: approval.id, method: "item/commandExecution/requestApproval", params: {
    ...ids, kind: "command", itemId: item.id, cwd, command: item.command, commandActions: [],
    reason: "读取离线示例", availableDecisions: ["accept", "decline", "cancel"],
  } });
}

async function decision(value) {
  const { item } = approval;
  approval = undefined;
  const accepted = value === "accept";
  assert.ok(accepted || value === "decline");
  item.status = accepted ? "completed" : "declined";
  item.exitCode = accepted ? 0 : null;
  turn.items.push(item);
  notify("item/completed", { threadId, turnId: turn.id, item, completedAtMs: Date.now() });
  if (accepted) assert.equal((await commit("<p>离线更新</p>")).isError, false);
  await answer("操作", accepted ? "完成" : "已拒绝");
}

async function handle({ method, params, id, result }) {
  const reply = value => send({ id, result: value });
  if (!method) {
    assert.notEqual(id, resolvedRequestId, "a resolved server request must not receive another response");
    if (approval && id === approval.id && result?.decision !== "cancel") await decision(result?.decision);
    return;
  }
  if (activityLog && ["initialize", "thread/start", "thread/resume", "thread/read", "thread/turns/list", "turn/start"].includes(method)) {
    await appendFile(activityLog, method + "\n");
  }
  switch (method) {
    case "initialize":
      return reply({ userAgent: "fixture/1.0", codexHome: cwd,
        platformFamily: process.platform === "win32" ? "windows" : "unix", platformOs: process.platform });
    case "initialized":
      initialized = true;
      return;
    case "account/read":
      return reply({ account: { type: "apiKey" }, requiresOpenaiAuth: true, userId: null, workspaceRouting: null });
    case "config/read":
      return reply({ config: { model, approval_policy: "on-request", sandbox_mode: "workspace-write",
        model_reasoning_effort: "medium", approvals_reviewer: "user", developer_instructions: developerInstructions,
        mcp_servers: { "existing-fixture": { enabled: false } } }, origins: {}, layers: [] });
    case "configRequirements/read":
      return reply({ requirements: null, supportsIndependentSpeedModes: false });
    case "model/list": {
      const primary = {
        id: model, model, displayName: "Offline model", description: "", hidden: false, isDefault: true,
        supportedReasoningEfforts: ["medium", "high"].map(reasoningEffort => ({ reasoningEffort, description: "" })),
        defaultReasoningEffort: "medium", inputModalities: ["text"], additionalSpeedTiers: [], serviceTiers: [],
      };
      return reply({ data: [primary, {
        ...primary, id: "alternate-alias", model: "offline-alternate", displayName: "Alternate",
        isDefault: false, serviceTiers: [{ id: "fast", name: "Fast", description: "" }],
      }], nextCursor: null });
    }
    case "skills/list": {
      if (!process.env.TEST_SKILLS) return send({ id, error: { code: -32601, message: "Method not found" } });
      assert.deepEqual(params.cwds.map(path => relative(cwd, path)), [""]);
      const skill = { name: "project-analysis", description: "完整说明", enabled: true,
        interface: { shortDescription: "项目分析" }, path: "/demo/SKILL.md" };
      return reply({ data: [
        { cwd: cwd + "/other", skills: [{ ...skill, name: "wrong-workspace" }] },
        { cwd, skills: changedSkills ? [{ name: "new-skill", enabled: true, shortDescription: "更新" }] : [
          skill, skill, { ...skill, enabled: false, name: "disabled" },
          { ...skill, name: "disabled-plugin-skill", pluginId: "disabled-plugin" }, null,
        ] },
      ] });
    }
    case "thread/start":
    case "thread/resume": {
      assert.ok(initialized);
      assert.equal(relative(cwd, params.cwd), "");
      for (const key of permissionKeys) assert.equal(Object.hasOwn(params, key), false);
      resumed = method === "thread/resume";
      threadId = resumed ? params.threadId : randomUUID();
      if (resumed && process.env.TEST_RESUME_ERROR) {
        const message = process.env.TEST_RESUME_ERROR === "busy"
          ? `thread ${threadId} already has an active writer`
          : `no rollout found for thread id ${threadId}`;
        return send({ id, error: { code: -32600, message, data: { details: "private-fixture" } } });
      }
      assert.ok(params.developerInstructions.includes(developerInstructions));
      if (process.env.TEST_CATALOG) {
        assert.equal(method, "thread/start");
        assert.equal(params.ephemeral, true);
        assert.equal(params.developerInstructions, developerInstructions);
        assert.deepEqual(params.config, {});
      } else {
        assert.notEqual(params.ephemeral, true);
        assert.match(params.developerInstructions, /commit-resume/);
        await mount(params.config);
      }
      const turns = resumed ? [{ id: randomUUID(), status: "completed", items: [
        { id: randomUUID(), type: "agentMessage", text: "历史回放" },
      ] }] : [];
      return reply({
        thread: { id: threadId, sessionId: randomUUID(), status: { type: process.env.TEST_STATUS || "idle" },
          canAcceptDirectInput: !process.env.TEST_BLOCKED, cwd, turns },
        cwd, model, modelProvider: "openai", reasoningEffort: "medium", approvalPolicy: "on-request",
        approvalsReviewer: "user", sandbox, disabledPluginIds: ["disabled-plugin"], runtimeWorkspaceRoots: [cwd],
        instructionSources: [], activePermissionProfile: null, serviceTier: null,
      });
    }
    case "thread/read": {
      assert.ok(initialized);
      assert.equal(threadId, undefined);
      assert.equal(mcp, undefined);
      const saved = JSON.parse(await readFile(activityLog + ".turn", "utf8"));
      assert.deepEqual(params, { threadId: saved.threadId, includeTurns: false });
      threadId = saved.threadId;
      return reply({ thread: {
        id: threadId, sessionId: randomUUID(), status: { type: "notLoaded" }, cwd: saved.cwd, turns: [],
      } });
    }
    case "thread/turns/list": {
      if (!activityLog) return reply({ data: [], nextCursor: null });
      assert.ok(resumed || (threadId && !mcp));
      assert.equal(params.threadId, threadId);
      assert.equal(params.sortDirection, "desc");
      assert.equal(params.limit, 2);
      assert.equal(params.itemsView, "full");
      const saved = JSON.parse(await readFile(activityLog + ".turn", "utf8"));
      assert.equal(saved.threadId, threadId);
      return reply({ data: [saved.turn], nextCursor: null });
    }
    case "turn/start": {
      assert.equal(params.threadId, threadId);
      const previous = turn;
      turn = { id: randomUUID(), status: "inProgress", items: [], itemsView: "full", error: null,
        startedAt: Math.floor(Date.now() / 1000), completedAt: null, durationMs: null };
      reply({ turn });
      notify("turn/started", { threadId, turn });
      // Neither a foreign thread nor a late notification for an earlier turn
      // may supply text or settle the prompt currently in flight.
      notify("item/agentMessage/delta", {
        threadId: randomUUID(), turnId: turn.id, itemId: randomUUID(), delta: "错误线程",
      });
      if (previous) {
        notify("item/agentMessage/delta", {
          threadId, turnId: previous.id, itemId: previous.items.at(-1).id, delta: "迟到内容",
        });
        notify("turn/completed", { threadId, turn: previous });
      }
      const text = params.input.filter(input => input.type === "text").map(input => input.text).join("");
      if (process.env.TEST_SKILLS && text.endsWith("$project-analysis 分析")) {
        assert.deepEqual(params.input.at(-1), { type: "text", text: "$project-analysis 分析", text_elements: [] });
        changedSkills = true;
        notify("skills/changed", {});
        return answer("技能", "已更新");
      }
      if (text.endsWith("查看活动")) return activity(params.input);
      if (text.endsWith("撤回可见内容")) {
        const ids = { threadId, turnId: turn.id };
        const itemId = randomUUID();
        notify("item/agentMessage/delta", { ...ids, itemId, delta: "不保留的文本" });
        notify("item/completed", { ...ids, item: { type: "webSearch", id: randomUUID() } });
        notify("item/completed", { ...ids, item: {
          id: itemId, type: "agentMessage", text: "不保留的文本", moderation: { display: { mode: "block" } },
        } });
        return answer("正常", "答复");
      }
      if (text.endsWith("同时授权")) {
        requestApproval("first.md");
        resolvedRequestId = approval.id;
        requestApproval("second.md");
        // Wait until the test observes the first request. Do not race the UI on slow hosts.
        while (!existsSync(process.env.TEST_RELEASE_APPROVAL)) {
          if (process.stdin.readableEnded) return;
          await delay(10);
        }
        notify("serverRequest/resolved", { threadId, requestId: resolvedRequestId });
        return;
      }
      if (text.endsWith("关闭其他线程")) {
        notify("thread/closed", { threadId: randomUUID() });
        notify("error", { threadId, turnId: turn.id, willRetry: true, error: {
          message: "临时连接错误", codexErrorInfo: null, additionalDetails: null, misalignment: null,
        } });
        return answer("重试", "成功");
      }
      if (text.endsWith("关闭当前线程")) {
        // The server itself remains alive. No turn/completed will follow.
        notify("thread/closed", { threadId });
        return;
      }
      if (text.endsWith("检查本轮参数")) {
        // Echo only the relevant fixture settings, never prompts or MCP configuration.
        const keys = ["model", "effort", "serviceTier", "serviceTierForTurn", ...permissionKeys];
        const overrides = Object.fromEntries(keys.filter(key => Object.hasOwn(params, key)).map(key => [key, params[key]]));
        return answer("本轮参数", JSON.stringify(overrides));
      }
      if (text.endsWith("保存后异常退出")) {
        notify("item/started", { threadId, turnId: turn.id, startedAtMs: Date.now(), item: {
          type: "mcpToolCall", id: randomUUID(), server: "agentresume", tool: "commit-resume", status: "inProgress",
        } });
        assert.equal((await commit("<p>中断前已保存</p>")).isError, false);
        // Simulate an abrupt server disconnect before item/completed or turn/completed.
        process.exit(17);
      }
      if (text.endsWith("等待授权")) return requestApproval();
      return answer(resumed ? "恢复" : "新建", "会话");
    }
    case "turn/interrupt": {
      assert.equal(params.threadId, threadId);
      assert.equal(params.turnId, turn.id);
      approval = undefined;
      const blocked = await commit("停止后的过期写入").then(r => r.isError, () => true);
      await writeFile(process.env.TEST_INTERRUPT_RESULT, blocked ? "blocked" : "written");
      reply({});
      finish("interrupted");
      return;
    }
    default:
      if (id != null) reply({});
  }
}

process.stdout.on("error", () => {});
try {
  for await (const line of createInterface({ input: process.stdin })) await handle(JSON.parse(line));
} finally {
  mcp?.stdin.end();
}
