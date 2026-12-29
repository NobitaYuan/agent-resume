import assert from "node:assert/strict";
import fs, { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { identify, official, parseDocument } from "../build/desktop/main/files.cjs";
import { NameRequired, ResumeLibrary } from "../build/desktop/main/library.cjs";

const example = (title = "中文 测试") => ({ id: "same-id", title, basic: { name: "示例", phone: "0" } });
const disk = async record => JSON.parse(await readFile(official(record), "utf8"));

async function nameConflict(request, title, folderTaken = true, suggestion = title + " (2)") {
  await assert.rejects(request, error => {
    assert.ok(error instanceof NameRequired);
    assert.deepEqual(error.prompt, { kind: "name-conflict", title, folderTaken, suggestion });
    return true;
  });
}

async function setup(t, trash) {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-files-"));
  const database = join(dir, "索引.sqlite");
  const root = join(dir, "默认目录");
  const events = [];
  let library;
  const start = async () => {
    library = new ResumeLibrary(database, root, result => events.push(result), trash);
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
  assert.equal(first.managed, false);
  assert.equal(first.bindingId, again.bindingId);
  assert.notEqual(first.bindingId, second.bindingId);
  assert.equal(first.document.id, second.document.id);
  assert.equal(library.list().length, 2);
  assert.equal(library.versions(first.bindingId).length, 1);
  assert.deepEqual(await disk(a), example());
  const child = await library.create(example("避免覆盖"), "created", a);
  assert.equal(child.directory, join(a.directory, "避免覆盖"));
  assert.deepEqual(await disk(a), example());
  await library.remove(child.bindingId);
  const renamed = await library.save(first.bindingId, first.document, { ...first.document, title: "仅更改标题" });
  assert.equal(renamed.directory, a.directory);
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

test("detaching a folder does not free its name until the whole folder has moved", async t => {
  const { library, folder } = await setup(t);
  const parent = await folder("资料");
  const original = await folder(join("资料", "保留素材"), example());
  const old = await library.open(original);
  await library.remove(old.bindingId);
  assert.equal(library.isRegistered(original.directory), false);
  const create = () => library.create(example("保留素材"), "created", parent);
  await nameConflict(create(), "保留素材");
  await rename(official(original), join(original.directory, "原件.json"));
  await nameConflict(create(), "保留素材");
  const archived = join(parent.directory, "原件");
  await rename(original.directory, archived);
  const fresh = await create();
  assert.equal(fresh.directory, original.directory);
  assert.notEqual(fresh.bindingId, old.bindingId);
  assert.equal(library.versions(fresh.bindingId).length, 1);
  assert.equal((await disk(fresh)).title, "保留素材");
  assert.deepEqual(JSON.parse(await readFile(join(archived, "原件.json"), "utf8")), example());
});

test("a chosen desktop is only a parent for creation, import, rename and trash", async t => {
  const requests = [];
  const { library, folder, restart } = await setup(t, async path => { requests.push(path); });
  const desktop = await folder("模拟桌面");
  const existingFile = join(desktop.directory, "其他文档.md");
  await writeFile(existingFile, "已有资料");
  const blank = await library.create(example("手写简历"), "created", desktop);
  const source = example("导入简历");
  const imported = await library.create(source, "imported", desktop);
  for (const record of [blank, imported]) {
    assert.equal(record.managed, true);
    assert.equal(record.directory, join(desktop.directory, record.document.title));
    assert.deepEqual(await disk(record), record.document);
  }
  assert.notEqual(imported.document.id, source.id);
  assert.equal(library.isRegistered(desktop.directory), false);
  await assert.rejects(readFile(official(desktop)), { code: "ENOENT" });
  await writeFile(join(imported.directory, "笔记.md"), "简历的素材");

  const reopened = await restart();
  const current = await reopened.refresh(imported.bindingId);
  assert.equal(current.managed, true);
  await nameConflict(reopened.save(current.bindingId, current.document,
    { ...current.document, title: blank.document.title }), blank.document.title);
  const renamed = await reopened.save(current.bindingId, current.document, { ...current.document, title: "投递版" });
  assert.equal(renamed.directory, join(desktop.directory, "投递版"));
  assert.equal((await disk(renamed)).title, "投递版");
  assert.equal(await readFile(join(renamed.directory, "笔记.md"), "utf8"), "简历的素材");
  await assert.rejects(readdir(imported.directory), { code: "ENOENT" });

  const latest = await restart();
  assert.equal((await latest.refresh(renamed.bindingId)).directory, renamed.directory);
  await assert.rejects(latest.remove(renamed.bindingId, desktop.directory));
  await assert.rejects(latest.remove(renamed.bindingId, imported.directory));
  assert.deepEqual(requests, []);
  await latest.remove(renamed.bindingId, renamed.directory);
  assert.deepEqual(requests, [join(desktop.directory, "投递版")]);
  assert.deepEqual(await disk(blank), blank.document);
  assert.equal(await readFile(existingFile, "utf8"), "已有资料");
  await assert.rejects(readFile(official(desktop)), { code: "ENOENT" });
});

test("a parent resume, even a damaged one, stays intact and an empty child is never reused", async t => {
  const { library, folder } = await setup(t);
  const parent = await folder("资料库", example("父级原件"));
  const original = await readFile(official(parent), "utf8");
  const imported = await library.create(parseDocument(original), "imported", parent);
  assert.equal(imported.directory, join(parent.directory, "父级原件"));
  assert.notEqual(imported.document.id, example().id);
  assert.equal(await readFile(official(parent), "utf8"), original);

  await writeFile(official(parent), "{");
  const occupied = join(parent.directory, "保留的空目录");
  await mkdir(occupied);
  for (const source of ["created", "imported"]) {
    await nameConflict(library.create(example("保留的空目录"), source, parent, { keepTitle: true }), "保留的空目录");
    const title = source === "created" ? "新建版" : "导入版";
    const child = await library.create(example("保留的空目录"), source, parent, { title });
    assert.equal(child.directory, join(parent.directory, title));
    assert.equal((await disk(child)).title, title);
  }
  assert.deepEqual(await readdir(occupied), []);
  assert.equal(await readFile(official(parent), "utf8"), "{");
  assert.deepEqual(await disk(imported), imported.document);
});

test("an old directory choice cannot create a child in a missing or replaced parent", async t => {
  const { dir, library, folder } = await setup(t);
  const choice = await folder("选择时的位置");
  const moved = join(dir, "原资料目录");
  await rename(choice.directory, moved);
  await assert.rejects(library.create(example(), "created", choice));
  await assert.rejects(readdir(choice.directory), { code: "ENOENT" });
  const replacement = await folder("选择时的位置", example("新目录中的文件"));
  for (const source of ["created", "imported"]) {
    await assert.rejects(library.create(example(), source, choice));
  }
  assert.deepEqual(await readdir(replacement.directory), ["resume.json"]);
  assert.deepEqual(await disk(replacement), example("新目录中的文件"));
  assert.deepEqual(await readdir(moved), []);
  assert.deepEqual(library.list(), []);
});

test("P1 migration is idempotent after restart and deliberate card removal", async t => {
  const { library, restart } = await setup(t);
  const old = example();
  old.basic.githubKey = "synthetic-local-value";
  const migrated = await library.migrate("p1-card", old);
  assert.equal(migrated.managed, true);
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
  await writeFile(join(original.directory, "上级资料.md"), "不属于这份简历");
  const created = await library.create(example(), "created", original);
  assert.equal(created.managed, true);
  assert.equal(created.directory, join(original.directory, created.document.title));
  const sub = join(created.directory, "子目录");
  await mkdir(sub);
  await writeFile(join(sub, "resume.json"), "素材保留");
  const raw = await readFile(official(created), "utf8");
  const importDefault = (input, name) => library.create(parseDocument(input), "imported", undefined, name);
  // A title alone can be reused by choice, but a directory collision cannot be bypassed.
  await nameConflict(importDefault(raw), created.document.title, false);
  const kept = await importDefault(raw, { keepTitle: true });
  assert.equal(kept.directory, join(root, created.document.title));
  await nameConflict(importDefault(raw, { keepTitle: true }), created.document.title);
  assert.deepEqual(await readdir(root), [created.document.title]);
  const suggested = await importDefault("\uFEFF" + raw, { title: "中文 测试 (2)" });
  assert.equal(suggested.directory, join(root, "中文 测试 (2)"));
  for (const imported of [kept, suggested]) {
    assert.equal(imported.managed, true);
    assert.notEqual(imported.document.id, created.document.id);
    assert.equal(library.versions(imported.bindingId)[0].source, "imported");
  }
  await nameConflict(library.create(parseDocument(raw), "imported", original, { keepTitle: true }),
    created.document.title, true, "中文 测试 (3)");
  const only = await library.copy(created.bindingId, false);
  await nameConflict(library.copy(created.bindingId, true), only.document.title);
  const all = await library.copy(created.bindingId, true, { title: "带素材的副本" });
  assert.equal(all.managed, true);
  assert.deepEqual(await readdir(only.directory), ["resume.json"]);
  await assert.rejects(readFile(join(all.directory, "上级资料.md")), { code: "ENOENT" });
  assert.equal(await readFile(join(all.directory, "子目录", "resume.json"), "utf8"), "素材保留");
  assert.equal(new Set([only.document.id, all.document.id, created.document.id]).size, 3);
  const renamed = await library.save(all.bindingId, all.document, { ...all.document, title: "副本修改" });
  assert.equal(renamed.directory, join(root, "副本修改"));
  assert.equal(await readFile(join(renamed.directory, "子目录", "resume.json"), "utf8"), "素材保留");
  await assert.rejects(readdir(all.directory), { code: "ENOENT" });
  assert.equal(library.versions(created.bindingId).length, 1);
  assert.equal(library.versions(all.bindingId).length, 2);
  await assert.rejects(library.exportJson(all.bindingId, official(created)));
  await library.exportJson(all.bindingId, join(dir, "导出.json"));
  assert.deepEqual(JSON.parse(await readFile(join(dir, "导出.json"), "utf8")), await disk(renamed));
  assert.equal(await readFile(official(created), "utf8"), raw);
  await unlink(official(only));
  await assert.rejects(library.exportJson(all.bindingId, official(only)));
  await assert.rejects(readFile(official(only)), { code: "ENOENT" });
});

test("a conflicting filesystem name prompts before creation and rechecks the user's choice", async t => {
  const { root, library } = await setup(t);
  const taken = join(root, "甲_乙");
  await mkdir(taken, { recursive: true });
  await writeFile(join(taken, "资料.md"), "保留");
  const create = name => library.create(example("甲/乙"), "created", undefined, name);
  await nameConflict(create(), "甲/乙", true, "甲_乙 (2)");
  assert.deepEqual(await readdir(root), ["甲_乙"]);
  assert.deepEqual(library.list(), []);
  await mkdir(join(root, "甲_乙 (2)"));
  await nameConflict(create({ title: "甲_乙 (2)" }), "甲_乙 (2)", true, "甲_乙 (3)");
  const choice = await create({ title: "另一个名称" });
  assert.equal(choice.directory, join(root, "另一个名称"));
  assert.equal((await disk(choice)).title, "另一个名称");
  assert.deepEqual(await readdir(taken), ["资料.md"]);
  assert.deepEqual(await readdir(join(root, "甲_乙 (2)")), []);
  await nameConflict(library.migrate("pending", example("另一个名称")), "另一个名称");
  assert.deepEqual(library.pendingLegacy(["pending"]), ["pending"]);
  const migrated = await library.migrate("pending", example("另一个名称"), { title: "迁移副本" });
  assert.equal((await disk(migrated)).title, "迁移副本");
  assert.deepEqual(library.pendingLegacy(["pending"]), []);
});

test("managed rename and restore keep the same binding and never overwrite a reclaimed name", async t => {
  const { library, root, restart } = await setup(t);
  const first = await library.create(example("原版"), "created");
  const id = first.bindingId;
  const original = first.document;
  const material = "旧资料.md";
  await writeFile(join(first.directory, material), "原版素材");
  const taken = await library.create(example("已占用"), "created");
  const renameToTaken = name => library.save(id, original, { ...original, title: "已占用" }, name);
  await nameConflict(renameToTaken(), "已占用");
  assert.deepEqual(await disk(first), original);
  assert.equal(library.versions(id).length, 1);
  const renamed = await renameToTaken({ title: "已占用 (2)" });
  assert.equal(renamed.bindingId, id);
  assert.equal(renamed.directory, join(root, "已占用 (2)"));
  assert.equal((await disk(renamed)).id, original.id);
  assert.deepEqual(await disk(taken), taken.document);
  assert.equal(library.isRegistered(first.directory), false);
  await assert.rejects(readdir(first.directory), { code: "ENOENT" });

  const reopened = await restart();
  const again = await reopened.refresh(id);
  assert.equal(again.managed, true);
  assert.equal(again.directory, renamed.directory);
  assert.deepEqual(reopened.versions(id).map(v => v.source), ["manual", "created"]);
  const occupant = await reopened.create(example("原版"), "created");
  await nameConflict(reopened.restore(id, 1), "原版");
  assert.deepEqual(await disk(occupant), occupant.document);
  assert.equal(reopened.versions(id).length, 2);
  const restored = await reopened.restore(id, 1, { title: "恢复版" });
  assert.equal(restored.directory, join(root, "恢复版"));
  assert.equal(restored.document.title, "恢复版");
  assert.equal(await readFile(join(restored.directory, material), "utf8"), "原版素材");
  assert.equal(reopened.version(id, 1).title, "原版");
  assert.deepEqual(reopened.versions(id).map(v => v.source), ["restored", "manual", "created"]);
});

test("old P2 databases ask once for ambiguous folders and remember both decisions", async t => {
  const { library, database, root, restart, folder } = await setup(t);
  const a = await library.create(example("旧版默认"), "imported");
  const b = await library.create(example("旧版自选"), "created", await identify(root));
  const opened = await library.open(await folder(join("默认目录", "手动打开"), example("原件")));
  const external = await library.create(example("外部"), "created", await folder("我的外部目录"));
  const old = await restart(() => {
    const db = new DatabaseSync(database);
    try { db.exec("ALTER TABLE resumes DROP COLUMN managed"); }
    finally { db.close(); }
  });
  assert.equal((await old.refresh(opened.bindingId)).managed, false);
  assert.equal((await old.refresh(external.bindingId)).managed, false);
  const changed = await old.save(external.bindingId, external.document, { ...external.document, title: "旧版外部改名" });
  assert.equal(changed.directory, external.directory);
  for (const [record, manageFolder] of [[a, true], [b, false]]) {
    const { bindingId, directory, document } = record;
    assert.equal((await old.refresh(bindingId)).managed, null);
    const title = document.title + "更新";
    const rename = name => old.save(bindingId, document, { ...document, title }, name);
    await assert.rejects(rename(), e => e instanceof NameRequired && e.prompt.kind === "legacy-folder");
    assert.deepEqual(await disk(record), document);
    const next = await rename({ manageFolder });
    assert.equal(next.directory, manageFolder ? join(root, title) : directory);
    assert.equal(next.managed, manageFolder);
  }
  const latest = await restart();
  for (const [record, managed] of [[a, true], [b, false]]) {
    const { document } = await latest.refresh(record.bindingId);
    const title = document.title + " 2";
    const next = await latest.save(record.bindingId, document, { ...document, title });
    assert.equal(next.directory, managed ? join(root, title) : record.directory);
    assert.equal(next.managed, managed);
    assert.equal(latest.versions(record.bindingId).length, 3);
  }
});

test("a detached path freed on disk can be reused by a rename without inheriting old history", async t => {
  const { library, dir, restart } = await setup(t);
  const old = await library.create(example("归档位置"), "created");
  const current = await library.create(example("新建"), "created");
  await library.remove(old.bindingId);
  const moved = join(dir, "归档");
  const reopened = await restart(() => rename(old.directory, moved));
  const renamed = await reopened.save(current.bindingId, current.document,
    { ...current.document, title: old.document.title });
  assert.equal(renamed.directory, old.directory);
  assert.equal((await disk(renamed)).id, current.document.id);
  assert.equal(reopened.version(current.bindingId, 1).title, "新建");
  assert.deepEqual(await disk({ directory: moved }), old.document);
});

test("trash is opt-in, validates the confirmation path, and keeps the card on failure", async t => {
  const requests = [];
  const { library, restart, folder } = await setup(t, async directory => {
    requests.push(directory);
    if (requests.length === 1) throw new Error("Simulated recycle bin failure");
  });
  const original = await folder("指定目录", example());
  const material = join(original.directory, "个人素材.md");
  await writeFile(material, "示例素材");
  const { bindingId: id } = await library.open(original);
  await library.remove(id);
  assert.deepEqual(requests, []);
  assert.deepEqual(await disk(original), example());
  assert.equal(await readFile(material, "utf8"), "示例素材");
  assert.equal((await library.open(original)).bindingId, id);
  await assert.rejects(library.remove(id, join(original.directory, "其他文件夹")));
  assert.deepEqual(requests, []);
  await assert.rejects(library.remove(id, original.directory), /回收站/);
  assert.deepEqual(requests, [original.directory]);
  assert.equal((await library.refresh(id)).status, "ok");
  const reopened = await restart();
  assert.equal(reopened.list()[0].bindingId, id);
  await reopened.remove(id, original.directory);
  assert.deepEqual(requests, [original.directory, original.directory]);
  assert.deepEqual((await restart()).list(), []);
  // The mock records requests only. No code should have deleted any files itself.
  assert.equal(await readFile(material, "utf8"), "示例素材");
  assert.deepEqual(await disk(original), example());
});

test("an occupied parent or a replaced folder can never be sent to trash", async t => {
  const requests = [];
  const { dir, library, folder, restart } = await setup(t, async path => { requests.push(path); });
  const parent = await library.create(example("父目录"), "created");
  const nested = join(parent.directory, "子目录");
  await mkdir(nested);
  const child = await library.create(example("子简历"), "created", await identify(nested));
  await assert.rejects(library.remove(parent.bindingId, parent.directory));
  await assert.rejects(library.save(parent.bindingId, parent.document, { ...parent.document, title: "移动父目录" }));
  assert.deepEqual(await disk(child), child.document);
  assert.deepEqual(await disk(parent), parent.document);

  const original = await folder("用户资料", example("外部简历"));
  const linked = await library.open(original);
  const restarted = await restart(async () => {
    await rename(original.directory, join(dir, "已移动"));
    await folder("用户资料", example("同路径新文件夹"));
  });
  await assert.rejects(restarted.remove(linked.bindingId, original.directory));
  assert.equal(restarted.isRegistered(original.directory), true);
  assert.equal((await disk(original)).title, "同路径新文件夹");
  assert.deepEqual(requests, []);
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
  const restored = await reopened.restore(id, 2);
  assert.equal(restored.directory, join(dirname(record.directory), external.title));
  assert.equal((await disk(restored)).title, external.title);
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
  assert.equal(linked.managed, false);
  assert.equal(reopened.versions(id).length, 1);
  const after = await restart(() => writeFile(official(linked), JSON.stringify({ ...document, title: "离线修改" })));
  assert.equal(after.list()[0].document.title, "离线修改");
  assert.deepEqual(after.versions(id).map(item => item.source), ["recovered", "created"]);
  const renamed = await after.save(id, after.list()[0].document, { ...after.list()[0].document, title: "新名称" });
  assert.equal(renamed.directory, moved);
  assert.equal((await disk(linked)).title, "新名称");
});

test("failed replacements do not truncate the original, and a history failure is distinct from a file failure", async t => {
  const { library, database, restart, root } = await setup(t);
  const record = await library.create(example(), "created");
  const { bindingId: id, document } = record;
  const destination = join(root, "更新后");
  const save = () => library.save(id, document, { ...document, title: "更新后" });
  for (const [code, failedPath] of [
    ["EBUSY", destination],
    ["ENOSPC", join(destination, "resume.json")],
    ["EBUSY", join(destination, "resume.json")],
    ["EROFS", join(destination, "resume.json")],
  ]) {
    const mock = t.mock.method(fs, "rename", async (from, to) => {
      if (to === failedPath) throw Object.assign(new Error(code), { code });
      return rename(from, to);
    });
    try { await assert.rejects(save(), { code }); }
    finally { mock.mock.restore(); }
    assert.deepEqual(await disk(record), document);
    assert.deepEqual(await readdir(record.directory), ["resume.json"]);
    assert.equal(library.list()[0].directory, record.directory);
    assert.equal(library.isRegistered(destination), false);
    await assert.rejects(readdir(destination), { code: "ENOENT" });
    assert.equal(library.versions(id).length, 1);
  }
  const db = new DatabaseSync(database);
  try {
    db.exec("CREATE TRIGGER history_fault BEFORE INSERT ON resume_versions BEGIN SELECT RAISE(ABORT,'test'); END");
    const failed = await save();
    assert.equal(failed.status, "history-error");
    assert.equal(failed.directory, destination);
    assert.equal((await disk(failed)).title, "更新后");
    assert.equal(library.versions(id).length, 1);
    db.exec("DROP TRIGGER history_fault");
  } finally { db.close(); }
  const recovered = await restart();
  assert.equal(recovered.list()[0].status, "ok");
  assert.deepEqual(recovered.versions(id).map(item => item.source), ["recovered", "created"]);
});

test("a custom default parent persists and only affects new resume directories", async t => {
  const { library, root, folder, restart } = await setup(t);
  const system = { directory: root, systemDirectory: root, custom: false };
  assert.deepEqual(library.defaultLocation(), system);
  const first = await library.create(example("原位置"), "created");
  const original = await library.save(first.bindingId, first.document, {
    ...first.document, basic: { ...first.document.basic, phone: "123" },
  });
  const versions = library.versions(original.bindingId);
  const originalBytes = await readFile(official(original));
  await writeFile(join(original.directory, "笔记.md"), "原目录素材");

  const parent = await folder("自选位置", example("父目录原文件"));
  const parentBytes = await readFile(official(parent));
  const custom = { directory: parent.directory, systemDirectory: root, custom: true };
  assert.deepEqual(await library.setDefaultLocation(parent), custom);
  assert.deepEqual(library.defaultLocation(), custom);
  assert.deepEqual(await readdir(parent.directory), ["resume.json"]);
  assert.equal(library.list().length, 1);
  assert.deepEqual(await readFile(official(original)), originalBytes);
  assert.deepEqual(library.versions(original.bindingId), versions);

  const reopened = await restart();
  assert.deepEqual(reopened.defaultLocation(), custom);
  const once = await folder("单次指定");
  const oneOff = await reopened.create(example("临时投递版"), "created", once);
  assert.equal(oneOff.directory, join(once.directory, "临时投递版"));
  assert.deepEqual(reopened.defaultLocation(), custom);
  const created = await reopened.create(example("新简历"), "created");
  const imported = await reopened.create(example("导入版"), "imported");
  const copied = await reopened.copy(original.bindingId, true);
  const migrated = await reopened.migrate("legacy-card", example("旧版迁移"));
  for (const record of [created, imported, copied, migrated]) {
    assert.equal(record.directory, join(parent.directory, record.document.title));
    assert.equal(record.managed, true);
    assert.deepEqual(await disk(record), record.document);
  }
  assert.equal(await readFile(join(copied.directory, "笔记.md"), "utf8"), "原目录素材");
  assert.deepEqual(await readFile(official(parent)), parentBytes);
  assert.deepEqual(await readFile(official(original)), originalBytes);
  assert.deepEqual(reopened.versions(original.bindingId), versions);

  const renamed = await reopened.save(original.bindingId, original.document, { ...original.document, title: "原位置改名" });
  assert.equal(renamed.directory, join(root, "原位置改名"));
  assert.equal(await readFile(join(renamed.directory, "笔记.md"), "utf8"), "原目录素材");
  assert.deepEqual(await reopened.setDefaultLocation(null), system);
  const reset = await restart();
  assert.deepEqual(reset.defaultLocation(), system);
  assert.equal((await reset.create(example("恢复默认后"), "created")).directory, join(root, "恢复默认后"));
  const edited = await reset.save(created.bindingId, created.document, { ...created.document, title: "保留自选位置" });
  assert.equal(edited.directory, join(parent.directory, "保留自选位置"));
});

test("a missing or replaced default parent blocks writes until reselected or reset", async t => {
  const { dir, library, root, folder, restart } = await setup(t);
  const parent = await folder("保存位置");
  const moved = join(dir, "移走后");
  const expected = await library.setDefaultLocation(parent);
  const missing = await restart(() => rename(parent.directory, moved));
  assert.deepEqual(missing.defaultLocation(), expected);
  await assert.rejects(missing.create(example("不能重建"), "created"));
  await assert.rejects(readdir(parent.directory), { code: "ENOENT" });
  await assert.rejects(readdir(root), { code: "ENOENT" });

  const replacement = await folder("保存位置", example("另一份原件"));
  const changed = await restart();
  assert.deepEqual(changed.defaultLocation(), expected);
  await assert.rejects(changed.create(example("不能导入"), "imported"));
  await assert.rejects(changed.migrate("pending", example("不能迁移")));
  assert.deepEqual(changed.pendingLegacy(["pending"]), ["pending"]);
  assert.deepEqual(changed.list(), []);
  assert.deepEqual(await readdir(moved), []);
  assert.deepEqual(await readdir(replacement.directory), ["resume.json"]);
  assert.deepEqual(await disk(replacement), example("另一份原件"));
  await assert.rejects(readdir(root), { code: "ENOENT" });

  // A one-off choice can still be used without accepting the replacement by accident.
  const once = await folder("另选位置");
  const oneOff = await changed.create(example("单次导入"), "imported", once);
  assert.equal(oneOff.directory, join(once.directory, "单次导入"));
  assert.deepEqual(changed.defaultLocation(), expected);
  await assert.rejects(changed.copy(oneOff.bindingId, false));
  await assert.rejects(changed.setDefaultLocation(parent));
  await assert.rejects(changed.create(example("仍不能保存"), "created"));

  // The path string is unchanged. Re-selecting it must update its stored identity.
  assert.deepEqual(await changed.setDefaultLocation(replacement), expected);
  const accepted = await restart();
  const saved = await accepted.create(example("重新选择后"), "created");
  assert.equal(saved.directory, join(replacement.directory, "重新选择后"));
  assert.deepEqual(await disk(replacement), example("另一份原件"));
  const unavailable = await restart(() => rename(replacement.directory, join(dir, "再次移动")));
  assert.deepEqual(await unavailable.setDefaultLocation(null), {
    directory: root, systemDirectory: root, custom: false,
  });
  const reset = await unavailable.create(example("恢复默认"), "created");
  assert.equal(reset.directory, join(root, "恢复默认"));
});

test("a configured parent is protected from a containing resume's rename, trash and recursive copy", async t => {
  const requests = [];
  const { library } = await setup(t, async directory => { requests.push(directory); });
  const source = await library.create(example("外层目录"), "created");
  const nested = join(source.directory, "简历存放处");
  await mkdir(nested);
  await library.setDefaultLocation(await identify(nested));
  const renameSource = () => library.save(source.bindingId, source.document, { ...source.document, title: "改名" });
  await assert.rejects(renameSource(), /默认保存位置/);
  await assert.rejects(library.remove(source.bindingId, source.directory), /默认保存位置/);
  await assert.rejects(library.copy(source.bindingId, true), /默认保存位置/);
  assert.deepEqual(requests, []);
  assert.deepEqual(await readdir(nested), []);
  assert.deepEqual(await disk(source), source.document);
  await library.setDefaultLocation(null);
  const moved = await renameSource();
  assert.deepEqual(await readdir(join(moved.directory, "简历存放处")), []);
});
