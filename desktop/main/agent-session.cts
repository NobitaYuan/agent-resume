import { createHash, randomUUID } from "node:crypto";
import type { AgentActivity, AgentCommand, AgentDefaults, AgentMessage, AgentPermission, AgentProvider, AgentState } from "../bridge.cjs";
import type { AgentTarget, ResumeLibrary } from "./library.cjs";
import { buildPrompt, instructions, recentConversation, sectionLabels } from "./agent-instructions.cjs";
import type { AgentUpdate, Approval, Configuration, SessionOptions } from "./agent-protocol.cjs";
import { createDriver, historyReaders, type AgentDriver } from "./agent-driver.cjs";
import { AgentFailure, ConfigRejected, loginRequired, SessionMissing } from "./agent-errors.cjs";
import type { AdapterLaunch } from "./agent-rpc.cjs";
import { openChannel, type ResumeTool } from "./agent-channel.cjs";
import { readDocument } from "./document-reader.cjs";
import { fields } from "./agent-protocol.cjs";
import type { ToolUpdate } from "./agent-tools.cjs";
import { AgentHistory, type Handoff } from "./agent-history.cjs";
import providers from "./agent-providers.json";
import { errorText, FileProblem, verifyFolder } from "./files.cjs";
import { verifyAttachments } from "./materials.cjs";

type Pending = { permission: AgentPermission; toolCallId?: string; resolve: (id: string | null) => void };
type Session = {
  provider: AgentProvider;
  target: AgentTarget;
  client: AgentDriver;
  channel?: Awaited<ReturnType<typeof openChannel>>;
  sessionId?: string;
  guidance?: string;
  handoff?: Handoff;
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

  private append(role: AgentMessage["role"], text: string, status?: AgentMessage["status"],
                 { toolDetail, activity, attachments, unsentDefaults }: Pick<AgentMessage, "toolDetail" | "activity" | "attachments" | "unsentDefaults"> = {}): AgentMessage {
    if (role !== "assistant") this.flushStream();
    const msg = { id: randomUUID(), provider: this.state.provider ?? undefined, role, text, status,
      ...(toolDetail && { toolDetail }), ...(activity && { activity }),
      ...(attachments?.length && { attachments }), ...(unsentDefaults && { unsentDefaults }) };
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
      this.tools.set(id, this.append("tool", title || "执行工具", status, { toolDetail, activity: event.activity }));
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
    // A partial reply is useful on the local timeline, but must never become
    // a completed exchange in another Agent's context. A crash leaves the
    // persisted running status unconfirmed on the next launch.
    const prompt = this.promptMessage;
    if (prompt?.status === "pending") {
      prompt.status = "failed";
      this.persist(prompt);
    } else if (prompt?.status === "running") {
      prompt.status = unfinished === "interrupted" ? "interrupted" : undefined;
      this.persist(prompt);
    }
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
    else if (event.type === "commands") this.state.commands = event.commands;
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
        this.stream = this.append("assistant", event.text, undefined, { activity: event.activity });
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

  private async useTool(session: Session, tool: ResumeTool, args: unknown) {
    const task = this.task;
    if (!task || this.session !== session || !session.sessionId || !this.inTurn()) {
      throw new FileProblem("当前会话没有可提交的任务。");
    }
    if (tool === "read-document") {
      if (!fields(args) || typeof args.path !== "string" || !args.path ||
          Object.keys(args).some(key => !["path", "startPage", "endPage", "format"].includes(key))) {
        throw new FileProblem("请指定当前简历目录中的 PDF 或 Markdown 文件。");
      }
      if (args.format !== undefined && args.format !== "text" && args.format !== "image") {
        throw new FileProblem("读取格式只能为 text 或 image。");
      }
      const page = (value: unknown) => {
        if (value === undefined) return;
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new FileProblem("页码必须为正整数。");
        return value;
      };
      await verifyFolder(session.target);
      task.signal.throwIfAborted();
      const content = await readDocument(session.target.directory, args.path, {
        startPage: page(args.startPage), endPage: page(args.endPage), format: args.format, signal: task.signal,
      });
      await verifyFolder(session.target);
      task.signal.throwIfAborted();
      return content;
    }
    try {
      const result = await this.deps.library.agentCommit(session.target, args, task.signal, tool);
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
    Object.assign(this.state, { toolReady: false, models: [], model: undefined, settings: [], commands: undefined });
  }

  private fail(error: unknown) {
    this.disconnect();
    const failure = error instanceof AgentFailure ? error : new AgentFailure(errorText(error));
    // A restore can fail before the first prompt reaches the provider.
    // Preserve that bubble for an explicit retry, including a connect-only retry.
    const retryId = this.requestId ?? (failure.resumeFailed ? this.state.retryId : undefined);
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
    // A peer can announce commands before session/new or session/load returns.
    // Keep only the snapshot for the native session we actually opened.
    const earlyCommands = new Map<string, AgentCommand[]>();
    const client = createDriver(provider, launch, target.directory, {
      auth: status => {
        if (this.session !== session) return;
        this.state.auth = status;
        if (status === "unauthenticated") this.fail(loginRequired(provider));
        else this.publish();
      },
      update: (id, event) => {
        if (!session.sessionId && event.type === "commands") earlyCommands.set(id, event.commands);
        else this.update(session, id, event);
      },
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
    }, (tool, args) => this.useTool(session, tool, args)).catch(() => undefined);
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
      earlyCommands.clear();
      result = await client.open(input);
    }
    task.signal.throwIfAborted();
    const { sessionId, guidance, options, recovered } = result;
    if (recovered?.size) this.applyHistoryDetails(recovered);
    session.sessionId = sessionId;
    this.state.commands = earlyCommands.get(sessionId);
    earlyCommands.clear();
    session.guidance = guidance;
    this.configure(session, options);
    session.attempted = restore?.attempted ?? false;
    // A switch can fail even before an ID is issued. Recompute the gap from
    // this thread on reconnect, including after restarting the desktop app.
    const imported = !previous && this.deps.history.needsImportHandoff(this.id, threadId);
    if (fresh || imported) session.handoff = "fresh";
    else if (previous?.handoff) session.handoff = previous.handoff;
    else if (recentConversation(this.state.messages, this.requestId, provider)) session.handoff = "switch";
    this.deps.history.remember(this.id, provider, target.directory, target.identity, sessionId, threadId, session.handoff);
    if (fresh) this.append("system", "已切换到新上下文。原生上下文未恢复，下次普通消息会附带可用的近期问答。");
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
    this.state.error = undefined;
    this.state.phase = "configuring";
    this.run(async task => {
      try {
        await this.applySetting(session, key, value, task.signal);
        // Changing effort must not discard an explicit read-only choice.
        const unsent = this.lastUnsent();
        if (unsent?.unsentDefaults) {
          const choice = unsent.unsentDefaults;
          if (key === "model") choice.model = this.state.model;
          else if (choice.options && Object.hasOwn(choice.options, key) &&
              this.state.settings.some(item => item.id === key && item.value === value)) {
            choice.options[key] = value;
          }
          this.persist(unsent);
        }
      }
      catch (error) {
        if (task.signal.aborted || !(error instanceof ConfigRejected)) throw error;
        this.state.error = error.message;
        return;
      }
    });
  }

  private async applySetting(session: Session, key: string, value: string, signal: AbortSignal) {
    const { model, settings } = this.state;
    const snapshot = session.options;
    const result: Configuration = await session.client.change(session.sessionId!, key, value);
    signal.throwIfAborted();
    // A server push supersedes the response. Never replay stale settings.
    if (snapshot !== session.options) return;
    if (result.type === "configuration") this.configure(session, result.options);
    else if (result.type === "model" && this.state.model === model) this.state.model = result.id;
    else if (result.type === "mode" && this.state.settings === settings) this.currentMode(result.id);
  }

  private async configureFirstTurn(session: Session, defaults: AgentDefaults, signal: AbortSignal) {
    // The target directory may have different models and policy. Recheck
    // each explicit choice against this session, starting with the model.
    const fail = () => new FileProblem("当前简历不支持所选模型或参数。请重新连接，检查模型和权限后再发送。");
    if (defaults.model && defaults.model !== this.state.model) {
      if (!this.state.models.some(item => item.id === defaults.model)) throw fail();
      await this.applySetting(session, "model", defaults.model, signal);
    }
    const options = Object.entries(defaults.options ?? {});
    for (const [key, value] of options) {
      const setting = this.state.settings.find(item => item.id === key);
      if (key === "model" || !setting?.choices.some(option => option.id === value)) throw fail();
      if (value !== setting.value) await this.applySetting(session, key, value, signal);
    }
    if ((defaults.model && this.state.model !== defaults.model) ||
        options.some(([key, value]) => !this.state.settings.some(item => item.id === key && item.value === value))) throw fail();
  }

  private lastUnsent() {
    // A stopped task can leave a system notice after its user message.
    for (let i = this.state.messages.length - 1; i >= 0; i--) {
      const item = this.state.messages[i];
      if (item.role === "user") {
        return item.status === "failed" && item.provider === this.state.provider ? item : undefined;
      }
    }
  }

  start(provider: AgentProvider, text?: string, fresh = false, attachments: string[] = [], defaults?: AgentDefaults) {
    if (this.closed) throw new FileProblem("会话已关闭。");
    if (this.task) throw new FileProblem("请先停止当前任务。");
    if (typeof provider !== "string" || !Object.hasOwn(providers, provider)) throw new FileProblem("请选择已支持的 Agent。");
    if (text !== undefined && (typeof text !== "string" || !text.trim() || text.length > 100000)) {
      throw new FileProblem("请输入 1 到 100000 个字符。");
    }
    this.historyLookup?.abort();
    if (!text || provider !== this.state.provider) this.disconnect();
    const previous = this.state.provider;
    // A restart loses the transient retry ID. Only the last explicitly
    // unsent bubble can be reused, and only on an identical manual resend.
    const pending = this.lastUnsent();
    const retry = pending && previous === provider && pending.provider === provider && pending.text === text &&
      JSON.stringify(pending.attachments ?? []) === JSON.stringify(attachments) ? pending : undefined;
    Object.assign(this.state, { provider, phase: this.session ? "running" : "connecting",
      auth: this.session ? this.state.auth : "unknown",
      retryId: !text && previous === provider && this.state.resumeFailed ? this.state.retryId : undefined,
      error: undefined, needsLogin: false, resumeFailed: false });
    if (previous && previous !== provider) {
      const transfer = recentConversation(this.state.messages, undefined, provider);
      this.append("system", "已切换至 " + providers[provider].name + "，使用其独立会话。" +
        (transfer ? "下一条普通消息将附带近期新增的问答。" : "暂无需要交接的新问答。"));
    }
    // Persist the pre-dispatch state before connecting. A restart or stop at
    // this point leaves an editable unsent message, never a completed turn.
    this.promptMessage = text ? (retry ?? this.append("user", text, "pending", { attachments, unsentDefaults: defaults })) : undefined;
    if (retry) {
      retry.status = "pending";
      if (defaults) retry.unsentDefaults = defaults;
      this.persist(retry);
    }
    this.requestId = this.promptMessage?.id;
    this.run(async task => {
      const session = this.session ?? await this.setup(task, provider, fresh);
      if (!text) return;
      const choice = this.promptMessage?.unsentDefaults;
      if (choice) await this.configureFirstTurn(session, choice, task.signal);
      const target = await this.deps.library.agentTarget(this.id);
      task.signal.throwIfAborted();
      if (target.directory !== session.target.directory || target.identity !== session.target.identity) {
        throw new AgentFailure("简历目录已变化，请在新位置重新连接。", false, true);
      }
      if (attachments.length) {
        // Startup and native permission dialogs may have taken a while.
        await verifyAttachments(target.directory, attachments);
        task.signal.throwIfAborted();
      }
      this.state.phase = "running";
      this.publish();
      const handoff = session.handoff && !text.startsWith("/");
      const context = handoff ? recentConversation(this.state.messages, this.requestId,
        session.handoff === "switch" ? provider : undefined) : undefined;
      const prompt = buildPrompt(text, session.guidance, this.state.toolReady, context, attachments);
      if (!text.startsWith("/")) session.guidance = undefined;
      if (!session.attempted) {
        this.deps.history.markAttempted(this.id, provider, this.state.threadId);
        session.attempted = true;
      }
      if (this.promptMessage) {
        this.promptMessage.status = "running";
        delete this.promptMessage.unsentDefaults;
        this.persist(this.promptMessage);
      }
      const stopReason = await session.client.prompt(session.sessionId!, prompt);
      task.signal.throwIfAborted();
      if (handoff && stopReason === "end_turn") {
        this.deps.history.finishHandoff(this.id, provider, this.state.threadId);
        session.handoff = undefined;
      }
      if (stopReason !== "end_turn") {
        this.finishTools("interrupted");
        this.append("system", stopReason === "cancelled" ? "Agent 已停止。" : "本轮已中断，请检查输出后继续。", "failed");
      }
    });
  }
}
