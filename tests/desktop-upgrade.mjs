// Opt-in, two-package rehearsal. Never use a personal application profile.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { launchDesktop } from "./fixtures/desktop-project.mjs";

async function withPackage(executablePath, home, profile, verify) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:HOME|USERPROFILE|AGENTRESUME_.+|ELECTRON_RUN_AS_NODE|CODEX_.+|CLAUDE_.+)$/i.test(key)) delete env[key];
  }
  const app = await launchDesktop({
    executablePath, env: { ...env, HOME: home, USERPROFILE: home },
    args: ["--user-data-dir=" + profile, "--disable-renderer-backgrounding"],
  });
  try {
    const paths = await app.evaluate(({ app }) => [
      app.isPackaged, process.execPath, process.getBuiltinModule("os").homedir(), app.getPath("userData"),
    ]);
    assert.deepEqual(paths, [true, executablePath, home, profile]);
    const page = await app.firstWindow();
    await page.waitForURL("agentresume://local/app/dashboard/resumes", { timeout: 20000 });
    return await verify(app, page);
  } finally {
    await app.close();
  }
}

// Load the history implementation shipped inside each executable. No CLI is
// launched, and the synthetic IDs cannot be used as an actual session.
async function history(app, record, stage) {
  return app.evaluate(async ({ app }, { record, stage }) => {
    const { join } = process.getBuiltinModule("path");
    const require = process.getBuiltinModule("module").createRequire(join(app.getAppPath(), "package.json"));
    const { AgentHistory } = require("./main/agent-history.cjs");
    const { identify } = require("./main/files.cjs");
    const db = new AgentHistory(join(app.getPath("userData"), "resumes.sqlite"));
    const id = record.bindingId;
    try {
      if (stage === "seed") {
        const first = db.current(id);
        const { identity } = await identify(record.directory);
        db.remember(id, "codex", record.directory, identity, "fixture-upgrade", first);
        db.write(id, "codex", { id: "one", role: "user", text: "只讨论" }, first);
        db.write(id, "codex", { id: "two", role: "assistant", text: "好的" }, first);
        const second = db.create(id, "claude");
        db.write(id, "claude", { id: "three", role: "user", text: "讨论岗位" }, second);
      }
      const active = db.current(id);
      const threads = db.list(id);
      const first = threads.find(item => item.id !== active).id;
      const prior = db.load(id, first).messages.map(row => [row.id, row.text]);
      const native = db.native(id, "codex", first).sessionId;
      const current = db.load(id, active).messages.map(row => [row.id, row.text, row.attachments ?? []]);
      if (stage === "upgrade") {
        db.write(id, "claude", { id: "four", role: "user", text: "核对附件", status: "pending",
          attachments: ["岗位.md"], unsentDefaults: { options: { mode: "read-only" } } }, active);
      }
      return { active, first, count: threads.length, native, prior, current };
    } finally {
      db.close();
    }
  }, { record, stage });
}

test("P3 to current package, restart and offline rollback with a database backup", { timeout: 180000 }, async t => {
  const previous = await realpath(process.env.AGENTRESUME_OLD_EXE);
  const current = await realpath(process.env.AGENTRESUME_TEST_EXE);
  assert.notEqual(previous, current);
  const parent = await realpath(tmpdir());
  const dir = await mkdtemp(join(parent, "agentresume-upgrade-"));
  const home = join(dir, "合成数据");
  const profile = join(dir, "测试应用数据");
  const restored = join(dir, "回退演练");
  t.after(async () => {
    assert.equal(dirname(dir), parent);
    await rm(dir, { recursive: true, force: true, maxRetries: 8 });
  });
  for (const folder of [home, profile, restored]) await mkdir(folder);
  const baseline = await withPackage(previous, home, profile, async (app, page) => {
    const { record, versions } = await page.evaluate(async () => {
      const files = window.agentResume.resumes;
      const initial = await files.create({ title: "升级测试", basic: { name: "示例姓名" } });
      const base = initial.document;
      const record = await files.save(initial.bindingId, base, { ...base, basic: { ...base.basic, name: "第二版" } });
      return { record, versions: await files.versions(record.bindingId) };
    });
    assert.equal(record.directory, join(home, "AgentResume", "升级测试"));
    assert.equal(versions.length, 2);
    await writeFile(join(record.directory, "岗位.md"), "虚构岗位", { flag: "wx" });
    const chat = await history(app, record, "seed");
    assert.equal(chat.count, 2);
    return { record, versions, chat };
  });
  const file = join(baseline.record.directory, "resume.json");
  const bytes = await readFile(file);
  const db = new DatabaseSync(join(profile, "resumes.sqlite"));
  try {
    // Snapshot only the test SQLite database, including any committed WAL pages.
    db.prepare("VACUUM INTO ?").run(join(restored, "resumes.sqlite"));
  } finally {
    db.close();
  }
  for (const [stage, executable, userData] of [
    ["upgrade", current, profile], ["restart", current, profile], ["rollback", previous, restored],
  ]) {
    await withPackage(executable, home, userData, async (app, page) => {
      const { record, versions } = await page.evaluate(async () => {
        const files = window.agentResume.resumes;
        const [record] = await files.list();
        return { record, versions: await files.versions(record.bindingId) };
      });
      assert.equal(record.bindingId, baseline.record.bindingId);
      assert.equal(record.directory, baseline.record.directory);
      assert.deepEqual(record.document, baseline.record.document);
      assert.deepEqual(versions, baseline.versions);
      const chat = await history(app, record, stage);
      const expected = structuredClone(baseline.chat);
      if (stage === "restart") expected.current.push(["four", "核对附件", ["岗位.md"]]);
      assert.deepEqual(chat, expected);
    });
    assert.deepEqual(await readFile(file), bytes);
    assert.equal(await readFile(join(baseline.record.directory, "岗位.md"), "utf8"), "虚构岗位");
  }
});
