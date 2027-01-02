import assert from "node:assert/strict";
import fs, { mkdtemp, open, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { AgentSession } from "../build/desktop/main/agent-session.cjs";
import { AgentHistory } from "../build/desktop/main/agent-history.cjs";
import { AgentThreads } from "../build/desktop/main/agent-threads.cjs";
import { ResumeLibrary } from "../build/desktop/main/library.cjs";
import { official } from "../build/desktop/main/files.cjs";

const adapter = fileURLToPath(new URL("./fixtures/agent-adapter.mjs", import.meta.url));
const tool = fileURLToPath(new URL("../build/desktop/mcp/agentresume.cjs", import.meta.url));
const disk = async record => JSON.parse(await readFile(official(record), "utf8"));
const sample = title => ({ title, basic: { phone: "0" }, projects: [{ id: "p1" }, { id: "p2" }] });

async function until(condition, detail) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await delay(15);
  }
  assert.fail("Timeout: " + detail());
}

function phase(session, expected, extra = () => true) {
  return until(() => {
    const state = session.state;
    if (state.phase === "error" && expected !== "error") assert.fail(state.error);
    return state.phase === expected && extra(state);
  }, () => session.state.phase + " -> " + expected);
}

async function setup(t, adapterEnv = {}) {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-acp-"));
  const db = join(dir, "offline.sqlite");
  const events = [];
  const states = [];
  const sessions = [];
  const library = new ResumeLibrary(db, join(dir, "简历 目录"), record => events.push(record), undefined,
    id => sessions.find(session => session.state.bindingId === id)?.beforeDirectoryChange());
  const history = new AgentHistory(db);
  const cancelResult = join(dir, "cancel-result");
  const launch = async provider => ({
    command: process.execPath, args: [adapter, provider],
    env: { SystemRoot: process.env.SystemRoot, CANCEL_RESULT: cancelResult, ...adapterEnv },
  });
  t.after(async () => {
    await Promise.all(sessions.map(session => session.beforeDirectoryChange()));
    await Promise.all(sessions.map(session => session.close()));
    history.close();
    library.close();
    assert.equal(dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });
  await library.start();
  const record = await library.create(sample("离线测试"), "created");
  function attach(Client, { bindingId } = record, script = tool) {
    const session = new Client(bindingId, {
      library, history, launch, script, emit: state => states.push(structuredClone(state)),
    });
    sessions.push(session);
    return session;
  }
  const connect = (target, script) => attach(AgentSession, target, script);
  const threads = target => attach(AgentThreads, target);
  return { connect, threads, dir, record, library, history, states, events, cancelResult };
}

test("an offline ACP process streams, requests approvals and uses the real stdio tool on its own resume", async t => {
  const { connect, history, library, events, record, states } = await setup(t);
  const session = connect();
  const id = record.bindingId;
  session.start("codex", "修改项目");
  await phase(session, "permission");
  assert.equal(session.state.toolReady, true);
  assert.equal(session.state.messages.find(message => message.role === "assistant").text, "开始处理");
  assert.ok(session.state.messages.some(message => message.text.includes("已拒绝直接修改")));
  const first = session.state.permission;
  assert.match(first.detail, /说明.md/);
  assert.doesNotMatch(first.detail, /hidden-sample/);
  assert.throws(() => session.respond(first.id, "bad"), /失效/);
  assert.throws(() => session.start("codex", "重入"), /停止/);
  const manual = structuredClone(record.document);
  manual.basic.phone = "456";
  await library.save(id, record.document, manual);
  const other = await library.create(sample("另一份"), "created");
  const secondSession = connect(other);
  secondSession.start("codex", "讨论");
  await phase(secondSession, "ready");
  session.respond(first.id, "yes");
  await phase(session, "permission", state => state.permission.id !== first.id);
  assert.throws(() => session.respond(first.id, "yes"), /失效/);
  assert.match(session.state.permission.detail, /后续.md/);
  const written = await disk(record);
  assert.equal(written.basic.phone, "456");
  assert.equal(written.projects[1].description, "<p>更新项目</p>");
  assert.deepEqual(events.at(-1).document, written);
  assert.equal(events.at(-1).bindingId, id);
  assert.deepEqual(await disk(other), other.document);
  assert.deepEqual(library.versions(id).map(item => item.source), ["agent", "manual", "created"]);
  assert.ok(states.some(state => state.bindingId === id && state.phase === "running" &&
    state.messages.some(message => message.role === "receipt" && /已保存.*项目经历/.test(message.text))));
  session.respond(session.state.permission.id, "no");
  await phase(session, "ready");
  const saved = history.load(id).messages;
  assert.deepEqual(saved, session.state.messages);
  assert.equal(saved.at(-1).text, "已完成");
  assert.deepEqual(saved.filter(message => message.role === "tool").map(message => message.status), ["done"]);
  assert.doesNotMatch(JSON.stringify(saved), /hidden-sample|错误会话|说明.md/);
  assert.deepEqual(history.load(other.bindingId).messages.map(message => message.text), ["讨论", "新建可提交"]);
  assert.equal(session.state.model, "first");
  session.setModel("second");
  await phase(session, "ready");
  assert.equal(session.state.model, "second");
});

test("reconnecting restores native context without replaying messages or writes, then corrects an invalid call", async t => {
  const { connect, record, history, library } = await setup(t);
  const id = record.bindingId;
  const original = connect();
  original.start("codex", "讨论");
  await phase(original, "ready");
  await original.beforeDirectoryChange();
  original.close();
  const restored = connect();
  restored.start("codex", "继续");
  await phase(restored, "ready");
  assert.deepEqual(restored.state.messages.map(item => item.text), ["讨论", "新建可提交", "继续", "已恢复可提交"]);
  assert.deepEqual(await disk(record), record.document);
  assert.equal(library.versions(id).length, 1);
  restored.start("codex", "校正");
  await phase(restored, "ready");
  const receipts = restored.state.messages.filter(message => message.role === "receipt");
  assert.deepEqual(receipts.map(message => message.status), ["failed", "done"]);
  assert.match(receipts[0].text, /未保存.*projects\[1\]\.description/);
  assert.equal((await disk(record)).projects[1].description, "重新提交");
  assert.equal(library.versions(id).length, 2);
  assert.deepEqual(history.load(id).messages, restored.state.messages);
  restored.start("claude", "切换");
  await phase(restored, "ready");
  assert.equal(restored.state.messages.at(-1).text, "新建可提交");
  restored.start("codex", "切回");
  await phase(restored, "ready");
  assert.equal(restored.state.messages.at(-1).text, "已恢复可提交");
  assert.notEqual(history.native(id, "claude").sessionId, history.native(id, "codex").sessionId);
  assert.deepEqual(history.load(id).messages, restored.state.messages);
  assert.equal(library.versions(id).length, 2);
});

test("review outcomes stay with their tool, unfinished calls remain unconfirmed, and output stays private", async t => {
  const { connect, record, states, history } = await setup(t);
  const session = connect();
  session.start("codex", "工具状态");
  await phase(session, "ready");
  const saved = history.load(record.bindingId).messages;
  assert.deepEqual(saved, session.state.messages);
  const tools = saved.filter(item => item.role === "tool");
  assert.deepEqual(tools.map(item => [item.text, item.status]), [
    ["读取项目", "denied"], ["读取示例", "failed"], ["整理素材", "unconfirmed"],
  ]);
  assert.match(tools[0].toolDetail, /超出本次授权范围/);
  assert.match(tools[1].toolDetail, /退出码 7/);
  assert.doesNotMatch(JSON.stringify([saved, states]), /hidden-sample|private-command|private-fixture/);
  assert.equal(saved.at(-1).role, "assistant");
});

test("stop revokes a pending approval and late MCP calls while retaining completed changes", async t => {
  const { connect, record, library, cancelResult } = await setup(t);
  const session = connect();
  session.start("codex", "等待停止");
  await phase(session, "permission");
  const { id } = session.state.permission;
  session.stop();
  assert.equal(session.state.phase, "idle");
  assert.equal(session.state.messages.find(message => message.role === "tool").status, "interrupted");
  assert.equal(session.state.toolReady, false);
  assert.equal(session.state.permission, undefined);
  assert.throws(() => session.respond(id, "yes"), /失效/);
  await until(async () => (await readFile(cancelResult, "utf8").catch(() => "")) === "true", () => "late MCP request was not blocked");
  assert.equal((await disk(record)).projects[1].description, "停止前");
  assert.equal(library.versions(record.bindingId).length, 2);
  session.start("codex", "继续");
  await phase(session, "ready");
  assert.equal(session.state.messages.at(-1).text, "已恢复可提交");
});

test("an adapter that ends the ACP turn before its MCP reply cannot publish an outstanding write", async t => {
  const { connect, record, library } = await setup(t);
  const session = connect();
  let writing = false;
  const gate = Promise.withResolvers();
  const mock = t.mock.method(fs, "open", async (path, ...args) => {
    const handle = await open(path, ...args);
    if (dirname(path) === record.directory && path.endsWith(".tmp")) {
      writing = true;
      await gate.promise;
    }
    return handle;
  });
  try {
    session.start("codex", "提前结束");
    await phase(session, "permission", () => writing);
    session.respond(session.state.permission.id, "no");
    await phase(session, "ready");
  } finally {
    gate.resolve();
    mock.mock.restore();
  }
  await library.refresh(record.bindingId);
  assert.deepEqual(await disk(record), record.document);
  assert.deepEqual(await readdir(record.directory), ["resume.json"]);
  assert.equal(library.versions(record.bindingId).length, 1);
  assert.ok(!session.state.messages.some(message => message.role === "receipt"));
});

test("ACP commands arriving before new/load are scoped to the session and replace the previous list", async t => {
  const { threads } = await setup(t, { TEST_COMMANDS: "1" });
  const workspace = threads();
  const session = workspace.session();
  const first = session.state.threadId;
  session.start("claude");
  await phase(session, "ready");
  const expected = [{ prefix: "/", name: "project:review", description: "检查项目", hint: "项目名" }];
  assert.deepEqual(workspace.state.commands, expected);
  assert.equal(workspace.create("claude").commands, undefined);
  assert.deepEqual(workspace.select(first).commands, expected);
  session.start("claude", "清空档位");
  await phase(session, "ready");
  assert.deepEqual(session.state.commands, expected, "config updates do not replace commands");
  session.start("claude", "/project:review 保留格式");
  await phase(session, "ready");
  assert.deepEqual(session.state.commands, []);
  assert.equal(session.state.messages.at(-1).text, "原生命令已收到");
  session.stop();
  assert.equal(session.state.commands, undefined);
  session.start("claude");
  await phase(session, "ready");
  assert.deepEqual(session.state.commands, [{ prefix: "/", name: "restored", description: "恢复后的命令" }]);
  session.stop();
  assert.equal(session.state.commands, undefined);
});

test("missing MCP still permits discussion and native slash commands, login errors are safe to retry", async t => {
  const { connect, dir, record, library } = await setup(t);
  const session = connect(record, join(dir, "missing-mcp.cjs"));
  session.start("claude", "/help");
  await phase(session, "ready");
  session.start("claude", "讨论");
  await phase(session, "ready");
  assert.equal(session.state.toolReady, false);
  assert.equal(session.state.messages.at(-1).text, "新建只讨论");
  session.start("claude", "登录异常");
  await phase(session, "error");
  assert.equal(session.state.retryId, session.state.messages.find(item => item.text === "登录异常").id);
  assert.equal(session.state.needsLogin, true);
  assert.match(session.state.error, /claude auth login/);
  assert.doesNotMatch(JSON.stringify(session.state), /hidden-sample/);
  session.start("claude", "重试");
  await phase(session, "ready");
  assert.equal(session.state.messages.at(-1).text, "已恢复只讨论");
  assert.equal(session.state.needsLogin, false);
  assert.equal(session.state.retryId, undefined);
  assert.deepEqual(await disk(record), record.document);
  assert.equal(library.versions(record.bindingId).length, 1);
});

test("connection auth events only expose a state and only unauthenticated interrupts the active request", async t => {
  const { connect, record, history, states } = await setup(t, { TEST_INITIAL_AUTH: "unknown" });
  const session = connect();
  session.start("codex");
  await phase(session, "ready");
  assert.equal(session.state.auth, "unknown");
  for (const status of ["not_required", "authenticated", "unknown", "authenticated"]) {
    session.start("codex", "auth:" + status);
    await phase(session, "ready");
    assert.equal(session.state.auth, status);
    assert.equal(session.state.needsLogin, false);
    assert.equal(session.state.retryId, undefined);
  }
  session.start("codex", "auth:future_status");
  await phase(session, "ready");
  assert.equal(session.state.auth, "authenticated");
  assert.equal(session.state.needsLogin, false);
  session.start("codex", "auth:unauthenticated");
  await phase(session, "error");
  assert.equal(session.state.auth, "unauthenticated");
  assert.equal(session.state.needsLogin, true);
  assert.match(session.state.error, /codex login/);
  const failed = session.state.messages.find(message => message.text === "auth:unauthenticated");
  assert.equal(session.state.retryId, failed.id);
  assert.doesNotMatch(JSON.stringify([states, history.load(record.bindingId)]), /private-fixture/);
});

test("configuration follows the latest session, prevents edits, and never replays a permission choice", async t => {
  const { connect, record, library } = await setup(t);
  const session = connect();
  const selected = id => session.state.settings.find(item => item.id === id)?.value;
  assert.throws(() => session.setOption("mode", "read-only"), /连接/);
  session.start("codex");
  assert.throws(() => session.setOption("mode", "read-only"), /空闲/);
  await phase(session, "ready");
  assert.deepEqual(session.state.settings.map(s => s.kind), ["effort", "speed", "permission"]);
  assert.throws(() => session.setOption("model", "second"), /不支持/);
  assert.throws(() => session.setOption("mode", "agent-full-access"), /不支持/);
  assert.throws(() => session.setOption("fast-mode", true), /不支持/);
  assert.throws(() => session.setOption("__proto__", "on"), /不支持/);
  session.setOption("mode", "read-only");
  assert.equal(session.state.phase, "ready", "no RPC for unchanged setting");
  session.setOption("mode", "workspace-write");
  assert.equal(session.state.phase, "configuring");
  assert.throws(() => session.start("codex", "禁止并发"), /停止/);
  assert.throws(() => session.setModel("second"), /模型/);
  assert.throws(() => session.setOption("fast-mode", "fast"), /空闲/);
  await phase(session, "ready");
  assert.equal(selected("mode"), "workspace-write");
  session.setOption("fast-mode", "ultrafast");
  await phase(session, "ready");
  assert.equal(selected("fast-mode"), "ultrafast", "a stale reply cannot undo a pushed snapshot");
  session.setOption("reasoning_effort", "high");
  await phase(session, "ready");
  assert.equal(selected("reasoning_effort"), "medium", "report the effective level from the server");
  assert.equal(session.state.messages.length, 0);
  assert.deepEqual(await disk(record), record.document);
  assert.equal(library.versions(record.bindingId).length, 1);
  session.setModel("second");
  await phase(session, "ready");
  assert.equal(session.state.model, "second");
  assert.equal(selected("mode"), "read-only");
  assert.equal(selected("fast-mode"), undefined);
  assert.throws(() => session.setOption("reasoning_effort", "low"), /不支持/);
  session.start("claude");
  await phase(session, "ready");
  assert.equal(selected("fast"), "off");
  assert.throws(() => session.setOption("fast-mode", "fast"), /不支持/);
  session.setOption("fast", "on");
  await phase(session, "ready");
  assert.equal(selected("fast"), "on");
  session.start("claude", "清空档位");
  await phase(session, "ready");
  assert.deepEqual(session.state.settings, []);
  assert.deepEqual(session.state.models, []);
  assert.throws(() => session.setModel("second"), /模型/);
  assert.throws(() => session.setOption("mode", "workspace-write"), /不支持/);
});

test("legacy modes accept empty replies but a current_mode_update wins over the requested mode", async t => {
  const { connect } = await setup(t, { TEST_LEGACY_MODES: "1" });
  const session = connect();
  session.start("claude");
  await phase(session, "ready");
  assert.equal(session.state.settings[0].value, "default");
  session.setOption("mode", "plan");
  await phase(session, "ready");
  assert.equal(session.state.settings[0].value, "plan");
  session.setOption("mode", "auto");
  await phase(session, "ready");
  assert.equal(session.state.settings[0].value, "default");
  session.stop();
  assert.deepEqual(session.state.settings, []);
});

test("model and connection errors never offer to resend a previous user request", async t => {
  const flags = { TEST_INITIAL_AUTH: "authenticated", TEST_MODEL_ERROR: "1" };
  const { connect, states } = await setup(t, flags);
  const session = connect();
  session.start("codex", "已完成的问题");
  await phase(session, "ready");
  const completed = structuredClone(session.state.messages);
  session.setModel("second");
  await phase(session, "ready");
  assert.match(session.state.error, /模型/);
  assert.equal(session.state.model, "first");
  assert.equal(session.state.retryId, undefined);
  assert.equal(session.state.needsLogin, false);
  assert.deepEqual(session.state.messages, completed);
  session.setOption("fast-mode", "fast");
  await phase(session, "ready");
  assert.equal(session.state.error, undefined);
  assert.equal(session.state.settings.find(item => item.kind === "speed").value, "fast");
  flags.TEST_INITIAL_AUTH = "unauthenticated";
  session.start("codex");
  await phase(session, "error");
  assert.equal(session.state.needsLogin, true);
  assert.equal(session.state.retryId, undefined);
  assert.deepEqual(session.state.messages, completed);
  assert.ok(states.every(state => !state.retryId));
  flags.TEST_INITIAL_AUTH = "authenticated";
  session.start("codex", "再次讨论");
  await phase(session, "ready");
  assert.equal(session.state.auth, "authenticated");
  assert.equal(session.state.needsLogin, false);
  assert.equal(session.state.retryId, undefined);
  flags.TEST_INITIAL_AUTH = "unauthenticated";
  session.start("codex");
  await phase(session, "error");
  assert.equal(session.state.retryId, undefined);
  session.start("codex", "连接时登录失效");
  await phase(session, "error");
  assert.equal(session.state.retryId, session.state.messages.find(item => item.text === "连接时登录失效").id);
  session.start("codex");
  await phase(session, "error");
  assert.equal(session.state.retryId, undefined);
});

test("a managed rename stops the old adapter and requires a fresh native context in the new folder", async t => {
  const { connect, record, history, library } = await setup(t);
  const session = connect();
  session.start("codex", "讨论");
  await phase(session, "ready");
  const before = session.state.messages.map(message => message.text);
  const renamed = await library.save(record.bindingId, record.document, { ...record.document, title: "改名后的目录" });
  assert.notEqual(renamed.directory, record.directory);
  assert.equal(session.state.phase, "idle");
  session.start("codex");
  await phase(session, "error");
  assert.equal(session.state.resumeFailed, true);
  assert.equal(history.native(record.bindingId, "codex").directory, record.directory);
  session.start("codex", undefined, true);
  await phase(session, "ready");
  assert.equal(history.native(record.bindingId, "codex").directory, renamed.directory);
  assert.deepEqual(session.state.messages.slice(0, before.length).map(message => message.text), before);
  session.start("codex", "继续");
  await phase(session, "ready");
  assert.equal(session.state.messages.at(-1).text, "新建可提交");
});

test("background turns, permissions and delayed commands stay with their thread across selection changes", async t => {
  const { threads, history, library, record, states } = await setup(t, { TEST_DISTINCT_SESSIONS: "1" });
  const workspace = threads();
  const first = workspace.state.threadId;
  const background = workspace.session();
  background.start("codex", "修改项目");
  await phase(background, "permission");
  const approval = background.state.permission;
  const second = workspace.create("codex").threadId;
  const current = workspace.session();
  assert.notEqual(first, second);
  assert.equal(workspace.state.threads.find(item => item.id === first).phase, "permission");
  assert.equal(workspace.state.permission, undefined);
  assert.throws(() => current.respond(approval.id, "yes"), /失效/);
  assert.equal(workspace.select(first).permission.id, approval.id);
  workspace.select(second);

  const otherRecord = await library.create(sample("另一份简历"), "created");
  const other = threads(otherRecord);
  assert.throws(() => other.select(first), /对话/);
  assert.throws(() => workspace.session(other.state.threadId), /对话/);
  current.start("codex", "会话乙");
  await phase(current, "ready");
  const visible = structuredClone(current.state.messages);
  const offset = states.length;
  workspace.session(first).respond(approval.id, "yes");
  await phase(background, "permission", state => state.permission.id !== approval.id);
  assert.equal((await disk(record)).projects[1].description, "<p>更新项目</p>");
  assert.deepEqual(await disk(otherRecord), otherRecord.document);
  background.respond(background.state.permission.id, "no");
  await phase(background, "ready");
  workspace.session(first).start("codex", "延迟送达的追问");
  await phase(background, "ready");
  assert.ok(background.state.messages.some(message => message.text === "延迟送达的追问"));
  assert.ok(states.length > offset);
  for (const snapshot of states.slice(offset)) {
    assert.equal(snapshot.threadId, second);
    assert.equal(snapshot.permission, undefined);
    assert.deepEqual(snapshot.messages, visible);
  }
  assert.ok(states.every((state, i) => i === 0 || state.revision > states[i - 1].revision));
  const nativeId = threadId => history.native(record.bindingId, "codex", threadId).sessionId;
  assert.notEqual(nativeId(first), nativeId(second));
  const saved = structuredClone(background.state.messages);
  await workspace.close();
  const restarted = threads();
  assert.equal(restarted.state.threadId, second);
  assert.deepEqual(restarted.state.messages, visible);
  assert.deepEqual(restarted.select(first).messages, saved);
  const restored = restarted.session();
  restored.start("codex", "继续");
  await phase(restored, "ready");
  assert.equal(restored.state.messages.at(-1).text, "已恢复可提交");
});

test("ACP prefers resume and falls back to load with identical parameters only for -32601", async t => {
  const flags = { TEST_RESUME: "supported" };
  const { connect, history, record } = await setup(t, flags);
  const session = connect();
  session.start("codex", "首轮");
  await phase(session, "ready");
  const native = history.native(record.bindingId, "codex");
  const expected = ["首轮", "新建可提交"];
  for (const [mode, question] of [["supported", "直接恢复"], ["unsupported", "兼容恢复"]]) {
    await session.beforeDirectoryChange();
    flags.TEST_RESUME = mode;
    session.start("codex", question);
    await phase(session, "ready");
    expected.push(question, "已恢复可提交");
    assert.deepEqual(history.native(record.bindingId, "codex"), native);
    assert.deepEqual(session.state.messages.map(message => message.text), expected);
  }
  await session.beforeDirectoryChange();
  flags.TEST_RESUME = "supported";
  flags.TEST_LOAD_ERROR = "busy";
  session.start("codex");
  await phase(session, "error");
  assert.match(session.state.error, /占用/);
  assert.deepEqual(history.native(record.bindingId, "codex"), native);
  assert.deepEqual(history.load(record.bindingId).messages.map(message => message.text), expected);
});

test("a busy native writer preserves the original ID and retry reuses the unanswered message", async t => {
  const flags = { TEST_DISTINCT_SESSIONS: "1" };
  const { connect, history, record, states } = await setup(t, flags);
  const session = connect();
  const native = () => history.native(record.bindingId, "codex");
  session.start("codex", "原问题");
  await phase(session, "ready");
  const previous = native();
  await session.beforeDirectoryChange();
  flags.TEST_LOAD_ERROR = "busy";
  session.start("codex", "继续追问");
  await phase(session, "error");
  assert.equal(session.state.resumeFailed, true);
  assert.match(session.state.error, /占用/);
  assert.doesNotMatch(JSON.stringify(states), /hidden-sample|private-fixture|历史回放/);
  assert.deepEqual(native(), previous);
  const pending = session.state.messages.at(-1);
  assert.equal(pending.text, "继续追问");
  assert.equal(pending.status, "failed");
  assert.equal(session.state.retryId, pending.id);
  delete flags.TEST_LOAD_ERROR;
  session.start("codex", pending.text);
  await phase(session, "ready");
  assert.equal(native().sessionId, previous.sessionId);
  assert.equal(session.state.retryId, undefined);
  const users = session.state.messages.filter(message => message.role === "user");
  assert.deepEqual(users.map(message => message.text), ["原问题", "继续追问"]);
  assert.equal(users.at(-1).id, pending.id);
  assert.equal(users.at(-1).status, undefined);
  assert.equal(session.state.messages.at(-1).text, "已恢复可提交");
  assert.deepEqual(history.load(record.bindingId).messages, session.state.messages);
});

test("continuing from history does not submit a failed prompt or duplicate it on explicit resend", async t => {
  const flags = { TEST_DISTINCT_SESSIONS: "1", TEST_LOAD_ERROR: "busy" };
  const { connect, history, record } = await setup(t, flags);
  const session = connect();
  session.start("codex", "原问题");
  await phase(session, "ready");
  await session.beforeDirectoryChange();
  session.start("codex", "待重试");
  await phase(session, "error");
  const { retryId } = session.state;
  assert.ok(retryId);
  session.start("codex", undefined, true);
  await phase(session, "ready");
  assert.equal(session.state.messages.filter(item => item.role === "assistant").length, 1);
  session.start("codex", "待重试");
  await phase(session, "ready");
  const users = history.load(record.bindingId).messages.filter(item => item.role === "user");
  assert.deepEqual(users.map(item => item.text), ["原问题", "待重试"]);
  assert.equal(users.at(-1).id, retryId);
  assert.equal(users.at(-1).status, undefined);
});

test("a missing native session is replaced automatically only before its first prompt", async t => {
  const { connect, history, record } = await setup(t, { TEST_DISTINCT_SESSIONS: "1", TEST_LOAD_ERROR: "missing" });
  const session = connect();
  const native = () => history.native(record.bindingId, "codex");
  session.start("codex");
  await phase(session, "ready");
  const empty = native();
  assert.equal(empty.attempted, false);
  await session.beforeDirectoryChange();
  session.start("codex", "第一条消息");
  await phase(session, "ready");
  const active = native();
  assert.notEqual(active.sessionId, empty.sessionId);
  assert.equal(active.attempted, true);
  const saved = structuredClone(session.state.messages);
  assert.deepEqual(saved.map(item => item.text), ["第一条消息", "新建可提交"]);
  await session.beforeDirectoryChange();
  session.start("codex");
  await phase(session, "error");
  assert.equal(session.state.resumeFailed, true);
  assert.match(session.state.error, /找不到/);
  assert.deepEqual(native(), active);
  assert.deepEqual(session.state.messages, saved);
});

test("a provider switch survives connect-only, restart and slash commands, returning only the missed exchanges", async t => {
  const flags = { TEST_DISTINCT_SESSIONS: "1" };
  const { connect, history, record, library } = await setup(t, flags);
  const id = record.bindingId;
  const native = provider => history.native(id, provider);
  const first = connect();
  first.start("codex", "初始问题");
  await phase(first, "ready");
  const codex = native("codex").sessionId;
  const expected = ["初始问题", "新建可提交"];
  flags.TEST_PROMPT_MARKERS = JSON.stringify([
    ...expected, "另一条会话", "切换记录", "已切换至", "/help", "帮助命令回复", "乙的新问题", "乙的追问",
  ]);
  const other = history.create(id, "codex");
  history.write(id, "codex", { id: "foreign-input", role: "user", text: "另一条会话" }, other);
  history.write(id, "codex", { id: "foreign-answer", role: "assistant", text: "另一条会话" }, other);
  history.select(id, first.state.threadId);
  first.start("claude");
  await phase(first, "ready");
  const claude = native("claude").sessionId;
  assert.notEqual(codex, claude);
  assert.equal(native("claude").handoff, "switch");
  assert.equal(native("claude").attempted, false);
  assert.match(first.state.messages.at(-1).text, /已切换至 Claude Code.*近期/);
  await first.close();

  const resumed = connect();
  resumed.start("claude", "/help");
  await phase(resumed, "ready");
  assert.equal(resumed.state.messages.at(-1).text, "帮助命令回复");
  assert.equal(native("claude").handoff, "switch");
  resumed.start("claude", "乙的新问题");
  await phase(resumed, "ready");
  assert.deepEqual(JSON.parse(resumed.state.messages.at(-1).text), expected);
  assert.equal(native("claude").handoff, undefined);
  resumed.start("claude", "乙的追问");
  await phase(resumed, "ready");
  assert.deepEqual(JSON.parse(resumed.state.messages.at(-1).text), []);

  // The peer echoes markers in its replies. Use only exact user JSON
  // lines to distinguish a repeated old question from a quoted response.
  const questions = ["初始问题", "乙的新问题", "乙的追问"].map(text => JSON.stringify({ role: "user", text }));
  flags.TEST_PROMPT_MARKERS = JSON.stringify(questions);
  resumed.start("codex");
  await phase(resumed, "ready");
  assert.equal(native("codex").sessionId, codex);
  assert.equal(native("codex").handoff, "switch");
  await resumed.close();
  const again = connect();
  again.start("codex", "甲的新问题");
  await phase(again, "ready");
  assert.deepEqual(JSON.parse(again.state.messages.at(-1).text), questions.slice(1));
  assert.equal(native("codex").handoff, undefined);
  again.start("claude");
  await phase(again, "ready");
  assert.equal(native("claude").sessionId, claude);
  again.start("codex");
  await phase(again, "ready");
  assert.equal(native("codex").handoff, undefined, "switching back without a new exchange sends nothing");
  assert.match(again.state.messages.at(-1).text, /暂无/);
  assert.deepEqual(history.load(id).messages, again.state.messages);
  assert.equal(library.versions(id).length, 1);
});

test("an interrupted reply and its approval stay visible locally but never enter another provider's prompt", async t => {
  const flags = { TEST_DISTINCT_SESSIONS: "1" };
  const { connect, history, record } = await setup(t, flags);
  const chat = connect();
  chat.start("codex", "早先问题");
  await phase(chat, "ready");
  chat.start("codex", "修改项目");
  await phase(chat, "permission");
  assert.throws(() => chat.start("claude", "稍后切换"), /停止/);
  const approval = chat.state.permission.id;
  chat.stop();
  const stored = history.load(record.bindingId).messages;
  assert.equal(stored.find(item => item.text === "修改项目").status, "interrupted");
  assert.ok(stored.some(item => item.text === "开始处理"));
  flags.TEST_PROMPT_MARKERS = JSON.stringify(["早先问题", "修改项目", "开始处理", "说明.md", approval, "已停止"]);
  chat.start("claude", "允许继续讨论");
  await phase(chat, "ready");
  assert.deepEqual(JSON.parse(chat.state.messages.at(-1).text), ["早先问题"]);
  assert.equal(chat.state.permission, undefined);
  assert.throws(() => chat.respond(approval, "yes"), /失效/);
});

test("failed switch and failed restore keep the native binding and do not replay a request or separator", async t => {
  const flags = { TEST_DISTINCT_SESSIONS: "1" };
  const { connect, history, record } = await setup(t, flags);
  const id = record.bindingId;
  let chat = connect();
  chat.start("codex", "甲方提问");
  await phase(chat, "ready");
  const original = history.native(id, "codex");
  flags.TEST_INITIAL_AUTH = "unauthenticated";
  chat.start("claude", "乙方提问");
  await phase(chat, "error");
  assert.equal(history.native(id, "claude"), undefined);
  const pending = chat.state.retryId;
  await chat.close();
  chat = connect();
  assert.equal(chat.state.messages.at(-1).status, "failed");
  delete flags.TEST_INITIAL_AUTH;
  flags.TEST_PROMPT_MARKERS = JSON.stringify(["甲方提问", "乙方提问"]);
  chat.start("claude", "乙方提问");
  await phase(chat, "ready");
  assert.deepEqual(JSON.parse(chat.state.messages.at(-1).text), ["甲方提问"]);
  assert.equal(chat.state.messages.at(-2).id, pending);
  flags.TEST_LOAD_ERROR = "missing";
  chat.start("codex", "恢复后的追问");
  await phase(chat, "error");
  assert.equal(chat.state.resumeFailed, true);
  const retry = chat.state.retryId;
  assert.deepEqual(history.native(id, "codex"), original);
  flags.TEST_PROMPT_MARKERS = JSON.stringify(["乙方提问", "恢复后的追问"]);
  delete flags.TEST_LOAD_ERROR;
  chat.start("codex");
  await phase(chat, "ready");
  assert.equal(history.native(id, "codex").handoff, "switch");
  chat.start("codex", "恢复后的追问");
  await phase(chat, "ready");
  assert.deepEqual(JSON.parse(chat.state.messages.at(-1).text), ["乙方提问"]);
  assert.equal(history.native(id, "codex").sessionId, original.sessionId);
  const { messages } = history.load(id);
  assert.equal(messages.at(-2).id, retry);
  assert.equal(messages.filter(item => item.role === "system").length, 2);
  assert.equal(messages.filter(item => item.role === "user").length, 3);
});

test("explicit fresh context carries only conversation text once, on the next non-command prompt", async t => {
  const flags = { TEST_DISTINCT_SESSIONS: "1" };
  const { connect, history, record } = await setup(t, flags);
  const id = record.bindingId;
  const original = connect();
  original.start("codex", "用户标记甲");
  await phase(original, "ready");
  const previous = history.native(id, "codex");
  await original.close();
  history.write(id, "codex", { id: "local-tool", role: "tool", text: "本地工具标记" });
  history.write(id, "codex", { id: "local-system", role: "system", text: "本地系统标记" });
  history.write(id, "codex", { id: "local-pending", role: "user", text: "未获应答的请求" });
  const before = history.load(id).messages;
  const expected = ["用户标记甲", "新建可提交"];
  flags.TEST_PROMPT_MARKERS = JSON.stringify([
    ...expected, "本地工具标记", "本地系统标记", "未获应答的请求", "/help", "帮助命令回复", "当前请求",
  ]);
  const fresh = connect();
  fresh.start("codex", undefined, true);
  await phase(fresh, "ready");
  assert.notEqual(history.native(id, "codex").sessionId, previous.sessionId);
  assert.deepEqual(fresh.state.messages.slice(0, before.length), before);
  await fresh.close();

  const resumed = connect();
  async function markers(prompt) {
    resumed.start("codex", prompt);
    await phase(resumed, "ready");
    return JSON.parse(resumed.state.messages.at(-1).text);
  }
  resumed.start("codex", "/help");
  await phase(resumed, "ready");
  assert.equal(resumed.state.messages.at(-1).text, "帮助命令回复");
  assert.deepEqual(await markers("当前请求"), expected);
  assert.deepEqual(await markers("再次交流"), []);
  assert.deepEqual(history.load(id).messages, resumed.state.messages);
});
