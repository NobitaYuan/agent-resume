import type { CodexActivity } from "../bridge.cjs";
import { fields, type Fields } from "./agent-protocol.cjs";

const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const records = (value: unknown) => Array.isArray(value) ? value.filter(fields) : [];
const basename = (path: string) => path.split(/[\\/]/).at(-1) ?? "";
type ChildAgent = NonNullable<CodexActivity["agents"]>[number];

function readAgents(value: unknown): ChildAgent[] {
  return records(value).flatMap(({ id, label, status }) =>
    typeof id === "string" && typeof label === "string" &&
    (status === "running" || status === "done" || status === "interrupted")
      ? [{ id, label, status }] : []);
}

// A child emits separate lifecycle items interleaved with the parent's
// commands. Track it by child thread, not by the changing item ID.
export class CodexSubagents {
  private children = new Map<string, ChildAgent>();

  update(item: Fields) {
    if (item.type !== "subAgentActivity") return false;
    const id = text(item.agentThreadId);
    if (!id) return false;
    const previous = this.children.get(id);
    const status = item.kind === "completed" ? "done" : item.kind === "interrupted" ? "interrupted"
      : item.kind === "started" || item.kind === "interacted" ? "running" : undefined;
    if (!status || previous?.status === status || (item.kind === "started" && previous)) return false;
    const name = basename(text(item.agentPath)).replace(/[-_]+/g, " ").trim();
    const label = name ? name.charAt(0).toUpperCase() + name.slice(1) : previous?.label ?? "子 Agent";
    this.children.set(id, { id, label, status });
    return true;
  }

  snapshot(durationMs?: number): CodexActivity {
    const activity: CodexActivity = { provider: "codex", kind: "turn", agents: [...this.children.values()] };
    if (typeof durationMs === "number" && Number.isSafeInteger(durationMs) && durationMs >= 0) activity.durationMs = durationMs;
    return activity;
  }
}

// Only the typed presentation fields may travel back over IPC on startup.
export function readCodexActivity(value: unknown): CodexActivity | undefined {
  if (!fields(value) || value.provider !== "codex") return;
  const { kind, label, command, durationMs } = value;
  switch (kind) {
    case "turn": case "commentary": case "answer":
    case "command": case "skill": case "mcp": case "files": case "search": case "other":
      return {
        provider: "codex", kind,
        ...(typeof label === "string" && { label }),
        ...(kind === "turn" && Array.isArray(value.agents) && { agents: readAgents(value.agents) }),
        ...((kind === "command" || kind === "skill") && typeof command === "string" && { command }),
        ...(typeof durationMs === "number" && Number.isSafeInteger(durationMs) && durationMs >= 0 && { durationMs }),
      };
  }
}

// In the Windows App Server, even PowerShell argv may be joined with POSIX
// quotes. Unwrap known launchers only. Never evaluate or decode a script.
const launcher = /^(?:"([^"]+)"|'([^']+)'|(\S+))\s+(.+)$/s;
const powershell = /^(?:-(?:nologo|noprofile|noninteractive|executionpolicy\s+\w+)\s+)*-(?:command|c)\s+/i;
const cmd = /^(?:\/[dsq]\s+)*\/[ck]\s+/i;
const shell = /^(?:--(?:noprofile|norc|login)\s+)*-[a-z]*c\s+/i;

function unwrap(command: string) {
  let script = command.trim();
  for (let depth = 0; depth < 3; depth++) {
    const match = launcher.exec(script);
    if (!match) break;
    const program = basename(match[1] || match[2] || match[3]).replace(/\.exe$/i, "");
    const options = /^(?:pwsh|powershell)$/i.test(program) ? powershell
      : /^cmd$/i.test(program) ? cmd : /^(?:ba|z|da|k)?sh$/i.test(program) ? shell : undefined;
    if (!options?.test(match[4])) break;
    script = match[4].replace(options, "").trim();
    if (script.startsWith("'") && script.endsWith("'")) {
      script = script.slice(1, -1).replace(/'"'"'|'\\''/g, "'");
    } else if (script.startsWith('"') && script.endsWith('"')) {
      script = script.slice(1, -1).replace(/\\"/g, '"');
    }
  }
  return script.trim();
}

// Keep the original command beside its single-line label so expanding the row
// always shows the exact invocation, including quotes, spacing and later lines.
function commandLabel(script: string) {
  const [first, later] = script.replace(/[ \t]\\\r?\n[ \t]*/g, " ").split(/\r?\n/, 2);
  const label = first.replace(/\s+/g, " ").trim() + (later === undefined ? "" : " …");
  if (label.length <= 400) return label;
  return label.slice(0, 399).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

function skillName(value: string) {
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _.-]*$/u.test(value)) return;
  const label = value.replace(/[-_]+/g, " ");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function skillPath(path: string) {
  const parts = path.split(/[\\/]/);
  if (/^skill\.md$/i.test(parts.at(-1) ?? "")) return skillName(parts.at(-2) ?? "");
}

// v2 UserInput.skill is a requested skill, not proof it ran. skills/changed
// invalidates the catalog. Only actual command items carry execution status.
function commandSkill(item: Fields, script: string) {
  const actions = records(item.commandActions).filter(action => action.type !== "unknown");
  if (actions.length) {
    if (actions.length === 1 && actions[0].type === "read") return skillPath(text(actions[0].path));
    return;
  }
  if (!/^(?:\$\w+\s*=\s*)?(?:get-content|gc|cat|type|head|tail|bat|more|less)\s/i.test(script)) return;
  // This is a fallback for PowerShell commands without a parsed read action.
  // A path mentioned by a later grep, echo or another command is not a read.
  const tokens = /"([^"]*)"|'([^']*)'|([^\s"'|;&<>\r\n]+)|([|;&<>\r\n])/g;
  for (const token of script.matchAll(tokens)) {
    if (token[4]) break;
    const skill = skillPath(token[1] ?? token[2] ?? token[3]);
    if (skill) return skill;
  }
}

const subagents = new Map([
  ["spawnAgent", "启动子任务"], ["resumeAgent", "恢复子任务"], ["interruptAgent", "中断子任务"],
  ["closeAgent", "关闭子任务"], ["wait", "等待子任务"], ["listAgents", "查看子任务"],
  ["sendInput", "发送子任务指令"], ["sendMessage", "发送子任务消息"], ["followupTask", "继续子任务"],
]);

export function codexActivity(item: Fields): CodexActivity | undefined {
  const duration = item.durationMs ?? (typeof item.startedAtMs === "number" && typeof item.completedAtMs === "number"
    ? item.completedAtMs - item.startedAtMs : undefined);
  function activity(kind: CodexActivity["kind"], label: string): CodexActivity {
    const row: CodexActivity = { provider: "codex", kind, label };
    if (typeof duration === "number" && Number.isSafeInteger(duration) && duration >= 0) row.durationMs = duration;
    return row;
  }

  switch (item.type) {
    case "commandExecution": {
      const command = typeof item.command === "string" ? item.command : undefined;
      const script = unwrap(command ?? "");
      const skill = commandSkill(item, script);
      const row = skill ? activity("skill", skill) : activity("command", commandLabel(script) || "执行命令");
      if (command !== undefined) row.command = command;
      return row;
    }
    case "mcpToolCall": {
      return activity("mcp", [text(item.server), text(item.tool)].filter(Boolean).join(": ") || "MCP 工具");
    }
    case "fileChange": {
      const changes = records(item.changes);
      if (changes.length > 1) return activity("files", "修改 " + changes.length + " 个文件");
      const file = basename(text(changes[0]?.path));
      return activity("files", file ? "修改 " + file : "修改文件");
    }
    case "webSearch": {
      const action = fields(item.action) ? item.action : {};
      const verb = action.type === "openPage" ? "打开网页" : action.type === "findInPage" ? "页内查找" : "搜索网页";
      return activity("search", [verb, text(item.query) || text(action.query) || text(action.url)].filter(Boolean).join(" "));
    }
    case "imageView": return activity("files", "查看图片");
    case "dynamicToolCall": return activity("other", text(item.tool) || "调用工具");
    case "collabAgentToolCall": return activity("other", subagents.get(text(item.tool)) ?? "子任务");
    case "imageGeneration": return activity("other", "生成图片");
    case "contextCompaction": return activity("other", "压缩上下文");
    case "sleep": return activity("other", "等待");
    case "enteredReviewMode": return activity("other", "进入审查模式");
    case "exitedReviewMode": return activity("other", "退出审查模式");
  }
}
