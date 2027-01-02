import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { launchDesktop } from "./fixtures/desktop-project.mjs";

const project = resolve(fileURLToPath(new URL("../", import.meta.url)));
const dashboard = "agentresume://local/app/dashboard/resumes";
const workbench = /^agentresume:\/\/local\/app\/workbench\/[^/]+$/;
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const card = (page, id) => page.locator(`[data-resume-id="${id}"]`);
const official = folder => join(folder, "resume.json");
const read = async folder => JSON.parse(await readFile(official(folder), "utf8"));
const conflict = page => page.locator("[data-name-conflict]");
const trashRequests = app => app.evaluate(({ shell }) => shell.trashItem.requests);

async function withDesktop(dir, check) {
  const executablePath = process.env.AGENTRESUME_TEST_EXE;
  const home = join(dir, "home");
  const profile = join(dir, "profile");
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:HOME|USERPROFILE|AGENTRESUME_DEV_ORIGIN|ELECTRON_RUN_AS_NODE)$/i.test(key)) delete env[key];
  }
  const app = await launchDesktop({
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
    // Never touch the host's recycle bin. Record exactly which directory was requested.
    await app.evaluate(({ shell, clipboard }) => {
      const requests = [];
      shell.trashItem = Object.assign(async path => { requests.push(path); }, { requests });
      clipboard.writeText = text => { clipboard.writeText.copied = text; };
    });
    assert.deepEqual(await trashRequests(app), []);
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

async function selectFolder(app, dialog, folder) {
  await pickFolder(app, folder);
  const picker = button(dialog, "选择文件夹");
  await picker.click();
  await picker.and(dialog.getByTitle(folder, { exact: true })).waitFor();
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
  await button(page, "新建简历").click();
  const dialog = page.getByRole("dialog");
  await selectFolder(app, dialog, folder);
  await dialog.getByText(doc.title, { exact: true }).waitFor();
  assert.equal(await dialog.getByText("空白简历", { exact: true }).count(), 0);
  await button(dialog, "打开已有简历").click();
  return checkEditor(page, doc.basic.name);
}

async function renameChild(page, parent, original, title) {
  const input = page.getByPlaceholder("简历名称", { exact: true });
  await input.fill(title);
  await input.press("Enter");
  await page.locator("header [role=status]").filter({ hasText: "已保存" }).waitFor();
  await back(page);
  const saved = await waitSaved(join(parent, title), title, original.basic.name);
  assert.equal(saved.id, original.id);
  await assert.rejects(readdir(join(parent, original.title)), { code: "ENOENT" });
}

async function importCopy(app, page, source, target, doc) {
  await mkdir(target);
  const existing = { id: "existing", title: "目标目录原件", basic: { name: "原件" } };
  const untouched = JSON.stringify(existing, null, 2);
  await writeFile(official(target), untouched);
  await button(page, "选择导入位置").click();
  const dialog = page.getByRole("dialog");
  await selectFolder(app, dialog, source);
  assert.equal(await dialog.getByText(doc.title, { exact: true }).count(), 0);
  const select = button(dialog, "选择 JSON 文件");
  // Even the already-bound source folder is a valid import parent.
  await select.click({ trial: true });
  await selectFolder(app, dialog, target);
  assert.equal(await dialog.getByText(existing.title, { exact: true }).count(), 0);
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), select.click()]);
  await chooser.setFiles(official(source));
  // An existing card shares this title, but its folder is elsewhere.
  await button(conflict(page), "仍用此名称").click();
  await checkEditor(page, doc.basic.name);
  const copy = await read(join(target, doc.title));
  assert.notEqual(copy.id, doc.id);
  assert.equal(copy.title, doc.title);
  assert.equal(copy.basic.name, doc.basic.name);
  await renameChild(page, target, copy, "指定位置的副本");
  assert.equal(await readFile(official(source), "utf8"), JSON.stringify(doc));
  assert.equal(await readFile(official(target), "utf8"), untouched);
}

async function deleteDialog(page, id, directory) {
  const item = card(page, id);
  assert.equal((await item.innerText()).includes(directory), false, "Cards should not show absolute paths");
  await button(item, "更多操作").click();
  const menu = page.getByRole("menu");
  await menu.getByRole("menuitem", { name: "查看所在目录" }).waitFor();
  await menu.getByRole("menuitem", { name: "复制路径" }).waitFor();
  await menu.getByRole("menuitem", { name: "删除", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "删除", exact: true });
  await dialog.getByText(directory, { exact: true }).waitFor();
  const checkbox = dialog.getByRole("checkbox", { name: /整个文件夹.*素材.*回收站/ });
  assert.equal(await checkbox.isChecked(), false);
  return { dialog, checkbox };
}

async function blankResume(page) {
  await button(page, "新建简历").click();
  await page.getByRole("dialog").getByText("空白简历", { exact: true }).click();
}

test("saved default location survives restart, applies to templates and resets without moving resumes", { timeout: 120_000 }, async t => {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-default-"));
  t.after(async () => {
    assert.equal(dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const home = join(dir, "home");
  const original = join(home, "AgentResume");
  const custom = join(dir, "自选 默认目录");
  const once = join(dir, "仅本次");
  await Promise.all([mkdir(home), mkdir(custom), mkdir(once)]);

  async function settings(page, expected) {
    await button(page, "默认保存位置").click();
    const dialog = page.getByRole("dialog", { name: "默认保存位置", exact: true });
    await dialog.getByText(expected, { exact: true }).waitFor();
    return dialog;
  }

  async function finish(dialog, action) {
    await button(dialog, action).click();
    await dialog.waitFor({ state: "hidden" });
  }

  async function newBlank(page, title, parent, selectOnce) {
    await button(page, "新建简历").click();
    const dialog = page.getByRole("dialog");
    if (selectOnce) await selectFolder(selectOnce, dialog, parent);
    await dialog.getByLabel("简历名称", { exact: true }).fill(title);
    await dialog.getByText(official(join(parent, title)), { exact: true }).waitFor();
    await dialog.getByText("空白简历", { exact: true }).click();
    await page.waitForURL(workbench);
    const doc = await read(join(parent, title));
    assert.equal(doc.title, title);
    await back(page);
    return doc;
  }

  let saved;
  await withDesktop(dir, async (app, page) => {
    await pickFolder(app, custom);
    // Cancelling a draft selection must leave the initial absolute path intact.
    for (const action of ["取消", "保存"]) {
      const dialog = await settings(page, original);
      await button(dialog, "选择文件夹").click();
      await dialog.getByText(custom, { exact: true }).waitFor();
      await finish(dialog, action);
    }
    await newBlank(page, "单次指定", once, app);
    saved = await newBlank(page, "普通新建", custom);
    assert.deepEqual(await readdir(once), ["单次指定"]);
    assert.deepEqual(await readdir(custom), ["普通新建"]);
  });

  await withDesktop(dir, async (_app, page) => {
    await finish(await settings(page, custom), "取消");
    await page.locator('[data-sidebar="sidebar"]').getByText("简历模板", { exact: true }).click();
    const useTemplate = button(page, "使用此模板").first();
    await useTemplate.waitFor();
    assert.equal(await page.getByLabel("简历名称", { exact: true }).count(), 0);
    assert.equal(await button(page, "选择文件夹").count(), 0);
    await useTemplate.click();
    const create = page.getByRole("dialog");
    const title = "模板新建";
    const folder = join(custom, title);
    await create.getByLabel("简历名称", { exact: true }).fill(title);
    await create.getByText("将保存到", { exact: true }).waitFor();
    await create.getByText(official(folder), { exact: true }).waitFor();
    await button(create, "创建简历").click();
    await page.waitForURL(workbench);
    const template = await read(folder);
    assert.equal(template.title, title);
    assert.equal(template.basic.name, "");
    await back(page);

    // Reset also stays local to the dialog until the user saves.
    for (const action of ["取消", "保存"]) {
      const dialog = await settings(page, custom);
      await button(dialog, "恢复默认").click();
      await dialog.getByText(original, { exact: true }).waitFor();
      await finish(dialog, action);
    }
    await newBlank(page, "恢复后新建", original);
    assert.deepEqual(await readdir(original), ["恢复后新建"]);
    assert.deepEqual(await read(join(custom, saved.title)), saved);
    assert.deepEqual(await read(folder), template);
  });
});

test("choosing Desktop creates managed child folders and preserves an existing parent resume", { timeout: 90_000 }, async t => {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-parent-"));
  t.after(async () => {
    assert.equal(dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  // This is an ordinary temporary folder inside the isolated home, never the host desktop.
  const desktop = join(dir, "home", "Desktop");
  await mkdir(desktop, { recursive: true });
  const unrelated = join(desktop, "其他文件.txt");
  await writeFile(unrelated, "保留在桌面");
  await withDesktop(dir, async (app, page) => {
    const dialog = page.getByRole("dialog");
    const title = dialog.getByLabel("简历名称", { exact: true });
    await button(page, "新建简历").click();
    await selectFolder(app, dialog, desktop);
    await dialog.getByText(official(join(desktop, "未命名简历")), { exact: true }).waitFor();
    await title.fill("模板/简历");
    await dialog.getByText(official(join(desktop, "模板_简历")), { exact: true }).waitFor();
    await title.fill("模板简历");
    await dialog.getByText(official(join(desktop, "模板简历")), { exact: true }).waitFor();
    await dialog.getByText("两栏布局", { exact: true }).click();
    await button(dialog, "就用这个模板开始").click();
    await page.waitForURL(workbench);
    const template = await read(join(desktop, "模板简历"));
    assert.equal(template.title, "模板简历");
    assert.equal(template.templateId, "modern");
    assert.equal(template.basic.name, "");
    await assert.rejects(read(desktop), { code: "ENOENT" });
    await renameChild(page, desktop, template, "模板简历改名");
    await assert.rejects(read(desktop), { code: "ENOENT" });

    const existing = { id: "on-desktop", title: "桌面原件", basic: { name: "原件姓名" } };
    const untouched = JSON.stringify(existing, null, 2);
    await writeFile(official(desktop), untouched);
    await button(page, "新建简历").click();
    await selectFolder(app, dialog, desktop);
    await dialog.getByText(existing.title, { exact: true }).waitFor();
    await button(dialog, "打开已有简历").waitFor();
    const blank = dialog.getByText("空白简历", { exact: true });
    assert.equal(await blank.count(), 0);
    await button(dialog, "在此新建子文件夹").click();
    await title.fill("新的空白简历");
    await blank.click();
    await page.waitForURL(workbench);
    const created = await read(join(desktop, "新的空白简历"));
    assert.equal(created.title, "新的空白简历");
    assert.notEqual(created.id, existing.id);
    assert.equal(created.basic.name, "");
    await renameChild(page, desktop, created, "空白简历改名");
    assert.equal((await read(join(desktop, "模板简历改名"))).id, template.id);
    assert.equal(await readFile(official(desktop), "utf8"), untouched);
    assert.equal(await readFile(unrelated, "utf8"), "保留在桌面");
  });
});

test("managed folders follow confirmed names, duplicates require a choice, and trash is opt-in", { timeout: 120_000 }, async t => {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-managed-"));
  t.after(async () => {
    assert.equal(dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  await mkdir(join(dir, "home"));
  const root = join(dir, "home", "AgentResume");
  const original = "未命名简历";
  const suggested = "未命名简历 (2)";
  const chosen = "自定义投递版";
  const target = join(root, chosen);
  let binding;

  await withDesktop(dir, async (_app, page) => {
    const input = page.getByPlaceholder("简历名称", { exact: true });
    await blankResume(page);
    await page.waitForURL(workbench);
    assert.equal(await input.inputValue(), original);
    const first = await read(join(root, original));
    assert.equal(first.title, original);
    await back(page);

    await blankResume(page);
    const prompt = conflict(page);
    assert.equal(await prompt.locator("input").inputValue(), original);
    assert.deepEqual(await readdir(root), [original], "No automatic suffix or file before the user chooses");
    await button(prompt, "使用“未命名简历 (2)”").click();
    await page.waitForURL(workbench);
    binding = new URL(page.url()).pathname.split("/").at(-1);
    assert.equal(await input.inputValue(), suggested);
    const second = await read(join(root, suggested));
    assert.equal(second.title, suggested);
    assert.notEqual(second.id, first.id);
    await writeFile(join(root, suggested, "素材.md"), "示例材料");

    // A partial edit must not move the directory, even after autosave's usual delay.
    await input.fill("还没输完");
    await delay(650);
    assert.deepEqual(await read(join(root, suggested)), second);
    await input.fill(original);
    await input.press("Enter");
    await button(prompt, "取消").click();
    await prompt.waitFor({ state: "hidden" });
    await back(page);
    const item = card(page, binding);
    await item.getByText(suggested, { exact: true }).waitFor();
    assert.deepEqual(await read(join(root, original)), first);
    assert.deepEqual(await read(join(root, suggested)), second);

    await button(item, "更多操作").click();
    await page.getByRole("menuitem", { name: "重命名" }).click();
    const renameDialog = page.getByRole("dialog");
    await renameDialog.getByLabel("简历名称").fill(original);
    await button(renameDialog, "确认").click();
    await prompt.locator("input").fill(chosen);
    await button(prompt, "确认").click();
    await item.getByText(chosen, { exact: true }).waitFor();
    const updated = await read(target);
    assert.equal(updated.id, second.id);
    assert.equal(updated.title, chosen);
    assert.equal(await readFile(join(target, "素材.md"), "utf8"), "示例材料");
    await assert.rejects(readdir(join(root, suggested)), { code: "ENOENT" });
    assert.deepEqual(await read(join(root, original)), first);
  });

  await withDesktop(dir, async (app, page) => {
    const item = card(page, binding);
    await item.getByText(chosen, { exact: true }).waitFor();
    await button(item, "更多操作").click();
    await page.getByRole("menuitem", { name: "复制路径" }).click();
    await page.getByText("已复制文件夹路径", { exact: true }).waitFor();
    assert.equal(await app.evaluate(({ clipboard }) => clipboard.writeText.copied), target);
    const initial = await deleteDialog(page, binding, target);
    await initial.checkbox.check();
    await button(initial.dialog, "取消").click();
    await initial.dialog.waitFor({ state: "hidden" });
    assert.deepEqual(await trashRequests(app), []);
    const { dialog, checkbox } = await deleteDialog(page, binding, target);
    await checkbox.check();
    await button(dialog, "移至回收站").click();
    const failure = page.locator('[data-sonner-toast][data-type="error"]').first();
    await Promise.race([item.waitFor({ state: "detached" }), failure.waitFor()]);
    if (await failure.isVisible()) assert.fail(await failure.innerText());
    assert.deepEqual(await trashRequests(app), [target]);
    assert.equal((await read(join(root, original))).title, original);
  });
});

async function waitSaved(folder, title, name) {
  const deadline = Date.now() + 12_000;
  do {
    const doc = await read(folder);
    if (doc.title === title && doc.basic.name === name) return doc;
    await delay(80);
  } while (Date.now() < deadline);
  assert.fail("The expected title and name were not written to resume.json");
}

async function openHistory(page) {
  await button(page.locator("header"), "历史版本").click();
  const menu = page.getByRole("menu");
  await menu.getByRole("menuitem", { name: "查看历史版本", exact: true }).click();
  await menu.waitFor({ state: "hidden" });
  await page.locator("[data-history-versions]").waitFor();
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
  await openHistory(page);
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

// This scenario boots three hidden Electron processes and exercises two
// restart boundaries. Keep per-action timeouts short even on a slow desktop.
test("desktop folder bindings, history, materials and relocation survive restart", { timeout: 300_000 }, async t => {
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
    const sidebar = page.locator('[data-sidebar="sidebar"]');
    assert.doesNotMatch(await sidebar.innerText(), /最近打开/);
    await button(card(page, binding), "编辑").click();
    assert.equal(await checkEditor(page, a.basic.name), binding);
    const titleInput = page.getByPlaceholder("简历名称", { exact: true });
    await titleInput.fill(editedTitle);
    await titleInput.blur();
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
    await openHistory(page);
    await page.locator("[data-history-versions] button").filter({ hasText: "恢复历史" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.waitForFunction(() =>
      document.activeElement === document.querySelector('header button[aria-haspopup="menu"]')
    );
    await back(page);
    await button(original, "更多操作").click();
    await page.getByRole("menuitem", { name: "重命名" }).click();
    const renameDialog = page.getByRole("dialog");
    await renameDialog.getByLabel("简历名称").fill("在卡片上重命名");
    await button(renameDialog, "确认").click();
    await original.getByText("在卡片上重命名", { exact: true }).waitFor();
    assert.equal((await read(moved)).title, "在卡片上重命名");
    const { dialog } = await deleteDialog(page, binding, moved);
    await button(dialog, "删除").click();
    await original.waitFor({ state: "detached" });
    assert.deepEqual(await trashRequests(app), []);
    assert.equal((await read(moved)).basic.name, editedName);
    assert.equal(await readFile(join(moved, material), "utf8"), "嵌套素材");
    await assert.rejects(readdir(source), { code: "ENOENT" });
  });
});
