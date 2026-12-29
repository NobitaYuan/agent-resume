import type { AgentAuth, AgentProvider } from "../bridge.cjs";
import type { AgentUpdate, Approval, Configuration, SessionOptions } from "./agent-protocol.cjs";
import type { openChannel } from "./agent-channel.cjs";
import type { AgentFailure } from "./agent-errors.cjs";
import type { AdapterLaunch } from "./agent-rpc.cjs";
import { createAcpDriver } from "./acp.cjs";
import { createCodexDriver } from "./codex-driver.cjs";

export interface DriverEvents {
  auth(status: AgentAuth): void;
  update(sessionId: string, event: AgentUpdate): void;
  permission(sessionId: string, request: Approval, signal?: AbortSignal): Promise<string | null>;
  disconnected(error: AgentFailure): void;
}

export interface AgentDriver {
  open(input: {
    mcp?: Awaited<ReturnType<typeof openChannel>>["mcp"];
    instructions: string;
    sessionId?: string;
  }): Promise<{ sessionId: string; options: SessionOptions; guidance?: string }>;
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
