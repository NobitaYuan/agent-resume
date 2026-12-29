import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";

const project = fileURLToPath(new URL("../", import.meta.url));
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const setting = (id, name, kind, value, choices) => ({
  id, name, kind, value, choices: choices.map(([id, name]) => ({ id, name })),
});
const codex = {
  provider: "codex", model: "full",
  models: [{ id: "full", name: "Demo Full" }, { id: "lite", name: "Demo Lite" }],
  settings: [
    setting("reasoning_effort", "Reasoning effort", "effort", "low", [["low", "Low"], ["high", "High"]]),
    setting("fast-mode", "Speed", "speed", "off", [["off", "Standard"], ["fast", "Fast"]]),
    setting("mode", "Mode", "permission", "read-only", [
      ["read-only", "Read-only"], ["agent-full-access", "Full access"],
    ]),
  ],
};
const claude = {
  provider: "claude", model: "default",
  models: [{ id: "default", name: "Demo Claude" }],
  settings: [
    setting("effort", "Effort", "effort", "default", [["default", "Default"], ["high", "High"]]),
    setting("fast", "Fast mode", "speed", "off", [["off", "Off"], ["on", "On"]]),
  ],
};

// Replace only the Agent endpoint before opening any resume. Dialing a real
// CLI, changing its permissions or sending a draft is never part of this test.
async function installFixture(app, home, profile) {
  const paths = await app.evaluate(({ app, BrowserWindow, ipcMain, nativeTheme }, catalog) => {
    nativeTheme.themeSource = "light";
    const window = BrowserWindow.getAllWindows()[0];
    window.webContents.setBackgroundThrottling(false);
    window.show = () => {};
    window.hide();
    const calls = ipcMain.settingsCalls = [];
    const state = {
      ...catalog.codex, revision: 1, phase: "ready", auth: "authenticated", toolReady: true,
      messages: [{ id: "fixture", role: "user", text: "示例消息" }],
    };
    ipcMain.removeHandler("resume:agent");
    ipcMain.handle("resume:agent", (event, method, bindingId, ...args) => {
      if (method === "discover") return { ok: true, value: Object.keys(catalog).map(provider => ({
        provider, available: true, detail: "",
      })) };
      if (method === "get") {
        state.bindingId = bindingId;
        return { ok: true, value: state };
      }
      calls.push([method, bindingId, ...args]);
      if (method === "connect") Object.assign(state, catalog[args[0]]);
      else if (method === "setOption") {
        const option = state.settings.find(item => item.id === args[0]);
        if (!option?.choices.some(choice => choice.id === args[1])) return { ok: false, error: "无效档位" };
        option.value = args[1];
      } else if (method === "setModel") {
        state.model = args[0];
        // Lite has no speed control and a smaller set of reasoning options.
        state.settings = state.settings.filter(item => item.kind !== "speed").map(item =>
          item.kind === "effort" ? { ...item, value: "low", choices: item.choices.slice(0, 1) } : item);
      } else return { ok: false, error: "测试未允许此操作" };
      state.revision++;
      event.sender.send("resume:agent-changed", state);
      return { ok: true };
    });
    return [process.getBuiltinModule("os").homedir(), app.getPath("userData")];
  }, { codex, claude });
  assert.deepEqual(paths, [home, profile]);
}

async function checkBubble(chat) {
  const bubble = chat.locator('[data-agent-role="user"]').getByText("示例消息", { exact: true });
  const [red, green, blue] = await bubble.evaluate(element => {
    // Composite translucent themes instead of assuming an rgb() CSS format.
    const ctx = document.createElement("canvas").getContext("2d");
    const layers = [];
    for (let node = element; node; node = node.parentElement) layers.unshift(getComputedStyle(node).backgroundColor);
    for (const color of layers) {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
    }
    return Array.from(ctx.getImageData(0, 0, 1, 1).data);
  });
  assert.ok((red + green + blue) / 3 > 205, "the light theme should use a pale user bubble");
}

async function exercisePicker(app, page, id) {
  const chat = page.getByRole("complementary", { name: "Agent 对话" });
  const input = chat.getByRole("textbox", { name: "发送给 Agent" });
  const picker = page.getByRole("dialog", { name: "模型与参数" });
  const calls = () => app.evaluate(({ ipcMain }) => ipcMain.settingsCalls);
  const high = button(picker, "思考强度：高");
  const fast = button(picker, "速度：Fast");
  await checkBubble(chat);
  await input.fill("仅是草稿");
  await button(chat, "选择模型").click();
  await high.click();
  await fast.click();
  await button(picker, "会话权限").click();
  await page.getByRole("menuitemradio", { name: /完全访问/ }).click();
  const confirm = button(page, "确认切换");
  await confirm.waitFor();
  const changes = [
    ["setOption", id, "reasoning_effort", "high"],
    ["setOption", id, "fast-mode", "fast"],
  ];
  assert.deepEqual(await calls(), changes, "privileged changes require explicit confirmation");
  await confirm.click();
  await confirm.waitFor({ state: "hidden" });
  changes.push(["setOption", id, "mode", "agent-full-access"]);
  assert.deepEqual(await calls(), changes);

  const search = picker.getByPlaceholder("搜索模型");
  const full = button(picker, "Demo Full");
  await full.waitFor();
  await search.fill("lite");
  await full.waitFor({ state: "hidden" });
  await button(picker, "Demo Lite").click();
  await fast.waitFor({ state: "hidden" });
  assert.ok(await picker.isVisible(), "keep the picker open when changing models");
  assert.equal(await high.count(), 0, "unsupported effort levels must disappear");
  changes.push(["setModel", id, "lite"]);
  assert.deepEqual(await calls(), changes, "switching models must not reapply permissions");

  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "hidden" });
  await button(chat, "选择 Agent").click();
  await page.getByRole("menuitem", { name: "Claude Code", exact: true }).click();
  await button(chat, "连接").click();
  await button(chat, "选择模型").click();
  await button(picker, "Demo Claude").waitFor();
  assert.equal(await full.count(), 0);
  assert.equal(await button(picker, "会话权限").count(), 0);
  await high.click();
  assert.deepEqual((await calls()).at(-1), ["setOption", id, "effort", "high"]);
  assert.equal(await input.textContent(), "仅是草稿");
  assert.ok((await calls()).every(([method]) => method !== "send"));
}

test("Agent settings follow the current model and provider without losing the draft", { timeout: 90_000 }, async t => {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-settings-"));
  const home = join(dir, "home");
  const profile = join(dir, "profile");
  t.after(async () => {
    assert.equal(dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  await mkdir(home);
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(HOME|USERPROFILE|AGENTRESUME_DEV_ORIGIN|ELECTRON_RUN_AS_NODE|CODEX_.+|CLAUDE_.+)$/i.test(key)) delete env[key];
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
    await page.setViewportSize({ width: 1440, height: 860 });
    await button(page, "新建简历").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("简历名称", { exact: true }).fill("参数测试");
    await dialog.getByText("空白简历", { exact: true }).click();
    await page.waitForURL(/^agentresume:\/\/local\/app\/workbench\/[^/]+$/);
    await exercisePicker(app, page, new URL(page.url()).pathname.split("/").at(-1));
  } finally {
    await app.close();
  }
});
