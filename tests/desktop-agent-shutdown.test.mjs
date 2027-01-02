import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { readAgentCatalog } from "../build/desktop/main/agent-catalog.cjs";
import { AgentImports } from "../build/desktop/main/agent-imports.cjs";
import { agentLifetime } from "../build/desktop/main/agent-lifetime.cjs";

function setup(stop, timeout) {
  const app = new EventEmitter();
  const finished = Promise.withResolvers();
  const events = [];
  app.quit = () => { events.push("quit"); finished.resolve(); };
  const lifetime = agentLifetime(app, () => {
    events.push("stop");
    return stop();
  }, () => events.push("dispose"), timeout);
  function quit() {
    let prevented = false;
    app.emit("will-quit", { preventDefault() { prevented = true; } });
    return prevented;
  }
  return { ...lifetime, events, quit, finished: finished.promise };
}

const peer = fileURLToPath(new URL("./fixtures/agent-shutdown.mjs", import.meta.url));

test("quit cancels catalog and archive IPC even without any workbench sessions", { timeout: 20_000 }, async t => {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-exit-"));
  const adapter = async catalog => ({
    protocol: "codex", command: process.execPath, args: [peer],
    env: { SystemRoot: process.env.SystemRoot, MARKERS: dir, CATALOG: catalog ? "1" : "" },
  });
  const imports = new AgentImports(
    { agentTarget: async bindingId => ({ bindingId, directory: dir, identity: "test" }) },
    { importedThread: () => undefined }, () => adapter(false),
  );
  const app = setup(() => { imports.close(); return []; });
  t.after(async () => {
    if (!app.signal.aborted) app.quit();
    assert.equal(dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const { chats } = await app.run(() => imports.list("demo", ""));
  const calls = [
    app.run(() => readAgentCatalog("codex", undefined, app.signal, () => adapter(true))),
    app.run(() => imports.list("demo", "second")),
    app.run(() => imports.import("demo", chats[0].token)),
  ];
  let settled = false;
  const results = Promise.allSettled(calls).then(outcomes => { settled = true; return outcomes; });
  const expected = ["initialize", "thread-list", "thread-read"];
  const deadline = Date.now() + 6000;
  while ((await readdir(dir)).length < expected.length && Date.now() < deadline) await delay(20);
  assert.deepEqual((await readdir(dir)).sort(), expected);
  const catalog = await readFile(join(dir, "initialize"), "utf8");
  assert.equal(app.quit(), true);
  assert.equal(app.signal.aborted, true);
  assert.equal(app.quit(), true, "a second quit cannot bypass cleanup");
  assert.deepEqual(app.events, ["stop"]);
  let launched = false;
  await assert.rejects(app.run(async () => { launched = true; }), /正在退出/);
  assert.equal(launched, false);

  await app.finished;
  assert.ok(settled, "the application must wait for the unresponsive catalog process");
  assert.deepEqual((await results).map(outcome => outcome.status), ["rejected", "rejected", "rejected"]);
  await assert.rejects(readdir(catalog), { code: "ENOENT" });
  assert.deepEqual(app.events, ["stop", "dispose", "quit"]);
  assert.equal(app.quit(), false);
});

test("quit is synchronous if idle and bounded when a session never finishes", async () => {
  const idle = setup(() => []);
  await idle.run(async () => 1);
  assert.equal(idle.quit(), false);
  assert.deepEqual(idle.events, ["stop", "dispose"]);
  const stalled = setup(() => [new Promise(() => {})], 25);
  assert.equal(stalled.quit(), true);
  await stalled.finished;
  assert.deepEqual(stalled.events, ["stop", "dispose", "quit"]);
});
