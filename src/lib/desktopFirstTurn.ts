import type { AgentDefaults, AgentProvider } from "../../desktop/bridge.cjs";
import { hasThreadDraft, recoverFirstDraft } from "./desktopAgent";

export interface FirstTurnPreferences extends AgentDefaults { provider: AgentProvider }

const opened = new Set<string>();
export function wantsAgentPanel(id: string) { return opened.has(id); }
export function markPanelOpened(id: string) { opened.delete(id); }

// File placement is the boundary between dashboard retry and a recoverable
// workbench draft. Never make the user create a second copy after a send error.
export async function sendFirstTurn(id: string, text: string, tokens: string[], preferences: FirstTurnPreferences) {
  const { materials, agent } = window.agentResume!;
  const { provider, model, options } = preferences;
  const current = await agent.get(id);
  const thread = current.messages.length || current.phase !== "idle" || hasThreadDraft(id, current.threadId) ||
    (current.provider && current.provider !== provider)
    ? await agent.newThread(id, provider) : current;
  const paths = tokens.length ? (await materials.place(id, tokens)).map(item => item.path) : [];
  opened.add(id);
  try {
    if (model || Object.keys(options ?? {}).length) {
      await agent.send(id, provider, text, thread.threadId, paths, { model, options });
    } else if (paths.length) await agent.send(id, provider, text, thread.threadId, paths);
    else await agent.send(id, provider, text, thread.threadId);
  } catch (error) {
    recoverFirstDraft(id, thread.threadId, provider, text, paths, error, { model, options });
  }
}
