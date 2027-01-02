import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs, { mkdtemp, open, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { errorText, official } from "../build/desktop/main/files.cjs";
import { ResumeLibrary } from "../build/desktop/main/library.cjs";

const example = { title: "恢复演练", basic: { name: "虚构示例", phone: "100" } };
const sources = (library, id) => library.versions(id).map(version => version.source);

async function setup(t) {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-recovery-"));
  const database = join(dir, "索引.sqlite");
  const root = join(dir, "简历");
  const events = [];
  let library;
  const close = () => {
    library?.close();
    library = undefined;
  };
  const restart = async () => {
    close();
    library = new ResumeLibrary(database, root, event => events.push(event));
    await library.start();
    return library;
  };
  t.after(async () => {
    close();
    assert.equal(dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return { database, root, events, close, restart, library: await restart() };
}

// Only intercept this test's staging file or its publication. The folder,
// official file, history and all preflight checks are real, even on Windows.
async function failWrite(t, directory, stage, code, expectedMessage, operation, beforeFailure) {
  const fail = () => { throw Object.assign(new Error(code), { code }); };
  const mock = stage === "publish"
    ? t.mock.method(fs, "rename", async (from, to) => {
      if (to === join(directory, "resume.json")) fail();
      return rename(from, to);
    })
    : t.mock.method(fs, "open", async (path, ...args) => {
      if (dirname(path) !== directory || !path.endsWith(".tmp")) return open(path, ...args);
      if (stage === "open") {
        await beforeFailure?.();
        fail();
      }
      const handle = await open(path, ...args);
      if (stage === "write") {
        const write = handle.writeFile.bind(handle);
        handle.writeFile = async content => {
          await write(content.slice(0, 16));
          await beforeFailure?.();
          fail();
        };
      } else if (stage === "sync") handle.sync = async () => fail();
      return handle;
    });
  try {
    await assert.rejects(operation, error => {
      assert.equal(error.code, code);
      assert.match(errorText(error), expectedMessage);
      return true;
    });
  } finally { mock.mock.restore(); }
}

test("A16: failed creation frees the empty folder for an exact-name retry", async t => {
  const { root, library, restart } = await setup(t);
  const directory = join(root, example.title);
  await failWrite(t, directory, "write", "ENOSPC", /磁盘空间不足/, () => library.create(example, "created"));
  assert.deepEqual(library.list(), []);
  assert.deepEqual(await readdir(root), []);
  const reopened = await restart();
  const created = await reopened.create(example, "created");
  assert.equal(created.directory, directory);
  assert.deepEqual(JSON.parse(await readFile(official(created), "utf8")), created.document);
  assert.deepEqual(sources(reopened, created.bindingId), ["created"]);
});

test("A16: failed creation keeps material added by another writer and refuses to reuse its folder", async t => {
  const { root, library, restart } = await setup(t);
  const directory = join(root, example.title);
  const material = join(directory, "原始材料.md");
  await failWrite(t, directory, "write", "ENOSPC", /磁盘空间不足/, () => library.create(example, "created"),
    () => writeFile(material, "保留原件", { flag: "wx" }));
  assert.deepEqual(library.list(), []);
  assert.deepEqual(await readdir(directory), ["原始材料.md"]);
  const reopened = await restart();
  await assert.rejects(reopened.create(example, "created"), error =>
    error.prompt?.kind === "name-conflict" && error.prompt.folderTaken === true);
  assert.equal(await readFile(material, "utf8"), "保留原件");
  assert.deepEqual(await readdir(directory), ["原始材料.md"]);
});

test("A16: creation cleanup never removes an empty replacement directory", async t => {
  const { root, library } = await setup(t);
  const directory = join(root, example.title);
  const moved = join(root, "临时移走");
  await failWrite(t, directory, "open", "EACCES", /权限/, () => library.create(example, "created"), async () => {
    await rename(directory, moved);
    await fs.mkdir(directory);
  });
  assert.deepEqual(library.list(), []);
  assert.deepEqual(await readdir(directory), []);
  assert.deepEqual(await readdir(moved), []);
});

for (const [stage, code, message, source] of [
  ["open", "EROFS", /权限/, "manual"],
  ["write", "ENOSPC", /磁盘空间不足/, "agent"],
  ["sync", "ENOSPC", /磁盘空间不足/, "manual"],
  ["publish", "EBUSY", /文件被占用/, "agent"],
]) {
  test(`A16: ${source} ${stage} failure (${code}) preserves bytes and can be retried after restart`, async t => {
    const { library, restart, events } = await setup(t);
    const record = await library.create(example, "created");
    const { document, bindingId: id, directory } = record;
    const material = join(directory, "复盘.md");
    await writeFile(material, "个人素材");
    const original = await readFile(official(record));
    const save = async app => {
      if (source === "manual") {
        return app.save(id, document, { ...document, basic: { ...document.basic, phone: "200" } });
      }
      return app.agentCommit(await app.agentTarget(id), {
        changes: [{ op: "update", section: "basic", fields: { phone: "200" } }],
      }, new AbortController().signal);
    };
    await failWrite(t, directory, stage, code, message, () => save(library));
    assert.deepEqual(await readFile(official(record)), original);
    assert.deepEqual((await readdir(directory)).sort(), ["resume.json", "复盘.md"]);
    assert.deepEqual(library.list()[0].document, document);
    assert.deepEqual(sources(library, id), ["created"]);
    assert.deepEqual(events, []);

    const reopened = await restart();
    assert.deepEqual(reopened.list()[0].document, document);
    assert.deepEqual(sources(reopened, id), ["created"]);
    await save(reopened);
    const updated = JSON.parse(await readFile(official(record), "utf8"));
    assert.equal(updated.basic.phone, "200");
    assert.deepEqual(reopened.version(id, 2), updated);
    assert.deepEqual(sources(reopened, id), [source, "created"]);
    assert.equal(await readFile(material, "utf8"), "个人素材");
  });
}

test("A16: blocked restore preserves the damaged file and the last valid snapshot for another try", async t => {
  const { library, restart } = await setup(t);
  const record = await library.create(example, "created");
  const { bindingId: id, document, directory } = record;
  const damaged = '{"basic":{"name":"尚未写完';
  await writeFile(official(record), damaged);
  await failWrite(t, directory, "publish", "EBUSY", /文件被占用/, () => library.restore(id, 1));
  assert.equal(await readFile(official(record), "utf8"), damaged);
  assert.deepEqual(sources(library, id), ["created"]);
  const reopened = await restart();
  assert.equal(reopened.list()[0].status, "damaged");
  assert.deepEqual(reopened.list()[0].document, document);
  assert.deepEqual(reopened.version(id, 1), document);
  const restored = await reopened.restore(id, 1);
  assert.equal(restored.status, "ok");
  assert.deepEqual(JSON.parse(await readFile(official(record), "utf8")), restored.document);
  assert.deepEqual(sources(reopened, id), ["restored", "created"]);
});

// Terminate a separate Node process immediately around the real rename.
// Throwing here would run cleanup and could not cover an interrupted save.
const interruptedSave = `
  const fs = require("node:fs/promises");
  const [modulePath, database, root, id, destination, stage] = process.argv.slice(1);
  const { ResumeLibrary } = require(modulePath);
  const library = new ResumeLibrary(database, root, () => {});
  const rename = fs.rename;
  fs.rename = async (from, to) => {
    if (to !== destination) return rename(from, to);
    if (stage === "after") await rename(from, to);
    process.exit(86);
  };
  library.start().then(() => {
    const { document } = library.list()[0];
    return library.save(id, document, { ...document, basic: { ...document.basic, phone: "300" } });
  }).then(() => process.exit(1));
`;

for (const stage of ["before", "after"]) {
  test(`A16: abrupt exit ${stage} publication recovers only the official file, once`, async t => {
    const { library, restart, close, database, root } = await setup(t);
    const record = await library.create(example, "created");
    const { bindingId: id, document } = record;
    close();
    const result = spawnSync(process.execPath, ["--eval", interruptedSave,
      fileURLToPath(new URL("../build/desktop/main/library.cjs", import.meta.url)),
      database, root, id, official(record), stage,
    ], { timeout: 15000, windowsHide: true, encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, 86, result.stderr);
    const published = stage === "after";
    const disk = JSON.parse(await readFile(official(record), "utf8"));
    assert.equal(disk.basic.phone, published ? "300" : "100");
    if (!published) assert.deepEqual(disk, document);
    const reopened = await restart();
    assert.equal(reopened.list()[0].status, "ok");
    assert.deepEqual(reopened.list()[0].document, disk);
    assert.deepEqual(reopened.version(id, 1), document);
    if (!published) await reopened.save(id, disk, { ...disk, basic: { ...disk.basic, phone: "300" } });
    const history = [published ? "recovered" : "manual", "created"];
    assert.deepEqual(sources(reopened, id), history);
    const again = await restart();
    assert.deepEqual(sources(again, id), history);
    assert.equal(again.list()[0].document.basic.phone, "300");
    assert.deepEqual(again.version(id, 2), JSON.parse(await readFile(official(record), "utf8")));
  });
}
