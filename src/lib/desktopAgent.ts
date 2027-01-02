import { useCallback, useEffect, useRef, useState } from "react";
import { create } from "zustand";
import type { AgentDefaults, AgentInfo, AgentProvider, AgentState } from "../../desktop/bridge.cjs";
import { flushDesktopResume } from "./desktopResumes";

export type { AgentActivity, AgentMessage, AgentPermission, AgentProvider, AgentSetting, AgentThread, CodexActivity } from "../../desktop/bridge.cjs";
export type DesktopChat = ReturnType<typeof useDesktopAgent>;

// Only transient UI state lives in the renderer. Closing a panel or changing
// threads must not lose a draft or route a pending send to another conversation.
interface ComposerState {
  draft?: string;
  selection?: AgentProvider;
  defaults?: AgentDefaults;
  error?: string;
  pending?: boolean;
  attachments?: string[];
  adding?: boolean;
}
const useComposers = create<Record<string, ComposerState>>(() => ({}));
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

function updateComposer(key: string, patch: ComposerState) {
  useComposers.setState(inputs => ({ [key]: { ...inputs[key], ...patch } }));
}

const draftKey = (id: string, threadId?: string) => JSON.stringify([id, threadId]);

export function hasThreadDraft(id: string, threadId: string) {
  const input = useComposers.getState()[draftKey(id, threadId)];
  return !!(input?.draft || input?.selection || input?.attachments?.length || input?.pending || input?.adding);
}

export function recoverFirstDraft(id: string, threadId: string, selection: AgentProvider,
    draft: string, attachments: string[], error: unknown, defaults: AgentDefaults) {
  updateComposer(draftKey(id, threadId), { selection, draft, attachments, defaults, error: message(error) });
}

function attach(key: string, paths: string[]) {
  const current = useComposers.getState()[key]?.attachments ?? [];
  updateComposer(key, { attachments: Array.from(new Set([...current, ...paths])), error: undefined });
}

// The tree also works while the chat is closed. Resolve the selected thread
// at click time, without starting a session or sending a message.
export async function attachToCurrentThread(id: string, path: string) {
  const { threadId } = await window.agentResume!.agent.get(id);
  attach(draftKey(id, threadId), [path]);
}

export function useDesktopAgent(id: string) {
  const agent = window.agentResume!.agent;
  const [state, setState] = useState<AgentState>();
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [error, setError] = useState("");
  const [switching, setSwitching] = useState(false);
  const navigating = useRef(false);
  const threadId = state?.threadId;
  const key = draftKey(id, threadId);
  const input = useComposers(inputs => inputs[key]);
  const draft = input?.draft ?? "";
  const attachments = input?.attachments ?? [];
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
  const navigate = async (request: () => Promise<AgentState>) => {
    if (!state || navigating.current) return;
    navigating.current = true;
    setSwitching(true);
    setError("");
    try {
      accept(await request());
      return true;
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
  const current = state?.provider === provider ? state : undefined;
  const retryMessage = current?.retryId
    ? current.messages.find(item => item.id === current.retryId && item.role === "user") : undefined;
  const lastRequest = retryMessage?.text;
  const lastUser = current?.messages.findLast(item => item.role === "user");
  const unsent = lastUser?.status === "failed" && lastUser.provider === provider ? lastUser : undefined;

  const restoreDraft = () => {
    const active = useComposers.getState()[key];
    if (!unsent || active?.draft || active?.attachments?.length || active?.adding || active?.pending) return;
    updateComposer(key, { selection: provider, draft: unsent.text, attachments: unsent.attachments,
      defaults: unsent.unsentDefaults, error: undefined });
  };

  const addMaterials = async (source: File[] | "file" | "folder") => {
    if (!state || navigating.current || useComposers.getState()[key]?.adding) return;
    const api = window.agentResume!.materials;
    updateComposer(key, { adding: true, error: undefined });
    try {
      const items = await (Array.isArray(source) ? api.drop(id, "", source) : api.pick(id, "", source));
      if (items.length) attach(key, items.map(item => item.path));
    } catch (reason) {
      updateComposer(key, { error: message(reason) });
    } finally {
      updateComposer(key, { adding: false });
    }
  };

  const send = (retry?: string) => run(async () => {
    const text = (retry ?? draft).trim();
    if (!text || useComposers.getState()[key]?.adding) return;
    const paths = retry ? retryMessage?.attachments ?? [] : attachments;
    await flushDesktopResume(id);
    const defaults = retry ? retryMessage?.unsentDefaults : input?.defaults;
    if (defaults?.model || Object.keys(defaults?.options ?? {}).length) {
      await agent.send(id, provider, text, threadId, paths, defaults);
    } else if (paths.length) await agent.send(id, provider, text, threadId, paths);
    else await agent.send(id, provider, text, ...target);
    const latest = useComposers.getState()[key];
    if (!retry && latest?.draft === draft) {
      updateComposer(key, { draft: "", defaults: undefined, attachments: latest.attachments?.filter(path => !paths.includes(path)) });
    }
  });

  const connect = (fresh = false) => run(async () => {
    if (fresh && !draft && !attachments.length && lastRequest) {
      updateComposer(key, { draft: lastRequest, attachments: retryMessage?.attachments, defaults: retryMessage?.unsentDefaults });
    }
    await agent.connect(id, provider, fresh, ...target);
  });

  return {
    state, agents, provider, switching, draft, updateDraft, send, connect, lastRequest,
    restoreDraft: unsent && !draft && !attachments.length && !input?.adding ? restoreDraft : undefined,
    attachments, addMaterials, adding: !!input?.adding,
    attach: (path: string) => attach(key, [path]),
    removeAttachment: (path: string) => updateComposer(key, {
      attachments: attachments.filter(item => item !== path), error: undefined,
    }),
    pending: switching || !!input?.pending,
    error: error || input?.error,
    refresh: () => {
      updateComposer(key, { error: undefined });
      refresh();
    },
    select: (next: AgentProvider) => {
      updateComposer(key, { selection: next, defaults: next === provider ? input?.defaults : undefined, error: undefined });
      setError("");
    },
    newThread: () => navigate(() => agent.newThread(id, provider)),
    selectThread: (thread: string) => navigate(() => agent.selectThread(id, thread)),
    externalChats: (query: string, cursor?: string) => agent.externalChats(id, query, cursor),
    importChat: (token: string) => navigate(() => agent.importChat(id, token)),
    stop: () => run(() => agent.stop(id, ...target)),
    respond: (permission: string, option: string | null) =>
      run(() => agent.respond(id, permission, option, ...target)),
    setModel: (model: string) => run(async () => {
      await agent.setModel(id, model, ...target);
      if (input?.defaults) updateComposer(key, { defaults: { ...input.defaults, model } });
    }),
    setOption: (settingId: string, value: string) => run(async () => {
      await agent.setOption(id, settingId, value, ...target);
      if (input?.defaults) updateComposer(key, {
        defaults: { ...input.defaults, options: { ...input.defaults.options, [settingId]: value } },
      });
    }),
  };
}
