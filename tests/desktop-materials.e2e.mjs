import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { launchDesktop, project } from "./fixtures/desktop-project.mjs";

const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const title = "产品研发工程师";

// Keep the real preload, directory watcher and material operations. No CLI is started.
async function installAgentFixture(app, home, profile) {
  const paths = await app.evaluate(({ app, BrowserWindow, ipcMain }) => {
    const hide = win => {
      win.setFocusable(false);
      win.webContents.setBackgroundThrottling(false);
      win.show = () => {};
      win.hide();
    };
    BrowserWindow.getAllWindows().forEach(hide);
    app.on("browser-window-created", (_, win) => hide(win));

    const sends = ipcMain.materialSends = [];
    const current = {
      provider: "codex", threadId: "first", revision: 1, phase: "idle",
      toolReady: false, settings: [], models: [], messages: [],
      threads: [{ id: "first", provider: "codex", title: "项目经历", phase: "idle", updatedAt: Date.now() }],
    };
    ipcMain.removeHandler("resume:agent");
    ipcMain.handle("resume:agent", (event, method, bindingId, ...args) => {
      if (method === "discover") return {
        ok: true, value: ["codex", "claude"].map(provider => ({ provider, available: true, detail: "" })),
      };
      if (method === "connect") {
        const [provider] = args;
        const commands = provider === "codex"
          ? [{ prefix: "$", name: "project-analysis", description: "分析项目" }]
          : [{ prefix: "/", name: "project:review", description: "检查项目", hint: "项目名" }];
        Object.assign(current, { provider, commands, phase: "ready", revision: current.revision + 1 });
        event.sender.send("resume:agent-changed", { bindingId, ...current });
        return { ok: true };
      }
      if (method === "send") {
        sends.push([bindingId, ...args]);
        return { ok: true };
      }
      if (method === "newThread") {
        current.threadId = "second";
        current.threads.push({ ...current.threads[0], id: "second", title: "旧简历" });
        current.revision++;
      } else if (method === "selectThread") {
        current.threadId = args[0];
        current.revision++;
      } else if (method !== "get") throw new Error("Unexpected offline Agent call: " + method);
      return { ok: true, value: { ...current, bindingId } };
    });
    return [process.getBuiltinModule("os").homedir(), app.getPath("userData"), app.isPackaged];
  });
  assert.deepEqual(paths, [home, profile, Boolean(process.env.AGENTRESUME_TEST_EXE)]);
}

// Electron's webUtils needs a disk-backed File. A synthetic File has no local path.
async function dropFile(target, path) {
  const page = target.page();
  await page.evaluate(() => {
    const input = document.createElement("input");
    input.id = "fixture-file";
    input.type = "file";
    input.hidden = true;
    document.body.append(input);
  });
  await page.locator("#fixture-file").setInputFiles(path);
  await target.evaluate(node => {
    const input = document.getElementById("fixture-file");
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(input.files[0]);
    input.remove();
    for (const type of ["dragenter", "dragover", "drop"]) {
      node.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    }
  });
}

async function waitForPaint(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function checkCommandSuggestions(page, chat, editor) {
  const skill = chat.getByRole("option").filter({ hasText: "$project-analysis" });
  const command = chat.getByRole("option").filter({ hasText: "/project:review" });
  async function switchProvider(name, query, previous) {
    await button(chat, "选择 Agent").click();
    await page.getByRole("menuitem", { name, exact: true }).click();
    await button(chat, "连接").waitFor();
    await editor.fill(query);
    await waitForPaint(page);
    assert.equal(await previous.count(), 0, "the selected Agent must not expose another provider's commands");
  }
  await button(chat, "重新连接").click();
  await button(chat, "已连接").waitFor();
  await editor.fill("请使用 $pro");
  await skill.click();
  assert.equal((await editor.textContent()).trim(), "请使用 $project-analysis");

  await switchProvider("Claude Code", "$pro", skill);
  await button(chat, "连接").click();
  await button(chat, "已连接").waitFor();
  await editor.fill("/pro");
  await command.waitFor();
  await editor.press("Enter");
  await command.waitFor({ state: "hidden" });
  assert.equal((await editor.textContent()).trim(), "/project:review");
  await switchProvider("Codex", "/pro", command);
}

async function captureWorkbench(app, page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.fonts.ready);
  await waitForPaint(page);
  await app.evaluate(async ({ BrowserWindow }, { size, path }) => {
    const [win] = BrowserWindow.getAllWindows();
    const image = await win.webContents.capturePage({ x: 0, y: 0, ...size }, { stayHidden: true, stayAwake: true });
    if (image.isEmpty()) throw new Error("No materials screenshot");
    await process.getBuiltinModule("fs/promises").writeFile(path, image.toPNG());
  }, { size: page.viewportSize(), path: join(project, "build", "p4-materials.png") });
}

test("desktop materials refresh on disk changes and remain scoped to the active draft", { timeout: 120_000 }, async t => {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-materials-"));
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
  const app = await launchDesktop({
    executablePath, env: { ...env, HOME: home, USERPROFILE: home },
    args: [...(executablePath ? [] : [project]), "--user-data-dir=" + profile, "--disable-renderer-backgrounding"],
  });
  try {
    await installAgentFixture(app, home, profile);
    const sends = () => app.evaluate(({ ipcMain }) => ipcMain.materialSends);
    const page = await app.firstWindow();
    page.setDefaultTimeout(15_000);
    await page.setViewportSize({ width: 1440, height: 920 });
    await page.waitForURL("agentresume://local/app/dashboard/resumes");
    await button(page, "新建简历").click();
    const form = page.getByRole("dialog");
    await form.getByLabel("简历名称", { exact: true }).fill(title);
    await form.getByText("空白简历", { exact: true }).click();

    const chat = page.getByRole("complementary", { name: "Agent 对话" });
    const editor = chat.getByRole("textbox", { name: "发送给 Agent" });
    const attached = path => button(chat, "移除附件 " + path);
    await chat.getByRole("button", { name: "新对话", disabled: false }).waitFor();
    const id = new URL(page.url()).pathname.split("/").at(-1);
    const root = join(home, "AgentResume", title);
    const official = join(root, "resume.json");
    const before = await readFile(official, "utf8");
    const tree = page.locator("[data-material-tree]");
    const row = path => tree.locator('[data-material-path="' + path + '"]');
    await button(page, "素材文件").click();
    await row("resume.json").waitFor();
    await button(page, "简历编辑").click();
    await tree.waitFor({ state: "hidden" });
    await button(page, "素材文件").click();
    await row("resume.json").waitFor();

    // External changes must appear without a manual refresh, including within an expanded folder.
    const review = "项目资料/项目复盘.md";
    await mkdir(join(root, "项目资料"));
    const content = "优化查询耗时，缩短至 400 毫秒。";
    await writeFile(join(root, review), content);
    await button(tree, "项目资料").click();
    await row(review).waitFor();
    const extra = "项目资料/补充说明.md";
    await writeFile(join(root, extra), "临时补充");
    await row(extra).waitFor();
    const renamed = "项目资料/说明.md";
    await rename(join(root, extra), join(root, renamed));
    await row(renamed).waitFor();
    await row(extra).waitFor({ state: "detached" });
    await unlink(join(root, renamed));
    await row(renamed).waitFor({ state: "detached" });

    const job = "岗位要求.md";
    await writeFile(join(dir, job), "有数据分析平台开发经验。");
    await dropFile(tree, join(dir, job));
    await row(job).waitFor();
    assert.equal(await readFile(join(root, job), "utf8"), await readFile(join(dir, job), "utf8"));
    assert.equal(await attached(job).count(), 0);
    await row(job).hover();
    await button(tree, "添加到对话 " + job).click();
    await attached(job).waitFor();

    // Internal drag references the existing file. Removing a chip must leave it in place.
    const inventory = async () => (await readdir(root, { recursive: true })).sort();
    const files = await inventory();
    await row(review).dragTo(editor);
    await attached(review).waitFor();
    assert.deepEqual(await inventory(), files);
    await attached(review).click();
    await attached(review).waitFor({ state: "hidden" });
    assert.equal(await readFile(join(root, review), "utf8"), content);
    await attached(job).waitFor();

    const option = page.getByRole("option").filter({ hasText: "项目复盘.md" });
    await editor.fill("参考@项目复盘");
    await option.waitFor();
    await editor.press("Enter");
    await attached(review).waitFor();
    await option.waitFor({ state: "hidden" });
    assert.equal((await editor.textContent()).trim(), "参考");
    assert.deepEqual(await sends(), [], "Enter must confirm the match without sending");
    await attached(review).click();
    await attached(review).waitFor({ state: "hidden" });
    await editor.fill("@项目复盘");
    await option.click();
    await attached(review).waitFor();
    const text = "对照岗位要求，帮我分析项目复盘中值得写进简历的亮点。";
    await editor.fill(text);
    await captureWorkbench(app, page);

    await button(chat, "新对话").click();
    await attached(review).waitFor({ state: "hidden" });
    assert.equal(await attached(job).count(), 0);
    const old = join(dir, "resume.json");
    await writeFile(old, JSON.stringify({ ...JSON.parse(before), title: "旧简历素材" }));
    await dropFile(editor, old);
    const copy = "resume (2).json";
    await attached(copy).waitFor();
    await row(copy).waitFor();
    assert.equal(await readFile(join(root, copy), "utf8"), await readFile(old, "utf8"));
    assert.equal(await readFile(official, "utf8"), before);
    assert.deepEqual(await sends(), []);

    await button(chat, "历史会话").click();
    const history = page.getByRole("dialog", { name: "历史会话", exact: true });
    await history.locator('[data-agent-thread-id="first"]').click();
    await history.waitFor({ state: "hidden" });
    await attached(job).waitFor();
    await attached(review).waitFor();
    assert.equal(await attached(copy).count(), 0);
    await button(chat, "发送").click();
    await attached(review).waitFor({ state: "hidden" });
    await checkCommandSuggestions(page, chat, editor);
    assert.deepEqual(await sends(), [[id, "codex", text, "first", [job, review]]]);
    assert.equal(await readFile(official, "utf8"), before);
  } finally {
    await app.close();
  }
});
