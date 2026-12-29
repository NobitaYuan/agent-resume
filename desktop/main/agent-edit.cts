import { isDeepStrictEqual } from "node:util";
import { identifier, normalizeDocument, object, strictJsonObject, type NativeDocument } from "./document.cjs";

export const commitDescription = [
  "在本次对话绑定的简历上一次保存。先读取最新 resume.json。不要传入路径、目标简历或更改简历 ID、标题。",
  '优先使用 changes，如 {"changes":[{"op":"update","section":"projects","id":"p2","fields":{"description":"<p>新描述</p>"}}]}。',
  "按顺序合并指定字段，省略字段保留。技能和自我评价用 HTML 字符串，不使用 Markdown。只有收到成功回执才表示保存完成。",
  "需要整体替换时改用 document。只传 changes 或 document 其中一个。",
].join("");

// Use a single plain object schema, including for adapters without top-level
// union support. The file service checks the exact shape of each operation.
export const commitSchema = {
  type: "object" as const,
  additionalProperties: false,
  properties: {
    changes: {
      type: "array", minItems: 1,
      items: {
        type: "object", additionalProperties: false, required: ["op", "section"],
        properties: {
          op: { type: "string", enum: ["update", "add", "remove", "reorder"] },
          section: { type: "string", description: "update 对象 basic、globalSettings 用 fields，skillContent、selfEvaluationContent、templateId 用 value。列表为 projects、experience、education、publications、certificates、basic.customFields、basic.fieldOrder、menuSections 或 customData.<自定义栏目ID>。" },
          id: { type: "string", description: "列表 update、remove 必填当前条目 ID，不能填数组下标。" },
          fields: { type: "object", description: "update 提交要改的魔方字段，不能含 id、order。列表 add 提交新条目，必须包含唯一 id。新自定义栏目先在 menuSections 添加，id 以 custom 开头。" },
          value: { type: "string", description: "update 字符串栏目时提供新值。" },
          ids: { type: "array", items: { type: "string" }, description: "reorder 必须按目标顺序列出该列表全部 ID，各一次。" },
        },
      },
    },
    document: { type: "object", description: "完整魔方简历对象，必须有 basic。数组按传入顺序和条目整体替换。省略的字段与兼容数据保留，身份与时间由应用管理。" },
  },
};

type Fields = Record<string, unknown>;
type Row = Fields & { id: string };
const lists = ["projects", "experience", "education", "publications", "certificates", "menuSections"];
const scalars = ["skillContent", "selfEvaluationContent", "templateId"];
const basicLists = ["fieldOrder", "customFields"];
const imageFields = "width height aspectRatio borderRadius customBorderRadius visible";
// normalizeDocument accepts extension data from old or newer Magic versions.
// Preserve that data, but reject misspelled or unsupported tool fields instead
// of reporting a save that the editor would never display.
const writable: Record<string, string> = {
  basic: "name title email emailUnderline phone location birthDate employementStatus icons photo photoConfig githubKey githubUseName githubContributionsVisible layout",
  globalSettings: "themeColor fontFamily baseFontSize pagePadding paragraphSpacing lineHeight sectionSpacing headerSize subheaderSize useIconMode centerSubtitle flexibleHeaderLayout autoOnePage dateFormat publicationLayout publicationGroupByStatus",
  projects: "name role date description visible link linkLabel",
  experience: "company position date details visible logo logoConfig",
  education: "school major degree startDate endDate gpa description visible logo logoConfig",
  publications: "title authors highlightedAuthor venue date status link description visible",
  certificates: "url width",
  menuSections: "title icon enabled",
  customData: "title subtitle dateRange description visible",
  "basic.fieldOrder": "key label type visible custom",
  "basic.customFields": "label value icon visible custom displayLabel",
  photoConfig: imageFields,
  logoConfig: imageFields,
};
const options: Record<string, string[]> = {
  templateId: ["classic", "modern", "left-right", "timeline", "minimalist", "elegant", "creative", "editorial", "swiss"],
  dateFormat: ["YYYY/MM", "YYYY.MM", "YYYY-MM", "MM/YYYY", "short-month"],
  publicationLayout: ["stacked", "compact"],
  status: ["", "published", "accepted", "preprint", "submitted"],
  type: ["date", "textarea", "text", "editor"],
  aspectRatio: ["1:1", "4:3", "3:4", "16:9", "custom"],
  borderRadius: ["none", "medium", "full", "custom"],
};

function fail(path: string, reason: string): never {
  throw new Error(path + "：" + reason);
}

function only(data: Fields, keys: string[], path: string) {
  for (const key of Object.keys(data)) {
    if (!keys.includes(key)) fail(path + "." + key, "此操作不接受该字段");
  }
}

function updateFields(change: Fields, path: string) {
  const fields = object(change.fields, path + ".fields");
  if (!Object.keys(fields).length) fail(path + ".fields", "请提供要修改的字段");
  return fields;
}

function setValue(target: Fields, key: string, value: unknown, path: string) {
  if (isDeepStrictEqual(target[key], value)) return;
  if (Object.hasOwn(options, key) && (typeof value !== "string" || !options[key].includes(value))) {
    fail(path, "可选值为 " + options[key].join("、"));
  }
  if (["emailUnderline", "custom"].includes(key) && typeof value !== "boolean") fail(path, "需要布尔值");
  target[key] = value;
}

function patch(target: Fields, section: string, data: Fields, path: string, full = false) {
  const allowed = writable[section].split(" ");
  for (const [key, value] of Object.entries(data)) {
    const field = path + "." + key;
    if (full && section === "basic" && basicLists.includes(key)) {
      target[key] = replaceList(target[key] as Row[], "basic." + key, value, field);
    } else if (!allowed.includes(key)) {
      if (full && key === "order" && section === "menuSections") target.order = value;
      else if (!full || !isDeepStrictEqual(target[key], value)) fail(field, "不支持修改该字段");
    } else if (key === "photoConfig" || key === "logoConfig" || key === "icons") {
      const nested = object(value, field);
      const previous = object(target[key] ?? {}, field);
      if (key === "icons") target[key] = { ...previous, ...nested };
      else {
        patch(previous, key, nested, field, full);
        target[key] = previous;
      }
    } else setValue(target, key, value, field);
  }
}

function replaceList(current: Row[], section: string, data: unknown, path: string): Row[] {
  if (!Array.isArray(data)) fail(path, "需要数组");
  const previous = new Map(current.map(item => [item.id, item]));
  const result = data.map((value, i) => {
    const field = path + "[" + i + "]";
    const { id: raw, ...fields } = object(value, field);
    const id = identifier(raw, field + ".id");
    const item: Row = { ...previous.get(id), id };
    patch(item, section, fields, field, true);
    if (section === "menuSections" && fields.order === undefined) item.order = i;
    return item;
  });
  if (section === "menuSections") {
    if (!result.some(item => item.id === "basic")) fail(path, "必须包含 basic 栏目");
    if (new Set(result.map(item => item.order)).size !== result.length) fail(path, "栏目 order 不能重复");
  }
  return result;
}

function replaceDocument(draft: NativeDocument, value: unknown) {
  const data = object(value, "document");
  object(data.basic, "document.basic");
  for (const [key, field] of Object.entries(data)) {
    const path = "document." + key;
    if (key === "basic" || key === "globalSettings") {
      patch(object(draft[key], path), key, object(field, path), path, true);
    } else if (lists.includes(key)) {
      draft[key] = replaceList(draft[key] as Row[], key, field, path);
    } else if (key === "customData") {
      const old = object(draft.customData, path);
      const custom = { ...old };
      if (Array.isArray(data.menuSections)) {
        const kept = new Set(data.menuSections.map(item => object(item, "document.menuSections").id));
        for (const id of Object.keys(custom)) if (!kept.has(id)) delete custom[id];
      }
      for (const [id, items] of Object.entries(object(field, path))) {
        if (!id.startsWith("custom")) fail(path + "." + id, "自定义栏目 ID 应以 custom 开头");
        custom[id] = replaceList((old[id] ?? []) as Row[], key, items, path + "." + id);
      }
      draft.customData = custom;
    } else if (scalars.includes(key)) {
      setValue(draft, key, key === "templateId" && field === null ? "classic" : field, path);
    } else if (key === "updatedAt") {
      if (typeof field !== "string" || !Number.isFinite(Date.parse(field))) fail(path, "日期格式无效");
    } else if (!isDeepStrictEqual(draft[key], field)) fail(path, "该字段只读或不受支持");
  }
}

const menuKey = (section: string) => section === "skillContent" ? "skills" :
  section === "selfEvaluationContent" ? "selfEvaluation" : section;

function ensureMenu(draft: NativeDocument, id: string) {
  const menu = draft.menuSections as Row[];
  if (!menu.some(row => row.id === id)) {
    // Missing sections are common in older Magic files. Never override an
    // explicit visibility choice on an existing section.
    menu.push({ id, order: Number(menu.at(-1)?.order ?? -1) + 1 });
  }
}

function changeList(draft: NativeDocument, section: string, change: Fields, path: string) {
  let rows: Row[];
  let shape = section;
  if (lists.includes(section)) rows = draft[section] as Row[];
  else if (section === "basic.customFields" || section === "basic.fieldOrder") {
    rows = draft.basic[section.slice(6)] as Row[];
  } else if (section.startsWith("customData.custom")) {
    const custom = object(draft.customData, "customData");
    const id = section.slice("customData.".length);
    if (!Object.hasOwn(custom, id)) fail(path + ".section", "请先在 menuSections 新增自定义栏目");
    rows = custom[id] as Row[];
    shape = "customData";
  } else fail(path + ".section", "未知栏目，请使用 resume.json 的原始字段名");

  const op = change.op;
  if (op === "reorder") {
    only(change, ["op", "section", "ids"], path);
    const ids = change.ids;
    const byId = new Map(rows.map(row => [row.id, row]));
    if (!Array.isArray(ids) || ids.length !== rows.length || new Set(ids).size !== rows.length ||
        !ids.every(id => byId.has(id))) fail(path + ".ids", "排序需包含当前列表中每个 ID 各一次");
    ids.forEach((id, i) => {
      rows[i] = byId.get(id)!;
      if (section === "menuSections") rows[i].order = i;
    });
    return;
  }
  if (op === "add") {
    only(change, ["op", "section", "fields"], path);
    const { id: raw, ...fields } = object(change.fields, path + ".fields");
    const id = identifier(raw, path + ".fields.id");
    if (rows.some(row => row.id === id)) fail(path + ".fields.id", "条目 ID 已存在");
    const row: Row = { id };
    patch(row, shape, fields, path + ".fields");
    if (section === "menuSections") {
      row.order = Number(rows.at(-1)?.order ?? -1) + 1;
      if (id.startsWith("custom")) object(draft.customData, "customData")[id] = [];
    } else if (lists.includes(section)) ensureMenu(draft, section);
    rows.push(row);
    return;
  }
  const id = identifier(change.id, path + ".id");
  const index = rows.findIndex(row => row.id === id);
  if (index < 0) fail(path + ".id", "找不到 " + section + " 中的条目");
  if (op === "update") {
    only(change, ["op", "section", "id", "fields"], path);
    patch(rows[index], shape, updateFields(change, path), path + ".fields");
  } else {
    only(change, ["op", "section", "id"], path);
    if (section === "menuSections") {
      if (id === "basic") fail(path + ".id", "不能删除基本信息栏目");
      const custom = object(draft.customData, "customData");
      const content = id.startsWith("custom") ? custom[id] :
        id === "skills" ? draft.skillContent : id === "selfEvaluation" ? draft.selfEvaluationContent : draft[id];
      if (Array.isArray(content) ? content.length : content) fail(path + ".id", "栏目仍有内容，请先明确删除条目或仅关闭 enabled");
      delete custom[id];
    }
    rows.splice(index, 1);
  }
}

function applyChange(draft: NativeDocument, input: unknown, i: number) {
  const path = "changes[" + i + "]";
  const change = object(input, path);
  const section = identifier(change.section, path + ".section");
  const op = identifier(change.op, path + ".op");
  if (!["update", "add", "remove", "reorder"].includes(op)) fail(path + ".op", "未知操作");
  if (scalars.includes(section)) {
    if (op !== "update") fail(path + ".op", "字符串栏目只支持 update");
    only(change, ["op", "section", "value"], path);
    if (typeof change.value !== "string") fail(path + ".value", "需要字符串");
    setValue(draft, section, change.value, path + ".value");
    if (section !== "templateId" && change.value) ensureMenu(draft, menuKey(section));
  } else if (section === "basic" || section === "globalSettings") {
    if (op !== "update") fail(path + ".op", "对象栏目只支持 update");
    only(change, ["op", "section", "fields"], path);
    patch(object(draft[section], section), section, updateFields(change, path), path + ".fields");
  } else changeList(draft, section, change, path);
}

export function applyAgentEdit(latest: NativeDocument, input: unknown): NativeDocument {
  const request = strictJsonObject(input);
  only(request, ["changes", "document"], "$");
  if (("changes" in request) === ("document" in request)) fail("$", "请仅提交 changes 或 document 之一");
  const draft = structuredClone(latest);
  if ("changes" in request) {
    if (!Array.isArray(request.changes) || !request.changes.length) fail("changes", "需要非空数组");
    request.changes.forEach((change, i) => applyChange(draft, change, i));
  } else {
    replaceDocument(draft, request.document);
  }
  for (const section of [...lists, "skillContent", "selfEvaluationContent"]) {
    const content = draft[section];
    if (section !== "menuSections" && (Array.isArray(content) ? content.length : content) &&
        !isDeepStrictEqual(latest[section], content)) ensureMenu(draft, menuKey(section));
  }
  return normalizeDocument(draft);
}
