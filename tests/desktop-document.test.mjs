import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  changedSections, mergeEdit, normalizeDocument, sameDocument,
} from "../build/desktop/main/document.cjs";

const fixture = JSON.parse(await readFile(new URL("./fixtures/one-page-lists.json", import.meta.url)));
const project = id => ({ id, name: id, description: "<p>测试内容</p>" });
const sample = () => normalizeDocument({
  id: "doc", basic: { name: "测试", phone: "0" }, projects: [project("a"), project("b")],
  customData: { "custom-notes": [{ id: "a", title: "其他资料" }] },
});

test("legacy Magic data gets stable metadata, empty defaults and no example entries", () => {
  const original = structuredClone(fixture);
  const actual = normalizeDocument(fixture);
  assert.deepEqual(original, fixture);
  for (const key of Object.keys(original)) assert.deepEqual(actual[key], original[key], key);
  assert.deepEqual(normalizeDocument(fixture), actual);
  assert.deepEqual(normalizeDocument(actual), actual);
  const blank = normalizeDocument({ basic: {} });
  assert.equal(blank.basic.name, "");
  assert.equal(blank.basic.photo, "");
  assert.deepEqual(blank.education, []);
  assert.deepEqual(blank.experience, []);
  assert.deepEqual(blank.projects, []);
  assert.deepEqual(blank.menuSections.map(row => row.id), ["basic"]);
  assert.deepEqual(sample().menuSections.map(row => row.id), ["basic", "projects", "custom-notes"]);
});

test("formatting, extension data, native images and hidden fields survive normalization", () => {
  const rich = '<ol start="3"><li><p style="text-align: right"><mark data-color="#123456" style="background-color: rgb(18, 52, 86); color: inherit"><span style="font-size: 18px"><strong>测试</strong></span></mark> <a target="_blank" rel="noopener noreferrer" href="https://example.org/?a=1&amp;b=2">项目</a></p></li></ol>';
  const original = sample();
  original.basic.customFields.push({ id: "url", label: "网址", value: "example.org", visible: false, customFlag: 2 });
  original.projects[0].description = rich;
  original.projects[0].visible = false;
  original.customData["custom-notes"][0].description = "1 < 2，3 > 2";
  original.menuSections[1].enabled = false;
  original.menuSections[2].order = 8;
  original.education.push({ id: "school", school: "演示学校", degree: "", major: "", startDate: "", endDate: "",
    logo: "data:image/png;base64,AA==", visible: true, description: rich });
  original.extra = { unknown: ["extension"], flag: false };
  assert.deepEqual(normalizeDocument(original), original);
});

test("missing visibility shows education and experience; publication DOI links remain intact", () => {
  const normalized = normalizeDocument({
    basic: {}, menuSections: [],
    education: [{ id: "a", school: "演示学校" }], experience: [{ id: "b", company: "示例公司" }],
    publications: [{ id: "c", title: "测试论文", link: "doi:10.1000/example" }],
  });
  assert.equal(normalized.education[0].visible, true);
  assert.equal(normalized.experience[0].visible, true);
  assert.equal(normalized.publications[0].link, "doi:10.1000/example");
  assert.deepEqual(normalized.menuSections.map(section => section.id), ["basic", "experience", "education", "publications"]);
});

test("invalid documents identify their field, including malformed references and IDs", () => {
  for (const [patch, reason] of [
    [{ basic: null }, "basic"],
    [{ basic: { name: 12 } }, "basic.name"],
    [{ basic: { fieldOrder: [{ id: "a", key: "githubKey" }] } }, "basic.fieldOrder[0].key"],
    [{ basic: { photoConfig: { visible: 1 } } }, "basic.photoConfig.visible"],
    [{ menuSections: [{ id: "basic" }, { id: "basic" }] }, "menuSections[1].id"],
    [{ menuSections: [{ id: "projects", order: -1 }] }, "menuSections[0].order"],
    [{ menuSections: [{ id: "projects", enabled: "false" }] }, "menuSections[0].enabled"],
    [{ menuSections: [{ id: "basic" }], customData: { "custom-missing": [] } }, "customData.custom-missing"],
    [{ globalSettings: { pagePadding: -1 } }, "globalSettings.pagePadding"],
    [{ globalSettings: { lineHeight: "large" } }, "globalSettings.lineHeight"],
    [{ projects: [project("a"), project("a")] }, "projects[1].id"],
    [{ projects: [{}] }, "projects[0].id"],
    [{ projects: [{ id: "a", visible: "yes" }] }, "projects[0].visible"],
    [{ experience: [{ id: "a", details: [] }] }, "experience[0].details"],
    [{ certificates: { id: "a" } }, "certificates"],
  ]) {
    assert.throws(() => normalizeDocument({ basic: {}, ...patch }), e => e.message.includes(reason), reason);
  }
});

test("active content, prototype keys and malformed URL attributes are rejected", () => {
  for (const html of [
    '<img src="x" onerror="alert(1)">', '<script>1</script>', '<p onclick="x()">正文</p>',
    '<a href="javascript:test()">链接</a>', '<a href="java&#x73;cript:test()">链接</a>',
    '<svg onload="alert(1)"></svg>', '<span style="background:url(x)">正文</span>',
  ]) {
    assert.throws(() => normalizeDocument({ basic: {}, skillContent: html }), /skillContent/);
  }
  const polluted = JSON.parse('{"basic":{},"other":{"__proto__":{"polluted":true}}}');
  assert.throws(() => normalizeDocument(polluted), /other/);
  assert.equal({}.polluted, undefined);
});

test("UI actions and object key order alone never create a save", () => {
  const base = sample();
  const edited = Object.fromEntries(Object.entries(base).reverse());
  edited.activeSection = "projects";
  edited.updatedAt = new Date().toISOString();
  edited.draggingProjectId = "b";
  assert.ok(sameDocument(base, edited));
  assert.deepEqual(changedSections(base, edited), []);
  assert.deepEqual(mergeEdit(base, edited, base), base);
});

test("a manual field edit applies to the latest row by id, even after an external reorder", () => {
  const base = sample();
  const edited = structuredClone(base);
  edited.id = "renderer-binding-id";
  edited.projects[0].description = "<p>手改</p>";
  edited.basic.name = "新名称";
  const latest = structuredClone(base);
  latest.projects[0].description = "先完成的修改";
  latest.projects[0].role = "新角色";
  latest.projects.reverse();
  latest.basic.phone = "1";
  latest.extra = { preserve: true };
  const untouched = structuredClone(latest);
  const result = mergeEdit(base, edited, latest);
  assert.deepEqual(latest, untouched);
  assert.deepEqual(result.projects.map(row => row.id), ["b", "a"]);
  assert.equal(result.projects[1].role, "新角色");
  assert.equal(result.projects[1].description, "<p>手改</p>");
  assert.equal(result.basic.phone, "1");
  assert.equal(result.basic.name, "新名称");
  assert.deepEqual(result.extra, latest.extra);
  assert.equal(result.id, "doc");
  assert.deepEqual(changedSections(latest, result).sort(), ["basic", "projects"]);
});

test("explicit reordering, adding and deleting entries preserve concurrent edits", () => {
  const base = sample();
  const latest = structuredClone(base);
  latest.projects[1].name = "保留";
  latest.projects.push(project("foreign"));
  const edited = structuredClone(base);
  edited.projects = [edited.projects[1], project("new"), edited.projects[0]];
  const merged = mergeEdit(base, edited, latest);
  assert.deepEqual(merged.projects.map(row => row.id), ["b", "new", "a", "foreign"]);
  assert.equal(merged.projects[0].name, "保留");
  edited.projects = edited.projects.slice(0, 1);
  edited.menuSections = edited.menuSections.filter(item => item.id !== "custom-notes");
  delete edited.customData["custom-notes"];
  const removed = mergeEdit(base, edited, latest);
  assert.deepEqual(removed.projects.map(row => row.id), ["b", "foreign"]);
  assert.deepEqual(removed.customData, {});
  assert.deepEqual(removed.menuSections.map(item => item.id), ["basic", "projects"]);
});
