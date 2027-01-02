import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { launchDesktop, project } from "./fixtures/desktop-project.mjs";
import { documentPdf } from "./fixtures/document-pdf.mjs";

const dashboard = "agentresume://local/app/dashboard/resumes";
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const chat = page => page.getByRole("complementary", { name: "Agent 对话" });
const calls = app => app.evaluate(({ ipcMain }) => ipcMain.importCalls);

// Replace only the native picker and Agent. Staging, local copies, templates,
// navigation, preview and the on-disk resume all use the desktop implementation.
async function installFixture(app, input) {
  return app.evaluate(({ app, BrowserWindow, dialog, ipcMain }, { choices, original, target }) => {
    const hide = win => {
      win.setFocusable(false);
      win.webContents.setBackgroundThrottling(false);
      win.show = () => {};
      win.hide();
    };
    BrowserWindow.getAllWindows().forEach(hide);
    app.on("browser-window-created", (_, win) => hide(win));
    dialog.showOpenDialog = async (_, options) => {
      if (!choices.length || options.filters?.[0]?.name !== "PDF / Markdown") throw new Error("Unexpected picker");
      return { canceled: false, filePaths: [choices.shift()] };
    };
    const log = ipcMain.importCalls = { sends: [], queries: [], imports: [] };
    const states = new Map();
    const ok = value => ({ ok: true, value });
    ipcMain.removeHandler("resume:agent");
    ipcMain.handle("resume:agent", (_, method, bindingId, ...args) => {
      if (method === "discover") return ok([{ provider: "codex", available: true, detail: "" }]);
      if (method === "catalog") return ok({ settings: [], models: [] });
      if (!states.has(bindingId)) {
        const thread = { id: "first-" + bindingId, provider: "codex", phase: "idle", title: "导入简历", updatedAt: Date.now() };
        states.set(bindingId, {
          bindingId, provider: "codex", phase: "idle", threads: [thread], threadId: thread.id, revision: 1,
          toolReady: false, settings: [], models: [], messages: [],
        });
      }
      const state = states.get(bindingId);
      if (method === "get") return ok(state);
      if (method === "send") {
        const [provider, text, threadId, attachments] = args;
        log.sends.push({ bindingId, provider, text, threadId, attachments });
        state.messages.push({ id: "prompt", role: "user", text, provider, attachments });
        state.revision++;
        return ok();
      }
      if (method === "externalChats") {
        const [query, cursor] = args;
        log.queries.push([bindingId, query, cursor ?? null]);
        const row = { title: "性能优化讨论", token: "selected", directory: original, updatedAt: Date.now() };
        if (!query) return ok({ target, chats: [{ ...row, title: "首次讨论", token: "other" }] });
        return ok(cursor === "next" ? { target, chats: [row] } : { target, chats: [], cursor: "next" });
      }
      if (method === "importChat") {
        log.imports.push([bindingId, ...args]);
        state.threadId = "imported";
        state.threads.push({ ...state.threads[0], id: state.threadId, title: "性能优化讨论" });
        state.messages = [
          { id: "q", role: "user", provider: "codex", text: "如何描述性能优化？" },
          { id: "a", role: "assistant", provider: "codex", text: "记录同一数据量下的查询耗时。" },
        ];
        state.revision++;
        return ok(state);
      }
      throw new Error("Unexpected offline Agent call: " + method);
    });
    return [process.getBuiltinModule("os").homedir(), app.getPath("userData"), app.isPackaged];
  }, input);
}

async function importDocument(page, app, home, item, count) {
  await button(page, "选择导入位置").click();
  const form = page.getByRole("dialog", { name: "导入简历", exact: true });
  await button(form, item.paste ? "粘贴 Markdown" : "PDF / Markdown").click();
  const submit = button(form, "开始导入");
  assert.equal(await submit.isDisabled(), true);
  const title = form.getByLabel("简历名称", { exact: true });
  if (item.paste) {
    await form.getByLabel("Markdown 原文").fill(item.content);
    await title.fill(item.title);
  } else {
    await button(form, "选择文档").click();
    await button(form, item.file).waitFor();
    assert.equal(await title.inputValue(), item.title);
  }
  const templateId = await form.getByRole("combobox", { name: "简历模板", exact: true }).inputValue();
  assert.ok(templateId);
  assert.equal((await calls(app)).sends.length, count - 1);
  await submit.click();
  await page.waitForURL(/^agentresume:\/\/local\/app\/workbench\/[^/]+$/);
  await page.locator("#resume-preview").waitFor();
  await chat(page).getByRole("textbox", { name: "发送给 Agent" }).waitFor();

  const id = new URL(page.url()).pathname.split("/").at(-1);
  const { sends } = await calls(app);
  assert.equal(sends.length, count);
  const { text, ...request } = sends.at(-1);
  assert.deepEqual(request, { bindingId: id, provider: "codex", threadId: "first-" + id, attachments: [item.file] });
  assert.equal(typeof text, "string");
  assert.match(text, /按原文导入/);
  assert.match(text, /import-resume/);
  assert.ok(!text.includes(home) && !text.includes("虚构原文"), "the request should reference the attachment");
  await chat(page).getByText(text, { exact: true }).waitFor();

  const root = join(home, "AgentResume", item.title);
  const bytes = Buffer.from(item.content);
  assert.deepEqual(await readFile(join(root, item.file)), bytes);
  if (!item.paste) assert.deepEqual(await readFile(join(home, item.file)), bytes);
  const resume = JSON.parse(await readFile(join(root, "resume.json"), "utf8"));
  assert.equal(resume.title, item.title);
  assert.equal(resume.templateId, templateId);
  assert.equal(resume.basic.name, "");
  for (const key of ["experience", "education", "projects"]) assert.deepEqual(resume[key], []);
  return id;
}

async function importChat(page, app, id, original, target) {
  assert.deepEqual((await calls(app)).queries, []);
  await button(chat(page), "历史会话").click();
  await button(page, "导入 Codex 会话").click();
  const dialog = page.getByRole("dialog", { name: "导入 Codex 会话", exact: true });
  const confirm = button(dialog, "在当前简历中继续");
  await dialog.getByText("首次讨论", { exact: true }).waitFor();
  assert.equal(await confirm.isDisabled(), true);
  await dialog.getByRole("searchbox", { name: "搜索 Codex 会话" }).fill("性能");
  await button(dialog, "搜索").click();
  await button(dialog, "下一页").click();
  await dialog.getByText("性能优化讨论", { exact: true }).click();
  const summary = dialog.locator("dl");
  for (const text of ["原目录", original, "当前简历", target]) await summary.getByText(text, { exact: true }).waitFor();
  const { queries, imports } = await calls(app);
  assert.deepEqual(queries, [[id, "", null], [id, "性能", null], [id, "性能", "next"]]);
  assert.deepEqual(imports, []);
  await confirm.click();
  await dialog.waitFor({ state: "hidden" });
  await chat(page).getByText("记录同一数据量下的查询耗时。", { exact: true }).waitFor();
  assert.deepEqual((await calls(app)).imports, [[id, "selected"]]);
}

test("desktop PDF and Markdown imports start independent blank resumes and Codex chat import requires confirmation",
  { timeout: 120_000 }, async t => {
    const temp = await realpath(tmpdir());
    const dir = await mkdtemp(join(temp, "agentresume-import-ui-"));
    const home = join(dir, "home");
    const profile = join(dir, "profile");
    t.after(async () => {
      assert.equal(dirname(dir), temp);
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    });
    await mkdir(home);
    const items = [
      { title: "数据分析", file: "数据分析.md", content: "# 虚构原文\n\n分析使用数据。\n" },
      { title: "研发", file: "研发.pdf", content: documentPdf(["虚构原文"]) },
      { title: "粘贴导入", file: "简历原文.md", paste: true, content: "# 虚构原文\n\n**保留格式** 与日期。\n" },
    ];
    const choices = [];
    for (const item of items.filter(item => !item.paste)) {
      choices.push(join(home, item.file));
      await writeFile(choices.at(-1), item.content);
    }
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
      const original = join(home, "虚构项目目录");
      const target = join(home, "AgentResume", items.at(-1).title);
      const paths = await installFixture(app, { choices, original, target });
      assert.deepEqual(paths, [home, profile, Boolean(executablePath)]);
      const page = await app.firstWindow();
      page.setDefaultTimeout(15_000);
      const ids = [];
      for (const item of items) {
        if (ids.length) await page.locator("header").getByText("AgentResume", { exact: true }).click();
        await page.waitForURL(dashboard);
        ids.push(await importDocument(page, app, home, item, ids.length + 1));
      }
      assert.equal(new Set(ids).size, items.length);
      assert.deepEqual((await readdir(join(home, "AgentResume"))).sort(), items.map(item => item.title).sort());
      const before = await readFile(join(target, "resume.json"));
      await importChat(page, app, ids.at(-1), original, target);
      assert.equal((await calls(app)).sends.length, items.length, "importing history must not send a message");
      assert.deepEqual(await readFile(join(target, "resume.json")), before);
    } finally {
      await app.close();
    }
  });
