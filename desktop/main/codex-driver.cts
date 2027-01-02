import { relative, toNamespacedPath } from "node:path";
import type { AgentCommand, AgentMessage } from "../bridge.cjs";
import { commandName, fields, type Fields } from "./agent-protocol.cjs";
import type { AgentDriver, DriverEvents } from "./agent-driver.cjs";
import { AgentFailure, loginRequired, rpcFailure } from "./agent-errors.cjs";
import { resolvedByServer, startRpc, type AdapterLaunch } from "./agent-rpc.cjs";
import { answerCodexRequest, CodexEvents } from "./codex-events.cjs";
import { CodexSettings } from "./codex-settings.cjs";
import { restoreCodexActivity } from "./codex-history.cjs";

type Rpc = ReturnType<typeof startRpc>;

// Skill metadata can contain local paths, icons and plugin details. The
// composer only needs a native trigger and its human-readable description.
function skillCommands(cwd: string, data: unknown, disabledPlugins: Set<string>) {
  const commands = new Map<string, AgentCommand>();
  for (const entry of Array.isArray(data) ? data : []) {
    if (!fields(entry) || typeof entry.cwd !== "string" || !entry.cwd ||
        relative(toNamespacedPath(cwd), toNamespacedPath(entry.cwd)) || !Array.isArray(entry.skills)) continue;
    for (const item of entry.skills) {
      if (!fields(item) || item.enabled !== true ||
          (typeof item.pluginId === "string" && disabledPlugins.has(item.pluginId))) continue;
      const name = commandName(item.name, "$");
      if (!name || commands.has(name)) continue;
      const ui = fields(item.interface) ? item.interface : {};
      const description = [ui.shortDescription, item.shortDescription, item.description]
        .find((value): value is string => typeof value === "string" && !!value.trim());
      commands.set(name, { prefix: "$", name, description: description ?? "" });
    }
  }
  return [...commands.values()];
}

async function catalog(rpc: Rpc) {
  const models: Fields[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await rpc.call("model/list", { cursor, limit: 100, includeHidden: false });
    if (Array.isArray(page.data)) models.push(...page.data.filter(fields));
    if (!page.nextCursor || typeof page.nextCursor !== "string" || seen.has(page.nextCursor)) break;
    cursor = page.nextCursor;
    seen.add(cursor);
  } while (cursor);
  return models;
}

async function policy(rpc: Rpc): Promise<Fields> {
  try {
    const result = await rpc.call("configRequirements/read", {});
    if (fields(result.requirements) || result.requirements === null) {
      return { ...result.requirements, supportsIndependentSpeedModes: result.supportsIndependentSpeedModes };
    }
  } catch { /* Older servers cannot report managed options. */ }
  return { allowedSandboxModes: [], featureRequirements: { fast_mode: false, ultrafast_mode: false } };
}

export async function handshake(rpc: Rpc, timeout?: number) {
  await rpc.call("initialize", {
    clientInfo: { name: "AgentResume", version: "0.1.0" },
    capabilities: { experimentalApi: true },
  }, timeout);
  rpc.notify("initialized");
}

function loadActivity(rpc: Rpc, threadId: string, messages: AgentMessage[]) {
  return restoreCodexActivity(messages, (cursor, timeout) =>
    rpc.call("thread/turns/list", { threadId, cursor, limit: 2, sortDirection: "desc", itemsView: "full" }, timeout));
}

// Reading a transcript must not take over a thread from its current writer,
// mount the resume MCP, change the selected model, or start a turn.
export async function readCodexHistory(
  launch: AdapterLaunch, cwd: string, threadId: string, messages: AgentMessage[], signal: AbortSignal,
) {
  if (launch.protocol !== "codex" || signal.aborted) return;
  const rpc = startRpc("codex", launch, cwd, {
    notification() {}, disconnected() {}, async request() { return undefined; },
  });
  const stop = () => rpc.close();
  signal.addEventListener("abort", stop, { once: true });
  try {
    await handshake(rpc, 6000);
    const { thread } = await rpc.call("thread/read", { threadId, includeTurns: false }, 6000);
    if (!fields(thread) || thread.id !== threadId || typeof thread.cwd !== "string" ||
        relative(toNamespacedPath(cwd), toNamespacedPath(thread.cwd))) return;
    return await loadActivity(rpc, threadId, messages);
  } finally {
    signal.removeEventListener("abort", stop);
    rpc.close();
    await rpc.exited;
  }
}

async function initialize(rpc: Rpc, cwd: string, events: DriverEvents) {
  await handshake(rpc);
  const account = await rpc.call("account/read", { refreshToken: false });
  if (!account.account && account.requiresOpenaiAuth !== false) throw loginRequired("codex");
  events.auth(account.account ? "authenticated" : "not_required");
  const [{ config }, models, requirements] = await Promise.all([
    rpc.call("config/read", { cwd, includeLayers: false }), catalog(rpc), policy(rpc),
  ]);
  if (!fields(config)) throw new AgentFailure("无法读取本机 Codex 配置，请检查 CLI 版本。");
  // Retain only the values required for thread setup, never the user's complete configuration.
  return {
    instructions: typeof config.developer_instructions === "string" ? config.developer_instructions : "",
    servers: new Set(fields(config.mcp_servers) ? Object.keys(config.mcp_servers) : []),
    models, requirements,
  };
}

function finishReason(turn: Fields) {
  if (turn.status === "completed") return "end_turn";
  if (turn.status === "interrupted") return "cancelled";
  const error = fields(turn.error) ? turn.error : {};
  return rpcFailure("codex", "turn/completed", { message: error.message, data: error });
}

// turn/start only acknowledges a turn. Completion, deltas and approvals arrive
// separately and can share a single stdout chunk with that acknowledgement.
class CodexTurn {
  private readonly requests = new Map<string | number, AbortController>();
  private readonly items: CodexEvents;
  private finish!: (reason: string | Error) => void;
  readonly result = new Promise<string>((resolve, reject) => {
    this.finish = reason => typeof reason === "string" ? resolve(reason) : reject(reason);
  });
  private readonly started: Promise<void>;
  private readonly timer: NodeJS.Timeout;
  private settled = false;
  private readonly startedAt = performance.now();
  private id?: string;

  constructor(private threadId: string, private rpc: Rpc, private events: DriverEvents, params: Fields) {
    this.items = new CodexEvents(event => events.update(threadId, event));
    this.started = rpc.call("turn/start", { ...params, threadId }).then(({ turn }) => {
      if (!fields(turn) || typeof turn.id !== "string" || !turn.id) {
        throw new AgentFailure("Codex 未返回有效的轮次。");
      }
      this.id = turn.id;
      if (turn.status && turn.status !== "inProgress") this.complete(turn);
    }).catch(error => this.end(error));
    this.timer = setTimeout(() => {
      this.interrupt();
      this.end(new AgentFailure("Codex 响应超时，请检查连接后重试。"));
    }, 600000);
    this.timer.unref();
  }

  private complete(turn: Fields) {
    const durationMs = typeof turn.durationMs === "number" && turn.durationMs >= 0
      ? turn.durationMs : Math.round(performance.now() - this.startedAt);
    this.items.complete(turn, durationMs);
    this.end(finishReason(turn));
  }

  end(reason: Error | string) {
    if (this.settled) return;
    this.settled = true;
    clearTimeout(this.timer);
    for (const controller of this.requests.values()) controller.abort();
    this.requests.clear();
    this.finish(reason);
  }

  interrupt() {
    if (!this.settled && this.id) {
      void this.rpc.call("turn/interrupt", { threadId: this.threadId, turnId: this.id }, 2000).catch(() => {});
    }
  }

  async notification(method: string, params: Fields) {
    if (params.threadId !== this.threadId) return;
    await this.started;
    if (this.settled || !this.id) return;
    if (method === "serverRequest/resolved") {
      const id = params.requestId;
      if (typeof id === "string" || typeof id === "number") this.requests.get(id)?.abort();
    } else if (method === "turn/completed" && fields(params.turn) && params.turn.id === this.id) {
      this.complete(params.turn);
    } else if (params.turnId === this.id) {
      this.items.notify(method, params);
    }
  }

  async request(method: string, params: Fields, id: string | number) {
    await this.started;
    const belongs = this.id && params.threadId === this.threadId &&
      (params.turnId === this.id || (method === "mcpServer/elicitation/request" && params.turnId === null));
    if (!belongs || this.settled) return answerCodexRequest(method, params, async () => null);
    const controller = new AbortController();
    this.requests.set(id, controller);
    try {
      const result = await answerCodexRequest(method, this.items.approvalParams(method, params),
        request => this.events.permission(this.threadId, request, controller.signal));
      return controller.signal.aborted ? resolvedByServer : result;
    } finally {
      this.requests.delete(id);
    }
  }
}

export function createCodexDriver(launch: AdapterLaunch, cwd: string, events: DriverEvents): AgentDriver {
  let runtime: Awaited<ReturnType<typeof initialize>> | undefined;
  let settings: CodexSettings | undefined;
  let threadId: string | undefined;
  let active: CodexTurn | undefined;
  const disabledPlugins = new Set<string>();
  let skillsRevision = 0;
  async function refreshSkills(id: string) {
    // Discovery is optional and never blocks thread setup or a prompt. A
    // delayed reply cannot overwrite a newer skills/changed notification.
    const revision = ++skillsRevision;
    const result = await rpc.call("skills/list", { cwds: [cwd] }, 6000).catch(() => undefined);
    if (threadId === id && skillsRevision === revision) {
      events.update(id, { type: "commands", commands: skillCommands(cwd, result?.data, disabledPlugins) });
    }
  }
  const rpc = startRpc("codex", launch, cwd, {
    notification(method, params) {
      if (method === "skills/changed" && threadId) {
        events.update(threadId, { type: "commands", commands: [] });
        void refreshSkills(threadId);
        return;
      }
      if (method === "thread/closed" && threadId && params.threadId === threadId) {
        rpc.close(new AgentFailure("Codex 已关闭当前线程，请重新连接。"));
        return;
      }
      const turn = active;
      if (turn) void turn.notification(method, params).catch(() => turn.end(new AgentFailure("Codex 返回了无效的事件。")));
    },
    async request(method, params, id) {
      if (active) return active.request(method, params, id);
      return answerCodexRequest(method, params, async () => null);
    },
    disconnected(error) {
      active?.end(error);
      events.disconnected(error);
    },
  });

  return {
    async open({ mcp, instructions, sessionId, history, catalogOnly }) {
      runtime ??= await initialize(rpc, cwd, events);
      if (mcp && runtime.servers.has(mcp.name)) throw new AgentFailure("内置简历工具与本机 MCP 服务重名，请检查配置。");
      // A dotted override adds just this binding. Replacing mcp_servers would
      // discard the user's other servers. Don't write anything to config.toml.
      const config = mcp ? {
        ["mcp_servers." + mcp.name]: {
          command: mcp.command, args: mcp.args,
          env: Object.fromEntries(mcp.env.map(({ name, value }) => [name, value])),
        },
      } : {};
      const params = { cwd, config, developerInstructions: [runtime.instructions, instructions].filter(Boolean).join("\n\n") };
      const result = sessionId
        ? await rpc.call("thread/resume", { ...params, threadId: sessionId, excludeTurns: true })
        : await rpc.call("thread/start", catalogOnly ? { ...params, ephemeral: true } : params);
      const thread = fields(result.thread) ? result.thread : {};
      const id = thread.id;
      if (!id || typeof id !== "string" || (sessionId && id !== sessionId)) {
        throw new AgentFailure("Codex 未返回匹配的原生会话。", false, !!sessionId);
      }
      if (typeof result.cwd !== "string" || relative(toNamespacedPath(cwd), toNamespacedPath(result.cwd))) {
        throw new AgentFailure("Codex 工作目录与当前简历不一致，请重新连接。", false, !!sessionId);
      }
      const status = fields(thread.status) ? thread.status.type : undefined;
      if (status === "active") {
        throw new AgentFailure("原生线程仍有任务在运行，请在原窗口完成后重新连接。", false, !!sessionId);
      }
      if (status === "systemError" || thread.canAcceptDirectInput === false) {
        throw new AgentFailure("Codex 线程当前无法接收消息，请稍后重新连接。", false, !!sessionId);
      }
      settings = new CodexSettings(result, runtime.models, runtime.requirements);
      // A model lookup has no project or user turn. Leave it out of native
      // history and don't subscribe it to skills from the temporary directory.
      if (catalogOnly) return { sessionId: id, options: settings.options };
      threadId = id;
      disabledPlugins.clear();
      if (Array.isArray(result.disabledPluginIds)) {
        for (const plugin of result.disabledPluginIds) if (typeof plugin === "string") disabledPlugins.add(plugin);
      }
      void refreshSkills(id);
      const recovered = sessionId ? await loadActivity(rpc, id, history) : undefined;
      return { sessionId: id, options: settings.options, recovered };
    },
    async change(_sessionId, key, value) {
      if (!settings) throw new AgentFailure("请先连接 Codex。");
      settings.change(key, value);
      return { type: "configuration", options: settings.options };
    },
    async prompt(threadId, parts) {
      if (!settings || active) throw new AgentFailure("Codex 会话尚未就绪。");
      const input = parts.map(({ text }) => ({ type: "text", text, text_elements: [] }));
      active = new CodexTurn(threadId, rpc, events, { input, ...settings.turnParams() });
      try { return await active.result; }
      finally { active = undefined; }
    },
    cancel() { active?.interrupt(); },
    close() {
      active?.end(new AgentFailure("会话已停止。"));
      rpc.close();
    },
    exited: rpc.exited,
  };
}
