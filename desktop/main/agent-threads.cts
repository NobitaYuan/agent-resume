import type { AgentProvider, AgentState, AgentThread } from "../bridge.cjs";
import { AgentSession, type AgentDependencies } from "./agent-session.cjs";
import providers from "./agent-providers.json";
import { FileProblem } from "./files.cjs";

type Dependencies = Omit<AgentDependencies, "emit"> & { emit: (state: AgentState) => void };

// Each resume owns its selection and revision counter. Each thread owns its
// adapter, pending permissions, target and transcript. Changing the selection
// never retargets a running turn or a delayed command from the previous view.
export class AgentThreads {
  private readonly sessions = new Map<string, AgentSession>();
  private selected: string;
  private revision = 0;
  private summaries: Omit<AgentThread, "phase">[];

  constructor(private readonly id: string, private readonly deps: Dependencies) {
    this.selected = deps.history.current(id);
    this.summaries = deps.history.list(id);
  }

  session(threadId: string = this.selected) {
    if (typeof threadId !== "string" || !this.summaries.some(item => item.id === threadId)) {
      throw new FileProblem("找不到当前简历的对话，请重新选择。");
    }
    let session = this.sessions.get(threadId);
    if (!session) {
      let lastPhase: AgentState["phase"] = "idle";
      session = new AgentSession(this.id, {
        ...this.deps,
        emit: state => {
          // A stream can deliver many deltas per second. Only refresh stored
          // metadata at turn boundaries, and only send the selected transcript.
          const phaseChanged = state.phase !== lastPhase;
          lastPhase = state.phase;
          if (state.phase === "running" && !phaseChanged) {
            if (this.selected !== threadId) return;
          } else {
            this.reload();
          }
          this.publish();
        },
      }, threadId);
      this.sessions.set(threadId, session);
    }
    return session;
  }

  get state(): AgentState {
    const threads = this.summaries.map(item => {
      const live = this.sessions.get(item.id)?.state;
      return { ...item, provider: live?.provider ?? item.provider, phase: live?.phase ?? "idle" as const };
    });
    return { ...this.session().state, threads, revision: this.revision };
  }

  private reload() { this.summaries = this.deps.history.list(this.id); }

  // Explicit view operations can enrich legacy messages. Reading state during
  // a publish must never start another lookup.
  view() {
    this.session().loadHistoryDetails();
    return this.state;
  }

  private publish() {
    this.revision++;
    const snapshot = this.state;
    this.deps.emit(snapshot);
    return snapshot;
  }

  create(provider: AgentProvider) {
    if (typeof provider !== "string" || !Object.hasOwn(providers, provider)) {
      throw new FileProblem("请选择已支持的 Agent。");
    }
    this.selected = this.deps.history.create(this.id, provider);
    this.reload();
    return this.publish();
  }

  select(threadId: string) {
    if (typeof threadId !== "string") throw new FileProblem("请选择有效的对话。");
    this.deps.history.select(this.id, threadId);
    this.selected = threadId;
    this.session().loadHistoryDetails();
    return this.publish();
  }

  imported(threadId: string) {
    this.reload();
    return this.select(threadId);
  }

  async beforeDirectoryChange() {
    await Promise.all(Array.from(this.sessions.values(), session => session.beforeDirectoryChange()));
  }

  close() {
    return Promise.allSettled(Array.from(this.sessions.values(), session => session.close()));
  }
}
