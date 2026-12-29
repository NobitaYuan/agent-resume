import { approvalDetail, fields, type AgentUpdate, type Approval, type Fields } from "./agent-protocol.cjs";
import { decodeTool } from "./agent-tools.cjs";
import { codexActivity, CodexSubagents } from "./codex-activity.cjs";
import type { CodexActivity } from "../bridge.cjs";

type Ask = (request: Approval) => Promise<string | null>;
type Option = Approval["options"][number];

const string = (value: unknown) => typeof value === "string" ? value : "";
const records = (value: unknown) => Array.isArray(value) ? value.filter(fields) : [];

// Retain paths while the approval is outstanding, never the patch itself.
function affectedPaths(changes: unknown): string[] {
  if (!Array.isArray(changes)) return [];
  const paths: string[] = [];
  for (const change of changes) {
    if (!fields(change) || !string(change.path)) return [];
    paths.push(string(change.path));
    if (fields(change.kind) && change.kind.move_path != null) {
      if (!string(change.kind.move_path)) return [];
      paths.push(string(change.kind.move_path));
    }
  }
  return paths;
}

export function answerActivity(phase: unknown): CodexActivity | undefined {
  if (phase === "commentary") return { provider: "codex", kind: "commentary" };
  if (phase === "final_answer" || phase === "partial_answer") return { provider: "codex", kind: "answer" };
}

export function toolTitle(item: Fields) {
  switch (item.type) {
    case "commandExecution": {
      const [action] = records(item.commandActions);
      switch (action?.type) {
        case "read": return "读取文件";
        case "listFiles": return "查看目录";
        case "search": return "搜索内容";
        default: return "执行命令";
      }
    }
    case "fileChange": return "修改文件";
    case "mcpToolCall": return [string(item.server), string(item.tool)].filter(Boolean).join(": ") || "MCP 工具";
    case "dynamicToolCall": return string(item.tool) || "调用工具";
    case "collabAgentToolCall": return "子任务";
    case "webSearch": return "搜索网页";
    case "imageView": return "查看图片";
    case "imageGeneration": return "生成图片";
    case "contextCompaction": return "压缩上下文";
    case "sleep": return "等待";
  }
}

// One instance per turn. Ignore reasoning, terminal output and raw response
// items: neither the chat history nor its progress display needs their payload.
export class CodexEvents {
  private readonly partial = new Map<string, string>();
  private readonly phases = new Map<string, CodexActivity>();
  private readonly completed = new Set<string>();
  private readonly files = new Map<string, string[]>();
  private readonly agents = new CodexSubagents();

  constructor(private readonly emit: (event: AgentUpdate) => void) {}

  complete(turn: Fields, durationMs: number) {
    for (const item of records(turn.items)) this.agents.update(item);
    this.emit({ type: "turn", activity: this.agents.snapshot(durationMs) });
  }

  approvalParams(method: string, params: Fields): Fields {
    if (method !== "item/fileChange/requestApproval") return params;
    const paths = this.files.get(string(params.itemId));
    return paths ? { ...params, changes: paths.map(path => ({ path })) } : params;
  }

  notify(method: string, params: Fields): void {
    if (method === "item/agentMessage/delta") {
      const id = string(params.itemId);
      const delta = string(params.delta);
      if (!id || !delta || this.completed.has(id)) return;
      this.partial.set(id, (this.partial.get(id) ?? "") + delta);
      const activity = this.phases.get(id);
      this.emit({ type: "text", itemId: id, text: delta, ...(activity && { activity }) });
      return;
    }
    if (method === "item/autoApprovalReview/completed") {
      const id = string(params.reviewId);
      if (!id) return;
      const event = decodeTool({ toolCallId: "guardian_assessment:" + id, rawOutput: params });
      if (event) this.emit(event);
      return;
    }
    if (method === "item/fileChange/patchUpdated") {
      const id = string(params.itemId);
      if (id && !this.completed.has(id)) this.files.set(id, affectedPaths(params.changes));
      return;
    }
    const finished = method === "item/completed";
    if (!finished && method !== "item/started") return;
    const item = params.item;
    if (!fields(item)) return;
    const id = string(item.id);
    if (!id || this.completed.has(id)) return;
    if (finished) {
      this.completed.add(id);
      this.files.delete(id);
    }

    if (item.type === "subAgentActivity") {
      if (this.agents.update(item)) this.emit({ type: "turn", activity: this.agents.snapshot() });
      return;
    }
    if (item.type === "agentMessage") {
      const prior = this.phases.get(id);
      const activity = answerActivity(item.phase) ?? prior;
      if (!finished) {
        if (activity) this.phases.set(id, activity);
        return;
      }
      this.phases.delete(id);
      const streamed = this.partial.get(id) ?? "";
      this.partial.delete(id);
      const full = string(item.text);
      // The server can send only the full reply, or repeat the streamed
      // prefix in a final snapshot. A divergent snapshot cannot be appended.
      if (fields(item.moderation)) {
        const display = item.moderation.display;
        if (fields(display) ? display.mode !== "show" : item.moderation.moderated === true) {
          if (streamed) this.emit({ type: "text", itemId: id, replace: true, text: "Codex 已隐藏本条回复。" });
          return;
        }
      }
      const suffix = full.startsWith(streamed) ? full.slice(streamed.length) : "";
      if (suffix || (streamed && activity && activity.kind !== prior?.kind)) {
        this.emit({ type: "text", itemId: id, text: suffix, ...(activity && { activity }) });
      }
      return;
    }
    const title = toolTitle(item);
    if (!title) return;
    if (!finished && item.type === "fileChange") this.files.set(id, affectedPaths(item.changes));
    // Use the same status/diagnostic allowlist as ACP. Pass output solely to
    // the known-error matcher, never as a title or free-form error message.
    const error = fields(item.error) ? item.error.message : item.aggregatedOutput;
    const failed = item.success === false || item.failure || item.error ||
      (item.type === "commandExecution" && typeof item.exitCode === "number" && item.exitCode !== 0);
    const status = item.status === "declined" ? "declined" : failed ? "failed"
      : item.status ?? (finished ? "completed" : "inProgress");
    const event = decodeTool({ toolCallId: id, title, status, rawOutput: { stderr: error, exit_code: item.exitCode } });
    if (event) {
      const activity = codexActivity(item);
      this.emit(activity ? { ...event, activity } : event);
    }
  }
}

const accept: Option = { optionId: "accept", name: "允许一次", kind: "allow_once" };
const session: Option = { optionId: "acceptForSession", name: "本会话允许", kind: "allow_always" };
const decline: Option = { optionId: "decline", name: "拒绝", kind: "reject_once" };
const cancel: Option = { optionId: "cancel", name: "停止本轮", kind: "reject_once" };

// Use the common permission queue and its credential masking. Never accept
// an answer that wasn't offered for this particular request.
async function choose(ask: Ask, params: Fields, kind: string, title: string, rawInput: Fields,
                      options: Option[], paths?: string[]) {
  if (!options.length) return null;
  const selected = await ask({
    toolCallId: string(params.itemId) || undefined, kind, title, detail: approvalDetail(rawInput), options, paths: paths ?? [],
  });
  return options.some(option => option.optionId === selected) ? selected : null;
}

async function approval(method: string, params: Fields, ask: Ask): Promise<Fields> {
  const file = method === "item/fileChange/requestApproval";
  const paths = file ? affectedPaths(params.changes) : [];
  const { command, cwd, reason, grantRoot, networkApprovalContext, additionalPermissions } = params;
  // Do not silently expand an explicit decision list. Persistent policy
  // amendments need their own review UI; never reduce one to a simple yes.
  const options = [accept, session, decline, cancel].filter(option =>
    params.availableDecisions == null ||
    (Array.isArray(params.availableDecisions) && params.availableDecisions.includes(option.optionId)));
  const fallback = { decision: options.includes(decline) ? "decline" : "cancel" };
  if (file ? !paths.length : !string(command) && !fields(networkApprovalContext)) return fallback;
  if (!options.some(option => option.kind.startsWith("allow"))) return fallback;
  const decision = file
    ? await choose(ask, params, "edit", "允许修改文件？", { paths, reason, grantRoot }, options, paths)
    : await choose(ask, params, "execute", params.kind === "writeStdin" ? "允许向终端输入？" : "允许运行命令？",
      { command, cwd, reason, networkApprovalContext, additionalPermissions }, options);
  return decision ? { decision } : fallback;
}

async function permissions(params: Fields, ask: Ask): Promise<Fields> {
  const denied = { permissions: {}, scope: "turn" };
  const requested = params.permissions;
  if (!fields(requested) || Object.keys(requested).some(key => key !== "fileSystem" && key !== "network")) return denied;
  const granted: Fields = {};
  if (fields(requested.network) && requested.network.enabled === true) granted.network = { enabled: true };
  if (fields(requested.fileSystem)) {
    const { read, write, entries } = requested.fileSystem;
    if (Object.keys(requested.fileSystem).some(key => !["read", "write", "entries", "globScanMaxDepth"].includes(key))) {
      return denied;
    }
    if (![read, write, entries].some(list => Array.isArray(list) && list.length)) return denied;
    granted.fileSystem = requested.fileSystem;
  }
  if (!Object.keys(granted).length) return denied;
  const choice = await choose(ask, params, "permission", "允许额外权限？",
    { cwd: params.cwd, reason: params.reason, permissions: granted },
    [{ ...accept, name: "仅本轮允许" }, session, decline]);
  if (choice !== "accept" && choice !== "acceptForSession") return denied;
  return { permissions: granted, scope: choice === "accept" ? "turn" : "session" };
}

type Choice = { label: string; value: string | boolean };

async function pick(ask: Ask, params: Fields, title: string, description: string, values: Choice[]) {
  if (!values.length || values.some(option => !option.label.trim())) return;
  const choices = values.map(({ label }, index) => ({
    optionId: "choice-" + index, kind: "answer", name: label,
  }));
  const selected = await choose(ask, params, "question", title, { description },
    [...choices, { ...cancel, name: "取消" }]);
  return values[choices.findIndex(option => option.optionId === selected)]?.value;
}

async function questions(params: Fields, ask: Ask): Promise<Fields> {
  const answers = new Map<string, { answers: string[] }>();
  for (const question of records(params.questions)) {
    const id = string(question.id);
    if (!id || question.isSecret || answers.has(id)) return { answers: {} };
    const choices = records(question.options).map(option => ({
      label: [string(option.label), string(option.description)].filter(Boolean).join(" · "),
      value: string(option.label),
    }));
    const value = await pick(ask, params, string(question.header) || "Codex 提问", string(question.question), choices);
    if (!value || typeof value !== "string") return { answers: {} };
    answers.set(id, { answers: [value] });
  }
  return { answers: Object.fromEntries(answers) };
}

function formChoices(field: Fields): Choice[] {
  if (field.type === "boolean") return [{ label: "是", value: true }, { label: "否", value: false }];
  if (field.type !== "string") return [];
  if (Array.isArray(field.enum) && field.enum.every(value => typeof value === "string")) {
    return field.enum.map(value => ({ label: value, value }));
  }
  return records(field.oneOf).filter(option => typeof option.const === "string").map(option =>
    ({ label: string(option.title) || string(option.const), value: string(option.const) }));
}

async function elicitation(params: Fields, ask: Ask): Promise<Fields> {
  const cancelled = { action: "cancel", content: null, _meta: null };
  const meta = fields(params._meta) ? params._meta : {};
  const schema = params.requestedSchema;
  const toolApproval = meta.codex_approval_kind === "mcp_tool_call";
  const title = "MCP · " + (string(params.serverName) || "工具请求");
  const message = string(params.message);
  if (toolApproval ? params.mode !== undefined && params.mode !== "form"
    : !["form", "openai/form", "openaiForm"].includes(string(params.mode))) return cancelled;
  if (schema != null && (!fields(schema) || schema.type !== "object" || !fields(schema.properties))) return cancelled;
  const properties = fields(schema) && fields(schema.properties) ? schema.properties : {};
  if (fields(schema) && Array.isArray(schema.required) &&
      schema.required.some(key => typeof key !== "string" || !Object.hasOwn(properties, key))) return cancelled;

  if (toolApproval) {
    if (Object.keys(properties).length) return cancelled;
    // Codex MCP approvals use a null body and only advertise session
    // persistence for tools supporting it. A refusal skips just this call.
    const persist = meta.persist === "session" || (Array.isArray(meta.persist) && meta.persist.includes("session"));
    const options = [accept, ...(persist ? [session] : []), { ...decline, optionId: "cancel" }];
    const result = await choose(ask, params, "mcp", title, { message, input: meta.tool_params }, options);
    if (result === "accept" || result === "acceptForSession") {
      return { action: "accept", content: null, _meta: result === "accept" ? null : { persist: "session" } };
    }
    return result === "cancel" ? { ...cancelled, _meta: { codex_approval_cancellation_reason: "user" } } : cancelled;
  }

  if (!fields(schema)) return cancelled;
  const answers = new Map<string, string | boolean>();
  for (const [key, field] of Object.entries(properties)) {
    if (!fields(field)) return cancelled;
    const detail = [message, string(field.title) || key, string(field.description)].filter(Boolean).join("\n");
    const value = await pick(ask, params, title, detail, formChoices(field));
    if (value === undefined) return cancelled;
    answers.set(key, value);
  }
  if (!answers.size) {
    const result = await choose(ask, params, "mcp", title, { message }, [accept, decline]);
    if (result !== "accept") return result === "decline" ? { ...cancelled, action: "decline" } : cancelled;
  }
  return { action: "accept", content: Object.fromEntries(answers), _meta: null };
}

export async function answerCodexRequest(method: string, params: Fields, ask: Ask): Promise<Fields | undefined> {
  switch (method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval":
      return approval(method, params, ask);
    case "item/permissions/requestApproval":
      return permissions(params, ask);
    case "mcpServer/elicitation/request":
      return elicitation(params, ask);
    case "item/tool/requestUserInput":
      return questions(params, ask);
    case "item/tool/call":
      return { success: false, contentItems: [] };
    default:
      return undefined;
  }
}
