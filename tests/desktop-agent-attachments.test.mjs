import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { AgentHistory } from "../build/desktop/main/agent-history.cjs";
import { AgentThreads } from "../build/desktop/main/agent-threads.cjs";
import { ResumeLibrary } from "../build/desktop/main/library.cjs";
import { verifyAttachments } from "../build/desktop/main/materials.cjs";

const adapter = fileURLToPath(new URL("./fixtures/agent-adapter.mjs", import.meta.url));
const server = fileURLToPath(new URL("./fixtures/codex-app-server.mjs", import.meta.url));
const script = fileURLToPath(new URL("../build/desktop/mcp/agentresume.cjs", import.meta.url));
const project = ["项目 甲/复盘 [一].md", "截图"];
const job = ["岗位 乙.md"];
const content = "虚构材料正文标记";

async function phase(session, expected) {
  const deadline = Date.now() + 12_000;
  while (session.state.phase !== expected) {
    if (session.state.phase === "error") assert.fail(session.state.error);
    if (Date.now() > deadline) assert.fail(`Expected ${expected}, got ${session.state.phase}`);
    await delay(15);
  }
}

async function setup(t) {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-attachments-"));
  const db = join(dir, "offline.sqlite");
  const library = new ResumeLibrary(db, join(dir, "虚构简历"), () => {});
  const history = new AgentHistory(db);
  const workspaces = [];
  t.after(async () => {
    await Promise.all(workspaces.map(workspace => workspace.close()));
    history.close();
    library.close();
    assert.equal(dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });
  await library.start();
  const record = await library.create({ title: "离线测试", basic: {} }, "created");
  const { bindingId, directory } = record;
  await mkdir(dirname(join(directory, project[0])));
  await mkdir(join(directory, project[1]));
  await writeFile(join(directory, project[0]), content);
  await writeFile(join(directory, job[0]), content);
  // The offline peer reports only which known markers appeared before the
  // actual question. Neither fixture writes a prompt or file body to a log.
  const env = {
    SystemRoot: process.env.SystemRoot, TEST_MCP_SCRIPT: script,
    TEST_ACTIVITY_LOG: join(dir, "methods.log"), TEST_DISTINCT_SESSIONS: "1",
    TEST_PROMPT_MARKERS: JSON.stringify([JSON.stringify(project), JSON.stringify(job), content, directory]),
  };
  function open(onLaunch) {
    const workspace = new AgentThreads(bindingId, {
      library, history, script, emit() {},
      async launch(provider) {
        await onLaunch?.();
        return provider === "codex"
          ? { protocol: "codex", command: process.execPath, args: [server], env }
          : { command: process.execPath, args: [adapter, provider], env };
      },
    });
    workspaces.push(workspace);
    return workspace;
  }
  return { open, history, bindingId, directory, library, env };
}

for (const action of ["stop", "close"]) {
  test(action + " during startup keeps an unsent turn and its explicit choices for manual retry", async t => {
    const { open, history, bindingId } = await setup(t);
    const first = open().session();
    const defaults = { model: "second", options: { mode: "read-only" } };
    first.start("claude", "分析职位", false, job, defaults);
    assert.equal(first.state.messages[0].status, "pending");
    // Simulate a reader after an abrupt exit, before normal shutdown can
    // settle the pending turn. Reading the transcript cannot start a retry.
    const early = history.load(bindingId).messages[0];
    assert.equal(early.status, "failed");
    assert.deepEqual(early.unsentDefaults, defaults);
    await first[action]();
    const next = open().session();
    assert.deepEqual(next.state.messages[0], early);
    assert.deepEqual(early.attachments, job);
    assert.equal(next.state.phase, "idle");
    assert.ok(!history.native(bindingId, "claude"));
    next.start("claude", early.text, false, early.attachments);
    await phase(next, "ready");
    assert.equal(next.state.model, "second");
    assert.equal(next.state.settings.find(item => item.id === "mode").value, "read-only");
    const users = history.load(bindingId).messages.filter(item => item.role === "user");
    assert.equal(users.length, 1);
    assert.equal(users[0].id, early.id);
    assert.equal(users[0].status, undefined);
    assert.equal(users[0].unsentDefaults, undefined);
  });
}

test("file and folder references follow only their own turn across concurrent threads and SQLite reload", async t => {
  const { open, history, bindingId, library } = await setup(t);
  const workspace = open();
  const first = workspace.session();
  first.start("claude", "分析项目", false, project);
  workspace.create("claude");
  const second = workspace.session();
  second.start("claude", "分析职位", false, job);
  await Promise.all([phase(first, "ready"), phase(second, "ready")]);
  for (const [session, text, paths] of [[first, "分析项目", project], [second, "分析职位", job]]) {
    const [user, reply] = session.state.messages;
    assert.equal(user.text, text);
    assert.deepEqual(user.attachments, paths);
    assert.equal(reply.attachments, undefined);
    assert.deepEqual(JSON.parse(reply.text), [JSON.stringify(paths)]);
    assert.deepEqual(history.load(bindingId, session.state.threadId).messages, session.state.messages);
  }
  assert.deepEqual(workspace.state.messages, second.state.messages);
  await workspace.close();
  const restored = open();
  assert.deepEqual(restored.state.messages, second.state.messages);
  assert.deepEqual(restored.select(first.state.threadId).messages, first.state.messages);
  const resumed = restored.session();
  resumed.start("claude", "继续讨论");
  await phase(resumed, "ready");
  assert.equal(resumed.state.messages.at(-2).attachments, undefined);
  assert.deepEqual(JSON.parse(resumed.state.messages.at(-1).text), []);
  assert.equal(library.versions(bindingId).length, 1);
});

test("a file moved during Codex startup blocks turn/start until an explicit retry with the same attachments", async t => {
  const { open, directory, history, bindingId, env } = await setup(t);
  const file = join(directory, project[0]);
  const moved = join(directory, "移动后.md");
  const methods = async () => (await readFile(env.TEST_ACTIVITY_LOG, "utf8")).trim().split("\n");
  await verifyAttachments(directory, project);
  let launches = 0;
  const session = open(async () => {
    if (++launches === 1) await rename(file, moved);
  }).session();
  session.start("codex", "查看活动", false, project);
  await phase(session, "error");
  assert.match(session.state.error, /复盘/);
  assert.ok((await methods()).includes("thread/start"));
  assert.ok(!(await methods()).includes("turn/start"));
  assert.equal(history.native(bindingId, "codex").attempted, false);
  const { retryId } = session.state;
  const [pending] = history.load(bindingId).messages;
  assert.equal(pending.id, retryId);
  assert.equal(pending.status, "failed");
  assert.deepEqual(pending.attachments, project);
  await rename(moved, file);
  session.start("codex", pending.text, false, pending.attachments);
  await phase(session, "ready");
  assert.equal(session.state.retryId, undefined);
  assert.equal((await methods()).filter(method => method === "turn/start").length, 1);
  const saved = history.load(bindingId).messages;
  assert.deepEqual(saved, session.state.messages);
  const users = saved.filter(message => message.role === "user");
  assert.equal(users.length, 1);
  assert.equal(users[0].id, retryId);
  assert.equal(users[0].status, undefined);
  assert.deepEqual(users[0].attachments, project);
  assert.equal(users[0].activity.kind, "turn");
});

test("changing attachments after a failed restore creates a distinct request even with identical text", async t => {
  const { open, history, bindingId, env } = await setup(t);
  const session = open().session();
  session.start("claude", "开始");
  await phase(session, "ready");
  await session.beforeDirectoryChange();
  env.TEST_LOAD_ERROR = "busy";
  session.start("claude", "分析附件", false, project);
  await phase(session, "error");
  assert.equal(session.state.resumeFailed, true);
  const { retryId } = session.state;
  delete env.TEST_LOAD_ERROR;
  session.start("claude", "分析附件", false, job);
  await phase(session, "ready");
  const saved = history.load(bindingId).messages;
  const requests = saved.filter(message => message.text === "分析附件");
  assert.equal(requests.length, 2);
  assert.equal(requests[0].id, retryId);
  assert.equal(requests[0].status, "failed");
  assert.deepEqual(requests[0].attachments, project);
  assert.notEqual(requests[1].id, retryId);
  assert.deepEqual(requests[1].attachments, job);
  assert.deepEqual(JSON.parse(saved.at(-1).text), [JSON.stringify(job)]);
});
