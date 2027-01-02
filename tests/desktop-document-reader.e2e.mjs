import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { launchDesktop, project } from "./fixtures/desktop-project.mjs";
import { documentPdf } from "./fixtures/document-pdf.mjs";

test("desktop read-document uses bundled Chinese PDF assets and disposes isolated views", { timeout: 100_000 }, async t => {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-read-pdf-"));
  const home = join(dir, "home");
  const profile = join(dir, "profile");
  t.after(async () => {
    assert.equal(dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  await mkdir(home);
  const source = documentPdf(["项目复盘", "分析查询耗时", null]);
  await writeFile(join(home, "原件.pdf"), source);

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
    const paths = await app.evaluate(({ app, BrowserWindow }) => {
      const hide = win => {
        win.setFocusable(false);
        win.webContents.setBackgroundThrottling(false);
        win.show = () => {};
        win.hide();
      };
      BrowserWindow.getAllWindows().forEach(hide);
      app.once("browser-window-created", (_, win) => {
        if (BrowserWindow.getAllWindows().length === 1) hide(win);
      });
      return [process.getBuiltinModule("os").homedir(), app.getPath("userData"), app.isPackaged];
    });
    assert.deepEqual(paths, [home, profile, Boolean(executablePath)]);
    const page = await app.firstWindow();
    await page.waitForURL("agentresume://local/app/dashboard/resumes");
    const result = await app.evaluate(async ({ app, BrowserWindow, session, nativeImage }, home) => {
      const { join } = process.getBuiltinModule("path");
      const require = process.getBuiltinModule("module").createRequire(join(app.getAppPath(), "package.json"));
      const { readDocument } = require((app.isPackaged ? "./" : "./build/desktop/") + "main/document-reader.cjs");
      const readers = [];
      const observe = (_, window) => readers.push({
        window, hidden: !window.isVisible(), isolated: window.webContents.session !== session.defaultSession,
      });
      app.on("browser-window-created", observe);
      try {
        const text = await readDocument(home, "原件.pdf", { startPage: 2, endPage: 2 });
        const problem = await readDocument(home, "原件.pdf").then(() => null, error => error.message);
        const scan = await readDocument(home, "原件.pdf", { format: "image", startPage: 3 });
        const image = nativeImage.createFromBuffer(Buffer.from(scan.jpeg, "base64"));
        // Inspect the fixture's gray square and white margin. An empty JPEG
        // with the right dimensions would otherwise pass this check.
        const { width, height } = image.getSize();
        const pixels = image.toBitmap();
        const sample = (x, y) => pixels[(Math.floor(y * height) * width + Math.floor(x * width)) * 4];
        const rendered = { label: scan.text, width, height, square: sample(0.17, 0.7), margin: sample(0.8, 0.7) };
        const controller = new AbortController();
        app.once("browser-window-created", () => queueMicrotask(() => controller.abort()));
        const stopped = await readDocument(home, "原件.pdf", { signal: controller.signal }).then(() => null, error => error.message);
        return { text, problem, stopped, rendered,
          readers: readers.map(({ window, ...state }) => ({ ...state, closed: window.isDestroyed() })) };
      } finally {
        app.removeListener("browser-window-created", observe);
      }
    }, home);
    assert.equal(result.text, "第 2 页（共 3 页）\n分析查询耗时");
    assert.match(result.problem, /第 3 页.*扫描件/);
    assert.match(result.stopped, /已停止/);
    assert.equal(result.rendered.label, "第 3 页（共 3 页）");
    assert.equal(result.rendered.width, result.rendered.height * 2);
    assert.ok(result.rendered.width > 0 && result.rendered.width <= 1800);
    assert.ok(result.rendered.square > 115 && result.rendered.square < 145 && result.rendered.margin > 245,
      JSON.stringify(result.rendered));
    assert.deepEqual(result.readers, Array(4).fill({ hidden: true, isolated: true, closed: true }));
    assert.deepEqual(await readFile(join(home, "原件.pdf")), source);
    await checkImageTransport(app, home);
  } finally {
    await app.close();
  }
});

// Exercise the installed MCP entry point, provider transport, directory binding
// and isolated PDF reader together. Only the ACP peer is simulated.
async function checkImageTransport(electronApp, home) {
  const report = await electronApp.evaluate(async ({ app }, { project, home }) => {
    const { join } = process.getBuiltinModule("path");
    const { copyFile } = process.getBuiltinModule("fs/promises");
    const require = process.getBuiltinModule("module").createRequire(join(app.getAppPath(), "package.json"));
    const main = app.isPackaged ? "./main/" : "./build/desktop/main/";
    const { AgentSession } = require(main + "agent-session.cjs");
    const { AgentHistory } = require(main + "agent-history.cjs");
    const { ResumeLibrary } = require(main + "library.cjs");
    const database = join(home, "offline.sqlite");
    const library = new ResumeLibrary(database, join(home, "测试目录"), () => {});
    const history = new AgentHistory(database);
    const script = join(app.isPackaged ? process.resourcesPath : join(project, "build", "desktop"), "mcp", "agentresume.cjs");
    let session, timer;
    try {
      await library.start();
      const record = await library.create({ title: "扫描测试", basic: {} }, "created");
      await copyFile(join(home, "原件.pdf"), join(record.directory, "扫描件.pdf"));
      const phase = await new Promise(resolve => {
        timer = setTimeout(() => resolve("timeout"), 25000);
        session = new AgentSession(record.bindingId, {
          library, history, script,
          emit(state) { if (state.phase === "error" || state.phase === "ready") resolve(state.phase); },
          launch: async () => ({
            protocol: "acp", command: process.execPath,
            args: [join(project, "tests", "fixtures", "agent-adapter.mjs"), "claude"],
            env: { SystemRoot: process.env.SystemRoot, ELECTRON_RUN_AS_NODE: "1", TEST_FOREIGN_DOCUMENT: "fixture" },
          }),
        });
        session.start("claude", "核对扫描页", false, ["扫描件.pdf"]);
      });
      const messages = history.load(record.bindingId).messages;
      return { phase, count: messages.length, received: messages.at(-1)?.text === "已收到第三页图片",
        imageInHistory: JSON.stringify(messages).includes("/9j/"), versions: library.versions(record.bindingId).length };
    } finally {
      clearTimeout(timer);
      await session?.close();
      history.close();
      library.close();
    }
  }, { project, home });
  assert.deepEqual(report, { phase: "ready", count: 2, received: true, imageInHistory: false, versions: 1 });
}
