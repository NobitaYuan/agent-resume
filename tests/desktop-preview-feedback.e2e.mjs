import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { launchDesktop, project } from "./fixtures/desktop-project.mjs";

const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const preview = "[data-preview-scroll-container]";
const file = folder => join(folder, "resume.json");
const read = async folder => JSON.parse(await readFile(file(folder), "utf8"));
const projectEdit = name => ({ op: "update", section: "projects", id: "p", fields: { name } });

// Use the app's real library and its normal notification route. No CLI, test
// preload, additional IPC command or second writer to the profile database.
async function isolate(app, home, profile, pdf) {
  const paths = await app.evaluate(({ app, BrowserWindow, ipcMain, dialog }, pdf) => {
    const hide = win => {
      win.setFocusable(false);
      win.webContents.setBackgroundThrottling(false);
      win.show = () => {};
      win.hide();
    };
    BrowserWindow.getAllWindows().forEach(hide);
    app.on("browser-window-created", (_, win) => {
      hide(win);
      // Inspect the independent print view at the exact point Chromium prints.
      const print = win.webContents.printToPDF.bind(win.webContents);
      win.webContents.printToPDF = async options => {
        ipcMain.printCheck = await win.webContents.executeJavaScript(`(() => {
          const section = document.querySelector('#resume-preview [data-resume-section-id="projects"]');
          return { current: section.textContent.includes("导出版本"),
            animated: section.getAnimations().some(a => a.id === "agent-section-feedback"),
            shadow: getComputedStyle(section).boxShadow };
        })()`);
        return print(options);
      };
    });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: pdf });
    const { join } = process.getBuiltinModule("path");
    const load = process.getBuiltinModule("module").createRequire(join(app.getAppPath(), "package.json"));
    const { ResumeLibrary } = load(app.isPackaged ? "./main/library.cjs" : "./build/desktop/main/library.cjs");
    const open = ResumeLibrary.prototype.open;
    ResumeLibrary.prototype.open = function (...args) {
      ipcMain.previewLibrary = this;
      return open.apply(this, args);
    };
    ipcMain.removeHandler("resume:agent");
    ipcMain.handle("resume:agent", (_, method, bindingId) => {
      if (method === "discover") return { ok: true, value: [] };
      if (method !== "get") throw new Error("Unexpected Agent operation");
      return { ok: true, value: {
        bindingId, revision: 0, provider: null, phase: "idle", toolReady: false,
        models: [], settings: [], messages: [], threads: [],
      } };
    });
    return [process.getBuiltinModule("os").homedir(), app.getPath("userData")];
  }, pdf);
  assert.deepEqual(paths, [home, profile]);
}

async function openResume(app, page, folder, title) {
  await mkdir(folder);
  await writeFile(file(folder), JSON.stringify({
    id: "same-document-id", title, basic: { name: title },
    experience: Array.from({ length: 26 }, (_, i) => ({
      id: "e" + i, company: "虚构企业 " + i, position: "研发", details: "<p>负责产品开发与测试。</p>",
    })),
    projects: [{ id: "p", name: "示例项目" }],
    customData: { "custom-a": [{ id: "a", title: "作品甲" }], "custom-b": [{ id: "b", title: "作品乙" }] },
  }));
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, folder);
  await button(page, "新建简历").click();
  await button(page, "选择文件夹").click();
  await button(page, "打开已有简历").click();
  await page.waitForURL(/workbench\//);
  await page.waitForFunction(selector => {
    const viewport = document.querySelector(selector);
    const section = viewport?.querySelector('[data-resume-section-id="projects"]');
    return section && viewport.scrollTop === 0 && viewport.scrollHeight > viewport.clientHeight &&
      section.getBoundingClientRect().top > viewport.getBoundingClientRect().bottom;
  }, preview);
  return new URL(page.url()).pathname.split("/").at(-1);
}

async function commit(app, id, ...changes) {
  return app.evaluate(async ({ ipcMain }, { id, changes }) => {
    const lib = ipcMain.previewLibrary;
    return lib.agentCommit(await lib.agentTarget(id), { changes }, new AbortController().signal);
  }, { id, changes });
}

async function highlights(page, ...ids) {
  await page.waitForFunction(ids => {
    const sections = Array.from(document.querySelectorAll("#resume-preview [data-resume-section-id]"));
    const active = sections.filter(el => el.getAnimations().some(a => a.id === "agent-section-feedback"));
    return active.length === ids.length && active.every(el => ids.includes(el.dataset.resumeSectionId));
  }, ids);
}

async function expectNoFeedback(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  assert.equal(await page.locator(preview).evaluate(el =>
    el.getAnimations({ subtree: true }).some(a => a.id === "agent-section-feedback")), false);
}

async function checkPrint(app, page, id, path) {
  await button(page.locator("header"), "导出").click();
  const dialog = page.getByRole("dialog");
  await button(dialog, "PDF").waitFor();
  await commit(app, id, projectEdit("导出版本"));
  await highlights(page, "projects");
  await button(dialog, "PDF").click();
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      assert.equal((await readFile(path)).subarray(0, 4).toString(), "%PDF");
      assert.deepEqual(await app.evaluate(({ ipcMain }) => ipcMain.printCheck),
        { current: true, animated: false, shadow: "none" });
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      return;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await delay(100);
    }
  }
  assert.fail("Timed out waiting for PDF");
}

test("only committed Agent changes highlight the active preview and follow until user scroll", { timeout: 120_000 }, async t => {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-feedback-"));
  const home = join(dir, "home"), profile = join(dir, "profile"), pdf = join(dir, "feedback.pdf");
  const a = join(dir, "甲"), b = join(dir, "乙");
  t.after(async () => {
    assert.equal(dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  await mkdir(home);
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
    await isolate(app, home, profile, pdf);
    const page = await app.firstWindow();
    page.setDefaultTimeout(12_000);
    await page.setViewportSize({ width: 1500, height: 740 });
    const first = await openResume(app, page, a, "示例甲");
    const scrollTop = () => page.locator(preview).evaluate(el => el.scrollTop);
    const text = value => page.locator("#resume-preview").getByText(value, { exact: true }).waitFor();

    const external = await read(a);
    external.projects[0].name = "外部改动";
    await writeFile(file(a), JSON.stringify(external));
    await text("外部改动");
    assert.equal((await commit(app, first, projectEdit("外部改动"))).changed, false);
    await assert.rejects(commit(app, first, { ...projectEdit("无效改动"), id: "missing" }), /找不到/);
    await expectNoFeedback(page);
    assert.equal(await scrollTop(), 0);

    // Commit while a manual edit still has the caret and is waiting to save.
    const input = page.getByPlaceholder("请输入姓名", { exact: true });
    await input.fill("手工姓名");
    await commit(app, first, projectEdit("首次提交"));
    await text("首次提交");
    await highlights(page, "projects");
    await page.waitForFunction(selector => {
      const viewport = document.querySelector(selector);
      const section = viewport.querySelector('[data-resume-section-id="projects"]');
      return viewport.scrollTop > 0 && section.getBoundingClientRect().bottom <= viewport.getBoundingClientRect().bottom;
    }, preview);
    assert.equal(await input.evaluate(el => document.activeElement === el), true);
    assert.equal((await read(a)).basic.name, "手工姓名");
    await highlights(page);

    await page.locator(preview).hover();
    await page.mouse.wheel(0, -10000);
    await page.waitForFunction(selector => document.querySelector(selector).scrollTop === 0, preview);
    await commit(app, first, projectEdit("继续编辑"),
      { op: "update", section: "customData.custom-b", id: "b", fields: { title: "新作品" } },
      { op: "update", section: "skillContent", value: "<p>技能示例</p>" });
    await text("继续编辑");
    await highlights(page, "projects", "custom-b", "skills");
    await highlights(page);
    assert.equal(await scrollTop(), 0);
    await checkPrint(app, page, first, pdf);
    assert.doesNotMatch(await readFile(file(a), "utf8"), /agent-section-feedback|agentSections/);

    await page.locator("header").getByText("AgentResume", { exact: true }).click();
    const second = await openResume(app, page, b, "示例乙");
    await commit(app, first, projectEdit("后台写入"));
    await expectNoFeedback(page);
    await text("示例项目");
    assert.equal(await scrollTop(), 0);
    assert.equal((await read(a)).projects[0].name, "后台写入");
    await commit(app, second, projectEdit("另一份简历"));
    await highlights(page, "projects");
    await page.waitForFunction(selector => document.querySelector(selector).scrollTop > 0, preview);
  } finally {
    await app.close();
  }
});
