import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { AgentHistory } from "../build/desktop/main/agent-history.cjs";
import { AgentImports } from "../build/desktop/main/agent-imports.cjs";
import { AgentThreads } from "../build/desktop/main/agent-threads.cjs";
import { official } from "../build/desktop/main/files.cjs";
import { ResumeLibrary } from "../build/desktop/main/library.cjs";

const fixture = name => fileURLToPath(new URL("./fixtures/" + name + ".mjs", import.meta.url));
const script = fileURLToPath(new URL("../build/desktop/mcp/agentresume.cjs", import.meta.url));
const nativeId = "archive-original-id";
const expected = ["原问题一", "原回答一", "原问题二", "原回答二"];
const methods = async file => (await readFile(file, "utf8")).trim().split("\n");
const document = async record => JSON.parse(await readFile(official(record), "utf8"));

async function phase(chat, expected) {
  const deadline = Date.now() + 12000;
  while (chat.state.phase !== expected) {
    if (chat.state.phase === "error") assert.fail(chat.state.error);
    if (Date.now() > deadline) assert.fail("unexpected phase " + chat.state.phase);
    await delay(15);
  }
}

async function setup(t) {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-archive-"));
  const db = join(dir, "offline.sqlite");
  const library = new ResumeLibrary(db, join(dir, "简历"), () => {});
  const history = new AgentHistory(db);
  const workspaces = [];
  const env = { SystemRoot: process.env.SystemRoot, TEST_METHODS: join(dir, "archive.log") };
  const imports = new AgentImports(library, history, async provider => {
    assert.equal(provider, "codex");
    return { protocol: "codex", command: process.execPath, args: [fixture("codex-archive")], env };
  });
  t.after(async () => {
    imports.close();
    await Promise.all(workspaces.map(workspace => workspace.close()));
    history.close();
    library.close();
    assert.equal(dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });
  await library.start();
  const create = title => library.create({ title, basic: {}, projects: [{ id: "p1" }, { id: "p2" }] }, "created");
  const from = await create("原始目录");
  const to = await create("选中的简历");
  const id = to.bindingId;
  env.TEST_SOURCE = from.directory;
  env.TEST_TARGET = to.directory;
  const nativeLog = join(dir, "native.log");
  function open() {
    const workspace = new AgentThreads(id, {
      library, history, script, emit() {},
      launch: async provider => provider === "codex" ? {
        protocol: "codex", command: process.execPath, args: [fixture("codex-app-server")],
        env: { SystemRoot: process.env.SystemRoot, TEST_ACTIVITY_LOG: nativeLog, TEST_MCP_SCRIPT: script },
      } : {
        protocol: "acp", command: process.execPath, args: [fixture("agent-adapter"), provider],
        env: { SystemRoot: process.env.SystemRoot, TEST_DISTINCT_SESSIONS: "1",
          TEST_PROMPT_MARKERS: JSON.stringify([...expected, nativeId, "private-fixture", from.directory, "已从「", "帮助命令回复"]) },
      },
    });
    workspaces.push(workspace);
    return workspace;
  }
  const choose = async () => (await imports.list(id, " 测试 ")).chats[0].token;
  return { env, imports, choose, library, history, from, to, id, open, nativeLog };
}

test("archive selection exposes only scoped choices and imports visible text once without resuming the source", async t => {
  const { env, imports, history, from, to, id, open } = await setup(t);
  const workspace = open();
  const before = workspace.state.threadId;
  const page = await imports.list(id, " 测试 ");
  assert.equal(page.target, to.directory);
  assert.equal(page.cursor, "next");
  assert.equal(page.chats.length, 1);
  const [{ token }] = page.chats;
  assert.deepEqual(page.chats[0], { token, title: "外部 测试", directory: from.directory, updatedAt: 123000 });
  assert.doesNotMatch(JSON.stringify(page), /archive-original-id/);
  const next = await imports.list(id, "测试", page.cursor);
  assert.deepEqual(next.chats, []);
  assert.equal(next.cursor, undefined);
  await assert.rejects(imports.import(from.bindingId, token), /失效/);
  await assert.rejects(imports.import(id, nativeId), /失效/);
  assert.equal(history.current(id), before);
  assert.equal(history.list(id).length, 1);
  const thread = await imports.import(id, token);
  const state = workspace.imported(thread);
  assert.notEqual(thread, before);
  assert.notEqual(thread, nativeId);
  assert.equal(state.phase, "idle");
  assert.equal(state.permission, undefined);
  assert.deepEqual(state.messages.slice(0, -1).map(row => row.text), expected);
  assert.deepEqual(state.messages.map(row => row.role), ["user", "assistant", "user", "assistant", "system"]);
  assert.ok(state.messages.at(-1).text.includes(from.directory));
  assert.doesNotMatch(JSON.stringify(state), /archive-original-id|private-fixture|\/help/);
  assert.equal(history.native(id, "codex", thread), undefined);
  assert.equal(history.needsImportHandoff(id, thread), true);
  assert.equal(history.importedThread(from.bindingId, "codex", nativeId), undefined);
  assert.equal(await imports.import(id, token), thread);
  assert.equal(history.list(id).length, 2);
  assert.deepEqual(await methods(env.TEST_METHODS), [
    "initialize", "initialized", "thread/list", "initialize", "initialized", "thread/list",
    "initialize", "initialized", "thread/read", "thread/turns/list", "thread/turns/list",
  ]);
  assert.deepEqual(workspace.select(before).messages, []);
  assert.deepEqual(workspace.select(thread).messages, state.messages);
  imports.close();
  await assert.rejects(imports.import(id, token), /失效/);
});

test("a new Codex thread requires its own approval and commits only to the selected resume", async t => {
  const { imports, choose, history, library, from, to, id, open, nativeLog } = await setup(t);
  const token = await choose();
  const [thread, duplicate] = await Promise.all([imports.import(id, token), imports.import(id, token)]);
  assert.equal(thread, duplicate);
  assert.equal(history.list(id).length, 1);
  const chat = open().session();
  chat.start("codex");
  await phase(chat, "ready");
  const native = history.native(id, "codex", thread);
  assert.equal(native.directory, to.directory);
  assert.notEqual(native.sessionId, nativeId);
  assert.equal(native.attempted, false);
  assert.ok(native.handoff);
  assert.deepEqual(await methods(nativeLog), ["initialize", "thread/start"]);
  chat.start("codex", "等待授权");
  await phase(chat, "permission");
  const permission = chat.state.permission;
  const allow = permission.options.find(option => option.kind === "allow_once");
  assert.throws(() => chat.respond("private-fixture", allow.optionId), /失效/);
  assert.deepEqual(await document(to), to.document);
  chat.respond(permission.id, allow.optionId);
  await phase(chat, "ready");
  assert.deepEqual(await methods(nativeLog), ["initialize", "thread/start", "turn/start"]);
  assert.equal((await document(to)).projects[1].description, "<p>离线更新</p>");
  assert.deepEqual(await document(from), from.document);
  assert.equal(library.versions(from.bindingId).length, 1);
  assert.equal(history.native(id, "codex", thread).handoff, undefined);
  assert.equal(await imports.import(id, token), thread);
  assert.deepEqual(history.load(id, thread).messages, chat.state.messages);
});

test("first handoff can switch to ACP, survive restart, skip slash commands and omit source metadata", async t => {
  const { imports, choose, open, history, id } = await setup(t);
  const thread = await imports.import(id, await choose());
  const workspace = open();
  const chat = workspace.session();
  chat.start("claude", "/help");
  await phase(chat, "ready");
  assert.ok(history.native(id, "claude", thread).handoff);
  assert.equal(history.native(id, "codex", thread), undefined);
  await workspace.close();
  const resumed = open().session();
  resumed.start("claude", "继续讨论");
  await phase(resumed, "ready");
  assert.deepEqual(JSON.parse(resumed.state.messages.at(-1).text), expected);
  resumed.start("claude", "再追问");
  await phase(resumed, "ready");
  assert.deepEqual(JSON.parse(resumed.state.messages.at(-1).text), []);
});

test("stale selections, empty history, invalid pagination and unavailable versions leave local chats intact", async t => {
  const { imports, choose, history, env, library, id, to } = await setup(t);
  const existing = history.current(id);
  const original = history.list(id);
  const token = await choose();
  for (const [mode, problem] of [["empty", /已完成/], ["repeat", /分页/], ["moved", /原会话目录/]]) {
    env.TEST_MODE = mode;
    await assert.rejects(imports.import(id, token), problem);
    assert.deepEqual(history.list(id), original);
    assert.equal(history.current(id), existing);
  }
  env.TEST_MODE = "unsupported";
  await assert.rejects(choose(), /不支持/);
  await library.save(id, to.document, { ...to.document, title: "已更名" });
  await assert.rejects(imports.import(id, token), /目标简历目录/);
  assert.deepEqual(history.list(id), original);
  assert.equal(history.importedThread(id, "codex", nativeId), undefined);
});

test("archive extraction ignores partial views and removes AgentResume attachment framing", async t => {
  const { env, imports, choose, history, id } = await setup(t);
  env.TEST_MODE = "framing";
  const thread = await imports.import(id, await choose());
  const { messages } = history.load(id, thread);
  assert.deepEqual(messages.slice(0, -1).map(row => row.text), expected.slice(0, 2));
});

test("the same external ID has independent local histories for two explicitly chosen resumes", async t => {
  const { imports, history, id, env, from, choose } = await setup(t);
  const first = await imports.import(id, await choose());
  env.TEST_TARGET = from.directory;
  const secondPage = await imports.list(from.bindingId, "测试");
  const token = secondPage.chats[0].token;
  await assert.rejects(imports.import(id, token), /失效/);
  const second = await imports.import(from.bindingId, token);
  assert.notEqual(first, second);
  history.write(id, "codex", { id: "local", role: "user", text: "本地追问" }, first);
  assert.equal(history.importedThread(id, "codex", nativeId), first);
  assert.equal(history.importedThread(from.bindingId, "codex", nativeId), second);
  assert.ok(history.load(from.bindingId, second).messages.every(row => row.text !== "本地追问"));
});

test("a destination rename between the archive read and the SQLite transaction invalidates the selection", async t => {
  const { imports, choose, history, library, id, to } = await setup(t);
  const token = await choose();
  const agentTarget = library.agentTarget.bind(library);
  let checks = 0;
  t.mock.method(library, "agentTarget", async bindingId => {
    if (++checks === 2) await library.save(id, to.document, { ...to.document, title: "读取时改名" });
    return agentTarget(bindingId);
  });
  await assert.rejects(imports.import(id, token), /目录已变化/);
  assert.equal(history.list(id).length, 0);
  assert.equal(history.importedThread(id, "codex", nativeId), undefined);
});
