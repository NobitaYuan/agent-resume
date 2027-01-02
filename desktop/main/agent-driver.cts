import type { AgentActivity, AgentAuth, AgentMessage, AgentProvider } from "../bridge.cjs";
import type { AgentUpdate, Approval, Configuration, SessionOptions } from "./agent-protocol.cjs";
import type { openChannel } from "./agent-channel.cjs";
import type { AgentFailure } from "./agent-errors.cjs";
import type { AdapterLaunch } from "./agent-rpc.cjs";
import { createAcpDriver } from "./acp.cjs";
import { createCodexDriver, readCodexHistory } from "./codex-driver.cjs";
import { needsCodexHistory } from "./codex-history.cjs";

// Only drivers with a read-only history API opt in to background enrichment.
export const historyReaders = [
  { provider: "codex", needed: needsCodexHistory, read: readCodexHistory },
] as const;

export interface DriverEvents {
  auth(status: AgentAuth): void;
  update(sessionId: string, event: AgentUpdate): void;
  permission(sessionId: string, request: Approval, signal?: AbortSignal): Promise<string | null>;
  disconnected(error: AgentFailure): void;
}

export interface AgentDriver {
  open(input: {
    catalogOnly?: boolean;
    mcp?: Awaited<ReturnType<typeof openChannel>>["mcp"];
    instructions: string;
    sessionId?: string;
    history: AgentMessage[];
  }): Promise<{
    sessionId: string; options: SessionOptions; guidance?: string;
    recovered?: Map<string, AgentActivity>;
  }>;
  prompt(sessionId: string, parts: { text: string }[]): Promise<string>;
  change(sessionId: string, key: string, value: string): Promise<Configuration>;
  cancel(sessionId: string): void;
  close(): void;
  readonly exited: Promise<void>;
}

export function createDriver(provider: AgentProvider, launch: AdapterLaunch, cwd: string, events: DriverEvents): AgentDriver {
  return launch.protocol === "codex"
    ? createCodexDriver(launch, cwd, events)
    : createAcpDriver(provider, launch, cwd, events);
}
