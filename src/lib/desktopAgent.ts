import { useCallback, useEffect, useRef, useState } from "react";
import { create } from "zustand";
import type { AgentInfo, AgentProvider, AgentState } from "../../desktop/bridge.cjs";
import { flushDesktopResume } from "./desktopResumes";

export type { AgentActivity, AgentMessage, AgentPermission, AgentProvider, AgentSetting, AgentThread, CodexActivity } from "../../desktop/bridge.cjs";
export type DesktopChat = ReturnType<typeof useDesktopAgent>;

// Only transient UI state lives in the renderer. Closing a panel or changing
// threads must not lose a draft or route a pending send to another conversation.
interface ComposerState {
  draft?: string;
  selection?: AgentProvider;
  error?: string;
  pending?: boolean;
}
const useComposers = create<Record<string, ComposerState>>(() => ({}));
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

function updateComposer(key: string, patch: ComposerState) {
  useComposers.setState(inputs => ({ [key]: { ...inputs[key], ...patch } }));
}

export function useDesktopAgent(id: string) {
  const agent = window.agentResume!.agent;
  const [state, setState] = useState<AgentState>();
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [error, setError] = useState("");
  const [switching, setSwitching] = useState(false);
  const navigating = useRef(false);
  const threadId = state?.threadId;
  const key = JSON.stringify([id, threadId]);
  const input = useComposers(inputs => inputs[key]);
  const draft = input?.draft ?? "";
  const provider = input?.selection ?? state?.provider ??
    agents.find(info => info.available)?.provider ?? "codex";

  const accept = useCallback((next: AgentState) => {
    if (next.bindingId !== id) return;
    // Revisions cover the whole resume, including changes to the active thread.
    setState(previous => !previous || previous.revision < next.revision ? next : previous);
  }, [id]);

  const refresh = useCallback(() => {
    setError("");
    void agent.get(id).then(accept).catch(reason => setError(message(reason)));
    void agent.discover().then(setAgents).catch(reason => setError(message(reason)));
  }, [agent, id, accept]);

  useEffect(() => {
    const unsubscribe = agent.onChange(accept);
    refresh();
    return unsubscribe;
  }, [agent, accept, refresh]);

  const updateDraft = useCallback((text: string) => updateComposer(key, { draft: text }), [key]);

  // Navigation is independent of a background turn or a pending file save.
  const navigate = async (target?: string) => {
    if (!state || navigating.current || target === threadId) return;
    navigating.current = true;
    setSwitching(true);
    setError("");
    try {
      accept(target ? await agent.selectThread(id, target) : await agent.newThread(id, provider));
    } catch (reason) {
      setError(message(reason));
    } finally {
      navigating.current = false;
      setSwitching(false);
    }
  };

  const run = async (task: () => Promise<void>) => {
    if (!state || navigating.current || useComposers.getState()[key]?.pending) return;
    updateComposer(key, { pending: true, error: undefined });
    setError("");
    try {
      await task();
    } catch (reason) {
      updateComposer(key, { error: message(reason) });
    } finally {
      updateComposer(key, { pending: false });
    }
  };

  const target: [string] | [] = threadId ? [threadId] : [];
  const send = (retry?: string) => run(async () => {
    const text = (retry ?? draft).trim();
    if (!text) return;
    await flushDesktopResume(id);
    await agent.send(id, provider, text, ...target);
    if (!retry && useComposers.getState()[key]?.draft === draft) updateDraft("");
  });

  const current = state?.provider === provider ? state : undefined;
  const lastRequest = current?.retryId
    ? current.messages.find(item => item.id === current.retryId && item.role === "user")?.text : undefined;
  const connect = (fresh = false) => run(async () => {
    if (fresh && !draft && lastRequest) updateDraft(lastRequest);
    await agent.connect(id, provider, fresh, ...target);
  });

  return {
    state, agents, provider, switching, draft, updateDraft, send, connect, lastRequest,
    pending: switching || !!input?.pending,
    error: error || input?.error,
    refresh: () => {
      updateComposer(key, { error: undefined });
      refresh();
    },
    select: (next: AgentProvider) => {
      updateComposer(key, { selection: next, error: undefined });
      setError("");
    },
    newThread: () => navigate(),
    selectThread: (thread: string) => navigate(thread),
    stop: () => run(() => agent.stop(id, ...target)),
    respond: (permission: string, option: string | null) =>
      run(() => agent.respond(id, permission, option, ...target)),
    setModel: (model: string) => run(() => agent.setModel(id, model, ...target)),
    setOption: (settingId: string, value: string) => run(() => agent.setOption(id, settingId, value, ...target)),
  };
}
