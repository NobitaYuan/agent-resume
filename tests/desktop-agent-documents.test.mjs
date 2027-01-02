import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { AgentHistory } from "../build/desktop/main/agent-history.cjs";
import { readAgentCatalog } from "../build/desktop/main/agent-catalog.cjs";
import { AgentSession } from "../build/desktop/main/agent-session.cjs";
import { official } from "../build/desktop/main/files.cjs";
import { ResumeLibrary } from "../build/desktop/main/library.cjs";

const adapter = fileURLToPath(new URL("./fixtures/agent-adapter.mjs", import.meta.url));
const script = fileURLToPath(new URL("../build/desktop/mcp/agentresume.cjs", import.meta.url));
const source = "原件/旧简历.md";
const markdown = "# 示例甲\n## 项目 乙\n- 3.5 年 A & B <验证>\n\n<!-- fixture-body -->\n";
const disk = async record => JSON.parse(await readFile(official(record), "utf8"));

test("dashboard Codex catalog uses an ephemeral thread without a resume server or a turn", async t => {
  const dir = await mkdtemp(join(tmpdir(), "agentresume-catalog-test-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const log = join(dir, "commands.txt");
  const server = fileURLToPath(new URL("./fixtures/codex-app-server.mjs", import.meta.url));
  const result = await readAgentCatalog("codex", undefined, new AbortController().signal,
    async () => ({ command: process.execPath, args: [server], protocol: "codex",
      env: { SystemRoot: process.env.SystemRoot, TEST_CATALOG: "1", TEST_ACTIVITY_LOG: log } }));
  assert.equal(result.model, "offline-model");
  assert.deepEqual((await readFile(log, "utf8")).trim().split("\n"), ["initialize", "thread/start"]);
});

test("dashboard catalog checks authentication and uses the selected model's actual options", async () => {
  const read = (status, model) => readAgentCatalog("claude", model, new AbortController().signal,
    async () => ({ command: process.execPath, args: [adapter, "claude"], protocol: "acp",
      env: { SystemRoot: process.env.SystemRoot, TEST_INITIAL_AUTH: status } }));
  await assert.rejects(read("unauthenticated"), /登录/);
  const first = await read("unknown");
  assert.equal(first.model, "first");
  const second = await read("authenticated", "second");
  assert.equal(second.model, "second");
  assert.ok(first.settings.some(item => item.kind === "speed"));
  assert.ok(!second.settings.some(item => item.kind === "speed"));
  assert.doesNotMatch(JSON.stringify(second), /private-fixture/);
});

async function phase(session, expected) {
  const deadline = Date.now() + 12_000;
  while (session.state.phase !== expected) {
    if (session.state.phase === "error") assert.fail(session.state.error);
    if (Date.now() > deadline) assert.fail("Unexpected session phase " + session.state.phase);
    await delay(15);
  }
}

async function setup(t) {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-stdio-documents-"));
  const db = join(dir, "local.sqlite");
  const events = [];
  const library = new ResumeLibrary(db, join(dir, "简历"), record => events.push(record));
  const history = new AgentHistory(db);
  let session;
  t.after(async () => {
    await session?.close();
    history.close();
    library.close();
    assert.equal(dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });
  await library.start();
  const record = await library.create({
    title: "目标简历", templateId: "timeline", basic: { name: "之前的姓名" },
    globalSettings: { themeColor: "#157390" }, projects: [{ id: "original", name: "旧内容" }],
  }, "created");
  const other = await library.create({ title: "独立简历", basic: {} }, "created");
  const file = join(record.directory, source);
  const foreign = join(other.directory, "旧简历.md");
  await mkdir(dirname(file));
  await writeFile(file, markdown);
  await writeFile(foreign, "fixture-foreign");
  const id = record.bindingId;
  session = new AgentSession(id, {
    library, history, script, emit() {},
    launch: async provider => ({
      protocol: "acp", command: process.execPath, args: [adapter, provider],
      env: { SystemRoot: process.env.SystemRoot, TEST_FOREIGN_DOCUMENT: foreign },
    }),
  });
  return { session, history, library, id, events, record, other, file, foreign };
}

test("read-document reads only Markdown in the bound directory without storing content or changing either resume", async t => {
  const { session, history, library, id, events, record, other, foreign } = await setup(t);
  session.start("claude", "只核对原文", false, [source]);
  await phase(session, "ready");
  assert.equal(session.state.toolReady, true);
  const { messages } = history.load(id);
  assert.deepEqual(messages.map(row => row.text), ["只核对原文", "已只读核对原件"]);
  assert.deepEqual(messages[0].attachments, [source]);
  assert.doesNotMatch(JSON.stringify(messages), /fixture-body|fixture-foreign/);
  assert.deepEqual(await disk(record), record.document);
  assert.deepEqual(await disk(other), other.document);
  assert.equal(await readFile(foreign, "utf8"), "fixture-foreign");
  assert.equal(library.versions(id).length, 1);
  assert.deepEqual(events, []);
});

test("the actual stdio import saves and notifies before the reply ends, then rejects an invalid replacement", async t => {
  const { session, history, library, id, events, record, other, file } = await setup(t);
  session.start("claude", "整份导入原文", false, [source]);
  await phase(session, "permission");
  assert.equal(events.length, 1);
  assert.equal(events[0].bindingId, id);
  assert.deepEqual(events[0].agentSections, ["basic", "projects"]);
  const saved = await disk(record);
  assert.deepEqual(saved, events[0].document);
  assert.equal(saved.id, record.document.id);
  assert.equal(saved.title, record.document.title);
  assert.equal(saved.templateId, "timeline");
  assert.equal(saved.globalSettings.themeColor, "#157390");
  assert.equal(saved.basic.name, "示例甲");
  assert.deepEqual(saved.projects.map(item => item.name), ["项目 乙"]);
  assert.equal(saved.projects[0].description, "<ul><li>3.5 年 A &amp; B &lt;验证&gt;</li></ul>");
  assert.deepEqual(library.versions(id).map(row => row.source), ["agent", "created"]);
  assert.equal(session.state.messages.at(-1).role, "receipt");
  assert.equal(session.state.messages.at(-1).status, "done");
  session.respond(session.state.permission.id, "no");
  await phase(session, "ready");
  session.start("claude", "导入结构错误");
  await phase(session, "ready");
  const { messages } = history.load(id);
  const receipts = messages.filter(row => row.role === "receipt");
  assert.deepEqual(receipts.map(row => row.status), ["done", "failed"]);
  assert.match(receipts[1].text, /未保存.*projects\[0\]\.description\[0\]/);
  assert.deepEqual(messages, session.state.messages);
  assert.doesNotMatch(JSON.stringify(messages), /fixture-body|fixture-foreign/);
  assert.equal(events.length, 1);
  assert.equal(library.versions(id).length, 2);
  assert.deepEqual(await disk(record), saved);
  assert.deepEqual(await disk(other), other.document);
  await library.restore(id, 1);
  assert.equal((await disk(record)).basic.name, record.document.basic.name);
  assert.equal(await readFile(file, "utf8"), markdown);
});

test("first-turn defaults use the selected model's options and a rejected choice does not submit a prompt", async t => {
  const { session, history, id, events } = await setup(t);
  // The first model advertises fast mode, the second removes it.
  session.start("claude", "首发参数", false, [], { model: "second", options: { fast: "on" } });
  await phase(session, "error");
  assert.match(session.state.error, /模型或参数/);
  const { retryId } = session.state;
  assert.equal(history.native(id, "claude").attempted, false);
  assert.equal(history.load(id).messages[0].status, "failed");
  session.start("claude", "首发参数");
  await phase(session, "error");
  assert.equal(session.state.retryId, retryId);
  assert.equal(history.native(id, "claude").attempted, false);
  assert.match(session.state.error, /模型或参数/);
  session.start("claude", "首发参数", false, [], { model: "second", options: { mode: "workspace-write" } });
  await phase(session, "ready");
  const { messages } = history.load(id);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].id, retryId);
  assert.equal(messages[0].status, undefined);
  assert.deepEqual(JSON.parse(messages[1].text), { model: "second", mode: "workspace-write" });
  assert.equal(history.native(id, "claude").attempted, true);
  assert.deepEqual(events, []);
});
