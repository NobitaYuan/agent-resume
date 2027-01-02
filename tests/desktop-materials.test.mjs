import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { addMaterials, listMaterials, materialPath, searchMaterials } from "../build/desktop/main/materials.cjs";
import { PendingMaterials } from "../build/desktop/main/pending-materials.cjs";

async function fixture(t) {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-materials-"));
  t.after(async () => {
    assert.equal(dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const root = join(dir, "简历");
  const source = join(dir, "外部资料");
  await mkdir(root);
  await mkdir(source);
  await writeFile(join(root, "resume.json"), "original");
  return { root, source, dir };
}

const paths = rows => rows.map(row => row.path);
const read = (folder, name) => readFile(join(folder, name), "utf8");

test("a pending attachment can be sent to only one resume even across concurrent requests", async t => {
  const { root, source, dir } = await fixture(t);
  const other = join(dir, "另一份");
  await mkdir(other);
  const pending = new PendingMaterials();
  const file = join(source, "选择.md");
  await writeFile(file, "example");
  const [item] = await pending.stage([file]);
  for (const { token } of [item, pending.stageMarkdown("示例")]) {
    const sent = pending.place(root, [token]);
    await assert.rejects(pending.place(other, [token]), /重复/);
    await sent;
    await assert.rejects(pending.place(other, [token]), /失效/);
  }
  assert.deepEqual(await readdir(other), []);
});

test("dashboard grants do not create files before Send or accept a swapped source on retry", async t => {
  const { root, source } = await fixture(t);
  const pending = new PendingMaterials();
  const file = join(source, "岗位.md");
  await writeFile(file, "original");
  const [item] = await pending.stage([file]);
  assert.deepEqual(await readdir(root), ["resume.json"]);
  await rename(file, file + ".old");
  await writeFile(file, "replaced");
  await assert.rejects(pending.place(root, [item.token]), /失效/);
  pending.release([item.token]);
  await assert.rejects(pending.place(root, [item.token]), /失效/);
  assert.deepEqual(await readdir(root), ["resume.json"]);
  await writeFile(join(root, "简历原文.md"), "keep");
  const note = pending.stageMarkdown("# 原文");
  assert.deepEqual(paths(await pending.place(root, [note.token])), ["简历原文 (2).md"]);
  await assert.rejects(pending.place(root, [note.token]), /失效/);
  assert.equal(await read(root, "简历原文.md"), "keep");
  assert.equal(await read(root, "简历原文 (2).md"), "# 原文");
});

test("tree lists one level, sorts naturally, reflects external changes and hides save temporaries", async t => {
  const { root } = await fixture(t);
  await mkdir(join(root, "资料"));
  await writeFile(join(root, "资料", "岗位 A.md"), "record");
  await writeFile(join(root, ".agentresume-deadbeef.tmp"), "temp");
  for (const n of [11, 2]) await writeFile(join(root, "report" + n + ".md"), "");
  assert.deepEqual(paths(await listMaterials(root, "")), ["资料", "report2.md", "report11.md", "resume.json"]);
  assert.deepEqual(await listMaterials(root, "资料"), [{ kind: "file", name: "岗位 A.md", path: "资料/岗位 A.md" }]);
  await rename(join(root, "资料", "岗位 A.md"), join(root, "资料", "JD.pdf"));
  assert.deepEqual(paths(await searchMaterials(root, "资料\\jd")), ["资料/JD.pdf"]);
  assert.deepEqual(await searchMaterials(root, "岗位"), []);
  await unlink(join(root, "资料", "JD.pdf"));
  assert.deepEqual(await listMaterials(root, "资料"), []);
});

test("external files and folders keep their originals and copy to the selected subfolder", async t => {
  const { root, source } = await fixture(t);
  const folder = join(source, "2025.01");
  await mkdir(join(folder, "空文件夹"), { recursive: true });
  await writeFile(join(folder, "resume.json"), "nested");
  await writeFile(join(source, "项目复盘.md"), "review");
  await mkdir(join(root, "资料"));
  const selection = [folder, join(source, "项目复盘.md")];
  const copies = await addMaterials(root, "资料", selection);
  assert.deepEqual(copies, [
    { kind: "folder", name: "2025.01", path: "资料/2025.01" },
    { kind: "file", name: "项目复盘.md", path: "资料/项目复盘.md" },
  ]);
  assert.deepEqual(paths(await addMaterials(root, "资料", selection)), ["资料/2025.01 (2)", "资料/项目复盘 (2).md"]);
  assert.deepEqual(await readdir(join(root, "资料", "2025.01", "空文件夹")), []);
  assert.equal(await read(root, "资料/2025.01 (2)/resume.json"), "nested");
  assert.equal(await read(folder, "resume.json"), "nested");
  assert.equal(await read(source, "项目复盘.md"), "review");
  assert.equal(await read(root, "resume.json"), "original");
});

test("items inside the binding are referenced in place, even when another destination is selected", async t => {
  const { root } = await fixture(t);
  await mkdir(join(root, "目标"));
  await mkdir(join(root, "已有"));
  const file = join(root, "已有", "说明.txt");
  await writeFile(file, "record");
  const result = await addMaterials(root, "目标", [file, file, join(root, "已有"), join(root, "resume.json")]);
  assert.deepEqual(paths(result), ["已有/说明.txt", "已有", "resume.json"]);
  assert.equal(await materialPath(root, result[0].path), file);
  assert.deepEqual(await readdir(join(root, "目标")), []);
});

test("the formal name is always reserved in the root, including missing or differently cased originals", async t => {
  const { root, source } = await fixture(t);
  const json = join(source, "resume.json");
  await writeFile(json, "attachment");
  await writeFile(join(root, "resume (2).json"), "preserved");
  assert.deepEqual(paths(await addMaterials(root, "", [json])), ["resume (3).json"]);
  assert.equal(await read(root, "resume (3).json"), "attachment");
  assert.equal(await read(root, "resume (2).json"), "preserved");
  assert.equal(await read(root, "resume.json"), "original");
  await unlink(join(root, "resume.json"));
  await rename(json, join(source, "RESUME.JSON"));
  await addMaterials(root, "", [join(source, "RESUME.JSON")]);
  assert.ok((await readdir(root)).every(name => name.toLowerCase() !== "resume.json"));
});

test("concurrent drops never merge or overwrite an existing item", async t => {
  const { root, source } = await fixture(t);
  const name = "same.pdf";
  await mkdir(join(root, name));
  const other = join(source, "other");
  await mkdir(other);
  await writeFile(join(source, name), "first");
  await writeFile(join(other, name), "second");
  const [[a], [b]] = await Promise.all([source, other].map(dir => addMaterials(root, "", [join(dir, name)])));
  assert.notEqual(a.path, b.path);
  assert.equal(await read(root, a.path), "first");
  assert.equal(await read(root, b.path), "second");
  assert.deepEqual(await readdir(join(root, name)), []);
});

test("reject traversal, alternate separators, self-copy, ancestor copy and invalid destinations", async t => {
  const { dir, root, source } = await fixture(t);
  const input = join(source, "sample.txt");
  await writeFile(input, "data");
  const names = ["..", "../外部资料/sample.txt", "a/../resume.json", "a\\..\\resume.json", "./resume.json", "/resume.json",
    "resume.json/", "resume.json\0", input, "C:\\other\\sample.txt"];
  if (process.platform === "win32") names.push("resume.json::$DATA", "resume.json.", "resume.json ");
  for (const path of names) await assert.rejects(materialPath(root, path));
  await assert.rejects(addMaterials(root, "../外部资料", [input]));
  await assert.rejects(addMaterials(root, "resume.json", [input]));
  await assert.rejects(addMaterials(root, "", [dir]));
  await assert.rejects(addMaterials(root, "", [root]));
  await assert.rejects(addMaterials(root, "", ["relative"]));
  assert.deepEqual(await readdir(root), ["resume.json"]);
  assert.deepEqual(await readdir(source), ["sample.txt"]);
});

test("do not traverse a junction or symbolic link, and undo only new copies when a batch fails", async t => {
  const { root, source } = await fixture(t);
  const file = join(source, "sample.txt");
  await writeFile(file, "data");
  await symlink(source, join(root, "outside"), "junction");
  assert.deepEqual(paths(await listMaterials(root, "")), ["resume.json"]);
  assert.deepEqual(await searchMaterials(root, "sample"), []);
  await assert.rejects(materialPath(root, "outside/sample.txt"));
  await assert.rejects(addMaterials(root, "outside", [file]));
  await assert.rejects(addMaterials(root, "", [join(root, "outside", "sample.txt")]));
  await writeFile(join(root, "sample.txt"), "old");
  const nested = join(source, "nested");
  await mkdir(nested);
  await writeFile(join(nested, "first"), "record");
  await symlink(source, join(nested, "loop"), "junction");
  await assert.rejects(addMaterials(root, "", [file, nested]), /链接/);
  assert.deepEqual((await readdir(root)).sort(), ["outside", "resume.json", "sample.txt"]);
  assert.equal(await read(root, "sample.txt"), "old");
  assert.equal(await read(source, "sample.txt"), "data");
});

test("mention search returns a bounded list of matching relative paths", async t => {
  const { root } = await fixture(t);
  await mkdir(join(root, "资料"));
  for (let i = 0; i < 45; i++) await writeFile(join(root, "资料", "item " + i + ".txt"), "not-searchable");
  const found = await searchMaterials(root, "ITEM");
  assert.equal(found.length, 40);
  assert.ok(found.every(({ path }) => path.startsWith("资料/item ")));
  assert.deepEqual(await searchMaterials(root, "not-searchable"), []);
});
