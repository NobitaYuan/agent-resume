import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";

const project = fileURLToPath(new URL("../", import.meta.url));
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const toolbarSelector = '[role="toolbar"][aria-label="简历工具栏"]';
const viewportSelector = "[data-preview-scroll-container]";

// Exercise the real renderer and local files without discovering or launching a CLI.
async function isolateAgent(app, home, profile) {
  const paths = await app.evaluate(({ app, BrowserWindow, ipcMain }) => {
    const hide = win => {
      win.setFocusable(false);
      win.webContents.setBackgroundThrottling(false);
      win.show = () => {};
      win.hide();
    };
    BrowserWindow.getAllWindows().forEach(hide);
    app.on("browser-window-created", (_, win) => hide(win));
    ipcMain.removeHandler("resume:agent");
    ipcMain.handle("resume:agent", (_, method, bindingId) => {
      if (method === "discover") return { ok: true, value: [] };
      if (method === "get") return { ok: true, value: {
        bindingId, revision: 0, provider: null, phase: "idle",
        toolReady: false, models: [], messages: [],
      } };
      return { ok: false, error: "测试中未启用 Agent" };
    });
    return [process.getBuiltinModule("os").homedir(), app.getPath("userData")];
  });
  assert.deepEqual(paths, [home, profile]);
}

async function openResume(page) {
  await page.setViewportSize({ width: 1500, height: 740 });
  await page.waitForURL("agentresume://local/app/dashboard/resumes");
  await button(page, "新建简历").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("简历名称", { exact: true }).fill("悬浮工具栏测试");
  await dialog.getByText("空白简历", { exact: true }).click();
  await page.getByRole("complementary", { name: "Agent 对话" }).waitFor();
  await page.waitForFunction(selector => {
    const viewport = document.querySelector(selector);
    const paper = viewport?.querySelector("[data-resume-paper]");
    return paper && viewport.scrollHeight > viewport.clientHeight + 100 &&
      paper.getBoundingClientRect().width <= viewport.clientWidth &&
      !document.querySelector('[data-panel-id="side-panel"]');
  }, viewportSelector);
}

// Playwright treats opacity: 0 as visible. Check the actual fade and hit testing,
// while also allowing an implementation that unmounts the toolbar on leave.
async function expectHidden(page) {
  await page.waitForFunction(selector => {
    const bar = document.querySelector(selector);
    if (!bar) return true;
    if (bar.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const rect = bar.getBoundingClientRect();
    return !bar.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
  }, toolbarSelector);
}

async function hoverPaper(page) {
  // A panel transition can replace the preview between two locator reads.
  // Sample both rectangles on one frame and require the pointer to hit paper.
  const point = await page.waitForFunction(selector => {
    const viewport = document.querySelector(selector);
    const paper = viewport?.querySelector("[data-resume-paper]");
    if (!paper) return false;
    const frame = viewport.getBoundingClientRect();
    const sheet = paper.getBoundingClientRect();
    if (!frame.height || !frame.width || !sheet.width || !sheet.height) return false;
    const x = sheet.left + sheet.width / 2;
    const y = frame.top + frame.height / 3;
    return paper.contains(document.elementFromPoint(x, y)) && { x, y };
  }, viewportSelector);
  const { x, y } = await point.jsonValue();
  await point.dispose();
  await page.mouse.move(x, y);
  await page.waitForFunction(selector => {
    const bar = document.querySelector(selector);
    return bar?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      getComputedStyle(bar).pointerEvents !== "none" && !bar.getAnimations().length;
  }, toolbarSelector);
}

async function checkPosition(page) {
  const viewport = await page.locator(viewportSelector).boundingBox();
  const paper = await page.locator("[data-resume-paper]").boundingBox();
  const bar = await page.locator(toolbarSelector).boundingBox();
  const gap = Math.min(viewport.y + viewport.height, paper.y + paper.height) - bar.y - bar.height;
  assert.ok(gap >= -1 && gap <= 40, "toolbar should sit at the bottom of the visible paper");
  assert.ok(Math.abs(bar.x + bar.width / 2 - paper.x - paper.width / 2) < 3,
    "toolbar should stay centered on the paper");
  assert.ok(bar.x >= paper.x && bar.x + bar.width <= paper.x + paper.width, "toolbar should fit the paper");
  return bar;
}

async function exerciseToolbar(page) {
  const toolbar = page.getByRole("toolbar", { name: "简历工具栏" });
  const chat = page.getByRole("complementary", { name: "Agent 对话" });
  const editor = page.locator('[data-panel-id="edit-panel"]');
  const viewport = page.locator(viewportSelector);
  const restore = button(page.locator("header"), "展开预览");
  await editor.hover();
  await expectHidden(page);
  await hoverPaper(page);
  for (const name of ["模板", "单页", "复制", "栏目", "编辑", "预览"]) {
    await button(toolbar, name).waitFor();
  }
  const initial = await checkPosition(page);
  // The gray margin belongs to the preview scroll container, but not the paper.
  const paper = await page.locator("[data-resume-paper]").boundingBox();
  await page.mouse.move(paper.x + paper.width / 2, paper.y - 6);
  await expectHidden(page);
  const hitsPaper = await page.evaluate(({ x, y, width, height }) =>
    !!document.elementFromPoint(x + width / 2, y + height / 2)?.closest("[data-resume-paper]"), initial);
  assert.ok(hitsPaper, "the hidden toolbar must leave the paper underneath clickable");

  await hoverPaper(page);
  await page.mouse.wheel(0, 120);
  await page.waitForFunction(selector => document.querySelector(selector).scrollTop > 50, viewportSelector);
  const scrolled = await checkPosition(page);
  assert.ok(Math.abs(scrolled.y - initial.y) < 2, "toolbar must not scroll with the document");
  await button(toolbar, "单页").hover();
  const preview = page.locator("#resume-preview");
  const previous = await preview.getAttribute("data-auto-one-page");
  await button(toolbar, "单页").click();
  await page.locator(`#resume-preview[data-auto-one-page="${previous !== "true"}"]`).waitFor();
  await chat.hover();
  await expectHidden(page);

  const separator = page.getByRole("separator", { name: "调整 Agent 对话宽度" });
  const { x, y, height } = await separator.boundingBox();
  const before = await viewport.boundingBox();
  await page.mouse.move(x + 0.5, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x - 90, y + height / 2, { steps: 5 });
  await page.mouse.up();
  assert.ok((await viewport.boundingBox()).width < before.width, "dragging chat should resize the preview");
  await hoverPaper(page);
  await checkPosition(page);

  for (const [action, title] of [["模板", "切换模板"], ["复制", "复制简历"]]) {
    await hoverPaper(page);
    await button(toolbar, action).click();
    const dialog = page.getByRole("dialog", { name: title });
    await dialog.hover();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await editor.hover();
    await expectHidden(page);
  }

  const sections = page.locator('[data-panel-id="side-panel"]');
  await hoverPaper(page);
  await button(toolbar, "栏目").click();
  await sections.waitFor();
  await hoverPaper(page);
  // Near an exact vertical fit, adding a scrollbar must not shrink the sheet
  // just enough to remove that same scrollbar on the next frame.
  const widths = await page.locator("[data-resume-paper]").evaluate(async paper => {
    const samples = [];
    for (let i = 0; i < 4; i++) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      samples.push(paper.getBoundingClientRect().width);
    }
    return samples;
  });
  assert.equal(new Set(widths).size, 1, "paper width should stay stable after expanding sections");
  await button(toolbar, "栏目").click();
  await sections.waitFor({ state: "hidden" });
  await hoverPaper(page);
  await button(toolbar, "编辑").click();
  await editor.waitFor({ state: "hidden" });

  // With both left panels closed, hiding the preview must not leave a blank workbench.
  await hoverPaper(page);
  await button(toolbar, "预览").click();
  await viewport.waitFor({ state: "hidden" });
  await editor.waitFor();
  await expectHidden(page);
  await restore.click();
  await viewport.waitFor();
  await restore.waitFor({ state: "hidden" });
  await expectHidden(page);
  await hoverPaper(page);
  await checkPosition(page);

  // On a tall display the gray area below a short resume is outside the hit target.
  await page.setViewportSize({ width: 1500, height: 1300 });
  await page.waitForFunction(selector => {
    const frame = document.querySelector(selector).getBoundingClientRect();
    return frame.bottom > document.querySelector("[data-resume-paper]").getBoundingClientRect().bottom + 60;
  }, viewportSelector);
  await hoverPaper(page);
  await checkPosition(page);
  const short = await page.locator("[data-resume-paper]").boundingBox();
  await page.mouse.move(short.x + short.width / 2, short.y + short.height + 20);
  await expectHidden(page);
}

test("desktop preview toolbar follows paper hover and stays inside the visible preview", { timeout: 150_000 }, async t => {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-toolbar-"));
  const home = join(dir, "home");
  const profile = join(dir, "profile");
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
  const app = await electron.launch({
    executablePath, env: { ...env, HOME: home, USERPROFILE: home },
    args: [...(executablePath ? [] : [project]), `--user-data-dir=${profile}`, "--disable-renderer-backgrounding"],
  });
  try {
    await isolateAgent(app, home, profile);
    const page = await app.firstWindow();
    page.setDefaultTimeout(10_000);
    await openResume(page);
    await exerciseToolbar(page);
  } finally {
    await app.close();
  }
});
