import type { AgentMessage } from "../bridge.cjs";
import type { Fields } from "./agent-protocol.cjs";

export type ToolUpdate = {
  type: "tool";
  id: string;
  title?: string;
  status: NonNullable<AgentMessage["status"]>;
  toolDetail?: string;
  activity?: AgentMessage["activity"];
  reviewFor?: string;
};

const object = (value: unknown): Fields =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";

// This filter handles generic titles and failure descriptions. Native command
// text travels separately in the driver's activity, never through diagnostics.
function summary(value: string) {
  return value.slice(0, 1200)
    .replace(/(?:authorization|bearer|password|secret|token|api[_-]?key|githubKey|private[_-]?key)\b["']?\s*[:=\s].*/gi, "[凭据已隐去]")
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_)[\w-]{10,}/gi, "[凭据已隐去]")
    .replace(/(?:[A-Za-z]:[\\/]Users[\\/]|\/(?:Users|home)\/)[^\\/\s]+/gi, "~")
    .replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 240);
}

function failureDetail(update: Fields) {
  const output = object(update.rawOutput);
  const meta = object(update._meta);
  const code = object(meta.terminal_exit).exit_code ?? output.exit_code;
  const exit = typeof code === "number" && Number.isInteger(code) && code !== 0 ? "退出码 " + code : "";
  const error = text(object(output.error).message) || text(output.error);
  const first = Array.isArray(update.content) ? object(update.content[0]) : {};
  const raw = Array.isArray(update.rawOutput) ? object(update.rawOutput[0]) : {};
  const sample = (error || text(output.stderr) || text(update.rawOutput) ||
    text(object(first.content).text) || text(first.text) || text(raw.text)).slice(0, 1200);
  let reason = "";
  if (/app runtime provisioning service is unavailable/i.test(sample)) {
    reason = "Codex 无法启动命令所需的应用运行时。";
  } else if (/permission denied|access is denied|\b(EACCES|EPERM)\b|拒绝访问/i.test(sample)) {
    reason = "当前权限不允许此次访问。";
  } else if (/\bENOENT\b|no such file or directory|cannot find (the )?(file|path)|找不到指定的(文件|路径)/i.test(sample)) {
    reason = "找不到指定的文件或目录。";
  } else if (/\bETIMEDOUT\b|timed out|执行超时/i.test(sample)) {
    reason = "工具执行超时。";
  } else if (error) {
    reason = summary(error.split(/\r?\n/, 1)[0]);
  }
  return [reason, exit].filter(Boolean).join(" · ") || undefined;
}

export function decodeTool(update: Fields): ToolUpdate | undefined {
  const id = update.toolCallId;
  if (typeof id !== "string" || !id) return;
  const title = summary(text(update.title) || text(update.kind)) || undefined;
  const result: ToolUpdate = { type: "tool", id, title, status: "running" };
  switch (update.status) {
    case "completed": result.status = "done"; break;
    case "failed": result.status = "failed"; break;
    case "declined": case "denied": result.status = "denied"; break;
    case "cancelled": case "canceled": case "interrupted": result.status = "interrupted"; break;
  }

  // Only an explicit review target can link two calls. Retain support for
  // older adapters which sent the review in rawInput instead of rawOutput.
  if (id.startsWith("guardian_assessment:") || title === "Guardian Review") {
    const event = object(update.rawOutput ?? update.rawInput);
    const review = object(event.review);
    result.title = "Guardian Review";
    result.reviewFor = text(event.targetItemId) || undefined;
    switch (review.status) {
      case "denied":
        result.status = "denied";
        result.toolDetail = summary(text(review.rationale)) || "自动权限审核拒绝了此次操作。";
        break;
      case "aborted":
        result.status = "interrupted";
        result.toolDetail = "权限审核已中止。";
        break;
      case "timedOut":
        result.status = "interrupted";
        result.toolDetail = "权限审核超时。";
        break;
      case "approved": result.status = "done"; break;
    }
    // The target ID may not arrive until the verdict. A pending automatic
    // review is not an additional tool or a request for user interaction.
    if (result.status === "running") return;
  }
  if (result.status === "failed") result.toolDetail = failureDetail(update);
  return result;
}
