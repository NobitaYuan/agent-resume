import { createHash, randomUUID } from "node:crypto";
import type { AgentActivity, AgentMessage, AgentPermission, AgentProvider, AgentState } from "../bridge.cjs";
import type { AgentTarget, ResumeLibrary } from "./library.cjs";
import { buildPrompt, instructions, recentConversation, sectionLabels } from "./agent-instructions.cjs";
import type { AgentUpdate, Approval, Configuration, SessionOptions } from "./agent-protocol.cjs";
import { createDriver, historyReaders, type AgentDriver } from "./agent-driver.cjs";
import { AgentFailure, ConfigRejected, loginRequired, SessionMissing } from "./agent-errors.cjs";
import type { AdapterLaunch } from "./agent-rpc.cjs";
import { openChannel } from "./agent-channel.cjs";
import type { ToolUpdate } from "./agent-tools.cjs";
import { AgentHistory } from "./agent-history.cjs";
import providers from "./agent-providers.json";
import { errorText, FileProblem, verifyFolder } from "./files.cjs";

type Pending = { permission: AgentPermission; toolCallId?: string; resolve: (id: string | null) => void };
type Session = {
  provider: AgentProvider;
  target: AgentTarget;
  client: AgentDriver;
  channel?: Awaited<ReturnType<typeof openChannel>>;
  sessionId?: string;
  guidance?: string;
  handoff?: boolean;
  attempted?: boolean;
  options: SessionOptions;
};
type ThreadState = Omit<AgentState, "threads">;
export interface AgentDependencies {
  library: ResumeLibrary;
  history: AgentHistory;
  launch: (provider: AgentProvider) => Promise<AdapterLaunch>;
  script: string;
  emit: (state: ThreadState) => void;
}

export class AgentSession {
  readonly state: ThreadState;
  private session?: Session;
  private task?: AbortController;
  private requestId?: string;
  private promptMessage?: AgentMessage;
  private draining = new Set<Promise<void>>();
  private approvals: Pending[] = [];
  private tools = new Map<string, AgentMessage>();
  private stream?: AgentMessage;
  private readonly replies = new Map<string, AgentMessage>();
  private timer?: NodeJS.Timeout;
  private closed = false;
  private historyError = false;
  private historyLookup?: AbortController;

  constructor(private id: string, private deps: AgentDependencies, threadId = deps.history.current(id)) {
    this.state = { bindingId: id, threadId, revision: 0, phase: "idle", toolReady: false,
      models: [], settings: [], ...deps.history.load(id, threadId) };
  }

  loadHistoryDetails() {
    if (this.closed || this.historyLookup || this.task || this.session) return;
    const messages = this.state.messages;
    const reader = historyReaders.find(candidate => candidate.needed(messages));
    if (!reader) return;
    const { threadId } = this.state;
    const { history, library, launch } = this.deps;
    const binding = history.native(this.id, reader.provider, threadId);
    if (!binding || !binding.attempted || library.path(this.id) !== binding.directory) return;
    const lookup = this.historyLookup = new AbortController();
    const { signal } = lookup;
    const load = async () => {
      await verifyFolder(binding);
      signal.throwIfAborted();
      const adapter = await launch(reader.provider);
      signal.throwIfAborted();
      const updates = await reader.read(adapter, binding.directory, binding.sessionId, messages, signal);
      if (!updates?.size || signal.aborted) return;
      await verifyFolder(binding);
      signal.throwIfAborted();
      const current = history.native(this.id, reader.provider, threadId);
      if (current?.sessionId !== binding.sessionId || current.identity !== binding.identity ||
          current.directory !== binding.directory || library.path(this.id) !== binding.directory) return;
      this.applyHistoryDetails(updates);
      this.publish();
    };
    const pending = load().catch(() => {
      // Local history remains usable if the native CLI or original folder is missing.
    }).finally(() => {
      if (this.historyLookup === lookup) this.historyLookup = undefined;
      this.draining.delete(pending);
    });
    this.draining.add(pending);
  }

  private applyHistoryDetails(updates: Map<string, AgentActivity>) {
    for (const message of this.state.messages) {
      const activity = updates.get(message.id);
      if (activity && message.provider === activity.provider) message.activity = activity;
    }
    try { this.deps.history.fillActivity(this.id, this.state.threadId, updates); }
    catch { /* A read-only history can still display the recovered details in memory. */ }
  }

  private publish(batch = false) {
    if (this.closed) return;
    this.state.revision++;
    if (batch) {
      this.timer ??= setTimeout(() => this.publish(), 45);
      return;
    }
    clearTimeout(this.timer);
    this.timer = undefined;
    this.deps.emit(this.state);
  }

  private persist(message: AgentMessage) {
    try { this.deps.history.write(this.id, this.state.provider!, message, this.state.threadId); }
    catch {
      if (!this.historyError) {
        this.historyError = true;
        this.state.messages.push({ id: randomUUID(), role: "system", text: "对话记录写入失败，请检查本机存储。", status: "failed" });
      }
    }
  }

  private append(role: AgentMessage["role"], text: string, status?: AgentMessage["status"], toolDetail?: string,
                 activity?: AgentMessage["activity"]): AgentMessage {
    if (role !== "assistant") this.flushStream();
    const msg = { id: randomUUID(), provider: this.state.provider ?? undefined, role, text, status,
      ...(toolDetail && { toolDetail }), ...(activity && { activity }) };
    this.state.messages.push(msg);
    if (role !== "assistant") this.persist(msg);
    return msg;
  }

  private flushStream() {
    if (this.stream) this.persist(this.stream);
    this.stream = undefined;
  }

  private updateTool(event: ToolUpdate) {
    const { reviewFor, title, status, toolDetail } = event;
    // Approval is not execution. An approved review cannot complete a command.
    // A denial belongs to the target call even if its generic failure arrives later.
    if (reviewFor && status === "done") return;
    const id = reviewFor ?? event.id;
    const tool = this.tools.get(id);
    if (!tool) {
      this.tools.set(id, this.append("tool", title || "执行工具", status, toolDetail, event.activity));
      return;
    }
    const previous = tool.status;
    const previousDetail = tool.toolDetail;
    const previousTitle = tool.text;
    if (event.activity) tool.activity = event.activity;
    if (!reviewFor && title && (tool.text === "Guardian Review" || tool.text === "执行工具")) {
      tool.text = title;
    }
    const specific = previous === "denied" || previous === "interrupted";
    if (status !== "running" && !(specific && status === "failed")) {
      tool.status = status;
      if (toolDetail) tool.toolDetail = toolDetail;
      else if (previous !== status) delete tool.toolDetail;
    }
    if (event.activity || previous !== tool.status || previousDetail !== tool.toolDetail || previousTitle !== tool.text) {
      this.persist(tool);
    }
  }

  private finishTools(unfinished: "interrupted" | "unconfirmed") {
    this.promptMessage = undefined;
    this.flushStream();
    for (const message of this.tools.values()) {
      if (message.status === "running") {
        message.status = unfinished;
        this.persist(message);
      }
    }
    this.tools.clear();
    this.replies.clear();
    for (const item of this.approvals.splice(0)) item.resolve(null);
    this.state.permission = undefined;
  }

  private configure(session: Session, options: SessionOptions) {
    // Each configOptions payload replaces the previous set. Changing the
    // model can remove speed levels, effort choices or permission presets.
    session.options = options;
    this.state.model = options.model?.model;
    this.state.models = options.model?.models ?? [];
    this.state.settings = options.settings;
  }

  private currentMode(value: string) {
    this.state.settings = this.state.settings.map(setting =>
      setting.kind === "permission" ? { ...setting, value } : setting);
  }

  private inTurn() {
    return this.state.phase === "running" || this.state.phase === "permission";
  }

  private update(session: Session, id: string, event: AgentUpdate) {
    if (this.session !== session || session.sessionId !== id) return;
    if (event.type === "configuration") this.configure(session, event.options);
    else if (event.type === "model") this.state.model = event.id;
    else if (event.type === "mode") this.currentMode(event.id);
    else if (!this.task || !this.inTurn()) return;
    else if (event.type === "turn") {
      // A successful commit clears the retry ID before the turn has finished.
      if (!this.promptMessage) return;
      this.promptMessage.activity = event.activity;
      this.persist(this.promptMessage);
    }
    else if (event.type === "text") {
      // Native items can finish after a tool event or another message. A
      // replacement (e.g. hidden content) must update the original history row.
      const prior = event.itemId ? this.replies.get(event.itemId) : this.stream;
      if (!prior) {
        if (!event.text) return;
        this.flushStream();
        this.stream = this.append("assistant", event.text, undefined, undefined, event.activity);
        if (event.itemId) this.replies.set(event.itemId, this.stream);
      } else {
        if (event.activity) prior.activity = event.activity;
        prior.text = event.replace ? event.text : prior.text + event.text;
        if (event.replace) prior.status = "failed";
        if (this.stream !== prior) this.persist(prior);
      }
    } else this.updateTool(event);
    this.publish(true);
  }

  private async permission(session: Session, id: string, request: Approval, signal?: AbortSignal) {
    if (signal?.aborted || !this.task || this.session !== session || session.sessionId !== id || !this.inTurn()) return null;
    const { options, kind, title, detail, paths } = request;
    if (["edit", "delete", "move"].includes(kind) &&
        /resume\.json/i.test([title, detail, ...paths].join("\n"))) {
      this.append("system", "已拒绝直接修改 resume.json，请使用 commit-resume。", "failed");
      this.publish();
      return null;
    }
    return new Promise<string | null>(resolve => {
      const withdraw = () => {
        const index = this.approvals.indexOf(pending);
        if (index === -1) return;
        this.approvals.splice(index, 1);
        resolve(null);
        this.publishApproval();
      };
      const pending: Pending = {
        permission: { id: randomUUID(), title, detail, options }, toolCallId: request.toolCallId,
        resolve(choice) {
          signal?.removeEventListener("abort", withdraw);
          resolve(choice);
        },
      };
      signal?.addEventListener("abort", withdraw, { once: true });
      this.approvals.push(pending);
      this.publishApproval();
    });
  }

  respond(permissionId: string, option: string | null) {
    const next = this.approvals[0];
    if (!next || next.permission.id !== permissionId ||
        (option !== null && !next.permission.options.some(o => o.optionId === option))) {
      throw new FileProblem("授权请求已失效。");
    }
    this.approvals.shift();
    if (next.toolCallId && this.tools.has(next.toolCallId) &&
        next.permission.options.some(item => item.optionId === option && item.kind.startsWith("reject"))) {
      this.updateTool({ type: "tool", id: next.toolCallId, status: "denied", toolDetail: "已拒绝此次权限请求。" });
    }
    next.resolve(option);
    this.publishApproval();
  }

  private publishApproval() {
    this.state.permission = this.approvals[0]?.permission;
    this.state.phase = this.state.permission ? "permission" : "running";
    this.publish();
  }

  private async commit(session: Session, args: unknown) {
    const task = this.task;
    if (!task || this.session !== session || !session.sessionId || !this.inTurn()) {
      throw new FileProblem("当前会话没有可提交的任务。");
    }
    try {
      const result = await this.deps.library.agentCommit(session.target, args, task.signal);
      const sections = result.changedSections.map(key => sectionLabels[key] ?? key).join("、");
      const text = !result.changed ? "内容未变化，无需保存。" :
        "已保存 · " + (sections || "简历") + (result.historySaved ? "" : "（历史记录写入失败）");
      if (result.changed && this.task === task) this.requestId = undefined;
      if (!this.closed && this.session === session) {
        this.append("receipt", text, result.historySaved ? "done" : "failed");
        this.publish();
      }
      return text;
    } catch (error) {
      if (!task.signal.aborted) {
        this.append("receipt", "未保存 · " + errorText(error), "failed");
        this.publish();
      }
      throw error;
    }
  }

  private disconnect() {
    this.historyLookup?.abort();
    const session = this.session;
    this.session = undefined;
    this.task?.abort();
    this.task = undefined;
    this.finishTools("interrupted");
    if (session?.sessionId && this.inTurn()) session.client.cancel(session.sessionId);
    session?.channel?.close();
    if (session) {
      session.client.close();
      const exit = session.client.exited;
      this.draining.add(exit);
      void exit.then(() => this.draining.delete(exit));
    }
    Object.assign(this.state, { toolReady: false, models: [], model: undefined, settings: [] });
  }

  private fail(error: unknown) {
    this.disconnect();
    const failure = error instanceof AgentFailure ? error : new AgentFailure(errorText(error));
    // A restore can fail before the first prompt reaches the provider.
    // Preserve that bubble for an explicit retry, including a connect-only retry.
    const retryId = this.requestId ?? (failure.resumeFailed ? this.state.retryId : undefined);
    const unsent = failure.resumeFailed && retryId
      ? this.state.messages.find(item => item.id === retryId) : undefined;
    if (unsent && unsent.status !== "failed") {
      unsent.status = "failed";
      this.persist(unsent);
    }
    Object.assign(this.state, { phase: "error", error: failure.message,
      needsLogin: failure.needsLogin, resumeFailed: failure.resumeFailed, retryId });
    if (failure.needsLogin) this.state.auth = "unauthenticated";
    this.requestId = undefined;
    this.publish();
  }

  stop() {
    this.historyLookup?.abort();
    if (!this.session && !this.task) return;
    const running = !!this.task;
    this.disconnect();
    this.state.phase = "idle";
    this.state.auth = undefined;
    this.requestId = undefined;
    if (running) this.append("system", "已停止。此前保存的修改已保留。");
    this.publish();
  }

  private async waitForExit() {
    // Children may briefly hold a lock on the directory on Windows.
    if (!this.draining.size) return;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        Promise.all(this.draining),
        new Promise(resolve => { timer = setTimeout(resolve, 3200); }),
      ]);
    } finally { clearTimeout(timer); }
  }

  beforeDirectoryChange() {
    this.stop();
    return this.waitForExit();
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.disconnect();
    return this.draining.size ? this.waitForExit() : undefined;
  }

  private async setup(task: AbortController, provider: AgentProvider, fresh: boolean) {
    // Codex gives a single client write access. Wait for the previous adapter
    // to exit before asking another process to take over this native session.
    await this.waitForExit();
    task.signal.throwIfAborted();
    const target = await this.deps.library.agentTarget(this.id);
    task.signal.throwIfAborted();
    const launch = await this.deps.launch(provider);
    task.signal.throwIfAborted();
    const client = createDriver(provider, launch, target.directory, {
      auth: status => {
        if (this.session !== session) return;
        this.state.auth = status;
        if (status === "unauthenticated") this.fail(loginRequired(provider));
        else this.publish();
      },
      update: (id, event) => this.update(session, id, event),
      permission: (id, request, signal) => this.permission(session, id, request, signal),
      disconnected: error => { if (this.session === session) this.fail(error); },
    });
    const session: Session = { provider, target, client, options: { settings: [] } };
    this.session = session;
    const { threadId } = this.state;
    const previous = this.deps.history.native(this.id, provider, threadId);
    let restore = fresh ? undefined : previous;
    if (restore && (restore.directory !== target.directory || restore.identity !== target.identity)) {
      throw new AgentFailure("简历目录已变化，无法在新位置直接恢复原生会话。本地对话仍可查看。", false, true);
    }
    // Keep the name stable across restores without colliding with user MCP servers.
    const name = "agentresume_" + createHash("sha256").update(this.id).digest("hex").slice(0, 12);
    const channel = await openChannel(this.deps.script, name, ready => {
      if (this.session !== session) return;
      this.state.toolReady = ready;
      this.publish();
    }, args => this.commit(session, args)).catch(() => undefined);
    if (task.signal.aborted) { channel?.close(); task.signal.throwIfAborted(); }
    session.channel = channel;
    const input = { mcp: channel?.mcp, instructions: instructions(name), history: this.state.messages };
    let result;
    try {
      result = await client.open({ ...input, sessionId: restore?.sessionId });
    } catch (error) {
      // A provider can issue an ID before the first turn is stored on disk.
      // Never replace an attempted conversation behind the user's back.
      if (!restore || restore.attempted || !(error instanceof SessionMissing)) throw error;
      task.signal.throwIfAborted();
      restore = undefined;
      result = await client.open(input);
    }
    task.signal.throwIfAborted();
    const { sessionId, guidance, options, recovered } = result;
    if (recovered?.size) this.applyHistoryDetails(recovered);
    session.sessionId = sessionId;
    session.guidance = guidance;
    this.configure(session, options);
    session.attempted = restore?.attempted ?? false;
    session.handoff = fresh || !!previous?.handoff;
    this.deps.history.remember(this.id, provider, target.directory, target.identity, sessionId, threadId, session.handoff);
    if (fresh) this.append("system", "已切换到新上下文。下次发送时将附带本对话的近期文字，原生上下文未恢复。");
    return session;
  }

  private run(work: (task: AbortController) => Promise<void>) {
    const task = new AbortController();
    this.task = task;
    this.publish();
    void work(task).then(() => {
      if (task.signal.aborted) return;
      // A misbehaving peer can end its turn while a commit is still queued.
      task.abort();
      this.finishTools("unconfirmed");
      this.task = undefined;
      this.requestId = undefined;
      this.state.phase = "ready";
      this.publish();
    }).catch(error => { if (!task.signal.aborted) this.fail(error); });
  }

  setModel(model: string) {
    const session = this.session;
    if (!session?.sessionId || this.task || !this.state.models.some(o => o.id === model)) {
      throw new FileProblem("请先连接 Agent，再选择可用模型。");
    }
    if (this.state.model === model) return;
    this.changeSetting(session, "model", model);
  }

  setOption(settingId: string, value: string) {
    const session = this.session;
    if (!session?.sessionId || this.task) throw new FileProblem("请在 Agent 连接并空闲时调整设置。");
    const setting = this.state.settings.find(item => item.id === settingId);
    if (!setting?.choices.some(choice => choice.id === value)) throw new FileProblem("当前会话不支持这项设置或档位。");
    if (setting.value !== value) this.changeSetting(session, settingId, value);
  }

  private changeSetting(session: Session, key: string, value: string) {
    const { model, settings } = this.state;
    const snapshot = session.options;
    this.state.error = undefined;
    this.state.phase = "configuring";
    this.run(async task => {
      let result: Configuration;
      try { result = await session.client.change(session.sessionId!, key, value); }
      catch (error) {
        if (task.signal.aborted || !(error instanceof ConfigRejected)) throw error;
        this.state.error = error.message;
        return;
      }
      task.signal.throwIfAborted();
      // A full server push while the request was in flight supersedes its
      // reply. Never replay prior options (especially permission choices).
      if (snapshot !== session.options) return;
      if (result.type === "configuration") this.configure(session, result.options);
      else if (result.type === "model" && this.state.model === model) this.state.model = result.id;
      else if (result.type === "mode" && this.state.settings === settings) this.currentMode(result.id);
    });
  }

  start(provider: AgentProvider, text?: string, fresh = false) {
    if (this.closed) throw new FileProblem("会话已关闭。");
    if (this.task) throw new FileProblem("请先停止当前任务。");
    if (typeof provider !== "string" || !Object.hasOwn(providers, provider)) throw new FileProblem("请选择已支持的 Agent。");
    if (text !== undefined && (typeof text !== "string" || !text.trim() || text.length > 100000)) {
      throw new FileProblem("请输入 1 到 100000 个字符。");
    }
    this.historyLookup?.abort();
    if (!text || provider !== this.state.provider) this.disconnect();
    const previous = this.state.provider;
    const retry = previous === provider && this.state.retryId
      ? this.state.messages.find(message => message.id === this.state.retryId && message.text === text)
      : undefined;
    Object.assign(this.state, { provider, phase: this.session ? "running" : "connecting",
      auth: this.session ? this.state.auth : "unknown",
      retryId: !text && previous === provider && this.state.resumeFailed ? this.state.retryId : undefined,
      error: undefined, needsLogin: false, resumeFailed: false });
    if (previous && previous !== provider) {
      this.append("system", "已切换至 " + providers[provider].name + "，使用各自的原生上下文。");
    }
    this.promptMessage = text ? (retry ?? this.append("user", text)) : undefined;
    this.requestId = this.promptMessage?.id;
    this.run(async task => {
      const session = this.session ?? await this.setup(task, provider, fresh);
      if (!text) return;
      const target = await this.deps.library.agentTarget(this.id);
      task.signal.throwIfAborted();
      if (target.directory !== session.target.directory || target.identity !== session.target.identity) {
        throw new AgentFailure("简历目录已变化，请在新位置重新连接。", false, true);
      }
      this.state.phase = "running";
      this.publish();
      const handoff = session.handoff && !text.startsWith("/");
      const context = handoff ? recentConversation(this.state.messages, this.requestId) : undefined;
      const prompt = buildPrompt(text, session.guidance, this.state.toolReady, context);
      if (!text.startsWith("/")) session.guidance = undefined;
      if (!session.attempted) {
        this.deps.history.markAttempted(this.id, provider, this.state.threadId);
        session.attempted = true;
      }
      if (retry?.status === "failed") {
        retry.status = undefined;
        this.persist(retry);
      }
      const stopReason = await session.client.prompt(session.sessionId!, prompt);
      task.signal.throwIfAborted();
      if (handoff) {
        this.deps.history.finishHandoff(this.id, provider, this.state.threadId);
        session.handoff = false;
      }
      if (stopReason !== "end_turn") {
        this.finishTools("interrupted");
        this.append("system", stopReason === "cancelled" ? "Agent 已停止。" : "本轮已中断，请检查输出后继续。", "failed");
      }
    });
  }
}
