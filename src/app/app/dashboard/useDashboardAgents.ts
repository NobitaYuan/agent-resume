import { useEffect } from "react";
import { create } from "zustand";
import type { AgentInfo } from "../../../../desktop/bridge.cjs";

const useDetection = create<{ agents: AgentInfo[]; checking: boolean; error?: string }>(() => ({
  agents: [], checking: false,
}));
let pending: Promise<AgentInfo[]> | undefined;

// The settings dialog and the homepage share a discovery result. Looking for
// installed executables must not start a session or change account state.
export function detectAgents() {
  if (pending) return pending;
  useDetection.setState({ checking: true, error: undefined });
  pending = window.agentResume!.agent.discover().then(agents => {
    useDetection.setState({ agents });
    return agents;
  }).catch(error => {
    useDetection.setState({ agents: [], error: error instanceof Error ? error.message : String(error) });
    throw error;
  }).finally(() => {
    pending = undefined;
    useDetection.setState({ checking: false });
  });
  return pending;
}

function refresh() {
  void detectAgents().catch(() => { /* The dialog displays the detection error. */ });
}

export function useDashboardAgents() {
  const state = useDetection();
  useEffect(() => {
    const onFocus = () => refresh();
    refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
  return { ...state, refresh };
}
