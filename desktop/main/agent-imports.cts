import { randomUUID } from "node:crypto";
import type { ExternalChats } from "../bridge.cjs";
import { listCodexChats, readCodexChat, withCodexArchive, type ArchiveSource } from "./codex-archive.cjs";
import { adapterLaunch } from "./agent-runtime.cjs";
import type { AgentHistory } from "./agent-history.cjs";
import type { AgentTarget, ResumeLibrary } from "./library.cjs";
import { FileProblem } from "./files.cjs";

export class AgentImports {
  private readonly choices = new Map<string, { target: AgentTarget; source: ArchiveSource }>();
  private readonly lifetime = new AbortController();

  constructor(private library: ResumeLibrary, private history: AgentHistory, private launch = adapterLaunch) {}

  async list(id: string, query: string, cursor?: string): Promise<ExternalChats> {
    if (typeof query !== "string" || (cursor !== undefined && typeof cursor !== "string")) {
      throw new FileProblem("无效的会话搜索条件。");
    }
    const target = await this.library.agentTarget(id);
    const page = await withCodexArchive(await this.launch("codex"), target.directory, this.lifetime.signal,
      call => listCodexChats(call, query, cursor));
    const chats = page.sources.map(source => {
      if (this.choices.size >= 240) this.choices.delete(this.choices.keys().next().value!);
      const token = randomUUID();
      this.choices.set(token, { target, source });
      const { directory, title, updatedAt } = source;
      return { token, directory, title, updatedAt };
    });
    return { target: target.directory, chats, cursor: page.cursor };
  }

  async import(id: string, token: string) {
    const choice = this.choices.get(token);
    if (!choice || choice.target.bindingId !== id) throw new FileProblem("会话选择已失效，请重新选择。");
    const { target, source } = choice;
    const current = await this.library.agentTarget(id);
    if (current.identity !== target.identity || current.directory !== target.directory) {
      throw new FileProblem("目标简历目录已变化，请重新确认。");
    }
    const existing = this.history.importedThread(id, "codex", source.id);
    if (existing) return existing;
    const lines = await withCodexArchive(await this.launch("codex"), target.directory, this.lifetime.signal,
      call => readCodexChat(call, source));
    const checked = await this.library.agentTarget(id);
    if (checked.identity !== target.identity || checked.directory !== target.directory) {
      throw new FileProblem("目标简历目录已变化，未导入。");
    }
    this.lifetime.signal.throwIfAborted();
    return this.history.importConversation(id, "codex", source, lines);
  }

  close() { this.lifetime.abort(); this.choices.clear(); }
}
