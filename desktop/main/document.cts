import { isDeepStrictEqual } from "node:util";

type Fields = Record<string, unknown>;
type Row = Fields & { id: string };
export type NativeDocument = Row & {
  title: string;
  createdAt: string;
  updatedAt: string;
  basic: Fields;
};

const transient = new Set(["activeSection", "draggingProjectId", "updatedAt"]);
const reserved = new Set(["__proto__", "constructor", "prototype"]);

function invalid(path: string, reason: string): never {
  throw new Error(path + "：" + reason);
}

function isObject(value: unknown): value is Fields {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function object(value: unknown, path: string): Fields {
  return isObject(value) ? value : invalid(path, "需要对象");
}

// IPC can contain non-JSON values. Only copy plain data, including future
// extension fields, before normalization or merging with another version.
function copy(value: unknown, path = "$", depth = 0, strict = false): unknown {
  if (depth > 64) invalid(path, "数据嵌套过深");
  if (value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value)) return value;
  if (Array.isArray(value)) return Array.from(value, (item, i) => copy(item, path + "[" + i + "]", depth + 1, strict));
  if (!isObject(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    invalid(path, "需要有效的 JSON 数据");
  }
  const result: Fields = {};
  for (const [key, field] of Object.entries(value)) {
    if (reserved.has(key)) invalid(path, "包含不安全的字段名");
    if (strict || field !== undefined) result[key] = copy(field, path + "." + key, depth + 1, strict);
  }
  return result;
}

// Tool calls must contain only JSON. Unlike the editor's optional IPC fields,
// a supplied property must never silently disappear from the request.
export function strictJsonObject(value: unknown): Fields {
  return object(copy(value, "$", 0, true), "$");
}

function string(value: unknown, path: string, fallback = ""): string {
  if (value === undefined) return fallback;
  return typeof value === "string" ? value : invalid(path, "需要字符串");
}

export function identifier(value: unknown, path: string): string {
  const id = string(value, path);
  if (!id.trim() || reserved.has(id)) invalid(path, "需要有效的非空标识");
  return id;
}

function strings(data: Fields, path: string, keys: string[]) {
  for (const key of keys) data[key] = string(data[key], path + "." + key);
}

function flags(data: Fields, path: string, keys: string[]) {
  for (const key of keys) {
    if (data[key] !== undefined && typeof data[key] !== "boolean") invalid(path + "." + key, "需要布尔值");
  }
}

function numbers(data: Fields, path: string, keys: string[], min: number, max: number) {
  for (const key of keys) {
    const value = data[key];
    if (value !== undefined && (typeof value !== "number" || value < min || value > max)) {
      invalid(path + "." + key, "需要 " + min + " 到 " + max + " 之间的数值");
    }
  }
}

function rows(value: unknown, path: string, visit: (row: Row, field: string) => void): Row[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) invalid(path, "需要数组");
  const ids = new Set<string>();
  return value.map((item, i) => {
    const field = path + "[" + i + "]";
    const data = object(item, field);
    const id = identifier(data.id, field + ".id");
    if (ids.has(id)) invalid(field + ".id", "同一栏目中的标识重复");
    ids.add(id);
    const row = { ...data, id };
    flags(row, field, ["visible"]);
    visit(row, field);
    return row;
  });
}

function link(value: string, path: string, image = false) {
  const src = value.trim();
  if (!src || /^https?:\/\//i.test(src)) return;
  if (image && /^data:image\/[\w.+-]+[;,]/i.test(src)) return;
  if (!image && /^(?:tel|mailto):/i.test(src)) return;
  // Accept bare domains and local paths. Reject encoded or split schemes.
  if (/[:&\x00-\x1f]/.test(src.split(/[/?#]/, 1)[0])) invalid(path, "不支持的链接格式");
}

// The editor reads these fragments as HTML. Check the complete tag and its
// attributes, preserving the original markup and spacing verbatim on success.
const tags = new Set("p br h1 h2 h3 h4 h5 h6 ul ol li a strong b u i em s strike del div span code pre mark sub sup blockquote hr small".split(" "));
const attributes = new Set("class title style href rel target start type value dir lang data-color data-type".split(" "));
function richText(value: unknown, path: string): string {
  const text = string(value, path);
  const tag = /<(\/?)([a-z][a-z0-9-]*)/iy;
  const attr = /\s+([\w-]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)'|([^\s"'<>]+))/y;
  const end = /\s*\/?>/y;
  const start = /<[a-z!/?]/gi;
  // Plain text without markup is escaped by the editor.
  const lastTagEnd = text.lastIndexOf(">");
  if (lastTagEnd < 0 || !/<\/?[a-z]/i.test(text.slice(0, lastTagEnd))) return text;
  while (start.exec(text)) {
    if (start.lastIndex - 2 > lastTagEnd) break;
    tag.lastIndex = start.lastIndex - 2;
    const match = tag.exec(text);
    if (!match || !tags.has(match[2].toLowerCase())) invalid(path, "包含不支持的富文本标签");
    let cursor = tag.lastIndex;
    for (;;) {
      end.lastIndex = cursor;
      if (end.test(text)) break;
      attr.lastIndex = cursor;
      const part = attr.exec(text);
      if (match[1] || !part) invalid(path, "富文本标签格式错误");
      const name = part[1].toLowerCase();
      const content = part[2] ?? part[3] ?? part[4];
      if (!attributes.has(name)) invalid(path, "包含不支持的富文本属性");
      // The editor normalizes class quotes before rendering legacy lists.
      if (name === "class" && /['"]/.test(content)) invalid(path, "无效的富文本类名");
      if (name === "href") link(content, path + ".href");
      if (name === "style" && /[&\\@{}]|\/\*|(?:url|image-set|expression)\s*\(/i.test(content)) {
        invalid(path, "不安全的富文本样式");
      }
      cursor = attr.lastIndex;
    }
    start.lastIndex = end.lastIndex;
  }
  return text;
}

const basicKeys = ["name", "title", "employementStatus", "birthDate", "email", "phone", "location"];
const labels = ["姓名", "职位", "状态", "生日", "邮箱", "电话", "所在地"];
function imageConfig(value: unknown, path: string) {
  const config = object(value, path);
  flags(config, path, ["visible"]);
  numbers(config, path, ["width", "height", "customBorderRadius"], 0, 4096);
  string(config.aspectRatio, path + ".aspectRatio");
  string(config.borderRadius, path + ".borderRadius");
  return config;
}

function basicInfo(value: unknown) {
  const basic = object(value, "basic");
  strings(basic, "basic", [...basicKeys, "photo", "githubKey", "githubUseName"]);
  flags(basic, "basic", ["githubContributionsVisible"]);
  link(basic.photo as string, "basic.photo", true);
  if (basic.layout !== undefined && !["left", "center", "right"].includes(string(basic.layout, "basic.layout"))) {
    invalid("basic.layout", "未知的布局");
  }
  const icons = object(basic.icons === undefined ? {} : basic.icons, "basic.icons");
  for (const [key, icon] of Object.entries(icons)) string(icon, "basic.icons." + key);
  basic.icons = icons;
  const photoConfig = imageConfig(basic.photoConfig === undefined ? {} : basic.photoConfig, "basic.photoConfig");
  basic.photoConfig = { width: 90, height: 120, aspectRatio: "1:1", borderRadius: "none", customBorderRadius: 0, visible: true, ...photoConfig };
  const order = basic.fieldOrder === undefined
    ? basicKeys.map((key, i) => ({ id: String(i + 1), key, label: labels[i], type: key === "birthDate" ? "date" : "text", visible: true }))
    : basic.fieldOrder;
  const keys = new Set<string>();
  basic.fieldOrder = rows(order, "basic.fieldOrder", (item, path) => {
    const key = identifier(item.key, path + ".key");
    if (!basicKeys.includes(key) || keys.has(key)) invalid(path + ".key", "基础字段引用无效或重复");
    keys.add(key);
    item.label = string(item.label, path + ".label", labels[basicKeys.indexOf(key)]);
    item.visible ??= true;
    string(item.type, path + ".type");
  });
  basic.customFields = rows(basic.customFields, "basic.customFields", (item, path) => {
    strings(item, path, ["label", "value"]);
    string(item.icon, path + ".icon");
    flags(item, path, ["custom", "displayLabel"]);
  });
  return basic;
}

function settings(value: unknown) {
  const style = object(value === undefined ? {} : value, "globalSettings");
  numbers(style, "globalSettings", ["baseFontSize", "headerSize", "subheaderSize"], 1, 300);
  numbers(style, "globalSettings", ["lineHeight"], 0.1, 10);
  numbers(style, "globalSettings", ["sectionSpacing", "paragraphSpacing", "pagePadding"], 0, 389);
  flags(style, "globalSettings", ["useIconMode", "centerSubtitle", "flexibleHeaderLayout", "autoOnePage", "publicationGroupByStatus"]);
  for (const key of ["themeColor", "fontFamily", "dateFormat", "publicationLayout"]) {
    const path = "globalSettings." + key;
    if (/[<>;{}\\]|url\s*\(/i.test(string(style[key], path))) invalid(path, "不支持的样式值");
  }
  return {
    baseFontSize: 16, pagePadding: 32, paragraphSpacing: 12, lineHeight: 1.5,
    sectionSpacing: 10, headerSize: 18, subheaderSize: 16, useIconMode: true,
    themeColor: "#000000", centerSubtitle: true, ...style,
  };
}

const sections: Record<string, [string, string]> = {
  basic: ["基本信息", "👤"], skills: ["专业技能", "⚡"], experience: ["工作经验", "💼"],
  projects: ["项目经历", "🚀"], education: ["教育经历", "🎓"], selfEvaluation: ["自我评价", "💬"],
  publications: ["学术成果", "publications"], certificates: ["证书", "🏆"],
};

function menu(doc: Fields, custom: Fields): Row[] {
  const inferred = ["basic", ...Object.keys(sections).filter(id => {
    if (id === "skills") return doc.skillContent;
    if (id === "selfEvaluation") return doc.selfEvaluationContent;
    return Array.isArray(doc[id]) && doc[id].length;
  }), ...Object.keys(custom)];
  const source = doc.menuSections === undefined || (Array.isArray(doc.menuSections) && !doc.menuSections.length)
    ? inferred.map(id => ({ id })) : doc.menuSections;
  const items = rows(source, "menuSections", (item, path) => {
    if (!Object.hasOwn(sections, item.id) && !item.id.startsWith("custom")) invalid(path + ".id", "未知栏目");
    const [title, icon] = sections[item.id] ?? [item.id, "➕"];
    item.title = string(item.title, path + ".title", title);
    item.icon = string(item.icon, path + ".icon", icon);
    flags(item, path, ["enabled"]);
    item.enabled ??= true;
    if (item.order !== undefined && (!Number.isSafeInteger(item.order) || Number(item.order) < 0)) {
      invalid(path + ".order", "需要非负整数");
    }
    if (item.id.startsWith("custom")) custom[item.id] ??= [];
  });
  for (const id of Object.keys(custom)) {
    if (!items.some(item => item.id === id)) invalid("customData." + id, "找不到对应的自定义栏目");
  }
  if (!items.some(item => item.id === "basic")) {
    items.unshift({ id: "basic", title: sections.basic[0], icon: sections.basic[1], enabled: true });
  }
  // Upstream removal can leave gaps, and appending then creates equal orders.
  // Keep valid order numbers; repair missing or duplicate ones in display order.
  const repair = items.some(item => item.order === undefined) || new Set(items.map(item => item.order)).size !== items.length;
  items.forEach((item, i) => { item.order ??= i; });
  items.sort((a, b) => Number(a.order) - Number(b.order));
  if (repair) items.forEach((item, i) => { item.order = i; });
  return items;
}

export function normalizeDocument(value: unknown): NativeDocument {
  const data = object(copy(value), "$");
  const basic = basicInfo(data.basic);
  const id = data.id === undefined ? "legacy" : identifier(data.id, "id");
  const title = string(data.title, "title", "未命名简历");
  if (!title.trim()) invalid("title", "标题不能为空");
  // Missing legacy metadata must not generate a new identity on each reread.
  const createdAt = string(data.createdAt, "createdAt", new Date(0).toISOString());
  const updatedAt = string(data.updatedAt, "updatedAt", createdAt);
  if (!Number.isFinite(Date.parse(createdAt))) invalid("createdAt", "日期格式无效");
  if (!Number.isFinite(Date.parse(updatedAt))) invalid("updatedAt", "日期格式无效");
  if (data.templateId != null) identifier(data.templateId, "templateId");
  data.templateId ??= "classic";
  data.globalSettings = settings(data.globalSettings);
  data.skillContent = richText(data.skillContent, "skillContent");
  data.selfEvaluationContent = richText(data.selfEvaluationContent, "selfEvaluationContent");
  data.projects = rows(data.projects, "projects", (item, path) => {
    strings(item, path, ["name", "role", "date"]);
    item.description = richText(item.description, path + ".description");
    string(item.linkLabel, path + ".linkLabel");
    link(string(item.link, path + ".link"), path + ".link");
    item.visible ??= true;
  });
  for (const key of ["experience", "education"]) {
    data[key] = rows(data[key], key, (item, path) => {
      strings(item, path, key === "experience" ? ["company", "position", "date"] : ["school", "major", "degree", "startDate", "endDate"]);
      const content = key === "experience" ? "details" : "description";
      item[content] = richText(item[content], path + "." + content);
      item.visible ??= true;
      if (key === "education") string(item.gpa, path + ".gpa");
      link(string(item.logo, path + ".logo"), path + ".logo", true);
      if (item.logoConfig !== undefined) imageConfig(item.logoConfig, path + ".logoConfig");
    });
  }
  data.publications = rows(data.publications, "publications", (item, path) => {
    strings(item, path, ["title", "authors", "highlightedAuthor", "venue", "date", "status", "link"]);
    item.description = richText(item.description, path + ".description");
    if (!/^doi:\s*10\.\d{4,9}\/\S+$/i.test(item.link as string)) link(item.link as string, path + ".link");
    item.visible ??= true;
  });
  data.certificates = rows(data.certificates, "certificates", (item, path) => {
    item.url = string(item.url, path + ".url");
    link(item.url as string, path + ".url", true);
    numbers(item, path, ["width"], 0, 100);
    item.width ??= 100;
  });
  const custom = object(data.customData === undefined ? {} : data.customData, "customData");
  for (const key of Object.keys(custom)) {
    if (!key.startsWith("custom")) invalid("customData." + key, "无效的自定义栏目");
    custom[key] = rows(custom[key], "customData." + key, (item, path) => {
      strings(item, path, ["title", "subtitle", "dateRange"]);
      item.description = richText(item.description, path + ".description");
      item.visible ??= true;
    });
  }
  const menuSections = menu(data, custom);
  const active = string(data.activeSection, "activeSection", "basic");
  const activeSection = menuSections.some(item => item.id === active) ? active : "basic";
  return { ...data, id, title, createdAt, updatedAt, basic, menuSections, activeSection, draggingProjectId: null, customData: custom };
}

export function changedSections(a: NativeDocument, b: NativeDocument): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter(key => !transient.has(key) && !isDeepStrictEqual(a[key], b[key]));
}

export function sameDocument(a: NativeDocument, b: NativeDocument): boolean {
  return changedSections(a, b).length === 0;
}

function rowList(value: unknown): value is Row[] {
  return Array.isArray(value) && value.every(item => isObject(item) && typeof item.id === "string");
}

function mergeRows(base: Row[], edited: Row[], latest: Row[], path: string): Row[] {
  const before = new Map(base.map(item => [item.id, item]));
  const after = new Map(edited.map(item => [item.id, item]));
  const current = new Map(latest.map(item => [item.id, item]));
  // A full array is a user list operation. Drop only rows deleted relative
  // to the user's original list, never a row just added by another writer.
  const retained = latest.filter(row => !before.has(row.id) || after.has(row.id));
  const local = edited.filter(row => current.has(row.id) || !isDeepStrictEqual(row, before.get(row.id)));
  const reordered = !isDeepStrictEqual(base.filter(row => after.has(row.id)).map(row => row.id), edited.map(row => row.id));
  const order = reordered
    ? [...local, ...retained.filter(row => !after.has(row.id))]
    : [...retained, ...local.filter(row => !current.has(row.id))];
  return order.map(({ id }, i) => {
    const old = before.get(id);
    const next = after.get(id);
    const disk = current.get(id);
    const result = old && next && disk ? { ...mergeFields(old, next, disk, path + "[]"), id } : next ?? disk!;
    return path === "menuSections" && reordered ? { ...result, order: i } : result;
  });
}

function mergeFields(base: Fields, edited: Fields, latest: Fields, path: string): Fields {
  const result = { ...latest };
  for (const [key, value] of Object.entries(edited)) {
    if (!path && (transient.has(key) || key === "id" || key === "createdAt")) continue;
    const old = base[key];
    if (isDeepStrictEqual(old, value)) continue;
    const disk = latest[key];
    const field = path ? path + "." + key : key;
    if (isObject(old) && isObject(value) && isObject(disk)) {
      result[key] = mergeFields(old, value, disk, field);
    } else if (rowList(old) && rowList(value) && rowList(disk)) {
      result[key] = mergeRows(old, value, disk, field);
    } else {
      result[key] = value;
    }
  }
  return result;
}

export function mergeEdit(base: NativeDocument, edited: NativeDocument, latest: NativeDocument): NativeDocument {
  const result = mergeFields(base, edited, latest, "");
  // Removing a custom section removes its backing collection as well.
  if (rowList(base.menuSections) && rowList(edited.menuSections) && isObject(result.customData)) {
    const kept = new Set(edited.menuSections.map(item => item.id));
    const custom = { ...result.customData };
    for (const item of base.menuSections) {
      if (item.id.startsWith("custom") && !kept.has(item.id)) delete custom[item.id];
    }
    result.customData = custom;
  }
  return normalizeDocument(result);
}
