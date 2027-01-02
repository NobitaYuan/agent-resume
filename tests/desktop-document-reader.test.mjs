import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { readDocument } from "../build/desktop/main/document-reader.cjs";
import { documentPdf } from "./fixtures/document-pdf.mjs";

async function workspace(t) {
  const parent = await realpath(tmpdir());
  const dir = await mkdtemp(join(parent, "agentresume-reader-"));
  t.after(async () => {
    assert.equal(dirname(dir), parent);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const root = join(dir, "虚构项目");
  await mkdir(root);
  return root;
}

test("read-document preserves Chinese Markdown and rejects unsupported, empty or oversized documents", async t => {
  const root = await workspace(t);
  const path = "原件/旧简历.MARKDOWN";
  const text = "# 项目经历\r\n\r\n- 优化缓存，耗时降至 125 ms。\n\n[主页](https://example.test)\n";
  await mkdir(join(root, "原件"));
  await writeFile(join(root, path), "\ufeff" + text);
  assert.equal(await readDocument(root, path), text);
  await assert.rejects(readDocument(root, path, { startPage: 1 }), /只有 PDF/);
  await assert.rejects(readDocument(root, path, { format: "image" }), /只有 PDF/);
  await assert.rejects(readDocument(root, path, { format: "html" }), /读取格式/);
  await assert.rejects(readDocument(root, "resume.json"), /只支持/);
  for (const [content, error] of [
    ["  \r\n", /正文/], [Buffer.from([0xff, 0xfe, 0x00]), /UTF-8/], ["a\0b", /无效字符/],
    ["a".repeat(30_001), /30000/], [Buffer.alloc(128 * 1024 + 1), /128 KB/],
  ]) {
    await writeFile(join(root, "素材.md"), content);
    await assert.rejects(readDocument(root, "素材.md"), error);
  }
});

test("read-document rejects traversal and linked directories without disclosing outside files", async t => {
  const root = await workspace(t);
  const other = join(root, "..", "外部");
  await mkdir(other);
  await writeFile(join(other, "内容.md"), "其他简历的资料");
  await symlink(other, join(root, "链接"), process.platform === "win32" ? "junction" : "dir");
  for (const name of ["../外部/内容.md", join(other, "内容.md"), "链接/内容.md"]) {
    await assert.rejects(readDocument(root, name), /链接|路径无效/);
  }
});

test("read-document extracts selected Chinese PDF pages, reports missing text and preserves the source", async t => {
  const root = await workspace(t);
  const file = "工作记录.pdf";
  const bytes = documentPdf(["第一段项目经历", "第二段工作经历", null]);
  await writeFile(join(root, file), bytes);
  const read = options => readDocument(root, file, options);
  assert.equal(await read({ startPage: 2, endPage: 2 }), "第 2 页（共 3 页）\n第二段工作经历");
  const pages = await read({ endPage: 2 });
  assert.match(pages, /第一段项目经历[\s\S]+第二段工作经历/);
  await assert.rejects(read(), /第 3 页.*扫描件/);
  await assert.rejects(read({ endPage: 4 }), /共 3 页/);
  await assert.rejects(read({ format: "image", startPage: 1, endPage: 2 }), /一张 PDF/);
  for (const options of [{ startPage: 0 }, { endPage: 1.5 }, { startPage: 2, endPage: 1 }, { endPage: "1" }]) {
    await assert.rejects(read(options), /页码/);
  }
  assert.deepEqual(await readFile(join(root, file)), bytes);
});

test("read-document does not silently truncate a long PDF or treat corrupt input as success", async t => {
  const root = await workspace(t);
  const path = join(root, "长文档.pdf");
  await writeFile(path, documentPdf(Array(11).fill("分段读取")));
  await assert.rejects(readDocument(root, "长文档.pdf"), /最多读取 10 页/);
  assert.match(await readDocument(root, "长文档.pdf", { startPage: 11 }), /第 11 页.*共 11 页/);
  await writeFile(path, "not a PDF");
  await assert.rejects(readDocument(root, "长文档.pdf"), /无法解析/);
});
