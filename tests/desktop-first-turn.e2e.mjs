import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { launchDesktop, project } from "./fixtures/desktop-project.mjs";

const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const editor = scope => scope.getByRole("textbox", { name: "发送给 Agent" });
const dashboard = "agentresume://local/app/dashboard/resumes";
const official = folder => join(folder, "resume.json");
const read = async folder => JSON.parse(await readFile(official(folder), "utf8"));
const calls = app => app.evaluate(({ ipcMain }) => ipcMain.fixture.sent);
const list = page => page.evaluate(() => window.agentResume.resumes.list());

// Stub just the CLI and system picker. Stage, place, registration, conflict
// handling, editor navigation and autosave all use the shipped application.
async function isolate(app, home, profile) {
  const paths = await app.evaluate(({ app, BrowserWindow, ipcMain }) => {
    const hide = win => {
      win.setFocusable(false);
      win.webContents.setBackgroundThrottling(false);
      win.show = () => {};
      win.hide();
    };
    BrowserWindow.getAllWindows().forEach(hide);
    app.on("browser-window-created", (_, win) => hide(win));
    const fixture = ipcMain.fixture = { available: false, fail: false, sent: [] };
    const states = new Map();
    ipcMain.removeHandler("resume:agent");
    ipcMain.handle("resume:agent", async (_, method, id, ...args) => {
      if (method === "discover") return { ok: true, value: [
        { provider: "codex", available: fixture.available, detail: fixture.available ? "" : "未找到 Codex" },
      ] };
      if (method === "catalog" && fixture.hold) await new Promise(resolve => { fixture.release = resolve; });
      if (method === "catalog") {
        const model = args[0] || "small";
        const models = [
          { id: "small", name: "Demo Small" }, { id: "full", name: "Demo Full" },
          { id: "write", name: "Demo Write" }, { id: "fixed", name: "Demo Fixed" },
        ];
        const settings = [{
          id: "effort", kind: "effort", name: "Effort", value: "low",
          choices: [{ id: "low", name: "Low" }, { id: "high", name: "High" }],
        }];
        if (model === "small") settings.push({
          id: "speed", kind: "speed", name: "Speed", value: "off",
          choices: [{ id: "off", name: "Standard" }, { id: "on", name: "Fast" }],
        });
        if (model !== "fixed") {
          const choices = [{ id: "workspace-write", name: "Workspace write" }];
          if (model !== "write") choices.push({ id: "read-only", name: "Read-only" });
          settings.push({ id: "mode", kind: "permission", name: "Permissions", value: "workspace-write", choices });
        }
        return { ok: true, value: { model, models, settings } };
      }
      if (!states.has(id)) states.set(id, {
        bindingId: id, threadId: "first", provider: null, phase: "idle", revision: 1,
        models: [], settings: [], messages: [], threads: [], toolReady: false,
      });
      const state = states.get(id);
      if (method === "newThread") Object.assign(state, {
        threadId: "another", revision: state.revision + 1, messages: [], provider: args[0],
      });
      if (method === "get" || method === "newThread") return { ok: true, value: state };
      if (method === "send") {
        const [provider, text, threadId, attachments] = args;
        fixture.sent.push([id, ...args]);
        if (fixture.fail) return { ok: false, error: "模拟启动失败" };
        state.revision++;
        state.provider = provider;
        state.messages.push({ id: threadId, role: "user", text, attachments });
        return { ok: true };
      }
      throw new Error("Unexpected offline Agent call: " + method);
    });
    return [process.getBuiltinModule("os").homedir(), app.getPath("userData")];
  });
  assert.deepEqual(paths, [home, profile]);
}

async function choose(app, path) {
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, path);
}

async function drop(target, paths) {
  await target.page().evaluate(() => {
    const input = document.createElement("input");
    Object.assign(input, { id: "fixture-files", type: "file", multiple: true, hidden: true });
    document.body.append(input);
  });
  await target.page().locator("#fixture-files").setInputFiles(paths);
  await target.evaluate(element => {
    const input = document.getElementById("fixture-files");
    const dataTransfer = new DataTransfer();
    for (const file of input.files) dataTransfer.items.add(file);
    input.remove();
    for (const type of ["dragover", "drop"]) {
      element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
    }
  });
}

async function back(page) {
  await page.locator("header").getByText("AgentResume", { exact: true }).click();
  await page.waitForURL(dashboard);
  await editor(page.locator("[data-first-turn]")).waitFor();
}

async function workbench(page) {
  await page.waitForURL(/workbench\//);
  await page.locator("#resume-preview").waitFor();
  return new URL(page.url()).pathname.split("/").at(-1);
}

async function selectReadOnly(page, picker) {
  const permissions = button(picker, "会话权限");
  await permissions.getByText("工作区读写", { exact: true }).waitFor();
  await permissions.click();
  await page.getByRole("menuitemradio", { name: "只读", exact: true }).click();
  await permissions.getByText("只读", { exact: true }).waitFor();
}

async function holdCatalog(app, hold) {
  await app.evaluate(({ ipcMain }, hold) => {
    ipcMain.fixture.hold = hold;
    if (!hold) ipcMain.fixture.release();
  }, hold);
}

test("homepage stages a first message without creating a resume, retries in place and opens the selected binding", { timeout: 240_000 }, async t => {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-first-turn-"));
  const home = join(dir, "home"), profile = join(dir, "profile");
  const parent = join(dir, "模拟桌面"), title = "产品开发", folder = join(parent, title);
  const source = join(dir, "岗位.md"), unavailable = join(dir, "过期附件.md");
  t.after(async () => {
    assert.equal(dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  await Promise.all([mkdir(home), mkdir(parent), writeFile(source, "示例岗位"), writeFile(unavailable, "临时附件")]);
  const original = join(parent, "原有资料.md");
  await writeFile(original, "原有资料保持原位");
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:HOME|USERPROFILE|AGENTRESUME_DEV_ORIGIN|ELECTRON_RUN_AS_NODE|CODEX_.+|CLAUDE_.+)$/i.test(key)) delete env[key];
  }
  const executablePath = process.env.AGENTRESUME_TEST_EXE;
  const app = await launchDesktop({
    executablePath, env: { ...env, HOME: home, USERPROFILE: home },
    args: [...(executablePath ? [] : [project]), "--user-data-dir=" + profile, "--disable-renderer-backgrounding"],
  });
  try {
    await isolate(app, home, profile);
    const page = await app.firstWindow();
    page.setDefaultTimeout(12_000);
    await page.setViewportSize({ width: 1400, height: 850 });
    await page.waitForURL(dashboard);
    const panel = page.locator("[data-first-turn]");
    const message = "请根据岗位要求准备面试问题，先不改简历。";
    const send = button(panel, "发送");
    const location = button(panel, "本次保存位置");
    const dialog = page.getByRole("dialog");
    await editor(panel).fill(message);
    await drop(editor(panel), [source, unavailable]);
    await button(panel, "移除附件 岗位.md").waitFor();
    await panel.getByText(/模型可能在远端处理/).waitFor();
    await send.click();
    await panel.getByRole("alert").getByText(/未找到 Codex/).waitFor();
    await button(panel, "手动新建").waitFor();
    assert.equal(await editor(panel).textContent(), message);
    assert.deepEqual(await list(page), []);
    assert.deepEqual(await calls(app), []);

    const sidebar = page.locator('[data-sidebar="sidebar"]');
    await button(sidebar, "Agent 设置").click();
    await dialog.getByText("codex login", { exact: true }).waitFor();
    await dialog.getByText("claude auth login", { exact: true }).waitFor();
    await dialog.getByText("未检测到", { exact: true }).first().waitFor();
    await app.evaluate(({ ipcMain }) => { ipcMain.fixture.available = true; });
    await button(dialog, "重新检测").click();
    await dialog.getByText("已检测到", { exact: true }).waitFor();
    assert.doesNotMatch(await dialog.innerText(), /已登录|工具已就绪/);
    await button(dialog, "完成").click();
    await button(panel, "移除附件 岗位.md").waitFor();
    assert.equal(await editor(panel).textContent(), message);
    await button(panel, "选择模型").click();
    await button(dialog, "连接 Codex").click();
    await selectReadOnly(page, dialog);
    await button(dialog, "思考强度：高").click();
    await button(dialog, "速度：Fast").click();
    await dialog.getByPlaceholder("搜索模型").fill("full");
    await holdCatalog(app, true);
    await button(dialog, "Demo Full").click();
    await button(dialog, "关闭模型选择").click();
    assert.ok(await send.isDisabled());
    await editor(panel).press("Enter");
    assert.deepEqual(await list(page), []);
    await holdCatalog(app, false);
    await button(panel, "选择模型").click();
    assert.equal(await button(dialog, "Demo Full").getAttribute("aria-pressed"), "true");
    assert.match(await button(dialog, "会话权限").innerText(), /只读/);
    assert.equal(await button(dialog, "思考强度：高").getAttribute("aria-pressed"), "true");
    assert.equal(await button(dialog, "速度：Fast").count(), 0);
    // Neither dropping the permissions setting nor dropping just the
    // read-only choice is allowed to silently restore a writable default.
    for (const name of ["Demo Write", "Demo Fixed"]) {
      const closeEarly = name === "Demo Fixed";
      if (closeEarly) await holdCatalog(app, true);
      await button(dialog, name).click();
      if (closeEarly) {
        await button(dialog, "关闭模型选择").click();
        await holdCatalog(app, false);
        await page.locator("[data-sonner-toast]").filter({ hasText: name }).waitFor();
        await button(panel, "选择模型").click();
      }
      const warning = dialog.getByRole("alert").filter({ hasText: name });
      assert.match(await warning.innerText(), /不支持.*只读.*保留原模型和权限/);
      assert.equal(await button(dialog, "Demo Full").getAttribute("aria-pressed"), "true");
      assert.match(await button(dialog, "会话权限").innerText(), /只读/);
      assert.equal(await button(dialog, "思考强度：高").getAttribute("aria-pressed"), "true");
    }
    assert.deepEqual(await calls(app), []);
    await button(dialog, "关闭模型选择").click();
    await sidebar.getByText("通用设置").click();
    await sidebar.getByText("我的简历").click();
    await page.waitForURL(dashboard);
    await button(panel, "移除附件 岗位.md").waitFor();
    assert.equal(await editor(panel).textContent(), message);
    assert.match(await button(panel, "选择模型").innerText(), /full/i);
    await button(panel, "选择模型").click();
    await button(dialog, "连接 Codex").click();
    assert.equal(await button(dialog, "思考强度：高").getAttribute("aria-pressed"), "true");
    assert.match(await button(dialog, "会话权限").innerText(), /只读/);
    await button(dialog, "关闭模型选择").click();
    await choose(app, parent);
    await button(panel, "模板与保存位置").click();
    await dialog.getByLabel("简历名称", { exact: true }).fill(title);
    await button(dialog, "选择文件夹").click();
    await dialog.getByTitle(parent, { exact: true }).waitFor();
    await dialog.getByText("两栏布局", { exact: true }).click();
    const examples = dialog.getByRole("checkbox", { name: "带示例内容", exact: true });
    assert.equal(await examples.isChecked(), false);
    await dialog.getByText(/虚构信息仅供排版/).waitFor();
    await dialog.getByText("示例姓名", { exact: true }).waitFor();
    await examples.check();
    await button(dialog, "选择此模板").click();
    await dialog.waitFor({ state: "hidden" });
    assert.match(await button(panel, "模板与保存位置").innerText(), /含示例/);
    await location.click();
    await button(dialog, "保存本次设置").click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await location.getAttribute("title"), official(folder));
    assert.deepEqual(await list(page), []);
    await assert.rejects(readFile(official(folder)), { code: "ENOENT" });

    // A failed placement must not send, clear the draft, or create a second copy on retry.
    await unlink(unavailable);
    await send.click();
    await panel.getByText(/重试会沿用本次简历/).waitFor();
    const created = await list(page);
    assert.equal(created.length, 1);
    assert.equal(await editor(panel).textContent(), message);
    assert.deepEqual(await calls(app), []);
    await button(panel, "移除附件 过期附件.md").click();
    await editor(panel).press("Enter");
    const first = await workbench(page);
    assert.equal(first, created[0].bindingId);
    assert.deepEqual(await calls(app), [[first, "codex", message, "first", ["岗位.md"],
      { model: "full", options: { effort: "high", mode: "read-only" } }]]);
    const saved = await read(folder);
    assert.equal(saved.templateId, "modern");
    assert.equal(saved.basic.name, "示例姓名");
    assert.equal(saved.basic.email, "");
    assert.equal(saved.basic.photo, "");
    assert.deepEqual(saved.experience.map(item => item.company), ["示例科技有限公司"]);
    assert.deepEqual(saved.projects.map(item => item.name), ["示例项目"]);
    assert.deepEqual(saved.education.map(item => item.school), ["示例学校"]);
    assert.equal(await readFile(original, "utf8"), "原有资料保持原位");
    assert.equal(await readFile(join(folder, "岗位.md"), "utf8"), await readFile(source, "utf8"));
    await assert.rejects(readFile(official(parent)), { code: "ENOENT" });

    await back(page);
    assert.doesNotMatch(await button(panel, "模板与保存位置").innerText(), /含示例/);
    const defaultFolder = join(home, "AgentResume", "未命名简历");
    assert.equal(await location.getAttribute("title"), official(defaultFolder));
    assert.equal(await editor(panel).textContent(), "");
    await editor(panel).fill("如何准备面试？");
    await send.click();
    const second = await workbench(page);
    assert.notEqual(first, second);
    const blank = await read(defaultFolder);
    assert.equal(blank.basic.name, "");
    assert.deepEqual([blank.projects, blank.experience, blank.education], [[], [], []]);
    assert.deepEqual((await calls(app)).at(-1), [second, "codex", "如何准备面试？", "first"]);

    await back(page);
    await choose(app, folder);
    await location.click();
    await button(dialog, "选择文件夹").click();
    await button(dialog, "打开已有简历").click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await location.getAttribute("title"), official(folder));
    await editor(panel).fill("继续讨论");
    await choose(app, join(folder, "岗位.md"));
    await button(panel, "添加附件").click();
    await page.getByRole("menuitem", { name: "添加文件", exact: true }).click();
    await button(panel, "移除附件 岗位.md").waitFor();
    await button(panel, "选择模型").click();
    await button(dialog, "连接 Codex").click();
    await button(dialog, "Demo Full").click();
    await dialog.getByRole("button", { name: "Demo Full", pressed: true }).waitFor();
    await selectReadOnly(page, dialog);
    await button(dialog, "关闭模型选择").click();
    await app.evaluate(({ ipcMain }) => { ipcMain.fixture.fail = true; });
    await send.click();
    assert.equal(await workbench(page), first);
    const attempted = [first, "codex", "继续讨论", "another", ["岗位.md"],
      { model: "full", options: { mode: "read-only" } }];
    assert.deepEqual((await calls(app)).at(-1), attempted);
    const chat = page.getByRole("complementary", { name: "Agent 对话" });
    await chat.getByText("模拟启动失败", { exact: true }).waitFor();
    assert.equal(await editor(chat).textContent(), "继续讨论");
    await button(chat, "移除附件 岗位.md").waitFor();
    await app.evaluate(({ ipcMain }) => { ipcMain.fixture.fail = false; });
    await button(chat, "发送").click();
    await button(chat, "移除附件 岗位.md").waitFor({ state: "detached" });
    assert.deepEqual((await calls(app)).slice(2), [attempted, attempted]);
    assert.equal((await list(page)).length, 2);
    assert.deepEqual(await read(folder), saved);

    // The import dialog uses its own preferences. It must pass the explicit
    // permission through to the real send IPC, too.
    await back(page);
    await button(page, "选择导入位置").click();
    const form = page.getByRole("dialog", { name: "导入简历", exact: true });
    await button(form, "粘贴 Markdown").click();
    await form.getByLabel("Markdown 原文").fill("# 虚构原文");
    await form.getByLabel("简历名称", { exact: true }).fill("权限测试");
    await button(form, "选择模型").click();
    const picker = page.getByRole("dialog", { name: "模型与参数", exact: true });
    await button(picker, "连接 Codex").click();
    await selectReadOnly(page, picker);
    await button(picker, "Demo Full").click();
    await picker.getByRole("button", { name: "Demo Full", pressed: true }).waitFor();
    assert.match(await button(picker, "会话权限").innerText(), /只读/);
    await button(picker, "关闭模型选择").click();
    await button(form, "开始导入").click();
    const imported = await workbench(page);
    const request = (await calls(app)).at(-1);
    assert.equal(request[0], imported);
    assert.match(request[2], /按原文导入/);
    assert.deepEqual(request.slice(4), [["简历原文.md"], { model: "full", options: { mode: "read-only" } }]);
    const pending = await read(join(home, "AgentResume", "权限测试"));
    assert.equal(pending.basic.name, "");
    assert.deepEqual([pending.experience, pending.projects, pending.education], [[], [], []]);

    await back(page);
    await button(page, "新建简历").click();
    await dialog.getByLabel("简历名称", { exact: true }).fill("手动排版");
    await dialog.getByText("两栏布局", { exact: true }).click();
    assert.equal(await examples.isChecked(), false);
    await examples.check();
    await button(dialog, "就用这个模板开始").click();
    await workbench(page);
    const manual = await read(join(home, "AgentResume", "手动排版"));
    assert.equal(manual.basic.name, "示例姓名");
    assert.equal(manual.templateId, saved.templateId);
    assert.deepEqual(manual.projects, saved.projects);
    assert.equal((await calls(app)).length, 5);
  } finally {
    await app.close();
  }
});
