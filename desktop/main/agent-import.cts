import { createHash } from "node:crypto";
import { normalizeDocument, object, strictJsonObject, type NativeDocument } from "./document.cjs";

export const importDescription = [
  "仅在用户要求整份导入时，一次替换本次对话绑定简历的全部正文。缺省内容清空，保留简历身份、模板和主题。",
  "先确认已读完整份文档。忠实保留原语言、事实、日期和链接，不确定的内容留空并说明。不要提交路径、ID、图片、样式或 HTML。",
  "描述、技能、自我评价用原文字符串或要点字符串数组。其他联系方式放 basic.customFields，奖项和文字证书等放 customSections。",
  "只需导入一次。仅补充或修改局部内容时使用 commit-resume。",
].join("");

const text = { type: "string" } as const;
const prose = { anyOf: [text, { type: "array", items: text }] };
const status = { type: "string", enum: ["", "published", "accepted", "preprint", "submitted"] } as const;
const plain = (keys: string) => Object.fromEntries(keys.split(" ").map(key => [key, text]));
const shape = (properties: Record<string, unknown>) => ({
  type: "object" as const, additionalProperties: false, properties,
});
const list = (fields: Record<string, unknown>) => ({ type: "array", items: shape(fields) });

// Keep the same plain-text field names as Magic's PDF / Markdown extraction.
// Neither a document identifier nor a file path belongs in this tool.
const basic = plain("name title email phone location employementStatus birthDate");
const contact = plain("label value");
const experience = { ...plain("company position date"), details: prose };
const education = { ...plain("school major degree startDate endDate gpa"), description: prose };
const projects = { ...plain("name role date link linkLabel"), description: prose };
const publications = { ...plain("title authors highlightedAuthor venue date link"), status, description: prose };
const customItem = { ...plain("title subtitle dateRange"), description: prose };
const customSection = { title: text, items: list(customItem) };
const personal = { ...basic, customFields: list(contact) };

export const importSchema = shape({
  basic: shape(personal), experience: list(experience), education: list(education), projects: list(projects),
  publications: list(publications), skills: prose, selfEvaluation: prose, customSections: list(customSection),
});

type Fields = Record<string, unknown>;
type Row = Fields & { id: string };

function fail(path: string, reason: string): never {
  throw new Error(path + "：" + reason);
}

function checked(value: unknown, fields: Fields, path: string) {
  const data = object(value, path);
  for (const key of Object.keys(data)) {
    if (!Object.hasOwn(fields, key)) fail(path + "." + key, "整份导入不接受该字段");
  }
  return data;
}

function string(value: unknown, path: string) {
  if (typeof value !== "string") fail(path, "需要纯文本字符串");
  return value.trim();
}

function array(value: unknown, path: string): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail(path, "需要数组");
  return value;
}

function escape(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replace(/\r\n?|\n/g, "<br>");
}

function description(value: unknown, path: string, plainText = false) {
  if (typeof value === "string") {
    const paragraph = value.trim();
    return plainText || !paragraph ? paragraph : "<p>" + escape(paragraph) + "</p>";
  }
  const lines = array(value, path).map((item, i) => string(item, path + "[" + i + "]")).filter(Boolean);
  if (plainText || !lines.length) return lines.join("\n");
  return "<ul>" + lines.map(line => "<li>" + escape(line) + "</li>").join("") + "</ul>";
}

function fieldsOf(data: Fields, fields: Fields, path: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, field] of Object.entries(fields)) {
    const at = path + "." + key;
    const value = data[key];
    // Magic renders publication notes as plain text, not as editor HTML.
    const content = field === prose ? description(value, at, fields === publications)
      : value === undefined ? "" : string(value, at);
    if (field === status && !status.enum.some(option => option === content)) fail(at, "未知的发表状态");
    result[key] = content;
  }
  return result;
}

// A retry of the same import must compare equal to the saved document.
// Scope IDs to this resume, section and slot, including duplicate entries.
function entryId(resume: string, path: string, content: unknown) {
  return createHash("sha256").update(JSON.stringify([resume, path, content])).digest("hex").slice(0, 32);
}

function entries(resume: string, input: unknown, fields: Fields, path: string) {
  return array(input, path).map((value, index) => {
    const at = path + "[" + index + "]";
    const item = fieldsOf(checked(value, fields, at), fields, at);
    if (!Object.entries(item).some(([key, value]) => value && !["label", "linkLabel", "highlightedAuthor", "status"].includes(key))) {
      fail(at, "条目没有有效内容，请提供原文或移除该条目");
    }
    return { ...item, id: entryId(resume, at, item), visible: true };
  });
}

function basicInfo(latest: NativeDocument, input: unknown) {
  const data = checked(input === undefined ? {} : input, personal, "basic");
  const contents = fieldsOf(data, basic, "basic");
  const customFields = entries(latest.id, data.customFields, contact, "basic.customFields")
    .map(item => ({ ...item, custom: true, displayLabel: true }));
  const order = (latest.basic.fieldOrder as Row[]).map(row =>
    contents[String(row.key)] ? { ...row, visible: true } : row);
  // Older resumes may not list every built-in field. Preserve the user's
  // labels, order and icons, but make every imported value reachable.
  for (const row of normalizeDocument({ basic: {} }).basic.fieldOrder as Row[]) {
    if (contents[String(row.key)] && !order.some(item => item.key === row.key)) {
      order.push({ ...row, id: entryId(latest.id, "basic.fieldOrder", row.key) });
    }
  }
  return {
    hasContent: Object.values(contents).some(Boolean) || customFields.length > 0,
    info: { ...latest.basic, ...contents, fieldOrder: order, customFields, photo: "",
      githubUseName: "", githubContributionsVisible: false },
  };
}

export function applyAgentImport(latest: NativeDocument, input: unknown): NativeDocument {
  const request = checked(strictJsonObject(input), importSchema.properties, "$");
  const { id } = latest;
  const { info, hasContent } = basicInfo(latest, request.basic);
  const customData: Fields = {};
  const custom = array(request.customSections, "customSections").map((value, index) => {
    const path = "customSections[" + index + "]";
    const section = checked(value, customSection, path);
    const title = section.title === undefined ? "" : string(section.title, path + ".title");
    const items = entries(id, section.items, customItem, path + ".items");
    if (!items.length) fail(path + ".items", "自定义栏目需要至少一条有效内容");
    const key = "custom-" + entryId(id, path, title);
    customData[key] = items;
    return { id: key, title: title || "其他信息", icon: "FileText", enabled: true };
  });
  // Start with empty content, never with a sample resume. Use the same
  // normalizer as JSON imports to infer enabled sections and validate links.
  const body = normalizeDocument({
    basic: info, customData,
    education: entries(id, request.education, education, "education"),
    experience: entries(id, request.experience, experience, "experience"),
    projects: entries(id, request.projects, projects, "projects"),
    publications: entries(id, request.publications, publications, "publications"),
    skillContent: description(request.skills, "skills"),
    selfEvaluationContent: description(request.selfEvaluation, "selfEvaluation"),
  });
  const inferred = body.menuSections as Row[];
  if (!hasContent && inferred.length === 1) fail("$", "没有提取到有效简历内容，请检查原文是否完整");
  const imported = new Set(inferred.map(item => item.id));
  const menu = (latest.menuSections as Row[]).filter(item => !item.id.startsWith("custom"))
    .map(item => imported.has(item.id) ? { ...item, enabled: true } : item);
  for (const row of inferred) {
    if (!row.id.startsWith("custom") && !menu.some(item => item.id === row.id)) menu.push(row);
  }
  return normalizeDocument({
    ...latest, basic: body.basic, projects: body.projects, experience: body.experience,
    education: body.education, publications: body.publications, skillContent: body.skillContent,
    selfEvaluationContent: body.selfEvaluationContent, certificates: [], customData,
    menuSections: [...menu, ...custom].map((item, order) => ({ ...item, order })),
  });
}
