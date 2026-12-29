import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";

const project = fileURLToPath(new URL("../", import.meta.url));
const commands = [
  "Get-ChildItem -Name",
  "Get-Content ./resume.json -Encoding UTF8",
  "Select-String -Path ./notes/reporting-dashboard/performance-review/query-latency-before-and-after.md -Pattern '筛选耗时' -Encoding UTF8",
  "Get-Content ./notes/interview.md -TotalCount 12",
];
const commentary = "我先核对项目复盘里的性能数据，再精简这段经历。";
const receipt = "已保存 · 项目经历";
const answer = "已将数据分析平台的经历精简为两条，保留了筛选耗时从 2.4 秒降至 0.6 秒的结果。";
const commandRows = commands.map((label, i) => ({
  id: "command-" + i, role: "tool", status: "done", text: "执行命令",
  activity: { provider: "codex", kind: "command", label, command: `pwsh -Command "${label}"` },
}));
const messages = [
  {
    id: "request", role: "user", text: "帮我精简第二个项目，保留性能数据。",
    activity: {
      provider: "codex", kind: "turn", durationMs: 80_000,
      agents: [{ id: "reviewer", label: "Interview review", status: "done" }],
    },
  },
  { id: "comment", role: "assistant", text: commentary, activity: { provider: "codex", kind: "commentary" } },
  ...commandRows,
  { id: "save", role: "receipt", status: "done", text: receipt },
  { id: "answer", role: "assistant", text: answer, activity: { provider: "codex", kind: "answer" } },
];

function snapshot(revision, provider, messages) {
  const threadId = "fixture-" + revision;
  const thread = { id: threadId, provider, title: messages[0].text, phase: "ready", updatedAt: Date.now() };
  return {
    revision, provider, threadId, threads: [thread], phase: thread.phase,
    toolReady: true, models: [], settings: [], messages: messages.map(message => ({ provider, ...message })),
  };
}

// Only replace Agent IPC. Exercise the actual packaged renderer and preload
// without starting an Agent process, reading a real profile or sending a prompt.
async function installFixture(app, home, profile) {
  const paths = await app.evaluate(({ app, BrowserWindow, ipcMain }, initial) => {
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
      if (method === "discover") return {
        ok: true, value: ["codex", "claude"].map(provider => ({ provider, available: true, detail: "" })),
      };
      if (method === "get") return { ok: true, value: { ...initial, bindingId } };
      throw new Error("Unexpected offline Agent call: " + method);
    });
    return [process.getBuiltinModule("os").homedir(), app.getPath("userData"), app.isPackaged];
  }, snapshot(1, "codex", messages));
  assert.deepEqual(paths, [home, profile, Boolean(process.env.AGENTRESUME_TEST_EXE)]);
}

async function checkCodex(app, page, log) {
  const duration = log.getByRole("button", { name: /用时\s*1\s*分钟\s*20\s*秒/ });
  const agent = log.getByText(/Interview review\s*已完成/);
  const group = log.getByRole("button", { name: /已运行\s*4\s*条命令/ });
  await duration.waitFor();
  assert.equal(await duration.getAttribute("aria-expanded"), "true");
  await log.getByText(commentary).waitFor();
  await agent.waitFor();
  await group.waitFor();
  assert.ok((await log.getByText(commentary).boundingBox()).y < (await agent.boundingBox()).y);
  assert.ok((await agent.boundingBox()).y < (await group.boundingBox()).y);
  assert.equal(await group.getAttribute("aria-expanded"), "false");
  assert.equal(await log.getByRole("button", { name: /工具记录/ }).count(), 0);
  for (const command of commands) assert.equal(await log.getByText(command).isVisible(), false);

  await group.click();
  await page.mouse.move(0, 0);
  assert.equal(await group.getAttribute("aria-expanded"), "true");
  await page.evaluate(() => document.fonts.ready);
  for (const command of commands) {
    const line = log.getByText(command);
    await line.waitFor();
    // Check inner scroll containers too. A clipped code block can leave the
    // outer log's scrollWidth unchanged even when a long path is unreadable.
    const fits = await line.evaluate(node => {
      for (let el = node; el; el = el.parentElement) {
        if (el.clientWidth && el.scrollWidth > el.clientWidth + 1) return false;
        if (el.getAttribute("role") === "log") break;
      }
      return true;
    });
    assert.ok(fits, "Command must wrap inside the Agent panel: " + command);
  }
  const clip = await log.boundingBox();
  const last = await log.getByText(answer).boundingBox();
  clip.height = Math.min(clip.height, Math.ceil(last.y + last.height - clip.y + 16));
  // A hidden Electron window can still have the previous frame queued for
  // painting after the DOM has updated. Wait for paint before capturing it.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await app.evaluate(async ({ BrowserWindow }, { rect, path }) => {
    const [win] = BrowserWindow.getAllWindows();
    const image = await win.webContents.capturePage(rect, { stayHidden: true, stayAwake: true });
    if (image.isEmpty()) throw new Error("No timeline screenshot");
    await process.getBuiltinModule("fs/promises").writeFile(path, image.toPNG());
  }, {
    rect: Object.fromEntries(Object.entries(clip).map(([key, value]) => [key, Math.floor(value)])),
    path: join(project, "build", "p3-codex-timeline.png"),
  });

  const command = log.getByText(commands[2], { exact: true });
  await command.click();
  const full = log.locator("pre");
  await full.waitFor();
  assert.equal(await full.textContent(), commandRows[2].activity.command);
  assert.ok(await full.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await command.click();
  await full.waitFor({ state: "hidden" });
  await duration.click();
  assert.equal(await duration.getAttribute("aria-expanded"), "false");
  await group.waitFor({ state: "hidden" });
  await agent.waitFor({ state: "hidden" });
  await log.getByText(commentary).waitFor({ state: "hidden" });
  await log.getByText(messages[0].text).waitFor();
  await log.getByText(receipt).waitFor();
  await log.getByText(answer).waitFor();
}

async function checkStreamingGroup(app, log, bindingId) {
  const initial = snapshot(4, "codex", [messages[0], commandRows[0]]);
  const publish = async update => app.evaluate(({ BrowserWindow }, next) => {
    BrowserWindow.getAllWindows()[0].webContents.send("resume:agent-changed", next);
  }, { ...initial, bindingId, ...update });
  await publish({});
  await log.getByText(commands[0], { exact: true }).click();
  const full = log.locator("pre");
  await full.waitFor();
  const denied = { ...commandRows[1], provider: "codex", status: "denied", toolDetail: "本次操作未获授权。" };
  await publish({ revision: 5, messages: [...initial.messages, denied] });
  const group = log.getByRole("button", { name: /2 条命令.*已拒绝 1/ });
  await group.waitFor();
  assert.equal(await group.getAttribute("aria-expanded"), "true");
  assert.equal(await full.textContent(), commandRows[0].activity.command);
  await log.getByText(denied.toolDetail).waitFor();
}

async function checkGeneric(app, log, bindingId, revision, provider) {
  // Previous Codex history and Claude messages have no activity metadata.
  const prompt = provider === "codex" ? "旧会话中的项目复盘" : "Claude 项目复盘";
  const state = snapshot(revision, provider, [
    { id: "request", role: "user", text: prompt },
    { id: "search", role: "tool", status: "done", text: commands[0] },
    { id: "read", role: "tool", status: "done", text: commands[1] },
  ]);
  await app.evaluate(({ BrowserWindow }, next) => {
    BrowserWindow.getAllWindows()[0].webContents.send("resume:agent-changed", next);
  }, { ...state, bindingId });
  await log.getByText(prompt).waitFor();
  const toggle = log.getByRole("button", { name: /工具记录.*2 项/ });
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.equal(await log.getByRole("button", { name: /已运行|用时/ }).count(), 0);
  await toggle.click();
  await log.getByText(commands[0]).waitFor();
  await log.getByText(commands[1]).waitFor();
}

async function checkLegacyRecovery(app, log, bindingId) {
  const publish = state => app.evaluate(({ BrowserWindow }, next) => {
    BrowserWindow.getAllWindows()[0].webContents.send("resume:agent-changed", next);
  }, { ...state, bindingId });
  // The old database stored a title for each tool. Backfill changes only
  // activity metadata, keeping the same thread, IDs, statuses and text.
  const recovered = snapshot(7, "codex", [
    { id: "greeting", role: "user", text: "hello" },
    { id: "reply", role: "assistant", text: "你好，想看哪个项目？" },
    messages[0], messages[1], ...commandRows, messages.at(-1),
  ]);
  recovered.phase = recovered.threads[0].phase = "idle";
  recovered.toolReady = false;
  await publish({ ...recovered, revision: 6, messages: recovered.messages.map(({ activity, ...row }) => row) });
  const legacy = log.getByRole("button", { name: /工具记录.*4 项/ });
  await legacy.click();
  assert.equal(await log.getByText("执行命令", { exact: true }).count(), 4);
  const agent = log.getByText(/Interview review\s*已完成/);
  assert.equal(await agent.count(), 0);

  await publish(recovered);
  const duration = log.getByRole("button", { name: /用时\s*1\s*分钟\s*20\s*秒/ });
  const group = log.getByRole("button", { name: /已运行\s*4\s*条命令/ });
  await group.waitFor();
  await agent.waitFor();
  assert.equal(await legacy.count(), 0);
  assert.equal(await log.getByText(answer, { exact: true }).count(), 1);
  await duration.click();
  await group.waitFor({ state: "hidden" });
  await agent.waitFor({ state: "hidden" });
  await log.getByText(answer).waitFor();
  await duration.click();
  await agent.waitFor();
  if (await group.getAttribute("aria-expanded") === "false") await group.click();
  for (const command of commands) await log.getByText(command, { exact: true }).waitFor();
  await log.getByText(commands[0], { exact: true }).click();
  assert.equal(await log.locator("pre").textContent(), commandRows[0].activity.command);

  const other = snapshot(8, "codex", [{ id: "separate", role: "user", text: "单独讨论教育经历" }]);
  await publish(other);
  await log.getByText(other.messages[0].text).waitFor();
  assert.equal(await duration.count(), 0);
  assert.equal(await agent.count(), 0);
  assert.equal(await group.count(), 0);
  assert.equal(await log.locator("pre").count(), 0);
  assert.equal(await log.getByText(answer).count(), 0);
}

test("offline Codex timeline keeps process, save receipts and answers distinct", { timeout: 90_000 }, async t => {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-timeline-"));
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
    args: [...(executablePath ? [] : [project]), "--user-data-dir=" + profile, "--disable-renderer-backgrounding"],
  });
  try {
    await installFixture(app, home, profile);
    const page = await app.firstWindow();
    page.setDefaultTimeout(15_000);
    await page.setViewportSize({ width: 1440, height: 1030 });
    await page.waitForURL("agentresume://local/app/dashboard/resumes");
    await page.getByRole("button", { name: "新建简历", exact: true }).click();
    const form = page.getByRole("dialog");
    await form.getByLabel("简历名称", { exact: true }).fill("离线时间线");
    await form.getByText("空白简历", { exact: true }).click();
    const log = page.getByRole("complementary", { name: "Agent 对话" }).getByRole("log");
    await checkCodex(app, page, log);
    const bindingId = new URL(page.url()).pathname.split("/").at(-1);
    await checkGeneric(app, log, bindingId, 2, "codex");
    await checkGeneric(app, log, bindingId, 3, "claude");
    await checkStreamingGroup(app, log, bindingId);
    await checkLegacyRecovery(app, log, bindingId);
  } finally {
    await app.close();
  }
});
