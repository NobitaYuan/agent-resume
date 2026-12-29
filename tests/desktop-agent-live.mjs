// Explicit opt-in only. Uses a logged-in local CLI, creates a native session
// and may consume model quota. Neither the input nor tool payloads are logged.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { _electron as electron } from "playwright";

const [mode, provider] = process.argv.slice(2);
if (!["--live", "--foreground", "--connect", "--settings"].includes(mode) || !["codex", "claude"].includes(provider) || !process.env.AGENTRESUME_TEST_EXE) {
  throw new Error("Set AGENTRESUME_TEST_EXE, then specify --connect, --settings, --foreground or --live and codex or claude.");
}
const executablePath = resolve(process.env.AGENTRESUME_TEST_EXE);
const legacy = mode === "--live" && provider === "codex" && process.env.AGENTRESUME_TEST_LEGACY_EXE;
const tmp = await realpath(tmpdir());
const dir = await mkdtemp(join(tmp, "AgentResume P3 "));
const profile = join(dir, "profile");
const a = join(dir, "虚构简历 A");
const b = join(dir, "虚构简历 B");
const file = folder => join(folder, "resume.json");
const read = async folder => JSON.parse(await readFile(file(folder), "utf8"));
const marker = "完成演示 " + randomUUID().slice(0, 8);
const original = {
  id: randomUUID(), title: "示例简历", basic: { name: "示例甲", phone: "010" },
  projects: ["甲", "乙"].map(name => ({
    id: randomUUID(), name: "示例项目" + name, role: "开发", date: "", description: "<p>初稿</p>", visible: true,
  })),
  menuSections: [
    { id: "basic", title: "基本信息", enabled: true, order: 0 },
    { id: "projects", title: "项目经历", enabled: true, order: 1 },
  ],
};
const other = { ...original, title: "另一份简历", basic: { name: "示例乙" } };
const button = (page, name) => page.getByRole("button", { name, exact: true });
const deadline = Date.now() + 270000;
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.AGENTRESUME_DEV_ORIGIN;
let app, page, id;
const state = () => page.evaluate(id => window.agentResume.agent.get(id), id);
// Only inspect this test's temporary database. Never print native identifiers.
function binding() {
  const db = new DatabaseSync(join(profile, "resumes.sqlite"), { readOnly: true });
  try {
    const row = db.prepare("SELECT sessionId, threadId FROM agent_sessions WHERE bindingId=? AND provider=? AND attempted=1").get(id, provider);
    assert.ok(row?.sessionId && row.threadId, "No attempted native binding");
    return row;
  } finally { db.close(); }
}

async function launch(executablePathOverride = executablePath) {
  app = await electron.launch({ executablePath: executablePathOverride, args: ["--user-data-dir=" + profile], env });
  assert.equal(await app.evaluate(({ app }) => app.getPath("userData")), profile);
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 880 });
  page.setDefaultTimeout(15000);
  await button(page, "新建简历").waitFor();
}
async function open(folder) {
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, folder);
  await button(page, "新建简历").click();
  await button(page, "选择文件夹").click();
  await button(page, "打开已有简历").click();
  await page.waitForURL(/workbench\//);
  return new URL(page.url()).pathname.split("/").at(-1);
}
async function back() {
  await page.locator("header").getByText("AgentResume", { exact: true }).click();
  await button(page, "新建简历").waitFor();
}
async function panel() {
  const chat = page.getByRole("complementary", { name: "Agent 对话" });
  await chat.or(button(page, "打开 Agent 对话")).first().waitFor();
  if (await button(page, "打开 Agent 对话").isVisible()) await button(page, "打开 Agent 对话").click();
  await chat.waitFor();
  return chat;
}
async function waitUntilReady(requireTool) {
  let last = "";
  let connectedAt;
  while (Date.now() < deadline) {
    const { phase, auth, permission, error, toolReady, models, messages } = await state();
    const progress = [provider, phase, auth, "MCP=" + toolReady, "models=" + models.length, "events=" + messages.length].join(" ");
    if (progress !== last) { console.log(progress); last = progress; }
    if (phase === "error") throw new Error(error);
    if (permission) {
      const allow = permission.options.find(o => o.kind === "allow_once");
      // Only approve an exact edit in the synthetic folder, never a shell command.
      const req = JSON.parse(permission.detail || "{}");
      const patch = req.changes?.[0];
      const edit = /agentresume.*commit-resume/i.test(permission.title) && req.changes?.length === 1 &&
        patch.op === "update" && patch.section === "projects" && patch.id === original.projects[1].id &&
        [marker, "<p>" + marker + "</p>"].includes(patch.fields?.description);
      await page.evaluate(([id, key, option]) => window.agentResume.agent.respond(id, key, option),
        [id, permission.id, edit && allow ? allow.optionId : null]);
      if (!edit || !allow) throw new Error("Unexpected approval request declined");
    }
    if (phase === "ready" && (!requireTool || toolReady)) return messages;
    if (phase === "ready") {
      connectedAt ??= Date.now();
      if (Date.now() - connectedAt > 15000) throw new Error("MCP did not register");
    }
    await delay(220);
  }
  throw new Error("Timed out waiting for agent");
}

// No prompt, permission change or approval. Exercise only reversible options
// in this temporary session and verify the session state.
async function checkSettings(chat) {
  await button(chat, "选择模型").click();
  const picker = page.getByRole("dialog", { name: "模型与参数" });
  await picker.getByPlaceholder("搜索模型").waitFor();
  const initial = await state();
  const permission = snapshot => snapshot.settings.find(item => item.kind === "permission")?.value;
  for (const option of initial.settings.filter(item => ["effort", "speed"].includes(item.kind))) {
    const initialIndex = option.choices.findIndex(item => item.id === option.value);
    if (initialIndex < 0 || option.choices.length < 2) continue;
    const choices = picker.getByRole("button", { name: option.kind === "effort" ? /^思考强度：/ : /^速度：/ });
    assert.equal(await choices.count(), option.choices.length);
    for (const index of [initialIndex === 0 ? 1 : 0, initialIndex]) {
      const choice = choices.nth(index);
      await choice.click();
      await page.waitForFunction(([id, key, value]) => window.agentResume.agent.get(id).then(s =>
        s.error || (s.phase === "ready" && s.settings.some(setting => setting.id === key && setting.value === value))
      ), [id, option.id, option.choices[index].id]);
      const confirmed = await state();
      assert.equal(confirmed.error, undefined);
      assert.equal(permission(confirmed), permission(initial));
      assert.equal(confirmed.messages.length, 0);
      await page.waitForFunction(el => el.getAttribute("aria-pressed") === "true", await choice.elementHandle());
    }
    console.log(provider, option.kind, "PASS change and restore");
  }
  assert.deepEqual(await read(a), original);
}

try {
  await Promise.all([mkdir(a), mkdir(b)]);
  await writeFile(file(a), JSON.stringify(original));
  await writeFile(file(b), JSON.stringify(other));
  await writeFile(join(a, "review.md"), marker);
  await launch(legacy ? resolve(legacy) : executablePath);
  id = await open(a);
  const chat = await panel();
  const phone = page.locator('input[value="010"]');
  await phone.waitFor();
  await button(chat, "选择 Agent").click();
  await page.getByRole("menuitem", { name: provider === "codex" ? "Codex" : "Claude Code", exact: true }).click();
  if (mode !== "--foreground") {
    await button(chat, "连接").click();
    await waitUntilReady(true);
  }
  if (mode === "--settings") await checkSettings(chat);
  if (mode === "--connect") {
    const before = await state();
    assert.equal(before.messages.length, 0);
    await app.close();
    app = undefined;
    await launch();
    await page.locator('[data-resume-id="' + id + '"]').getByText(original.title, { exact: true }).click();
    const restored = await panel();
    await button(restored, "重新连接").click();
    const messages = await waitUntilReady(true);
    assert.equal((await state()).threadId, before.threadId);
    assert.equal(messages.length, 0);
    assert.deepEqual(await read(a), original);
    console.log(provider, "PASS restart and reconnect without a first prompt");
  }
  if (mode === "--live" || mode === "--foreground") {
    const prompt = "只读取工作目录的 resume.json 和 review.md。把 review.md 中唯一一行文本原样用作第二个项目的描述，用 agentresume 的 commit-resume 提交一次 changes，只改这个字段，不要直接写文件。成功后只回复 OK。";
    await chat.getByRole("textbox", { name: "发送给 Agent" }).fill(prompt);
    await button(chat, "发送").click();
    await chat.locator('[data-agent-role="user"]').waitFor();
    await phone.fill("020");
    let otherId;
    if (mode === "--live") {
      await back();
      otherId = await open(b);
      assert.notEqual(otherId, id);
    }
    const messages = await waitUntilReady(false);
    assert.ok(messages.some(m => m.role === "receipt" && m.status === "done" && m.text.includes("项目经历")), "No successful receipt");
    assert.equal(new URL(page.url()).pathname.split("/").at(-1), otherId ?? id);
    assert.deepEqual(await read(b), other);
    const saved = await read(a);
    assert.equal(saved.basic.phone, "020");
    assert.equal(saved.projects[0].description, "<p>初稿</p>");
    assert.ok([marker, "<p>" + marker + "</p>"].includes(saved.projects[1].description));
    const versions = await page.evaluate(id => window.agentResume.resumes.versions(id), id);
    assert.equal(versions.filter(v => v.source === "agent").length, 1);
    assert.ok(versions.some(v => v.source === "manual"));
    if (otherId) {
      await back();
      await page.locator('[data-resume-id="' + id + '"]').getByText(original.title, { exact: true }).click();
    }
    await page.locator("#resume-preview").getByText(marker, { exact: true }).first().waitFor();
    await chat.locator('[data-agent-role="receipt"]').filter({ hasText: "已保存" }).waitFor();
    console.log(provider, "PASS edit, manual field, preview, history", otherId ? "background isolation" : "direct send");
    await app.close();
    app = undefined;
    const originalBinding = binding();
    await launch();
    await page.locator('[data-resume-id="' + id + '"]').getByText(original.title, { exact: true }).click();
    const restored = await panel();
    await button(restored, "重新连接").click();
    const replay = await waitUntilReady(true);
    assert.equal(replay.filter(m => m.role === "user").length, 1);
    assert.equal(replay.filter(m => m.role === "receipt" && m.status === "done").length, 1);
    assert.deepEqual(await read(a), saved);
    const resumedBinding = binding();
    assert.ok(originalBinding.threadId === resumedBinding.threadId && originalBinding.sessionId === resumedBinding.sessionId,
      "Restart changed the local or native thread");
    if (legacy) console.log("PASS legacy session reconnected on the new driver");
    console.log(provider, "PASS restart and native restore without duplicate messages or writes");
  }
} finally {
  await app?.close();
  assert.equal(dirname(dir), tmp);
  await rm(dir, { recursive: true, force: true, maxRetries: 8 });
}
