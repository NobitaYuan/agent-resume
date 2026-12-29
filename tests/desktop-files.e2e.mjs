import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";

const project = resolve(fileURLToPath(new URL("../", import.meta.url)));
const dashboard = "agentresume://local/app/dashboard/resumes";
const workbench = /^agentresume:\/\/local\/app\/workbench\/[^/]+$/;
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const card = (page, id) => page.locator(`[data-resume-id="${id}"]`);
const official = folder => join(folder, "resume.json");
const read = async folder => JSON.parse(await readFile(official(folder), "utf8"));

async function withDesktop(dir, check) {
  const executablePath = process.env.AGENTRESUME_TEST_EXE;
  const home = join(dir, "home");
  const profile = join(dir, "profile");
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:HOME|USERPROFILE|AGENTRESUME_DEV_ORIGIN|ELECTRON_RUN_AS_NODE)$/i.test(key)) delete env[key];
  }
  const app = await electron.launch({
    executablePath, env: { ...env, HOME: home, USERPROFILE: home },
    args: [...(executablePath ? [] : [project]), `--user-data-dir=${profile}`],
  });
  try {
    // Check the same homedir() used by the native file service before any UI action.
    const paths = await app.evaluate(({ app }) => ({
      home: process.getBuiltinModule("os").homedir(), profile: app.getPath("userData"),
      packaged: app.isPackaged,
    }));
    assert.deepEqual(paths, { home, profile, packaged: Boolean(executablePath) });
    const page = await app.firstWindow();
    page.setDefaultTimeout(15_000);
    await page.waitForURL(dashboard);
    await button(page, "新建简历").waitFor();
    await check(app, page);
  } finally {
    await app.close();
  }
}

async function pickFolder(app, folder) {
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, folder);
}

async function back(page) {
  await page.locator("header").getByText("AgentResume", { exact: true }).click();
  await page.waitForURL(dashboard);
  await button(page, "新建简历").waitFor();
}

async function checkEditor(page, name) {
  await page.waitForURL(workbench);
  await page.locator("#resume-preview").getByText(name, { exact: true }).waitFor();
  return new URL(page.url()).pathname.split("/").at(-1);
}

async function openFolder(app, page, folder, doc) {
  await pickFolder(app, folder);
  await button(page, "新建简历").click();
  const dialog = page.getByRole("dialog");
  await button(dialog, "选择文件夹").click();
  await dialog.getByText(doc.title, { exact: true }).waitFor();
  assert.equal(await dialog.getByText("空白简历", { exact: true }).count(), 0);
  await button(dialog, "打开已有简历").click();
  return checkEditor(page, doc.basic.name);
}

async function importCopy(app, page, source, target, doc) {
  await mkdir(target);
  await button(page, "选择导入位置").click();
  const dialog = page.getByRole("dialog");
  await pickFolder(app, source);
  await button(dialog, "选择文件夹").click();
  await dialog.getByText(doc.title, { exact: true }).waitFor();
  const select = button(dialog, "选择 JSON 文件");
  assert.ok(await select.isDisabled(), "Import must not overwrite an existing resume");
  await pickFolder(app, target);
  await button(dialog, "选择文件夹").click();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), select.click()]);
  await chooser.setFiles(official(source));
  await checkEditor(page, doc.basic.name);
  const copy = await read(target);
  assert.notEqual(copy.id, doc.id);
  assert.equal(copy.basic.name, doc.basic.name);
  assert.equal(await readFile(official(source), "utf8"), JSON.stringify(doc));
  await back(page);
}

async function waitSaved(folder, title, name) {
  const deadline = Date.now() + 12_000;
  do {
    const doc = await read(folder);
    if (doc.title === title && doc.basic.name === name) return doc;
    await delay(80);
  } while (Date.now() < deadline);
  assert.fail("The expected title and name were not written to resume.json");
}

async function recover(page, folder, manual) {
  // Exercise replace-style external saves, followed by a malformed in-place edit.
  const externalName = "外部输入";
  const replacement = join(folder, "replacement.tmp");
  await writeFile(replacement, JSON.stringify({ ...manual, basic: { ...manual.basic, name: externalName } }));
  await rename(replacement, official(folder));
  await checkEditor(page, externalName);
  await writeFile(official(folder), "{");
  await page.locator("header [role=status]").filter({ hasText: "简历文件损坏或丢失" }).waitFor();
  await checkEditor(page, externalName);
  await button(page, "历史版本").click();
  const rows = page.locator("[data-history-versions] button");
  const manualRow = rows.filter({ hasText: "手动编辑" }).first();
  await manualRow.waitFor();
  assert.equal(await rows.filter({ hasText: "外部修改" }).count(), 1);
  await manualRow.click();
  await page.locator("[data-history-preview]").getByText(manual.basic.name, { exact: true }).waitFor();
  assert.equal(await readFile(official(folder), "utf8"), "{", "Preview must not touch a damaged file");
  await button(page, "恢复此版本").click();
  await button(page.getByRole("alertdialog"), "确认恢复").click();
  await checkEditor(page, manual.basic.name);
  assert.equal((await read(folder)).basic.name, manual.basic.name);
}

test("desktop folder bindings, history, materials and relocation survive restart", { timeout: 150_000 }, async t => {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-desktop-files-"));
  t.after(async () => {
    assert.equal(dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const source = join(dir, "目录 甲");
  const other = join(dir, "目录 乙");
  const moved = join(dir, "移动后");
  const material = join("复盘", "resume.json");
  const a = { id: "same-id", title: "测试甲", basic: { name: "合成甲" }, globalSettings: { themeColor: "#038888" } };
  const b = { ...a, title: "测试乙", basic: { name: "合成乙" } };
  await mkdir(join(dir, "home"));
  await mkdir(join(source, "复盘"), { recursive: true });
  await mkdir(other);
  await writeFile(join(source, material), "嵌套素材");
  await writeFile(official(source), JSON.stringify(a));
  await writeFile(official(other), JSON.stringify(b));
  const editedName = "手填测试";
  const editedTitle = "改名后";
  let binding;

  await withDesktop(dir, async (app, page) => {
    binding = await openFolder(app, page, source, a);
    await back(page);
    const openedAt = await card(page, binding).getByTitle("最近打开").innerText();
    assert.doesNotMatch(openedAt, /1969|1970/, "Do not show placeholder timestamps");
    assert.equal(await openFolder(app, page, source, a), binding);
    assert.equal(await readFile(official(source), "utf8"), JSON.stringify(a));
    await back(page);
    assert.equal(await page.locator("[data-resume-id]").count(), 1);
    assert.notEqual(await openFolder(app, page, other, b), binding);
    await back(page);
    await importCopy(app, page, other, join(dir, "指定位置"), b);
    await button(page, "最近打开").click();
    await page.getByRole("menuitem").filter({ hasText: a.title }).click();
    assert.equal(await checkEditor(page, a.basic.name), binding);
    await page.getByPlaceholder("简历名称", { exact: true }).fill(editedTitle);
    await page.getByPlaceholder("请输入姓名", { exact: true }).fill(editedName);
    await back(page);
    const saved = await waitSaved(source, editedTitle, editedName);
    assert.equal(saved.id, a.id);
    assert.equal(saved.globalSettings.themeColor, a.globalSettings.themeColor);
    assert.equal(await readFile(official(other), "utf8"), JSON.stringify(b));
    assert.deepEqual((await readdir(source)).sort(), ["resume.json", "复盘"]);
  });

  await withDesktop(dir, async (_app, page) => {
    const original = card(page, binding);
    await original.getByText(editedTitle, { exact: true }).click();
    assert.equal(await checkEditor(page, editedName), binding);
    await recover(page, source, await read(source));
    await back(page);
    await button(original, "复制").click();
    const materials = page.getByRole("checkbox", { name: "同时复制目录中的素材" });
    assert.equal(await materials.isChecked(), false);
    await materials.check();
    await button(page, "创建副本").click();
    assert.notEqual(await checkEditor(page, editedName), binding);
    const root = join(dir, "home", "AgentResume");
    const copies = await readdir(root);
    assert.equal(copies.length, 1);
    const copy = join(root, copies[0]);
    assert.notEqual((await read(copy)).id, a.id);
    assert.equal(await readFile(join(copy, material), "utf8"), "嵌套素材");
    await page.getByPlaceholder("请输入姓名", { exact: true }).fill("仅改副本");
    await back(page);
    await waitSaved(copy, (await read(copy)).title, "仅改副本");
    assert.equal((await read(source)).basic.name, editedName);
  });

  await rename(source, moved);
  await withDesktop(dir, async (app, page) => {
    const original = card(page, binding);
    await pickFolder(app, moved);
    await button(original, "重新定位").click();
    await button(original, "编辑").click();
    assert.equal(await checkEditor(page, editedName), binding);
    await button(page, "历史版本").click();
    await page.locator("[data-history-versions] button").filter({ hasText: "恢复历史" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await back(page);
    await button(original, "更多操作").click();
    await page.getByRole("menuitem", { name: "重命名" }).click();
    const renameDialog = page.getByRole("dialog");
    await renameDialog.getByLabel("简历名称").fill("在卡片上重命名");
    await button(renameDialog, "确认").click();
    await original.getByText("在卡片上重命名", { exact: true }).waitFor();
    assert.equal((await read(moved)).title, "在卡片上重命名");
    await button(original, "更多操作").click();
    await page.getByRole("menuitem", { name: "从列表移除" }).click();
    await button(page.getByRole("dialog"), "从列表移除").click();
    await original.waitFor({ state: "detached" });
    assert.equal((await read(moved)).basic.name, editedName);
    assert.equal(await readFile(join(moved, material), "utf8"), "嵌套素材");
    await assert.rejects(readdir(source), { code: "ENOENT" });
  });
});
