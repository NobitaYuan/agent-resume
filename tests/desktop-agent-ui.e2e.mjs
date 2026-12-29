import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";

const project = fileURLToPath(new URL("../", import.meta.url));
const dashboard = "agentresume://local/app/dashboard/resumes";
const workbench = /^agentresume:\/\/local\/app\/workbench\/[^/]+$/;
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const panel = page => page.getByRole("complementary", { name: "Agent 对话" });
const composer = page => panel(page).getByRole("textbox", { name: "发送给 Agent" });
const chatHandle = page => page.getByRole("separator", { name: "调整 Agent 对话宽度" });
const chatWidth = page => panel(page).evaluate(element => element.clientWidth);

// Keep the packaged renderer, preload and real resume service. Replace only
// the Agent IPC endpoint, before entering a workbench or discovering any CLI.
async function offlineAgent(app, home, profile) {
  const paths = await app.evaluate(({ app, BrowserWindow, ipcMain }) => {
    const hide = win => {
      win.setFocusable(false);
      win.webContents.setBackgroundThrottling(false);
      win.show = () => {};
      win.hide();
    };
    BrowserWindow.getAllWindows().forEach(hide);
    app.on("browser-window-created", (_, win) => hide(win));
    const fixture = ipcMain.agentFixture = { available: false, calls: [] };
    ipcMain.removeHandler("resume:agent");
    ipcMain.handle("resume:agent", (_, method, ...args) => {
      if (method === "discover") {
        return { ok: true, value: ["codex", "claude"].map(provider => ({
          provider, available: fixture.available,
          detail: fixture.available ? "" : `未找到 ${provider === "codex" ? "Codex" : "Claude Code"}，请安装后重试。`,
        })) };
      }
      if (method === "get") return { ok: true, value: {
        bindingId: args[0], revision: 0, provider: null, phase: "idle",
        toolReady: false, models: [], messages: [],
      } };
      fixture.calls.push([method, ...args]);
      return { ok: true };
    });
    return {
      home: process.getBuiltinModule("os").homedir(), profile: app.getPath("userData"),
      packaged: app.isPackaged,
    };
  });
  assert.deepEqual(paths, { home, profile, packaged: Boolean(process.env.AGENTRESUME_TEST_EXE) });
}

async function blank(page, title) {
  await button(page, "新建简历").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("简历名称", { exact: true }).fill(title);
  await dialog.getByText("空白简历", { exact: true }).click();
  await page.waitForURL(workbench);
  await page.locator("#resume-preview").waitFor();
  return new URL(page.url()).pathname.split("/").at(-1);
}

async function back(page) {
  await page.locator("header").getByText("AgentResume", { exact: true }).click();
  await page.waitForURL(dashboard);
}

async function checkLayout(page, docked) {
  await page.waitForFunction(docked => {
    const viewport = document.querySelector("[data-preview-scroll-container]");
    const paper = document.querySelector("#resume-preview");
    if (!viewport || !paper || !viewport.clientWidth) return false;
    const bounds = viewport.getBoundingClientRect();
    const rect = paper.getBoundingClientRect();
    const chat = document.querySelector('aside[aria-label="Agent 对话"]');
    // Wait for the initial side-panel auto-collapse before measuring the overlay.
    const workspaceWidth = docked && chat ? chat.getBoundingClientRect().left : window.innerWidth;
    return bounds.width > workspaceWidth / 2 &&
      Math.abs(paper.offsetWidth - 794) <= 1 && rect.left >= bounds.left &&
      rect.right <= bounds.right && (!docked || (chat && bounds.right <= chat.getBoundingClientRect().left));
  }, docked);
  return page.locator("[data-preview-scroll-container]").evaluate(el => el.clientWidth);
}

async function resizeChat(page) {
  const handle = chatHandle(page);
  const viewportWidth = await checkLayout(page, true);
  const before = await chatWidth(page);
  const { x, y, height } = await handle.boundingBox();
  const center = y + height / 2;
  await page.mouse.move(x + 0.5, center);
  await page.mouse.down();
  await page.mouse.move(x - 100, center, { steps: 5 });
  await page.mouse.up();
  const wider = await chatWidth(page);
  assert.ok(wider > before + 80, "dragging the separator should widen chat");
  assert.ok(await checkLayout(page, true) < viewportWidth, "the preview should fit the remaining area");
  await handle.press("ArrowRight");
  const adjusted = await chatWidth(page);
  assert.ok(adjusted < wider && adjusted > before, "arrow keys should resize chat in small steps");
  await page.locator('[data-panel-id="edit-panel"] + [role="separator"]').press("ArrowLeft");
  assert.equal(await chatWidth(page), adjusted, "editor resizing must not resize chat");
  await checkLayout(page, true);
  return adjusted;
}

async function exerciseOfflineUI(page, home) {
  await page.setViewportSize({ width: 1440, height: 860 });
  const first = await blank(page, "离线甲");
  const chat = panel(page);
  const input = composer(page);
  await chat.getByText("未找到 Codex，请安装后重试。").waitFor();
  await checkLayout(page, true);
  await input.waitFor();
  assert.ok((await input.boundingBox()).height <= 80, "empty composer must not inherit the resume editor minimum height");
  assert.equal(await button(chat, "连接").isDisabled(), true);
  assert.equal(await button(chat, "选择模型").count(), 0);
  const field = page.getByPlaceholder("请输入姓名", { exact: true });
  await field.fill("合成姓名甲");
  await field.blur();
  await page.locator("#resume-preview").getByText("合成姓名甲", { exact: true }).waitFor();
  await input.fill("草稿甲");
  const preferredWidth = await resizeChat(page);
  await button(chat, "选择 Agent").click();
  await page.getByRole("menuitem", { name: "Claude Code", exact: true }).click();
  await chat.getByText("未找到 Claude Code，请安装后重试。").waitFor();
  assert.equal(await button(chat, "发送").isDisabled(), true);
  await input.press("Enter");
  await button(page, "收起 Agent 对话").click();
  await chat.waitFor({ state: "hidden" });
  assert.equal(await chatHandle(page).count(), 0);
  await button(page, "打开 Agent 对话").click();
  await chat.getByText("未找到 Claude Code，请安装后重试。").waitFor();
  assert.equal(await input.textContent(), "草稿甲");
  assert.equal(await chatWidth(page), preferredWidth, "reopening should restore chat width");
  await back(page);
  const saved = await readFile(join(home, "AgentResume", "离线甲", "resume.json"), "utf8");
  assert.equal(JSON.parse(saved).basic.name, "合成姓名甲");
  assert.doesNotMatch(saved, /草稿甲/);

  await page.setViewportSize({ width: 1024, height: 720 });
  const second = await blank(page, "离线乙");
  await button(page, "打开 Agent 对话").waitFor();
  assert.equal(await chat.count(), 0);
  const width = await checkLayout(page, false);
  await button(page, "打开 Agent 对话").click();
  await chat.getByText("未找到 Codex，请安装后重试。").waitFor();
  assert.equal(await chatHandle(page).count(), 0, "overlay must not expose a docked resize handle");
  assert.equal(await checkLayout(page, false), width, "the overlay must not shrink the preview");
  assert.equal(await input.textContent(), "");
  await input.fill("草稿乙");
  await back(page);
  await page.setViewportSize({ width: 1440, height: 860 });
  await button(page.locator(`[data-resume-id="${first}"]`), "编辑").click();
  await page.waitForURL(workbench);
  await chat.getByText("未找到 Claude Code，请安装后重试。").waitFor();
  assert.equal(await input.textContent(), "草稿甲");
  assert.equal(await field.inputValue(), "合成姓名甲");
  assert.equal(await chatWidth(page), preferredWidth, "other resumes and narrow windows should retain the preferred split");
  return { first, second };
}

async function exerciseEvents(app, page, { first, second }) {
  const chat = panel(page);
  const calls = () => app.evaluate(({ ipcMain }) => ipcMain.agentFixture.calls);
  assert.deepEqual(await calls(), []);
  await app.evaluate(({ ipcMain }) => { ipcMain.agentFixture.available = true; });
  await button(chat, "重新检测").click();
  await button(chat, "发送").click();
  assert.deepEqual(await calls(), [["send", first, "claude", "草稿甲"]]);
  const emit = state => app.evaluate(({ BrowserWindow }, snapshot) => {
    BrowserWindow.getAllWindows()[0].webContents.send("resume:agent-changed", snapshot);
  }, { bindingId: first, provider: "claude", phase: "running", toolReady: true, models: [], ...state });
  const answer = {
    id: "reply", role: "assistant",
    text: "**合成回复** [链接](https://example.invalid) ![图](https://example.invalid/test.png)\n\n<iframe src='about:blank'></iframe>",
  };
  await emit({ revision: 2, messages: [answer] });
  const log = chat.getByRole("log");
  await log.getByText("合成回复", { exact: true }).waitFor();
  assert.equal(await log.locator("img, iframe, a, script").count(), 0);
  assert.equal(await composer(page).textContent(), "");
  await emit({ revision: 1, messages: [] });
  await emit({ bindingId: second, revision: 99, messages: [] });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.match(await log.innerText(), /合成回复/);

  const command = "Select-String -Path ./notes.md -Pattern '示例项目' -Encoding UTF8 | Select-Object -First 10";
  const deniedReason = "合成目录未获授权";
  const tools = [
    { role: "tool", id: "search", text: command, status: "failed" },
    { role: "tool", id: "review", text: "Guardian Review", status: "denied", toolDetail: deniedReason },
    { role: "tool", id: "lookup", text: "读取示例素材", status: "running" },
  ];
  const groups = log.locator("[data-agent-tool-group]");
  const toggle = (index, expanded) => groups.nth(index).getByRole("button", { name: /工具记录/, expanded });
  const rows = groups.first().locator('[data-agent-role="tool"]');
  await emit({
    revision: 3, phase: "permission", messages: [answer, ...tools],
    permission: { id: "approval", title: "合成权限", detail: "仅测试", options: [
      { optionId: "no", name: "本次拒绝", kind: "reject_once" },
    ] },
  });
  await toggle(0, false).waitFor();
  assert.equal(await groups.count(), 1);
  assert.match(await groups.first().innerText(), /失败/);
  assert.ok(!(await log.innerText()).includes(command));
  assert.ok(!(await log.innerText()).includes(deniedReason));
  await button(chat, "本次拒绝").click();
  assert.deepEqual((await calls()).at(-1), ["respond", first, "approval", "no"]);
  await toggle(0, false).click();
  await rows.filter({ hasText: deniedReason }).waitFor();
  assert.equal(await rows.count(), tools.length);

  // The same group gets a final status and another call. A reply starts a
  // separate group whose disclosure state must not follow the first one.
  const updated = [
    answer, tools[0], tools[1], { ...tools[2], status: "interrupted" },
    { role: "tool", id: "pending", text: "检查素材", status: "unconfirmed" },
    { role: "assistant", id: "continue", text: "我再检查其他资料。" },
    { role: "tool", id: "other", text: "读取其他资料", status: "done" },
  ];
  await emit({ revision: 4, messages: updated });
  await toggle(1, false).waitFor();
  assert.equal(await groups.count(), 2);
  assert.equal(await rows.count(), tools.length + 1);
  await toggle(0, true).click();
  await toggle(0, false).waitFor();
  await emit({ revision: 5, messages: [...updated, {
    role: "receipt", id: "result", text: "未保存 · 合成错误", status: "failed",
  }] });
  await log.locator('[data-agent-role="receipt"]').getByText("未保存 · 合成错误").waitFor();
  assert.equal(await log.locator('[data-agent-role="tool"]:visible').count(), 0);
  await button(chat, "停止").click();
  assert.deepEqual((await calls()).at(-1), ["stop", first]);
}

test("offline Agent panel keeps editing, drafts, layout and events isolated", { timeout: 90_000 }, async t => {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-offline-ui-"));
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
    await offlineAgent(app, home, profile);
    const page = await app.firstWindow();
    page.setDefaultTimeout(15_000);
    await page.waitForURL(dashboard);
    await page.route("https://example.invalid/**", route => route.abort());
    await exerciseEvents(app, page, await exerciseOfflineUI(page, home));
  } finally {
    await app.close();
  }
});
