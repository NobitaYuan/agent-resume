import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { AgentHistory } from "../build/desktop/main/agent-history.cjs";
import { AgentThreads } from "../build/desktop/main/agent-threads.cjs";
import { readCodexHistory } from "../build/desktop/main/codex-driver.cjs";
import { ResumeLibrary } from "../build/desktop/main/library.cjs";
import { official } from "../build/desktop/main/files.cjs";

const server = fileURLToPath(new URL("./fixtures/codex-app-server.mjs", import.meta.url));
const legacy = fileURLToPath(new URL("./fixtures/agent-adapter.mjs", import.meta.url));
const script = fileURLToPath(new URL("../build/desktop/mcp/agentresume.cjs", import.meta.url));
const sample = title => ({ title, basic: {}, projects: [{ id: "p1" }, { id: "p2" }] });
const read = async record => JSON.parse(await readFile(official(record), "utf8"));

async function until(check, describe) {
  const deadline = Date.now() + 12_000;
  do {
    if (await check()) return;
    await delay(15);
  } while (Date.now() < deadline);
  assert.fail(describe());
}

function phase(session, expected) {
  return until(() => {
    if (session.state.phase === "error" && expected !== "error") assert.fail(session.state.error);
    return session.state.phase === expected;
  }, () => `Expected ${expected}, got ${session.state.phase}`);
}

async function setup(t) {
  const root = await realpath(tmpdir());
  const dir = await mkdtemp(join(root, "agentresume-codex-"));
  const db = join(dir, "test.sqlite");
  const interrupt = join(dir, "interrupt-result");
  const library = new ResumeLibrary(db, join(dir, "虚构简历"), () => {});
  const history = new AgentHistory(db);
  const workspaces = [];
  const snapshots = [];
  const launches = [];
  const env = {
    SystemRoot: process.env.SystemRoot, TEST_MCP_SCRIPT: script,
    TEST_INTERRUPT_RESULT: interrupt, TEST_RELEASE_APPROVAL: join(dir, "release-approval"),
  };
  t.after(async () => {
    await Promise.all(workspaces.map(workspace => workspace.close()));
    history.close();
    library.close();
    assert.equal(dirname(dir), root);
    await rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });
  await library.start();
  const record = await library.create(sample("离线示例"), "created");
  function open(protocol = "codex") {
    const workspace = new AgentThreads(record.bindingId, {
      library, history, script,
      launch: async provider => {
        launches.push(provider);
        return protocol === "codex"
          ? { protocol, command: process.execPath, args: [server], env }
          : { command: process.execPath, args: [legacy, "codex"], env };
      },
      emit: state => snapshots.push(structuredClone(state)),
    });
    workspaces.push(workspace);
    return workspace;
  }
  return { db, record, library, history, open, interrupt, snapshots, launches, env };
}

test("Codex lists only current enabled skills, refreshes on invalidation and tolerates older servers", async t => {
  const { open, env } = await setup(t);
  env.TEST_SKILLS = "1";
  const session = open().session();
  session.start("codex");
  await phase(session, "ready");
  await until(() => session.state.commands !== undefined, () => "missing skills/list response");
  assert.deepEqual(session.state.commands, [{ prefix: "$", name: "project-analysis", description: "项目分析" }]);
  session.start("codex", "$project-analysis 分析");
  await phase(session, "ready");
  assert.equal(session.state.messages.at(-1).text, "技能已更新");
  await until(() => session.state.commands?.[0]?.name === "new-skill", () => "missing skills/changed refresh");
  assert.deepEqual(session.state.commands, [{ prefix: "$", name: "new-skill", description: "更新" }]);
  session.stop();
  assert.equal(session.state.commands, undefined);
  delete env.TEST_SKILLS;
  session.start("codex", "旧版继续讨论");
  await phase(session, "ready");
  await until(() => session.state.commands !== undefined, () => "unsupported discovery did not settle");
  assert.deepEqual(session.state.commands, []);
  assert.equal(session.state.messages.at(-1).text, "恢复会话");
});

async function legacyActivity(t) {
  const context = await setup(t);
  const { db, env, open, history, record } = context;
  env.TEST_ACTIVITY_LOG = join(dirname(db), "activity.log");
  const first = open();
  const chat = first.session();
  chat.start("codex", "查看活动");
  await phase(chat, "ready");
  const { bindingId } = record;
  const { threadId } = chat.state;
  const saved = history.load(bindingId, threadId).messages;
  const native = history.native(bindingId, "codex", threadId);
  const script = "Get-Content -LiteralPath 'C:\\Users\\Example\\AgentResume\\项目 复盘.md' -Encoding UTF8";
  assert.deepEqual(saved, chat.state.messages);
  assert.deepEqual(saved.map(row => row.text), ["查看活动", "先查看项目复盘。", "执行命令", "已查看项目复盘。"]);
  assert.deepEqual(saved.map(row => row.activity), [
    { provider: "codex", kind: "turn", durationMs: 80000,
      agents: [{ id: "review-1", label: "Interview review", status: "done" }] },
    { provider: "codex", kind: "commentary" },
    { provider: "codex", kind: "command", label: script, durationMs: 153,
      command: 'powershell.exe -NoProfile -Command "' + script + '"' },
    { provider: "codex", kind: "answer" },
  ]);
  assert.equal(saved[2].status, "done");
  await first.close();

  // Simulate the old schema after migration. Keep the IDs, text and native binding intact.
  const legacyDb = new DatabaseSync(db);
  try {
    const result = legacyDb.prepare("UPDATE agent_messages SET activity=NULL WHERE bindingId=? AND threadId=?")
      .run(bindingId, threadId);
    assert.equal(result.changes, saved.length);
  } finally {
    legacyDb.close();
  }
  const original = saved.map(({ activity, ...row }) => row);
  const methods = async () => (await readFile(env.TEST_ACTIVITY_LOG, "utf8")).trim().split("\n");
  return { ...context, bindingId, threadId, saved, native, original, methods };
}

test("Codex activity persists and reconnect backfills legacy rows once without replaying a prompt", async t => {
  const { open, history, bindingId, threadId, native, saved, original, methods, snapshots } = await legacyActivity(t);
  const restored = open();
  const session = restored.session();
  assert.deepEqual(session.state.messages, original);
  session.start("codex");
  await phase(session, "ready");
  assert.deepEqual(session.state.messages, saved);
  assert.deepEqual(history.load(bindingId, threadId).messages, saved);
  assert.deepEqual(history.native(bindingId, "codex", threadId), native);
  await restored.close();

  const again = open().session();
  again.start("codex");
  await phase(again, "ready");
  assert.deepEqual(again.state.messages, saved);
  assert.deepEqual(await methods(), [
    "initialize", "thread/start", "turn/start", "initialize", "thread/resume", "thread/turns/list",
    "initialize", "thread/resume",
  ]);
  assert.doesNotMatch(JSON.stringify(snapshots), /虚构的原始输出|历史回放|错误线程/);
});

for (const action of ["view", "select"]) {
  test(`Codex ${action} enriches an idle thread once without reconnecting or submitting another prompt`, async t => {
    const { open, history, bindingId, threadId, native, saved, original, methods, snapshots, launches } =
      await legacyActivity(t);
    if (action === "select") history.create(bindingId, "claude");
    const order = history.list(bindingId);
    const workspace = open();
    snapshots.length = 0;
    const initial = action === "select" ? workspace.select(threadId) : workspace.view();
    assert.equal(initial.phase, "idle");
    assert.equal(initial.threadId, threadId);
    assert.deepEqual(initial.messages, original, "local rows are available immediately");
    if (action === "view") workspace.view();
    await until(() => snapshots.some(snapshot => snapshot.revision > initial.revision &&
      snapshot.threadId === threadId && snapshot.messages.some(row => row.activity?.command)),
    () => "An updated idle snapshot with the original command never reached the renderer");
    assert.ok(snapshots.every(state => state.phase === "idle" && !state.toolReady));
    assert.deepEqual(workspace.view().messages, saved);
    assert.deepEqual(history.load(bindingId, threadId).messages, saved);
    assert.deepEqual(history.native(bindingId, "codex", threadId), native);
    assert.deepEqual(history.list(bindingId), order);
    await workspace.close();
    const reopened = open();
    assert.deepEqual(reopened.view().messages, saved);
    await reopened.close();
    assert.deepEqual(launches, ["codex", "codex"], "one live turn and one history reader");
    assert.deepEqual(await methods(), [
      "initialize", "thread/start", "turn/start", "initialize", "thread/read", "thread/turns/list",
    ]);
  });
}

test("Codex history reader rejects another working directory before requesting the transcript", async t => {
  const { native, env, original, methods } = await legacyActivity(t);
  const launch = { protocol: "codex", command: process.execPath, args: [server], env };
  const result = await readCodexHistory(launch, dirname(native.directory), native.sessionId, original,
    new AbortController().signal);
  assert.equal(result, undefined);
  assert.deepEqual(await methods(), [
    "initialize", "thread/start", "turn/start", "initialize", "thread/read",
  ]);
});

test("Codex streams text once, ignores foreign and late events and resumes the same native thread", async t => {
  const { open, record, history, library, snapshots } = await setup(t);
  const workspace = open();
  const first = workspace.session();
  first.start("codex", "第一轮");
  await phase(first, "ready");
  assert.equal(first.state.toolReady, true);
  assert.equal(first.state.model, "offline-model");
  const nativeId = () => history.native(record.bindingId, "codex").sessionId;
  const originalId = nativeId();
  first.start("codex", "第二轮");
  await phase(first, "ready");
  const before = ["第一轮", "新建会话", "第二轮", "新建会话"];
  assert.deepEqual(first.state.messages.map(item => item.text), before);
  await workspace.close();
  const restored = open().session();
  restored.start("codex", "继续");
  await phase(restored, "ready");
  assert.equal(nativeId(), originalId);
  assert.equal(restored.state.threadId, first.state.threadId);
  assert.deepEqual(restored.state.messages.map(item => item.text), [...before, "继续", "恢复会话"]);
  assert.deepEqual(history.load(record.bindingId).messages, restored.state.messages);
  assert.doesNotMatch(JSON.stringify(snapshots), /历史回放|错误线程|迟到内容/);
  assert.deepEqual(await read(record), record.document);
  assert.equal(library.versions(record.bindingId).length, 1);
});

test("Codex reuses an ACP binding and preserves it through writer and missing-rollout errors", async t => {
  const { open, history, record, env, snapshots } = await setup(t);
  const id = record.bindingId;
  const old = open("acp");
  const chat = old.session();
  chat.start("codex", "原有记录");
  await phase(chat, "ready");
  const binding = history.native(id, "codex");
  const previous = history.load(id).messages;
  assert.equal(binding.attempted, true);
  await old.close();

  const session = open().session();
  for (const [failure, reason] of [["busy", /占用/], ["missing", /找不到|不存在|丢失/]]) {
    env.TEST_RESUME_ERROR = failure;
    session.start("codex");
    await phase(session, "error");
    assert.equal(session.state.resumeFailed, true);
    assert.match(session.state.error, reason);
    assert.deepEqual(history.native(id, "codex"), binding);
    assert.deepEqual(session.state.messages, previous);
  }
  delete env.TEST_RESUME_ERROR;
  for (const [key, value] of [["TEST_STATUS", "active"], ["TEST_STATUS", "systemError"], ["TEST_BLOCKED", "1"]]) {
    env[key] = value;
    session.start("codex");
    await phase(session, "error");
    assert.equal(session.state.resumeFailed, true);
    assert.deepEqual(history.native(id, "codex"), binding);
    assert.deepEqual(session.state.messages, previous);
    delete env[key];
  }
  session.start("codex", "恢复原线程");
  await phase(session, "ready");
  assert.deepEqual(history.native(id, "codex"), binding);
  assert.deepEqual(session.state.messages.slice(0, previous.length), previous);
  assert.equal(session.state.messages.at(-1).text, "恢复会话");
  assert.doesNotMatch(JSON.stringify(snapshots), /private-fixture|历史回放/);
});

test("Codex approvals belong to their original chat and the real MCP commits only to its resume", async t => {
  const { open, record, history, library } = await setup(t);
  const workspace = open();
  const first = workspace.session();
  first.start("codex", "等待授权");
  await phase(first, "permission");
  const permission = first.state.permission;
  const allow = permission.options.find(option => option.kind === "allow_once");
  assert.ok(allow);
  assert.deepEqual(await read(record), record.document);
  const secondId = workspace.create("codex").threadId;
  const second = workspace.session();
  assert.equal(second.state.permission, undefined);
  assert.throws(() => second.respond(permission.id, allow.optionId), /失效/);
  second.start("codex", "独立对话");
  await phase(second, "ready");
  const native = id => history.native(record.bindingId, "codex", id).sessionId;
  assert.notEqual(native(first.state.threadId), native(secondId));
  const other = await library.create(sample("另一份简历"), "created");
  const visible = structuredClone(second.state.messages);
  first.respond(permission.id, allow.optionId);
  await phase(first, "ready");
  assert.equal(workspace.state.threadId, secondId);
  assert.deepEqual(workspace.state.messages, visible);
  assert.equal(first.state.messages.at(-1).text, "操作完成");
  assert.equal(first.state.messages.filter(item => item.role === "receipt" && item.status === "done").length, 1);
  assert.deepEqual(history.load(record.bindingId, first.state.threadId).messages, first.state.messages);
  const disk = await read(record);
  assert.deepEqual(disk.projects[0], record.document.projects[0]);
  assert.equal(disk.projects[1].description, "<p>离线更新</p>");
  assert.deepEqual(await read(other), other.document);
  assert.deepEqual(library.versions(record.bindingId).map(version => version.source), ["agent", "created"]);
});

test("Codex decline and stop do not authorize a command or a late MCP write", async t => {
  const { open, record, interrupt, library } = await setup(t);
  const session = open().session();
  session.start("codex", "等待授权");
  await phase(session, "permission");
  const request = session.state.permission;
  const decline = request.options.find(option => option.kind === "reject_once");
  assert.ok(decline);
  session.respond(request.id, decline.optionId);
  await phase(session, "ready");
  assert.equal(session.state.messages.at(-1).text, "操作已拒绝");
  session.start("codex", "等待授权");
  await phase(session, "permission");
  const pending = session.state.permission;
  session.stop();
  assert.equal(session.state.phase, "idle");
  assert.equal(session.state.permission, undefined);
  assert.equal(session.state.toolReady, false);
  assert.throws(() => session.respond(pending.id, null), /失效/);
  await until(async () => (await readFile(interrupt, "utf8").catch(() => "")) === "blocked",
    () => "Missing turn/interrupt or the revoked MCP channel accepted a write");
  assert.deepEqual(await read(record), record.document);
  assert.equal(library.versions(record.bindingId).length, 1);
});

test("Codex sends only explicit model, effort and speed overrides without replacing native permissions", async t => {
  const { open, record, library } = await setup(t);
  const session = open().session();
  const setting = kind => session.state.settings.find(item => item.kind === kind);
  async function overrides() {
    session.start("codex", "检查本轮参数");
    await phase(session, "ready");
    const reply = session.state.messages.at(-1);
    assert.equal(reply.role, "assistant");
    return JSON.parse(reply.text.slice("本轮参数".length));
  }
  assert.deepEqual(await overrides(), {});
  const originalMode = setting("permission").value;
  session.setModel("offline-alternate");
  await phase(session, "ready");
  assert.equal(session.state.model, "offline-alternate");
  session.setOption(setting("effort").id, "high");
  await phase(session, "ready");
  session.setOption(setting("speed").id, "fast");
  await phase(session, "ready");
  assert.equal(setting("permission").value, originalMode);
  assert.deepEqual(await overrides(), { model: "offline-alternate", effort: "high", serviceTier: "fast" });
  session.setOption(setting("speed").id, "off");
  await phase(session, "ready");
  assert.deepEqual(await overrides(), { model: "offline-alternate", effort: "high", serviceTier: null });
  assert.deepEqual(await read(record), record.document);
  assert.equal(library.versions(record.bindingId).length, 1);
});

test("Codex exit during an active turn interrupts open tools and never retries an acknowledged save", async t => {
  const { open, record, history, library } = await setup(t);
  const session = open().session();
  const id = record.bindingId;
  session.start("codex", "保存后异常退出");
  await phase(session, "error");
  assert.ok(session.state.error);
  assert.equal(session.state.toolReady, false);
  assert.equal(session.state.retryId, undefined);
  assert.equal(session.state.messages.find(item => item.role === "tool").status, "interrupted");
  const saved = await read(record);
  assert.equal(saved.projects[1].description, "<p>中断前已保存</p>");
  const binding = history.native(id, "codex");
  session.start("codex", "继续讨论");
  await phase(session, "ready");
  assert.deepEqual(history.native(id, "codex"), binding);
  assert.equal(session.state.messages.at(-1).text, "恢复会话");
  const messages = history.load(id).messages;
  assert.deepEqual(messages.filter(item => item.role === "user").map(item => item.text), ["保存后异常退出", "继续讨论"]);
  assert.deepEqual(messages.filter(item => item.role === "receipt").map(item => item.status), ["done"]);
  assert.deepEqual(await read(record), saved);
  assert.deepEqual(library.versions(id).map(version => version.source), ["agent", "created"]);
});

test("Codex serverRequest/resolved retires only that queued approval without answering it", async t => {
  const { open, env, record } = await setup(t);
  const session = open().session();
  session.start("codex", "同时授权");
  await phase(session, "permission");
  const first = session.state.permission;
  assert.match(first.detail, /first\.md/);
  await writeFile(env.TEST_RELEASE_APPROVAL, "ready");
  await until(() => session.state.permission && session.state.permission.id !== first.id,
    () => "The second request did not replace the resolved first request");
  const second = session.state.permission;
  assert.match(second.detail, /second\.md/);
  assert.throws(() => session.respond(first.id, first.options[0].optionId), /失效/);
  assert.equal(session.state.permission.id, second.id);
  session.respond(second.id, second.options.find(option => option.kind === "reject_once").optionId);
  await phase(session, "ready");
  assert.equal(session.state.permission, undefined);
  assert.equal(session.state.messages.at(-1).text, "操作已拒绝");
  // Another round trip also catches any duplicate response queued after the second answer.
  session.start("codex", "继续讨论");
  await phase(session, "ready");
  assert.equal(session.state.messages.at(-1).text, "新建会话");
  assert.deepEqual(await read(record), record.document);
});

test("Codex ignores foreign thread closures and retry notices, but its own thread/closed ends the turn", async t => {
  const { open, record, history } = await setup(t);
  const session = open().session();
  session.start("codex", "关闭其他线程");
  await phase(session, "ready");
  assert.equal(session.state.error, undefined);
  assert.equal(session.state.messages.at(-1).text, "重试成功");
  const binding = history.native(record.bindingId, "codex");
  session.start("codex", "关闭当前线程");
  await phase(session, "error");
  assert.ok(session.state.error);
  assert.equal(session.state.toolReady, false);
  assert.deepEqual(history.native(record.bindingId, "codex"), binding);
  assert.deepEqual(await read(record), record.document);
});

test("Codex display withdrawal replaces a streamed message already flushed by a tool", async t => {
  const { open, history, record } = await setup(t);
  const session = open().session();
  session.start("codex", "撤回可见内容");
  await phase(session, "ready");
  const saved = history.load(record.bindingId).messages;
  assert.deepEqual(saved, session.state.messages);
  assert.doesNotMatch(JSON.stringify(saved), /不保留的文本/);
  assert.equal(saved[1].status, "failed");
  assert.equal(saved.at(-1).text, "正常答复");
});
