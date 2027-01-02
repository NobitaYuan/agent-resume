import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { applyAgentImport, importDescription, importSchema } from "../build/desktop/main/agent-import.cjs";
import { normalizeDocument } from "../build/desktop/main/document.cjs";
import { official } from "../build/desktop/main/files.cjs";
import { ResumeLibrary } from "../build/desktop/main/library.cjs";

const latest = () => normalizeDocument({
  id: "local-sample", title: "单独保存的简历", templateId: "timeline", extension: { preserved: true },
  globalSettings: { themeColor: "#135790", dateFormat: "YYYY.MM", baseFontSize: 14 },
  basic: {
    name: "旧资料", phone: "旧电话", photo: "old.jpg", layout: "center", icons: { email: "Mail" },
    githubKey: "synthetic-compatibility-value", githubUseName: "old", githubContributionsVisible: true,
    fieldOrder: [{ id: "one", key: "name", label: "姓名", visible: false }],
    customFields: [{ id: "private", label: "旧字段", value: "旧资料" }],
  },
  projects: [{ id: "old", name: "旧项目" }], certificates: [{ id: "old", url: "sample.png" }],
  skillContent: "<p>旧技能</p>", selfEvaluationContent: "<p>旧介绍</p>",
  menuSections: [{ id: "basic" }, { id: "experience", title: "职业经历", icon: "Briefcase", enabled: false },
    { id: "custom-legacy", title: "旧栏目" }],
  customData: { "custom-legacy": [{ id: "legacy", title: "旧内容" }] },
});

const input = () => ({
  basic: { name: "示例姓名", title: "前端开发工程师", email: "demo@example.test",
    customFields: [{ label: "网站", value: "https://example.test/about" }] },
  experience: [{ company: "示例科技", position: "前端工程师", date: "2023.06 - 2025.12",
    details: ["维护 A & B", "3.5 年 <开发> 经历"] }],
  skills: ["TypeScript", "React"],
});

test("import-resume preserves identity and layout, replaces all body fields and exposes missing or hidden columns", () => {
  const original = latest();
  const content = input();
  const before = structuredClone([original, content]);
  const result = applyAgentImport(original, content);
  assert.deepEqual([original, content], before);
  for (const key of ["id", "title", "createdAt", "updatedAt", "templateId", "globalSettings", "extension"]) {
    assert.deepEqual(result[key], original[key]);
  }
  assert.equal(result.basic.githubKey, original.basic.githubKey);
  assert.equal(result.basic.githubContributionsVisible, false);
  assert.equal(result.basic.layout, "center");
  assert.deepEqual(result.basic.icons, original.basic.icons);
  assert.equal(result.basic.phone, "");
  assert.equal(result.basic.photo, "");
  assert.equal(result.basic.name, content.basic.name);
  assert.deepEqual(result.basic.fieldOrder.filter(row => row.visible).map(row => row.key), ["name", "title", "email"]);
  assert.equal(result.basic.customFields.length, 1);
  assert.equal(result.basic.customFields[0].value, content.basic.customFields[0].value);
  assert.deepEqual(result.projects, []);
  assert.deepEqual(result.certificates, []);
  assert.deepEqual(result.customData, {});
  assert.equal(result.selfEvaluationContent, "");
  assert.equal(result.skillContent, "<ul><li>TypeScript</li><li>React</li></ul>");
  assert.equal(result.experience[0].date, "2023.06 - 2025.12");
  assert.equal(result.experience[0].details, "<ul><li>维护 A &amp; B</li><li>3.5 年 &lt;开发&gt; 经历</li></ul>");
  assert.deepEqual(result.menuSections.map(row => row.id), ["basic", "experience", "skills"]);
  assert.ok(result.menuSections.every(row => row.enabled));
  assert.equal(result.menuSections[1].title, "职业经历");
  assert.equal(result.menuSections[1].icon, "Briefcase");
  assert.deepEqual(applyAgentImport(result, content), result);
});

test("duplicate entries, custom sections, links and escaped paragraphs survive a faithful import and retry", () => {
  const content = {
    education: [{ school: "Example", gpa: "3.5 / 4.0" }],
    projects: [{ name: "测试项目", link: "https://example.test/p?a=1&b=2", linkLabel: "演示" }],
    publications: [{ title: "离线测试", status: "accepted", link: "doi:10.1234/example",
      description: ["第一行", "第二行"] }],
    selfEvaluation: "a < b\n<script>示例</script>",
    customSections: [
      { title: "奖项", items: [{ title: "奖学金" }, { title: "奖学金" }] },
      { title: "奖项", items: [{ dateRange: "2026", description: ["其他 <img>"] }] },
    ],
  };
  const result = applyAgentImport(normalizeDocument({ basic: {} }), content);
  assert.equal(result.basic.name, "");
  assert.equal(result.education[0].gpa, "3.5 / 4.0");
  assert.equal(result.projects[0].link, content.projects[0].link);
  assert.equal(result.projects[0].linkLabel, "演示");
  assert.equal(result.publications[0].description, "第一行\n第二行");
  assert.equal(result.selfEvaluationContent, "<p>a &lt; b<br>&lt;script&gt;示例&lt;/script&gt;</p>");
  const custom = result.menuSections.filter(item => item.title === "奖项");
  assert.equal(custom.length, 2);
  assert.notEqual(custom[0].id, custom[1].id);
  const [one, two] = custom.map(section => result.customData[section.id]);
  assert.notEqual(one[0].id, one[1].id);
  assert.equal(two[0].description, "<ul><li>其他 &lt;img&gt;</li></ul>");
  assert.deepEqual(applyAgentImport(result, content), result);
});

test("an empty extraction or malformed field never counts as valid resume content", () => {
  assert.equal(importSchema.type, "object");
  assert.equal(importSchema.additionalProperties, false);
  assert.match(importDescription, /整份导入/);
  for (const [args, reason] of [
    [{}, /有效简历内容/],
    [{ basic: { name: " " }, skills: ["\t"], customSections: [] }, /有效简历内容/],
    [{ basic: { customFields: [{ label: "空" }] } }, /basic\.customFields\[0\]/],
    [{ projects: [{ linkLabel: "空" }] }, /projects\[0\]/],
    [{ experience: [{ company: "示例", details: ["正常", 12] }] }, /experience\[0\]\.details\[1\]/],
    [{ education: [{ school: null }] }, /education\[0\]\.school/],
    [{ projects: [{ link: "javascript:void(0)" }] }, /projects\[0\]\.link/],
    [{ publications: [{ status: "unknown" }] }, /publications\[0\]\.status/],
    [{ customSections: [{ title: "只有栏目" }] }, /customSections\[0\]\.items/],
    [{ basic: { githubKey: "ignored" } }, /basic\.githubKey/],
    [{ ...input(), templateId: "other" }, /templateId/],
    [{ ...input(), title: "改名" }, /title/],
    [{ ...input(), path: "../other" }, /path/],
    [{ ...input(), changes: [] }, /changes/],
    [JSON.parse('{"basic":{"__proto__":{"name":"x"}}}'), /不安全/],
  ]) assert.throws(() => applyAgentImport(latest(), args), reason);
});

test("the bound library validates before writing, saves one version, refreshes preview and supports recovery", async t => {
  const temp = await realpath(tmpdir());
  const dir = await mkdtemp(join(temp, "agentresume-import-"));
  const events = [];
  const library = new ResumeLibrary(join(dir, "offline.sqlite"), join(dir, "简历"), event => events.push(event));
  t.after(async () => {
    library.close();
    assert.equal(dirname(dir), temp);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  await library.start();
  const record = await library.create(latest(), "created");
  const other = await library.create({ title: "独立简历", basic: {} }, "created");
  const id = record.bindingId;
  const target = await library.agentTarget(id);
  const file = official(record);
  const source = join(record.directory, "原件.md");
  await writeFile(source, "虚构导入原件");
  const submit = (args, signal = new AbortController().signal) =>
    library.agentCommit(target, args, signal, "import-resume");
  const before = await readFile(file);
  await assert.rejects(submit({}), /有效简历内容/);
  await assert.rejects(submit({ ...input(), education: [{ school: 1 }] }), /education\[0\]\.school/);
  await assert.rejects(submit(input(), AbortSignal.abort()), /abort/i);
  assert.deepEqual(await readFile(file), before);
  assert.equal(library.versions(id).length, 1);
  assert.deepEqual(events, []);

  const [saved, retry] = await Promise.all([submit(input()), submit(input())]);
  assert.equal(saved.changed, true);
  assert.equal(saved.historySaved, true);
  assert.deepEqual(retry, { changed: false, historySaved: true, changedSections: [] });
  assert.equal(events.length, 1);
  assert.equal(events[0].bindingId, id);
  assert.deepEqual(events[0].agentSections, ["basic", "experience", "skills"]);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), events[0].document);
  assert.deepEqual(JSON.parse(await readFile(official(other), "utf8")), other.document);
  assert.deepEqual(library.versions(id).map(item => item.source), ["agent", "created"]);
  await library.restore(id, 1);
  const restored = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(restored.projects, record.document.projects);
  assert.deepEqual(restored.customData, record.document.customData);
  assert.equal(await readFile(source, "utf8"), "虚构导入原件");
});
