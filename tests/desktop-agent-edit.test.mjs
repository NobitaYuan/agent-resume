import assert from "node:assert/strict";
import fs, { mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { commitDescription, commitSchema } from "../build/desktop/main/agent-edit.cjs";
import { identify, official } from "../build/desktop/main/files.cjs";
import { ResumeLibrary } from "../build/desktop/main/library.cjs";

const example = () => ({
  title: "示例", basic: { name: "示例姓名", phone: "0" },
  projects: [{ id: "p1", name: "第一项" }, { id: "p2", name: "第二项", role: "开发" }],
});
const phone = value => ({ changes: [{ op: "update", section: "basic", fields: { phone: value } }] });
const disk = async record => JSON.parse(await readFile(official(record), "utf8"));

async function setup(t, legacy) {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-commit-"));
  const database = join(dir, "index.sqlite");
  const events = [];
  const library = new ResumeLibrary(database, join(dir, "简历"), event => events.push(event));
  t.after(async () => {
    library.close();
    assert.equal(dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  await library.start();
  let record;
  if (legacy) {
    const path = join(dir, "旧版");
    await mkdir(path);
    await writeFile(join(path, "resume.json"), JSON.stringify(legacy));
    record = await library.open(await identify(path));
  } else record = await library.create(example(), "created");
  const target = await library.agentTarget(record.bindingId);
  const commit = (input, signal = new AbortController().signal) => library.agentCommit(target, input, signal);
  return { library, dir, database, events, record, target, commit, id: record.bindingId };
}

test("the tool has no target argument and two agents plus a stale manual edit preserve unrelated fields", async t => {
  assert.equal(commitSchema.type, "object");
  assert.equal(commitSchema.additionalProperties, false);
  assert.deepEqual(Object.keys(commitSchema.properties).sort(), ["changes", "document"]);
  assert.match(commitDescription, /resume\.json/);
  const { record, library, id, target, events, commit } = await setup(t);
  assert.deepEqual(target, { ...await identify(record.directory), bindingId: id });
  const other = await library.create({ title: "另一份", basic: {} }, "created");
  await library.agentTarget(other.bindingId);
  const external = await disk(record);
  external.projects.reverse();
  external.projects[0].role = "最新角色";
  await writeFile(official(record), JSON.stringify(external));
  const manual = structuredClone(record.document);
  manual.basic.phone = "123";
  const update = { changes: [{ op: "update", section: "projects", id: "p2", fields: { description: "<p>改短</p>" } }] };
  const [one, , two] = await Promise.all([
    commit(update), library.save(id, record.document, manual),
    commit({ changes: [{ op: "update", section: "skillContent", value: "<p>测试技能</p>" }] }),
  ]);
  assert.deepEqual(one, { changed: true, historySaved: true, changedSections: ["projects"] });
  assert.deepEqual(two.changedSections.sort(), ["menuSections", "skillContent"]);
  const result = await disk(record);
  assert.equal(result.basic.phone, "123");
  assert.deepEqual(result.projects.map(item => item.id), ["p2", "p1"]);
  assert.equal(result.projects[0].role, "最新角色");
  assert.equal(result.projects[0].description, "<p>改短</p>");
  assert.ok(result.menuSections.some(item => item.id === "skills" && item.enabled));
  assert.deepEqual(await disk(other), other.document);
  assert.deepEqual(events.map(event => event.bindingId), [id, id, id]);
  assert.deepEqual(events[1].document.projects, result.projects);
  assert.deepEqual(events.at(-1).document, result);
  const before = await readFile(official(record));
  assert.deepEqual(await commit(update), { changed: false, historySaved: true, changedSections: [] });
  await library.refresh(id);
  assert.deepEqual(await readFile(official(record)), before);
  assert.equal(events.length, 3);
  assert.deepEqual(library.versions(id).map(item => item.source), ["agent", "manual", "agent", "external", "created"]);
  assert.deepEqual(library.version(id, 3).projects, result.projects);
  assert.equal(library.version(id, 3).basic.phone, "0");
});

test("two agents and a manual edit to the same field follow save order and all three versions can be restored", async t => {
  const { record, library, id, commit } = await setup(t);
  const second = await library.agentTarget(id);
  const manual = structuredClone(record.document);
  manual.basic.phone = "手动";
  await Promise.all([
    commit(phone("第一轮")), library.save(id, record.document, manual),
    library.agentCommit(second, phone("第二轮"), new AbortController().signal),
  ]);
  assert.deepEqual([2, 3, 4].map(version => library.version(id, version).basic.phone), ["第一轮", "手动", "第二轮"]);
  assert.equal((await disk(record)).basic.phone, "第二轮");
  await library.restore(id, 2);
  assert.equal((await disk(record)).basic.phone, "第一轮");
  assert.deepEqual(library.versions(id).map(item => item.source), ["restored", "agent", "manual", "agent", "created"]);
});

test("explicit add, reorder, update and remove apply in one snapshot, including custom sections and layout", async t => {
  const { commit, library, id, record } = await setup(t);
  const changes = [
    { op: "update", section: "basic", fields: { photoConfig: { visible: false } } },
    { op: "update", section: "globalSettings", fields: { baseFontSize: 14 } },
    { op: "update", section: "templateId", value: "modern" },
    { op: "add", section: "basic.customFields", fields: { id: "site", label: "主页", value: "example.test" } },
    { op: "add", section: "projects", fields: { id: "p3", name: "新项目" } },
    { op: "remove", section: "projects", id: "p1" },
    { op: "reorder", section: "projects", ids: ["p3", "p2"] },
    { op: "add", section: "experience", fields: { id: "e", company: "测试", details: "<ul><li>内容</li></ul>" } },
    { op: "add", section: "menuSections", fields: { id: "custom-notes", title: "其他" } },
    { op: "add", section: "customData.custom-notes", fields: { id: "a", title: "作品" } },
    { op: "update", section: "customData.custom-notes", id: "a", fields: { subtitle: "补充" } },
    { op: "reorder", section: "menuSections", ids: ["basic", "experience", "custom-notes", "projects"] },
  ];
  await commit({ changes });
  const result = await disk(record);
  assert.equal(library.versions(id).length, 2);
  assert.deepEqual(result.projects.map(row => row.id), ["p3", "p2"]);
  assert.deepEqual(result.projects[1], record.document.projects[1]);
  assert.deepEqual(result.menuSections.map(row => row.id), changes.at(-1).ids);
  assert.deepEqual(result.menuSections.map(row => row.order), [0, 1, 2, 3]);
  assert.ok(result.menuSections.every(row => row.enabled));
  assert.equal(result.customData["custom-notes"][0].subtitle, "补充");
  assert.equal(result.basic.customFields[0].value, "example.test");
  assert.deepEqual(result.basic.photoConfig, { ...record.document.basic.photoConfig, visible: false });
  assert.deepEqual(result.globalSettings, { ...record.document.globalSettings, baseFontSize: 14 });
  assert.equal(result.templateId, "modern");
  const remove = { op: "remove", section: "menuSections", id: "custom-notes" };
  await assert.rejects(commit({ changes: [remove] }), /仍有内容/);
  await commit({ changes: [{ op: "remove", section: "customData.custom-notes", id: "a" }, remove] });
  assert.deepEqual((await disk(record)).customData, {});
});

test("full Magic document replacement preserves identity, extensions and optional legacy data", async t => {
  const legacy = { ...example(), extra: { version: 1 }, templateId: "modern" };
  legacy.projects[1].extension = { old: "保留" };
  legacy.basic.githubKey = "fictional";
  const { commit, record, library, id } = await setup(t, legacy);
  const before = await readFile(official(record));
  assert.equal((await commit({ document: legacy })).changed, false);
  assert.deepEqual(await readFile(official(record)), before);
  const document = structuredClone(record.document);
  document.basic.name = "改名";
  delete document.basic.githubKey;
  delete document.extra;
  document.projects = [{ id: "p2", description: "<p>修订</p>" }];
  const result = await commit({ document });
  assert.deepEqual(result.changedSections.sort(), ["basic", "projects"]);
  const after = await disk(record);
  assert.equal(after.id, record.document.id);
  assert.equal(after.title, legacy.title);
  assert.equal(after.createdAt, record.document.createdAt);
  assert.equal(after.templateId, legacy.templateId);
  assert.equal(after.basic.name, "改名");
  assert.equal(after.basic.githubKey, "fictional");
  assert.deepEqual(after.extra, legacy.extra);
  assert.deepEqual(after.projects, [{ ...record.document.projects[1], description: "<p>修订</p>" }]);
  assert.equal(library.versions(id).length, 2);
});

test("invalid operations and unsafe input locate the fault without any partial writes", async t => {
  const { library, id, record, events, commit } = await setup(t);
  const before = await readFile(official(record));
  const invalid = change => ({ changes: [...phone("不能写入").changes, change] });
  const update = fields => invalid({ op: "update", section: "projects", id: "p2", fields });
  for (const [input, pattern] of [
    [{ ...phone("abc"), directory: ".." }, /directory/],
    [{ ...phone("abc"), bindingId: id }, /bindingId/],
    [{ ...phone("abc"), document: record.document }, /changes/],
    [{ changes: [] }, /changes/],
    [invalid({ op: "delete", section: "basic" }), /changes\[1\].op/],
    [invalid({ op: "update", section: "title", value: "其他" }), /section/],
    [invalid({ op: "update", section: "basic", fields: { phone: undefined } }), /fields.phone/],
    [invalid({ op: "update", section: "basic", fields: { customFields: [] } }), /fields.customFields/],
    [invalid({ op: "add", section: "projects", fields: { id: "p2" } }), /fields.id/],
    [invalid({ op: "remove", section: "projects", id: "missing" }), /changes\[1\].id/],
    [invalid({ op: "remove", section: "menuSections", id: "basic" }), /basic|基本信息/],
    [invalid({ op: "reorder", section: "projects", ids: ["p1", "p1"] }), /ids/],
    [invalid({ op: "reorder", section: "projects", ids: ["p2"] }), /ids/],
    [update({ id: "new" }), /fields.id/],
    [update({ desciption: "拼写错误" }), /fields.desciption/],
    [update({ description: 42 }), /projects\[1\].description/],
    [update({ description: '<span onclick="x()">内容</span>' }), /description/],
    [update({ description: '<a href="java&#x73;cript:x">链接</a>' }), /description.href/],
    [update(JSON.parse('{"__proto__":{"bad":true}}')), /不安全/],
    [{ document: { basic: {}, title: "更名" } }, /document.title/],
    [{ document: { basic: {}, id: "different" } }, /document.id/],
    [{ document: { basic: {}, createdAt: "2020-01-01" } }, /createdAt/],
    [{ document: { basic: {}, path: "other" } }, /document.path/],
    [{ document: { basic: {}, projects: [{ id: "p1", description: "<script>x</script>" }] } }, /description/],
    [{ document: { basic: {}, menuSections: [{ id: "basic", order: 1 }, { id: "projects", order: 1 }] } }, /order/],
  ]) {
    await assert.rejects(commit(input), pattern);
  }
  assert.equal({}.bad, undefined);
  assert.deepEqual(await readFile(official(record)), before);
  assert.equal(library.versions(id).length, 1);
  assert.deepEqual(events, []);
});

test("removed, renamed, replaced or damaged targets cannot be written through stale sessions", async t => {
  const { library, dir, record, target, id, commit } = await setup(t);
  const signal = new AbortController().signal;
  await assert.rejects(library.agentCommit({ ...target, identity: "other" }, phone("a"), signal), /目录/);
  const renamed = await library.save(id, record.document, { ...record.document, title: "用户改名" });
  await assert.rejects(commit(phone("b")), /目录/);
  const afterRename = await library.agentTarget(id);
  const moved = join(dir, "移走");
  await rename(renamed.directory, moved);
  await mkdir(renamed.directory);
  await writeFile(official(renamed), JSON.stringify(renamed.document));
  await assert.rejects(library.agentCommit(afterRename, phone("c"), signal), /替换/);
  await assert.rejects(library.agentTarget(id), /替换/);
  assert.deepEqual(await disk(renamed), renamed.document);
  const relinked = await library.relocate(id, await identify(moved));
  assert.deepEqual(await disk(relinked), renamed.document);
  const latest = await library.agentTarget(id);
  await writeFile(official(relinked), "{");
  await assert.rejects(library.agentTarget(id), /JSON/);
  await assert.rejects(library.agentCommit(latest, phone("d"), signal), /JSON/);
  assert.equal(await readFile(official(relinked), "utf8"), "{");
  await library.remove(id);
  await assert.rejects(library.agentCommit(latest, phone("e"), signal), /关联/);
});

test("stopping in the queue or during temporary writes cannot replace the official file", async t => {
  const { library, id, record, events, commit } = await setup(t);
  const before = await readFile(official(record));
  const queued = new AbortController();
  const pending = commit(phone("排队中"), queued.signal);
  queued.abort();
  await assert.rejects(pending, { name: "AbortError" });
  const writing = new AbortController();
  const mock = t.mock.method(fs, "open", async (file, ...args) => {
    const handle = await open(file, ...args);
    if (dirname(file) === record.directory && file.endsWith(".tmp")) writing.abort();
    return handle;
  });
  try { await assert.rejects(commit(phone("写入中"), writing.signal), { name: "AbortError" }); }
  finally { mock.mock.restore(); }
  assert.deepEqual(await readFile(official(record)), before);
  assert.deepEqual(await readdir(record.directory), ["resume.json"]);
  assert.equal(library.versions(id).length, 1);
  assert.deepEqual(events, []);
});

test("a failed snapshot after publication returns a distinct receipt and notifies the view", async t => {
  const { library, id, database, events, record, commit } = await setup(t);
  const db = new DatabaseSync(database);
  try {
    db.exec("CREATE TRIGGER history_fault BEFORE INSERT ON resume_versions BEGIN SELECT RAISE(ABORT,'test'); END");
    assert.deepEqual(await commit(phone("123")), { changed: true, historySaved: false, changedSections: ["basic"] });
    assert.equal(events.at(-1).status, "history-error");
    assert.deepEqual(events.at(-1).document, await disk(record));
    assert.equal(events.at(-1).document.basic.phone, "123");
    assert.equal(library.versions(id).length, 1);
    await assert.rejects(library.agentTarget(id), /历史/);
    db.exec("DROP TRIGGER history_fault");
    await library.agentTarget(id);
    assert.equal(library.versions(id)[0].source, "recovered");
  } finally { db.close(); }
});

test("an external change during staging wins over the stale candidate and a retry merges the newest data", async t => {
  const { library, id, record, commit } = await setup(t);
  const external = structuredClone(record.document);
  external.basic.name = "外部更改";
  const mock = t.mock.method(fs, "open", async (path, ...args) => {
    const handle = await open(path, ...args);
    if (dirname(path) === record.directory && path.endsWith(".tmp")) {
      await writeFile(official(record), JSON.stringify(external));
    }
    return handle;
  });
  try { await assert.rejects(commit(phone("重试")), /磁盘文件已变化/); }
  finally { mock.mock.restore(); }
  assert.deepEqual(await disk(record), external);
  assert.deepEqual(await readdir(record.directory), ["resume.json"]);
  assert.equal((await commit(phone("重试"))).changed, true);
  assert.deepEqual((await disk(record)).basic, { ...external.basic, phone: "重试" });
  assert.deepEqual(library.versions(id).map(item => item.source), ["agent", "external", "created"]);
});
