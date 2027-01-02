import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { launchDesktop, project } from "./fixtures/desktop-project.mjs";
import { AgentHistory } from "../build/desktop/main/agent-history.cjs";

const title = "离线会话测试";
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const chat = page => page.getByRole("complementary", { name: "Agent 对话" });
const input = page => chat(page).getByRole("textbox", { name: "发送给 Agent" });
const snapshot = (page, id) => page.evaluate(id => window.agentResume.agent.get(id), id);
const row = (dialog, id) => dialog.locator(`[data-agent-thread-id="${id}"]`);

async function withDesktop(home, profile, check) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:HOME|USERPROFILE|AGENTRESUME_DEV_ORIGIN|ELECTRON_RUN_AS_NODE|CODEX_.+|CLAUDE_.+)$/i.test(key)) delete env[key];
  }
  const executablePath = process.env.AGENTRESUME_TEST_EXE;
  const app = await launchDesktop({
    executablePath, env: { ...env, HOME: home, USERPROFILE: home },
    args: [...(executablePath ? [] : [project]), `--user-data-dir=${profile}`, "--disable-renderer-backgrounding"],
  });
  try {
    const paths = await app.evaluate(({ app, BrowserWindow }) => {
      const hide = win => {
        win.setFocusable(false);
        win.webContents.setBackgroundThrottling(false);
        win.show = () => {};
        win.hide();
      };
      BrowserWindow.getAllWindows().forEach(hide);
      app.on("browser-window-created", (_, win) => hide(win));
      return [process.getBuiltinModule("os").homedir(), app.getPath("userData")];
    });
    assert.deepEqual(paths, [home, profile]);
    const page = await app.firstWindow();
    page.setDefaultTimeout(15_000);
    await page.setViewportSize({ width: 1440, height: 850 });
    await page.waitForURL("agentresume://local/app/dashboard/resumes");
    return await check(app, page);
  } finally {
    await app.close();
  }
}

async function expectDraft(page, text) {
  await page.waitForFunction(expected =>
    document.querySelector("[data-agent-composer]")?.textContent === expected, text, { polling: 50 });
}

async function openHistory(page, active) {
  await button(chat(page), "历史会话").click();
  const dialog = page.getByRole("dialog", { name: "历史会话", exact: true });
  await row(dialog, active).waitFor();
  const selected = dialog.locator('[data-agent-thread-id][aria-current="true"]');
  assert.equal(await selected.getAttribute("data-agent-thread-id"), active);
  assert.equal(await dialog.locator("[data-agent-thread-id]").count(), 2);
  return dialog;
}

async function createThreads(_app, page) {
  await button(page, "新建简历").click();
  const form = page.getByRole("dialog");
  await form.getByLabel("简历名称", { exact: true }).fill(title);
  await form.getByText("空白简历", { exact: true }).click();
  await chat(page).getByRole("button", { name: "新对话", disabled: false }).waitFor();
  const id = new URL(page.url()).pathname.split("/").at(-1);
  const { threadId: first } = await snapshot(page, id);
  assert.ok(first);
  await input(page).fill("草稿甲");
  await expectDraft(page, "草稿甲");
  await button(chat(page), "新对话").click();
  await expectDraft(page, "");
  const { threadId: second } = await snapshot(page, id);
  assert.ok(second && first !== second);
  await input(page).fill("草稿乙");
  for (const [active, target, draft] of [[second, first, "草稿甲"], [first, second, "草稿乙"]]) {
    const dialog = await openHistory(page, active);
    await row(dialog, target).click();
    await dialog.waitFor({ state: "hidden" });
    await expectDraft(page, draft);
    const state = await snapshot(page, id);
    assert.equal(state.threadId, target);
    assert.equal(state.phase, "idle");
    assert.equal(state.messages.length, 0, "switching must not submit a draft");
  }
  return { id, first, second };
}

// Replace the Agent endpoint before testing any action that could start a CLI.
// The connection failure has no pending user request, so neither action should send a prompt.
async function checkRecovery(app, page, state) {
  await button(page, "收起 Agent 对话").click();
  await chat(page).waitFor({ state: "hidden" });
  await app.evaluate(({ ipcMain }, state) => {
    const calls = ipcMain.threadCalls = [];
    const current = {
      ...state, provider: "codex", phase: "error", resumeFailed: true, error: "模拟原生会话失效",
    };
    ipcMain.removeHandler("resume:agent");
    ipcMain.handle("resume:agent", (event, method, ...args) => {
      if (method === "discover") return { ok: true, value: [{ provider: "codex", available: true, detail: "" }] };
      if (method === "get") return { ok: true, value: current };
      calls.push([method, ...args]);
      if (method === "stop") {
        Object.assign(current, { phase: "idle", toolReady: false, revision: current.revision + 1 });
        event.sender.send("resume:agent-changed", current);
        return { ok: true };
      }
      if (method !== "connect") return { ok: false, error: "测试未允许此操作" };
      const [, , fresh] = args;
      if (fresh) Object.assign(current, { phase: "ready", toolReady: true, resumeFailed: false, error: undefined });
      else current.error = "模拟重试失败";
      current.revision++;
      event.sender.send("resume:agent-changed", current);
      return { ok: true };
    });
  }, state);
  await button(page, "打开 Agent 对话").click();
  await chat(page).getByText("模拟原生会话失效", { exact: true }).waitFor();
  await input(page).fill("保留待发送内容");
  await button(chat(page), "重试").click();
  const failed = chat(page).getByText("模拟重试失败", { exact: true });
  await failed.waitFor();
  await button(chat(page), "依据历史继续").click();
  await failed.waitFor({ state: "hidden" });
  await expectDraft(page, "保留待发送内容");
  await button(chat(page), "已连接").click();
  await page.getByRole("menuitem", { name: "断开连接" }).click();
  await button(chat(page), "重新连接").waitFor();
  await expectDraft(page, "保留待发送内容");
  const calls = await app.evaluate(({ ipcMain }) => ipcMain.threadCalls);
  assert.deepEqual(calls, [
    ...[false, true].map(fresh => ["connect", state.bindingId, "codex", fresh, state.threadId]),
    ["stop", state.bindingId, state.threadId],
  ]);
}

test("desktop chat isolates drafts, reopens local threads and targets recovery at the selected thread", { timeout: 120_000 }, async t => {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-threads-"));
  const home = join(dir, "home");
  const profile = join(dir, "profile");
  t.after(async () => {
    assert.equal(dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  await mkdir(home);
  const { id, first, second } = await withDesktop(home, profile, createThreads);
  const file = join(home, "AgentResume", title, "resume.json");
  const saved = await readFile(file, "utf8");
  assert.doesNotMatch(saved, /草稿甲|草稿乙/);

  // Seed short local messages only while Electron is stopped. All UI navigation,
  // persisted selection and history queries use the real bridge and SQLite store.
  const firstTitle = "精简项目经历";
  const secondTitle = "准备技术面试";
  const history = new AgentHistory(join(profile, "resumes.sqlite"));
  try {
    for (const [thread, text] of [[second, secondTitle], [first, firstTitle]]) {
      history.write(id, "codex", { id: randomUUID(), role: "user", text }, thread);
    }
    history.write(id, "codex", {
      id: randomUUID(), role: "user", text: "上次连接中断", status: "pending", attachments: ["岗位.md"],
      unsentDefaults: { model: "offline-model", options: { mode: "read-only" } },
    }, second);
  } finally {
    history.close();
  }
  await withDesktop(home, profile, async (app, page) => {
    await button(page.locator(`[data-resume-id="${id}"]`), "编辑").click();
    const timeline = chat(page).getByRole("log");
    await timeline.getByText(secondTitle, { exact: true }).waitFor();
    await timeline.getByText("未发送", { exact: true }).waitFor();
    await expectDraft(page, "");
    await button(chat(page), "恢复未发送的消息到输入框").click();
    await expectDraft(page, "上次连接中断");
    await button(chat(page), "移除附件 岗位.md").waitFor();
    assert.equal((await snapshot(page, id)).phase, "idle");
    assert.equal((await snapshot(page, id)).messages.length, 2);
    assert.equal(await timeline.getByText(firstTitle, { exact: true }).count(), 0);
    const dialog = await openHistory(page, second);
    await dialog.getByRole("searchbox", { name: "搜索会话" }).fill("项目");
    await row(dialog, second).waitFor({ state: "hidden" });
    await row(dialog, first).getByText(firstTitle, { exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await timeline.getByText(firstTitle, { exact: true }).waitFor();
    assert.equal(await timeline.getByText(secondTitle, { exact: true }).count(), 0);
    const selected = await snapshot(page, id);
    assert.equal(selected.threadId, first);
    assert.equal(selected.phase, "idle");
    await checkRecovery(app, page, selected);
  });
  assert.equal(await readFile(file, "utf8"), saved, "thread actions must not rewrite the resume");
});
