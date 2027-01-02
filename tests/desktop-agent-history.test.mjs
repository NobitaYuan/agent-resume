import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { AgentHistory } from "../build/desktop/main/agent-history.cjs";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "agentresume-history-"));
  const file = join(dir, "history.sqlite");
  const connections = [];
  t.after(async () => {
    for (const connection of connections) connection.close();
    assert.equal(dirname(dir), tmpdir());
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return {
    file,
    open() {
      const history = new AgentHistory(file);
      connections.push(history);
      return history;
    },
    close() { connections.pop().close(); },
    sql(work) {
      const db = new DatabaseSync(file);
      try { return work(db); } finally { db.close(); }
    },
  };
}

const legacy = `
  CREATE TABLE agent_sessions (
    bindingId TEXT NOT NULL, provider TEXT NOT NULL, directory TEXT NOT NULL,
    identity TEXT NOT NULL, sessionId TEXT NOT NULL, PRIMARY KEY(bindingId,provider)
  );
  CREATE TABLE agent_messages (
    id TEXT PRIMARY KEY, bindingId TEXT NOT NULL, provider TEXT NOT NULL,
    role TEXT NOT NULL, text TEXT NOT NULL, status TEXT
  );
  CREATE INDEX agent_thread ON agent_messages(bindingId);
  INSERT INTO agent_sessions VALUES
    ('a','codex','dir-a','file-a','codex-a'), ('a','claude','dir-a','file-a','claude-a'),
    ('b','codex','dir-b','file-b','codex-b'), ('c','claude','dir-c','file-c','claude-c');
  INSERT INTO agent_messages VALUES
    ('z','a','codex','user','  模拟   面试  ',NULL), ('y','b','codex','tool','测试工具','running'),
    ('a','a','codex','assistant','第一轮',NULL), ('x','a','claude','system','切换',NULL),
    ('w','d','claude','user','仅有本地消息',NULL);
`;

test("migration groups each legacy resume into one ordered thread without disturbing the catalog", async t => {
  const db = await fixture(t);
  db.sql(sql => sql.exec(legacy + `
    PRAGMA user_version=17;
    CREATE TABLE resumes(bindingId TEXT PRIMARY KEY);
    CREATE TABLE resume_versions(bindingId TEXT REFERENCES resumes(bindingId), document TEXT);
    INSERT INTO resumes VALUES('a');
    INSERT INTO resume_versions VALUES('a','unchanged');
  `));
  const history = db.open();
  const [thread] = history.list("a");
  assert.equal(history.current("a"), thread.id);
  assert.equal(thread.title, "模拟 面试");
  assert.equal(thread.provider, "claude");
  assert.deepEqual(history.load("a").messages.map(m => m.id), ["z", "a", "x"]);
  assert.deepEqual(history.native("a", "codex"), {
    sessionId: "codex-a", directory: "dir-a", identity: "file-a", attempted: true, handoff: undefined,
  });
  assert.equal(history.native("a", "claude").attempted, false, "a switch alone did not send a turn");
  assert.equal(history.native("b", "codex").attempted, true);
  assert.equal(history.load("b").messages[0].status, "unconfirmed");
  assert.equal(history.native("c", "claude").attempted, false);
  assert.equal(history.load("c").provider, "claude");
  assert.equal(history.list("c")[0].title, "");
  assert.equal(history.load("d").messages[0].id, "w");
  db.close();
  const reopened = db.open();
  assert.deepEqual(reopened.list("a"), [thread]);
  assert.equal(reopened.native("a", "claude").sessionId, "claude-a");
  db.sql(sql => {
    assert.equal(sql.prepare("PRAGMA user_version").get().user_version, 17);
    assert.equal(sql.prepare("SELECT document FROM resume_versions").get().document, "unchanged");
    assert.deepEqual(sql.prepare("PRAGMA foreign_key_check").all(), []);
  });
});

test("a P3 database keeps its native threads, selected chat and timeline when adding draft fields", async t => {
  const db = await fixture(t);
  const old = db.open();
  const first = old.current("a");
  old.write("a", "codex", { id: "u1", role: "user", text: "准备面试" }, first);
  old.remember("a", "codex", "original-dir", "original-folder", "native-1", first);
  old.markAttempted("a", "codex", first);
  const second = old.create("a", "claude");
  old.write("a", "claude", { id: "u2", role: "user", text: "第二条对话" }, second);
  const before = old.list("a");
  const native = old.native("a", "codex", first);
  db.close();
  db.sql(sql => sql.exec(`
    DROP TABLE agent_imports;
    ALTER TABLE agent_messages DROP COLUMN attachments;
    ALTER TABLE agent_messages DROP COLUMN unsentDefaults;
  `));
  const upgraded = db.open();
  assert.deepEqual(upgraded.list("a"), before);
  assert.equal(upgraded.current("a"), second);
  assert.deepEqual(upgraded.native("a", "codex", first), native);
  assert.equal(upgraded.load("a", first).messages[0].attachments, undefined);
  assert.equal(upgraded.importedThread("a", "codex", "native-1"), undefined);
  const options = { model: "first", options: { mode: "read-only" } };
  upgraded.write("a", "claude", {
    id: "u3", role: "user", status: "pending", text: "只读分析",
    attachments: ["附件/岗位.md"], unsentDefaults: options,
  }, second);
  db.close();
  const reopened = db.open();
  const [past, draft] = reopened.load("a", second).messages;
  assert.equal(past.id, "u2");
  assert.equal(draft.status, "failed");
  assert.deepEqual(draft.attachments, ["附件/岗位.md"]);
  assert.deepEqual(draft.unsentDefaults, options);
  assert.deepEqual(reopened.native("a", "codex", first), native);
  db.sql(sql => assert.deepEqual(sql.prepare("PRAGMA foreign_key_check").all(), []));
});

test("adding tool details to an existing threaded database preserves old failures and new reasons", async t => {
  const db = await fixture(t);
  const original = db.open();
  const threadId = original.current("a");
  original.write("a", "codex", { id: "old", role: "tool", text: "旧工具", status: "failed" });
  db.close();
  db.sql(sql => sql.exec(`
    ALTER TABLE agent_messages DROP COLUMN toolDetail;
    ALTER TABLE agent_messages DROP COLUMN activity;
  `));
  const migrated = db.open();
  assert.equal(migrated.current("a"), threadId);
  const activity = { provider: "codex", kind: "command", label: "cat notes.md", command: "sh -c 'cat notes.md'" };
  migrated.write("a", "codex", { id: "new", role: "tool", text: "读取", status: "denied", toolDetail: "不在授权目录内", activity });
  db.close();
  const [old, current] = db.open().load("a").messages;
  assert.equal(old.status, "failed");
  assert.equal(old.toolDetail, undefined);
  assert.equal(old.activity, undefined);
  assert.equal(old.provider, "codex");
  assert.deepEqual(current.activity, activity);
  assert.equal(current.status, "denied");
  assert.equal(current.toolDetail, "不在授权目录内");
});

test("activity remains local to its provider and thread without changing history order", async t => {
  const db = await fixture(t);
  const history = db.open();
  const threadId = history.create("a", "codex");
  history.write("a", "codex", { id: "first", role: "tool", text: "执行命令" }, threadId);
  history.write("a", "claude", { id: "other", role: "tool", text: "读取文件" }, threadId);
  const previous = history.list("a");
  const activity = { provider: "codex", kind: "command", command: "cat resume.json" };
  const updates = new Map([["first", activity], ["other", activity]]);
  history.fillActivity("b", threadId, updates);
  history.fillActivity("a", "different", updates);
  assert.ok(history.load("a", threadId).messages.every(row => !row.activity));
  history.fillActivity("a", threadId, updates);
  const messages = history.load("a", threadId).messages;
  assert.deepEqual(messages[0].activity, activity);
  assert.equal(messages[1].activity, undefined);
  assert.deepEqual(history.list("a"), previous);
  db.sql(sql => sql.exec("UPDATE agent_messages SET activity='malformed' WHERE id='first'"));
  assert.equal(history.load("a", threadId).messages[0].activity, undefined);
});

test("a failed migration rolls back every schema change and leaves the original records intact", async t => {
  const db = await fixture(t);
  db.sql(sql => sql.exec(legacy + "CREATE TABLE agent_sessions_v1(occupied TEXT)"));
  assert.throws(() => new AgentHistory(db.file));
  db.sql(sql => {
    assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM agent_messages").get().n, 5);
    assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM agent_sessions").get().n, 4);
    assert.equal(sql.prepare("SELECT name FROM sqlite_master WHERE name='agent_messages_v1'").get(), undefined);
    sql.exec("DROP TABLE agent_sessions_v1");
  });
  assert.equal(db.open().load("a").messages.length, 3);
});

test("background writes retain the selected thread, ordered messages and separate provider contexts", async t => {
  const db = await fixture(t);
  const history = db.open();
  const first = history.current("a");
  assert.deepEqual(history.load("a"), { messages: [], provider: null });
  history.write("a", "codex", { id: "1", role: "user", text: "  第一行\n  " + "📄".repeat(60) });
  history.remember("a", "codex", "dir", "file", "first", first, "fresh");
  history.markAttempted("a", "codex", first);
  const second = history.create("a", "claude");
  history.write("a", "claude", { id: "2", role: "user", text: "另一条会话" });
  history.remember("a", "codex", "dir", "file", "second");
  history.remember("a", "claude", "dir", "file", "claude");
  history.write("a", "codex", { id: "3", role: "tool", text: "读取", status: "running" }, first);
  history.write("a", "codex", { id: "4", role: "user", text: "后续问题" }, first);
  history.write("a", "codex", { id: "3", role: "tool", text: "读取", status: "done" }, first);
  assert.equal(history.current("a"), second);
  assert.equal(history.list("a")[0].id, first);
  assert.equal(history.list("a")[0].title, "第一行 " + "📄".repeat(43) + "…");
  db.close();

  const reopened = db.open();
  assert.equal(reopened.current("a"), second);
  assert.equal(reopened.load("a").messages[0].id, "2");
  assert.equal(reopened.native("a", "claude").sessionId, "claude");
  assert.equal(reopened.native("a", "codex").attempted, false);
  reopened.select("a", first);
  assert.deepEqual(reopened.load("a").messages.map(m => m.id), ["1", "3", "4"]);
  assert.equal(reopened.load("a").messages[1].status, "done");
  reopened.remember("a", "codex", "dir", "file", "first");
  assert.equal(reopened.native("a", "codex").attempted, true);
  assert.equal(reopened.native("a", "codex").handoff, "fresh");
  reopened.finishHandoff("a", "codex", first);
  assert.equal(reopened.native("a", "codex").handoff, undefined);
  reopened.remember("a", "codex", "dir", "file", "replacement");
  assert.equal(reopened.native("a", "codex").attempted, false);
  assert.equal(reopened.native("a", "codex", second).sessionId, "second");
  db.close();
  assert.equal(db.open().current("a"), first);
});

test("foreign thread IDs and message collisions cannot select, rewrite or expose other conversations", async t => {
  const history = (await fixture(t)).open();
  const first = history.current("a");
  const second = history.current("b");
  history.write("a", "codex", { id: "shared", role: "user", text: "保留" });
  history.remember("a", "codex", "dir", "file", "original", first, "fresh");
  const attempt = { id: "shared", role: "user", text: "拒绝" };
  assert.equal(history.native("b", "codex", first), undefined);
  for (const op of [
    () => history.select("b", first),
    () => history.load("b", first),
    () => history.write("b", "codex", attempt, first),
    () => history.write("b", "codex", attempt, second),
    () => history.remember("b", "codex", "other", "other", "foreign", first),
    () => history.markAttempted("b", "codex", first),
    () => history.finishHandoff("b", "codex", first),
  ]) assert.throws(op, /当前简历/);
  assert.equal(history.current("b"), second);
  assert.equal(history.list("b")[0].title, "");
  assert.equal(history.load("a").messages[0].text, "保留");
  assert.equal(history.native("a", "codex").attempted, false);
  assert.equal(history.native("a", "codex").handoff, "fresh");
});
