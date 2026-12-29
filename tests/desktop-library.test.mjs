import assert from "node:assert/strict";
import fs, { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { identify, official, parseDocument } from "../build/desktop/main/files.cjs";
import { ResumeLibrary } from "../build/desktop/main/library.cjs";

const example = (title = "中文 测试") => ({ id: "same-id", title, basic: { name: "示例", phone: "0" } });
const disk = async record => JSON.parse(await readFile(official(record), "utf8"));

async function setup(t) {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-files-"));
  const database = join(dir, "索引.sqlite");
  const root = join(dir, "默认目录");
  const events = [];
  let library;
  const start = async () => {
    library = new ResumeLibrary(database, root, result => events.push(result));
    await library.start();
    return library;
  };
  t.after(async () => {
    library?.close();
    assert.equal(dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return {
    dir, database, root, events,
    library: await start(),
    async restart(offLine) {
      library.close();
      library = undefined;
      await offLine?.();
      return start();
    },
    async folder(name, document) {
      const folder = join(dir, name);
      await mkdir(folder);
      if (document) await writeFile(join(folder, "resume.json"), JSON.stringify(document));
      return identify(folder);
    },
  };
}

test("opening a directory leaves it intact, isolates duplicate JSON ids and never deletes by title", async t => {
  const { folder, library, restart } = await setup(t);
  const a = await folder("简历甲", example());
  const b = await folder("简历乙", example("另一份"));
  const untouched = join(a.directory, "中文 测试.json");
  await writeFile(untouched, "保留原件");
  const first = await library.open(a);
  const again = await library.open(await identify(join(a.directory, ".")));
  const second = await library.open(b);
  assert.equal(first.bindingId, again.bindingId);
  assert.notEqual(first.bindingId, second.bindingId);
  assert.equal(first.document.id, second.document.id);
  assert.equal(library.list().length, 2);
  assert.equal(library.versions(first.bindingId).length, 1);
  assert.deepEqual(await disk(a), example());
  await assert.rejects(library.create(example("避免覆盖"), "created", a));
  await library.save(first.bindingId, first.document, { ...first.document, title: "仅更改标题" });
  assert.equal((await disk(a)).title, "仅更改标题");
  assert.deepEqual(await disk(b), example("另一份"));
  assert.equal(library.versions(second.bindingId).length, 1);
  await library.remove(first.bindingId);
  assert.equal(await readFile(untouched, "utf8"), "保留原件");
  assert.equal((await disk(a)).title, "仅更改标题");
  const reopened = await restart();
  assert.deepEqual(reopened.list().map(record => record.bindingId), [second.bindingId]);
  const relinked = await reopened.open(a);
  assert.equal(relinked.bindingId, first.bindingId);
  assert.equal(reopened.versions(relinked.bindingId).length, 2);
});

test("a different folder at a detached path cannot inherit the previous resume's history", async t => {
  const { dir, library, folder, restart } = await setup(t);
  const original = await folder("旧位置", example());
  const old = await library.open(original);
  await library.remove(old.bindingId);
  await rename(original.directory, join(dir, "已移走"));
  const replacement = await folder("旧位置", example("全新内容，碰巧 ID 相同"));
  const reopened = await restart();
  const fresh = await reopened.open(replacement);
  assert.notEqual(fresh.bindingId, old.bindingId);
  assert.equal(reopened.versions(fresh.bindingId).length, 1);
  assert.equal(reopened.version(fresh.bindingId, 1).title, "全新内容，碰巧 ID 相同");
});

test("a detached folder can be reused only after the old file has been moved", async t => {
  const { library, folder } = await setup(t);
  const original = await folder("保留素材", example());
  const old = await library.open(original);
  await library.remove(old.bindingId);
  assert.equal(library.isRegistered(original.directory), false);
  await assert.rejects(library.create(example("新建"), "created", original));
  await rename(official(original), join(original.directory, "原件.json"));
  const fresh = await library.create(example("新建"), "created", original);
  assert.notEqual(fresh.bindingId, old.bindingId);
  assert.equal(library.versions(fresh.bindingId).length, 1);
  assert.equal((await disk(original)).title, "新建");
});

test("P1 migration is idempotent after restart and deliberate card removal", async t => {
  const { library, restart } = await setup(t);
  const old = example();
  old.basic.githubKey = "synthetic-local-value";
  const migrated = await library.migrate("p1-card", old);
  assert.equal((await disk(migrated)).basic.githubKey, old.basic.githubKey);
  assert.equal(library.version(migrated.bindingId, 1).basic.githubKey, old.basic.githubKey);
  const exported = join(migrated.directory, "导出.json");
  await library.exportJson(migrated.bindingId, exported);
  assert.equal(JSON.parse(await readFile(exported, "utf8")).basic.githubKey, old.basic.githubKey);
  assert.equal(library.versions(migrated.bindingId)[0].source, "migrated");
  assert.equal(await library.migrate("p1-card", old), null);
  const reopened = await restart();
  assert.equal(reopened.list().length, 1);
  assert.deepEqual(reopened.pendingLegacy(["p1-card", "another"]), ["another"]);
  await reopened.remove(migrated.bindingId);
  assert.equal(await reopened.migrate("p1-card", old), null);
  assert.deepEqual(reopened.list(), []);
  assert.equal((await disk(migrated)).title, old.title);
});

test("new, import, copy with optional nested materials, and export create independent files", async t => {
  const { dir, root, folder, library } = await setup(t);
  const original = await folder("已有资料");
  const sub = join(original.directory, "子目录");
  await mkdir(sub);
  await writeFile(join(sub, "resume.json"), "素材保留");
  const created = await library.create(example(), "created", original);
  const raw = await readFile(official(created), "utf8");
  for (const [input, name] of [[raw, "中文 测试"], ["\uFEFF" + raw, "中文 测试 (2)"]]) {
    const imported = await library.create(parseDocument(input), "imported");
    assert.equal(imported.directory, join(root, name));
    assert.notEqual(imported.document.id, created.document.id);
    assert.equal(library.versions(imported.bindingId)[0].source, "imported");
  }
  await assert.rejects(library.create(parseDocument(raw), "imported", original));
  const only = await library.copy(created.bindingId, false);
  const all = await library.copy(created.bindingId, true);
  assert.deepEqual(await readdir(only.directory), ["resume.json"]);
  assert.equal(await readFile(join(all.directory, "子目录", "resume.json"), "utf8"), "素材保留");
  assert.equal(new Set([only.document.id, all.document.id, created.document.id]).size, 3);
  await library.save(all.bindingId, all.document, { ...all.document, title: "副本修改" });
  assert.equal(library.versions(created.bindingId).length, 1);
  assert.equal(library.versions(all.bindingId).length, 2);
  await assert.rejects(library.exportJson(all.bindingId, official(created)));
  await library.exportJson(all.bindingId, join(dir, "导出.json"));
  assert.deepEqual(JSON.parse(await readFile(join(dir, "导出.json"), "utf8")), await disk(all));
  assert.equal(await readFile(official(created), "utf8"), raw);
  await unlink(official(only));
  await assert.rejects(library.exportJson(all.bindingId, official(only)));
  await assert.rejects(readFile(official(only)), { code: "ENOENT" });
});

test("queued edits use current data, ignore UI changes and retain the last 30 complete snapshots", async t => {
  const { library, restart } = await setup(t);
  const { bindingId: id, document: base, directory } = await library.create(example(), "created");
  await library.save(id, base, { ...base, activeSection: "education", updatedAt: new Date().toISOString() });
  assert.equal(library.versions(id).length, 1);
  const edit = delta => library.save(id, base, { ...base, basic: { ...base.basic, ...delta } });
  await Promise.all([edit({ phone: "1" }), edit({ name: "第二次" }), edit({ phone: "3" })]);
  assert.equal((await disk({ directory })).basic.phone, "3");
  assert.equal((await disk({ directory })).basic.name, "第二次");
  assert.equal(library.version(id, 2).basic.phone, "1");
  for (let i = 4; i <= 32; i++) await edit({ phone: String(i) });
  const reopened = await restart();
  const versions = reopened.versions(id);
  assert.equal(versions.length, 30);
  assert.equal(versions.at(-1).version, 4);
  assert.equal(versions[0].version, 33);
  assert.deepEqual(versions[0].changed, ["basic"]);
  assert.throws(() => reopened.version(id, 3));
  assert.deepEqual(reopened.version(id, 33), await disk({ directory }));
  assert.equal((await reopened.restore(id, 4)).document.basic.phone, "3");
  assert.equal((await reopened.restore(id, 33)).document.basic.phone, "32");
  assert.equal(reopened.versions(id).length, 30);
});

test("a copy that discovers an external edit before the watcher publishes it exactly once", async t => {
  const { library, events } = await setup(t);
  const record = await library.create(example(), "created");
  const external = { ...record.document, title: "刚改完就复制" };
  await writeFile(official(record), JSON.stringify(external));
  const copy = await library.copy(record.bindingId, false);
  assert.equal(copy.document.title, external.title + " - 副本");
  await library.refresh(record.bindingId);
  assert.equal(events.length, 1);
  assert.equal(events[0].bindingId, record.bindingId);
  assert.equal(events[0].document.title, external.title);
});

test("external atomic replacements notify once, damaged or lost files keep the last good state", async t => {
  const { library, events, restart } = await setup(t);
  const record = await library.create(example(), "created");
  const { bindingId: id, document: base } = record;
  const path = official(record);
  const event = async predicate => {
    const deadline = Date.now() + 7000;
    while (!events.some(predicate) && Date.now() < deadline) await delay(40);
    assert.ok(events.some(predicate), "Expected the watcher to publish a change");
    return events.find(predicate);
  };
  const external = { ...base, title: "外部改名" };
  await writeFile(path + ".tmp", JSON.stringify(external));
  await rename(path + ".tmp", path);
  await event(entry => entry.document.title === external.title);
  await writeFile(path, JSON.stringify(external, null, 2));
  await library.refresh(id);
  assert.deepEqual(library.versions(id).map(item => item.source), ["external", "created"]);
  await writeFile(path, "{");
  const damaged = await event(entry => entry.status === "damaged");
  assert.equal(damaged.document.title, external.title);
  await assert.rejects(library.save(id, base, { ...base, title: "禁止静默覆盖" }));
  assert.equal(await readFile(path, "utf8"), "{");
  assert.equal(library.versions(id).length, 2);
  const reopened = await restart();
  assert.equal(reopened.list()[0].status, "damaged");
  assert.equal(reopened.list()[0].document.title, external.title);
  await reopened.restore(id, 1);
  assert.equal((await disk(record)).title, base.title);
  await unlink(path);
  assert.equal((await reopened.refresh(id)).status, "damaged");
  await reopened.restore(id, 2);
  assert.equal((await disk(record)).title, external.title);
  assert.deepEqual(reopened.versions(id).map(item => item.source), ["restored", "restored", "external", "created"]);
});

test("directory relocation preserves binding and history, offline changes are recovered at restart", async t => {
  const { dir, library, restart, folder } = await setup(t);
  const record = await library.create(example(), "created");
  const { bindingId: id, document } = record;
  const moved = join(dir, "移动后");
  const reopened = await restart(() => rename(record.directory, moved));
  assert.equal(reopened.list()[0].status, "missing");
  await assert.rejects(reopened.save(id, document, document));
  await assert.rejects(reopened.restore(id, 1));
  await assert.rejects(readdir(record.directory), { code: "ENOENT" });
  await assert.rejects(reopened.relocate(id, await folder("另一份", example())));
  const linked = await reopened.relocate(id, await identify(moved));
  assert.equal(linked.bindingId, id);
  assert.equal(linked.status, "ok");
  assert.equal(reopened.versions(id).length, 1);
  const after = await restart(() => writeFile(official(linked), JSON.stringify({ ...document, title: "离线修改" })));
  assert.equal(after.list()[0].document.title, "离线修改");
  assert.deepEqual(after.versions(id).map(item => item.source), ["recovered", "created"]);
});

test("failed replacements do not truncate the original, and a history failure is distinct from a file failure", async t => {
  const { library, database, restart } = await setup(t);
  const record = await library.create(example(), "created");
  const { bindingId: id, document } = record;
  const save = () => library.save(id, document, { ...document, title: "更新后" });
  for (const code of ["ENOSPC", "EBUSY", "EROFS"]) {
    const mock = t.mock.method(fs, "rename", async (from, to) => {
      if (to === official(record)) throw Object.assign(new Error(code), { code });
      return rename(from, to);
    });
    try { await assert.rejects(save(), { code }); }
    finally { mock.mock.restore(); }
    assert.deepEqual(await disk(record), document);
    assert.deepEqual(await readdir(record.directory), ["resume.json"]);
    assert.equal(library.versions(id).length, 1);
  }
  const db = new DatabaseSync(database);
  try {
    db.exec("CREATE TRIGGER history_fault BEFORE INSERT ON resume_versions BEGIN SELECT RAISE(ABORT,'test'); END");
    const failed = await save();
    assert.equal(failed.status, "history-error");
    assert.equal((await disk(record)).title, "更新后");
    assert.equal(library.versions(id).length, 1);
    db.exec("DROP TRIGGER history_fault");
  } finally { db.close(); }
  const recovered = await restart();
  assert.equal(recovered.list()[0].status, "ok");
  assert.deepEqual(recovered.versions(id).map(item => item.source), ["recovered", "created"]);
});
