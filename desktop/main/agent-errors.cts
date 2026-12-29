import { fields, type Fields } from "./agent-protocol.cjs";
import providers from "./agent-providers.json";
import type { AgentProvider } from "../bridge.cjs";

export class AgentFailure extends Error {
  constructor(message: string, readonly needsLogin = false, readonly resumeFailed = false) { super(message); }
}
export class ConfigRejected extends AgentFailure {}
export class SessionMissing extends AgentFailure {}
export class SessionBusy extends AgentFailure {}
export class ResumeUnsupported extends AgentFailure {}

// Do not forward raw harness errors. They can include credentials or prompts.
export function loginRequired(provider: AgentProvider) {
  const login = providers[provider].login;
  return new AgentFailure("请在终端运行 " + login + " 完成登录，然后重新连接。", true);
}

export function rpcFailure(provider: AgentProvider, method: string, error: Fields) {
  const details = fields(error.data) ? error.data.additionalDetails : undefined;
  const reason = [error.message, details].filter(item => typeof item === "string").join(" ");
  const restoring = method === "session/load" || method === "session/resume" || method === "thread/resume";
  const name = providers[provider].name;
  // Match structured adapter errors before looking at human-readable messages.
  // Never include a raw session ID, prompt, stack or upstream details in the UI.
  if (restoring && ((method !== "thread/resume" && error.code === -32002) || /no rollout found|thread (?:not found|does not exist)|unknown thread id|no persisted thread/i.test(reason))) {
    return new SessionMissing(name + " 找不到这条原生会话。本地对话仍可查看。", false, true);
  }
  if (restoring && (fields(error.data) && error.data.reason === "thread_active_writer" ||
      /session is in use by another|already has an active writer|already (?:loaded|in use) by another/i.test(reason))) {
    return new SessionBusy("这条会话正被其他 " + name + " 客户端占用。请在原窗口结束该会话的连接后重试。", false, true);
  }
  if (restoring && error.code === -32601) {
    return new ResumeUnsupported(name + " 当前版本不支持恢复会话。", false, true);
  }
  if ((method.startsWith("session/") && error.code === -32000) || /unauth|authenticat|sign[ -]?in|log[ -]?in|api[_ ]?key|\b401\b|credential/i.test(reason)) {
    return loginRequired(provider);
  }
  if (error.code !== -32002 && ["session/set_config_option", "session/set_mode", "session/set_model"].includes(method)) {
    return new ConfigRejected(/model/i.test(reason) ? "模型不可用，请选择其他模型。" : "Agent 未接受这项设置，请检查可选档位或重新连接。");
  }
  if (/quota|429|rate.limit|credit|billing/i.test(reason)) return new AgentFailure("模型额度不足或请求过于频繁，请稍后重试。");
  if (restoring) return new AgentFailure(name + " 暂时无法恢复原生会话。本地记录已保留，请重试。", false, true);
  if (/model/i.test(reason)) return new AgentFailure("模型不可用，请检查本机 Agent 的模型设置或切换模型。");
  if (/connect|network|timeout|fetch/i.test(reason)) return new AgentFailure("连接模型服务失败，请检查网络后重试。");
  return new AgentFailure("Agent 请求失败（" + method + "，" + (Number(error.code) || "未知错误") + "），请检查本机登录和版本。");
}
