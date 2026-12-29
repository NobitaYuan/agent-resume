import type { Fields } from "./agent-protocol.cjs";
import type { AgentProvider } from "../bridge.cjs";
import type { AgentDriver, DriverEvents } from "./agent-driver.cjs";
import { AgentFailure, ConfigRejected, ResumeUnsupported } from "./agent-errors.cjs";
import { startRpc, type AdapterLaunch } from "./agent-rpc.cjs";
import {
  capabilities, decodePermission, decodeUpdate, initialize, modelRequest, sessionOptions,
  settingRequest, setupRequest, type SessionOptions,
} from "./acp-protocol.cjs";

export function createAcpDriver(provider: AgentProvider, launch: AdapterLaunch, cwd: string, events: DriverEvents): AgentDriver {
  let current: { id: string; options: SessionOptions } | undefined;
  const rpc = startRpc(provider, launch, cwd, {
    disconnected: events.disconnected,
    notification(method, params) {
      if (method === "auth/status_update") {
        const status = params.state;
        if (status === "authenticated" || status === "unauthenticated" ||
            status === "unknown" || status === "not_required") events.auth(status);
      }
      if (method === "session/update" && typeof params.sessionId === "string") {
        const update = decodeUpdate(params.update);
        if (update?.type === "configuration" && current?.id === params.sessionId) current.options = update.options;
        if (update) events.update(params.sessionId, update);
      }
    },
    async request(method, params) {
      if (method !== "session/request_permission") return;
      const request = decodePermission(params);
      let optionId: string | null = null;
      if (request && typeof params.sessionId === "string") {
        optionId = await events.permission(params.sessionId, request).catch(() => null);
      }
      return { outcome: optionId === null ? { outcome: "cancelled" } : { outcome: "selected", optionId } };
    },
  });
  let caps: ReturnType<typeof capabilities> | undefined;
  async function reopen(params: Fields) {
    if (caps?.resume) {
      try { return await rpc.call("session/resume", params); }
      catch (error) {
        if (!(error instanceof ResumeUnsupported) || !caps.load) throw error;
      }
    }
    if (caps?.load) return rpc.call("session/load", params);
    throw new ResumeUnsupported("当前 Agent 不支持恢复会话。本地对话仍可查看。", false, true);
  }
  return {
    async open({ mcp, instructions, sessionId }) {
      if (!caps) {
        const init = await rpc.call("initialize", initialize);
        if (init.protocolVersion !== 1) throw new AgentFailure("不支持当前 ACP 协议版本，请更新适配器。");
        caps = capabilities(init);
      }
      const create = setupRequest(cwd, mcp, caps.append ? instructions : undefined);
      const result = sessionId
        ? await reopen({ ...create.params, sessionId })
        : await rpc.call(create.method, create.params);
      const id = sessionId ?? result.sessionId;
      if (!id || typeof id !== "string") throw new AgentFailure("Agent 未返回可用的会话。");
      current = { id, options: sessionOptions(result) };
      return { sessionId: id, options: current.options, guidance: caps.append ? undefined : instructions };
    },
    async prompt(sessionId, prompt) {
      const result = await rpc.call("session/prompt", { sessionId, prompt }, 600000);
      return String(result.stopReason);
    },
    async change(sessionId, key, value) {
      if (current?.id !== sessionId) throw new AgentFailure("请先连接 Agent。");
      const { options } = current;
      const request = key === "model" ? modelRequest(sessionId, value, options.model?.configId)
        : settingRequest(sessionId, options, key, value);
      if (!request) throw new ConfigRejected("当前会话不支持这项设置或档位。");
      const result = await rpc.call(request.method, request.params);
      if (Array.isArray(result.configOptions)) {
        // A push received in flight supersedes the response.
        if (current.options === options) current.options = sessionOptions(result);
        return { type: "configuration", options: current.options };
      }
      if (request.method === "session/set_model") return { type: "model", id: value };
      if (request.method === "session/set_mode") return { type: "mode", id: value };
      throw new AgentFailure("Agent 未返回有效的会话设置，请重新连接。");
    },
    cancel: sessionId => rpc.notify("session/cancel", { sessionId }),
    close: rpc.close, exited: rpc.exited,
  };
}
