import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { launchDesktop } from "./fixtures/desktop-project.mjs";

// Run after pnpm desktop:build, or point AGENTRESUME_TEST_EXE at the packaged app.
const root = resolve(fileURLToPath(new URL("../", import.meta.url)));
const dashboard = "agentresume://local/app/dashboard/resumes";
const workbench = /^agentresume:\/\/local\/app\/workbench\/[^/]+$/;
const name = "林小测";
const title = "手动编辑测试";

async function checkDashboard(page) {
  await page.getByRole("heading", { name: "我的简历", exact: true }).waitFor();
  const sidebar = page.locator('[data-sidebar="sidebar"]');
  await sidebar.getByText("AgentResume", { exact: true }).waitFor();
  assert.doesNotMatch(await sidebar.innerText(), /AI服务商|AI 面试助手/);
  assert.equal(await page.locator('input[accept*=".pdf"]').count(), 0);

  await sidebar.getByText("通用设置").click();
  await page.locator('label:has(input[name="language"][value="en"])').click();
  await page.getByRole("heading", { name: "Language", exact: true }).waitFor();
  await page.reload();
  await page.getByRole("heading", { name: "Language", exact: true }).waitFor();
  assert.doesNotMatch(await sidebar.innerText(), /AI Config/);
  await page.locator('label:has(input[name="language"][value="zh"])').click();
  await sidebar.getByText("我的简历", { exact: true }).click();
  await page.waitForURL(dashboard);
}

async function checkManagedRename(page, dir, previous, current) {
  // A directory move and its JSON update need not be visible at the same instant.
  await page.locator("header [role=status]").filter({ hasText: "已保存" }).waitFor();
  const path = join(dir, "AgentResume", current, "resume.json");
  const currentId = new URL(page.url()).pathname.split("/").at(-1);
  const registered = await page.evaluate(async id => {
    const records = await window.agentResume.resumes.list();
    return records.find(record => record.bindingId === id)?.directory;
  }, currentId);
  assert.equal(registered, dirname(path));
  assert.equal(JSON.parse(await readFile(path, "utf8")).title, current);
  await assert.rejects(readFile(join(dir, "AgentResume", previous, "resume.json")), { code: "ENOENT" });
  return path;
}

async function createAndEdit(page, dir) {
  await page.getByRole("button", { name: "新建简历", exact: true }).click();
  await page.getByRole("dialog").getByText("空白简历", { exact: true }).click();
  await page.waitForURL(workbench);
  const titleInput = page.getByPlaceholder("简历名称", { exact: true });
  assert.equal(await titleInput.inputValue(), "未命名简历");
  await titleInput.fill(title);
  await titleInput.blur();
  await checkManagedRename(page, dir, "未命名简历", title);
  const field = page.getByPlaceholder("请输入姓名", { exact: true });
  const preview = page.locator("#resume-preview");
  assert.equal(await field.inputValue(), "");
  await field.fill(name);
  await field.blur();
  await preview.getByText(name, { exact: true }).waitFor();
  assert.equal(await page.locator(".lucide-spell-check-2").count(), 0);
  const url = page.url();
  await page.reload();
  await preview.getByText(name, { exact: true }).waitFor();
  assert.equal(page.url(), url);
  assert.equal(await titleInput.inputValue(), title);
  assert.equal(await field.inputValue(), name);
  assert.equal(await preview.getAttribute("data-page-count"), "1");
}

async function checkTemplate(app, page, dir) {
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "导入 JSON" }).click(),
  ]);
  await chooser.setFiles({
    name: "其他配置.json", mimeType: "application/json", buffer: Buffer.from('{"other":true}'),
  });
  await page.getByText("配置导入失败，请检查文件格式", { exact: true }).waitFor();
  assert.equal(page.url(), dashboard);
  await page.getByRole("button", { name: "新建简历", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("简历名称", { exact: true }).fill("两栏模板测试");
  await dialog.getByText("两栏布局", { exact: true }).click();
  await dialog.getByRole("button", { name: "就用这个模板开始" }).click();
  await page.waitForURL(workbench);
  const template = await exportJson(app, page, join(dir, "两栏模板.json"));
  assert.equal(template.templateId, "modern");
  assert.equal(template.basic.name, "");
  assert.deepEqual(template.projects, []);
  assert.deepEqual(template.experience, []);
  await page.locator("header").getByText("AgentResume", { exact: true }).click();
  await page.waitForURL(dashboard);
}

async function checkPrintDialog(app, page) {
  await app.evaluate(({ dialog }) => {
    dialog.showSaveDialog = async () => ({ canceled: true, filePath: "" });
  });
  const result = await page.evaluate(async () => {
    const payload = { title: "取消", content: "<p>演示</p>", styles: "", margin: 16 };
    const canceled = await window.agentResume.exportPdf(payload);
    const invalid = await window.agentResume.exportPdf({ ...payload, margin: -1 })
      .then(() => "accepted", () => "rejected");
    const { agent, materials } = window.agentResume;
    const unbound = await agent.get("unregistered-folder").then(() => "accepted", () => "rejected");
    const unboundMaterials = await materials.list("unregistered-folder", "").then(() => "accepted", () => "rejected");
    return {
      canceled, invalid, node: typeof window.require, bridge: Object.keys(window.agentResume).sort(),
      agent: Object.keys(agent).sort(), materials: Object.keys(materials).sort(), unbound, unboundMaterials,
    };
  });
  assert.deepEqual(result, {
    canceled: "cancelled", invalid: "rejected", node: "undefined",
    bridge: ["agent", "exportPdf", "materials", "onResumeChange", "resumes", "saveBeforeUnload"],
    agent: ["catalog", "connect", "discover", "externalChats", "get", "importChat", "newThread", "onChange",
      "respond", "selectThread", "send", "setModel", "setOption", "stop"],
    materials: ["choose", "drop", "list", "onChange", "open", "pick", "place", "release", "reveal", "search", "stage", "stageMarkdown"],
    unbound: "rejected", unboundMaterials: "rejected",
  });
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
}

async function importFixture(page, fixture) {
  await page.locator("header").getByText("AgentResume", { exact: true }).click();
  await page.waitForURL(dashboard);
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "导入 JSON" }).click(),
  ]);
  await chooser.setFiles({
    name: "带图分页.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(fixture)),
  });
  await page.waitForURL(workbench);
  const preview = page.locator("#resume-preview");
  await preview.getByText(fixture.basic.name, { exact: true }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  return preview;
}

async function checkAutoFit(app, page, dir) {
  const fixture = JSON.parse(await readFile(new URL("./fixtures/one-page-lists.json", import.meta.url)));
  for (const enabled of [false, true]) {
    fixture.title = enabled ? "列表自动缩放" : "列表原始排版";
    fixture.globalSettings.autoOnePage = enabled;
    const preview = await importFixture(page, fixture);
    await preview.getByText(fixture.projects.at(-1).name, { exact: true }).waitFor();
    await page.waitForFunction(enabled => {
      const preview = document.querySelector("#resume-preview");
      return enabled
        ? Number(preview.querySelector("[data-resume-content]").style.zoom) < 1
        : Number(preview.dataset.pageCount) > 1;
    }, enabled);
    const pages = await verifyPdf(app, page, join(dir, `列表-${enabled}.pdf`), {
      markers: ["技术选型和架构设计"], photo: true,
    });
    if (!enabled) assert.equal(pages, 2);
  }
}

async function importPagedResume(page) {
  const fixture = JSON.parse(await readFile(new URL("./fixtures/one-page-lists.json", import.meta.url)));
  fixture.globalSettings.autoOnePage = false;
  fixture.menuSections.find(section => section.id === "skills").enabled = false;
  fixture.skillContent = "<p><strong>隐藏的技能</strong></p>";
  fixture.basic.customFields.push({
    id: "sample-field", label: "偏好", value: "远程协作", visible: true, displayLabel: true,
  });
  fixture.basic.photo = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 90;
    canvas.height = 120;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#007f83";
    ctx.fillRect(0, 0, 90, 120);
    return canvas.toDataURL();
  });
  const markers = Array.from({ length: 64 }, (_, i) => `分页条目${String(i + 1).padStart(2, "0")}`);
  fixture.projects = [{
    ...fixture.projects[0],
    name: "排版测试",
    description: `<ul class="custom-list">${markers.map(text => `<li>${text}</li>`).join("")}</ul>`,
  }];
  const preview = await importFixture(page, fixture);
  await preview.getByText(markers.at(-1), { exact: true }).waitFor();
  await preview.locator('img[src^="data:image/png"]').first().evaluate(img => img.decode());
  await page.waitForFunction(() => Number(document.querySelector("#resume-preview")?.dataset.pageCount) > 1);
  assert.doesNotMatch(await preview.innerText(), /隐藏的技能/);
  return { markers, fixture };
}

async function readOutput(path) {
  // The final path only appears after Chromium/Electron has renamed its temporary file.
  const deadline = Date.now() + 30_000;
  do {
    try {
      return await readFile(path);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await delay(100);
  } while (Date.now() < deadline);
  assert.fail(`Timed out waiting for export: ${path}`);
}

async function exportFromDialog(page, format, path) {
  await page.locator("header").getByRole("button", { name: "导出", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const button = dialog.getByRole("button", { name: format, exact: true, disabled: false });
  await button.click();
  const bytes = await readOutput(path);
  await button.waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  return bytes;
}

async function exportJson(app, page, path) {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, path);
  const saved = JSON.parse(await exportFromDialog(page, "JSON配置", path));
  const bindingId = new URL(page.url()).pathname.split("/").at(-1);
  const records = await page.evaluate(() => window.agentResume.resumes.list());
  const record = records.find(entry => entry.bindingId === bindingId);
  assert.notEqual(saved.id, bindingId);
  assert.equal(saved.id, record.documentId);
  assert.deepEqual(saved, JSON.parse(await readFile(join(record.directory, "resume.json"), "utf8")));
  return saved;
}

async function verifyPdf(app, page, path, { markers, photo = false }) {
  const preview = page.locator("#resume-preview");
  await page.evaluate(() => document.fonts.ready);
  const pageCount = Number(await preview.getAttribute("data-page-count"));
  const padding = await preview.evaluate(el => parseFloat(getComputedStyle(el).paddingTop));
  const margin = padding * 72 / 96; // CSS px to PDF points
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, path);
  const bytes = await exportFromDialog(page, "PDF", path);
  const { getDocument, OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const pdf = await getDocument({ data: new Uint8Array(bytes) }).promise;
  try {
    assert.equal(pdf.numPages, pageCount, "Printed pages must match the preview");
    assert.ok(bytes.includes("/FontFile"), "PDF must embed fonts");
    const pages = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const sheet = await pdf.getPage(i);
      const { width, height } = sheet.getViewport({ scale: 1 });
      assert.ok(Math.abs(width - 595) < 2 && Math.abs(height - 842) < 2, `Expected A4, got ${width} x ${height}`);
      const { items } = await sheet.getTextContent();
      const text = items.map(item => item.str).join("").replace(/\s/g, "");
      assert.ok(text, `Unexpected blank page ${i}`);
      for (const item of items.filter(item => item.str?.trim())) {
        const [, , , , x, y] = item.transform;
        assert.ok(x >= margin - 2 && x + item.width <= width - margin + 2 &&
          y >= margin - 2 && y <= height - margin + 2,
          `Text outside page ${i} margins at ${x},${y}`);
      }
      pages.push(text);
      if (i === 1 && photo) {
        const { fnArray } = await sheet.getOperatorList();
        assert.ok(fnArray.some(op => op === OPS.paintImageXObject || op === OPS.paintInlineImageXObject),
          "Photo missing from PDF");
      }
    }
    const text = pages.join("");
    for (const marker of markers) {
      assert.equal(text.split(marker).length, 2, `Expected exactly one occurrence of ${marker}`);
    }
    return pageCount;
  } finally {
    await pdf.destroy();
  }
}

async function runDesktop(profile, check) {
  const executablePath = process.env.AGENTRESUME_TEST_EXE;
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(HOME|USERPROFILE|AGENTRESUME_DEV_ORIGIN|ELECTRON_RUN_AS_NODE)$/i.test(key)) delete env[key];
  }
  env.USERPROFILE = env.HOME = dirname(profile);
  if (executablePath && process.platform === "win32") {
    // Windows accepts both Path and PATH. Remove inherited developer tools from either spelling.
    for (const key of Object.keys(env)) if (key.toUpperCase() === "PATH") delete env[key];
    env.PATH = join(process.env.SystemRoot, "System32");
  }
  const app = await launchDesktop({
    executablePath,
    env,
    args: [...(executablePath ? [] : [root]), `--user-data-dir=${profile}`],
  });
  try {
    if (executablePath) assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
    assert.equal(await app.evaluate(({ app }) => app.getPath("userData")), profile);
    assert.equal(await app.evaluate(() => process.getBuiltinModule("os").homedir()), dirname(profile));
    const remote = [];
    await app.context().route(/^https?:\/\//, route => {
      const request = route.request();
      remote.push(`${request.method()} ${new URL(request.url()).origin}`);
      return route.abort();
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(15_000);
    await page.waitForURL(dashboard);
    await check(app, page);
    assert.deepEqual(remote, [], "Desktop editing and export must work locally");
  } finally {
    await app.close();
  }
}

test("desktop launch, language, manual edits, offline export and restart", { timeout: 150_000 }, async t => {
  const temp = resolve(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-p1-"));
  const profile = join(dir, "profile");
  t.after(async () => {
    assert.equal(dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  await runDesktop(profile, async (app, page) => {
    await checkDashboard(page);
    await checkTemplate(app, page, dir);
    await createAndEdit(page, dir);
    await checkPrintDialog(app, page);
    const single = await verifyPdf(app, page, join(dir, "中文简历.pdf"), { markers: [name] });
    await checkAutoFit(app, page, dir);
    const { markers, fixture } = await importPagedResume(page);
    const paged = await verifyPdf(app, page, join(dir, "带图分页.pdf"), { markers, photo: true });
    t.diagnostic(`A4 pages matching preview: ${single} (Chinese), ${paged} (photo and ${markers.length} list items)`);
    const exported = await exportJson(app, page, join(dir, "导入后.json"));
    assert.deepEqual(exported.menuSections, fixture.menuSections);
    assert.equal(exported.skillContent, fixture.skillContent);
    assert.deepEqual(exported.projects, fixture.projects);
    assert.deepEqual(exported.basic.customFields, fixture.basic.customFields);
  });
  await runDesktop(profile, async (app, page) => {
    await page.getByText(title, { exact: true }).click();
    await page.waitForURL(workbench);
    await page.locator("#resume-preview").getByText(name, { exact: true }).waitFor();
    const saved = await exportJson(app, page, join(dir, "重启后.json"));
    assert.equal(saved.basic.name, name);
    assert.equal(saved.title, title);
  });
});

async function checkHistoryMenu(page, field, read) {
  const header = page.locator("header");
  const history = header.getByRole("button", { name: "历史版本", exact: true });
  const agent = header.getByRole("button", { name: /^(打开|收起) Agent 对话$/ });
  const exportButton = header.getByRole("button", { name: "导出", exact: true });
  const [left, middle, right] = await Promise.all([history, agent, exportButton].map(button => button.boundingBox()));
  assert.ok(left.x + left.width <= middle.x && middle.x + middle.width <= right.x,
    "Header actions should appear left to right as history, Agent, export");
  assert.equal(await header.getByRole("button", { name: /^(撤销|重做)$/ }).count(), 0);

  const menu = page.getByRole("menu");
  const undo = menu.getByRole("menuitem", { name: "撤销", exact: true });
  const redo = menu.getByRole("menuitem", { name: "重做", exact: true });
  await history.click();
  assert.equal(await undo.isDisabled(), true, "Undo must not reapply a stale pre-external snapshot");
  assert.equal(await redo.isDisabled(), true);
  // Wait for the menu to settle and reach an enabled item before dismissing it.
  await menu.getByRole("menuitem", { name: "查看历史版本" }).hover();
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });

  await field.fill("下一次手改");
  for (const [item, expected] of [[undo, "失败时保留"], [redo, "下一次手改"]]) {
    await history.click();
    assert.equal(await item.isEnabled(), true);
    await item.click();
    await menu.waitFor({ state: "hidden" });
    assert.equal(await field.inputValue(), expected);
    await header.getByText("已保存", { exact: true }).waitFor();
    const saved = await read();
    assert.equal(saved.basic.name, expected);
    assert.equal(saved.title, "外部保留");
  }
}

test("P1 migration, failed write retry, and closing with a pending edit", { timeout: 90_000 }, async t => {
  const temp = resolve(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-migration-"));
  const profile = join(dir, "profile");
  t.after(async () => {
    assert.equal(dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const old = { id: "demo", title: "旧版迁移测试", basic: { name: "原姓名" } };
  const renamed = "迁移后改名";
  let path = join(dir, "AgentResume", old.title, "resume.json");
  const read = async () => JSON.parse(await readFile(path, "utf8"));
  await runDesktop(profile, async (_app, page) => {
    await page.evaluate(data => {
      localStorage.setItem("magic-resume-index", JSON.stringify({ ids: [data.id], activeResumeId: data.id, version: 0 }));
      localStorage.setItem("magic-resume-doc:" + data.id, JSON.stringify(data));
    }, old);
    await page.reload();
    const migrate = page.getByRole("button", { name: "迁移简历" });
    await migrate.waitFor();
    await assert.rejects(read(), { code: "ENOENT" });
    await migrate.click();
    await page.getByText(old.title, { exact: true }).click();
    await page.waitForURL(workbench);
    const field = page.getByPlaceholder("请输入姓名", { exact: true });
    assert.equal(await field.inputValue(), old.basic.name);
    const original = await read();
    assert.notEqual(original.id, old.id);
    await writeFile(path, "{");
    const header = page.locator("header");
    await header.getByText(/简历文件损坏/).waitFor();
    await field.fill("失败时保留");
    await header.getByText("保存失败", { exact: true }).waitFor();
    await header.getByText("AgentResume").click();
    await page.locator("[data-sonner-toast][data-type=error]").first().waitFor();
    assert.match(page.url(), workbench);
    assert.equal(await field.inputValue(), "失败时保留");
    assert.equal(await readFile(path, "utf8"), "{");
    await writeFile(path, JSON.stringify({ ...original, title: "外部保留" }));
    await header.getByText("保存失败", { exact: true }).click();
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await header.getByText("已保存", { exact: true }).waitFor();
    assert.equal((await read()).basic.name, "失败时保留");
    assert.equal((await read()).title, "外部保留");
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await checkHistoryMenu(page, field, read);
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("magic-resume-doc:demo"))), old);
    const titleInput = page.getByPlaceholder("简历名称", { exact: true });
    await titleInput.fill(renamed);
    await titleInput.press("Enter");
    path = await checkManagedRename(page, dir, old.title, renamed);
    await field.fill("退出前输入");
  });
  assert.equal((await read()).basic.name, "退出前输入");
  await runDesktop(profile, async (_app, page) => {
    await page.getByText(renamed, { exact: true }).waitFor();
    assert.equal(await page.locator("[data-resume-id]").count(), 1);
    assert.equal(await page.getByRole("button", { name: "迁移简历" }).count(), 0);
  });
});
