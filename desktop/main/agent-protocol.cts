import type { AgentActivity, AgentCommand, AgentPermission, AgentSetting } from "../bridge.cjs";
import type { ToolUpdate } from "./agent-tools.cjs";

// The two drivers translate their wire formats here. No raw RPC object or
// provider-specific option encoding crosses the desktop bridge.
export type Fields = Record<string, unknown>;
export function fields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Keep namespaced commands intact. Some adapters include the trigger in the name.
export function commandName(value: unknown, prefix: AgentCommand["prefix"]) {
  if (typeof value !== "string") return;
  const raw = value.trim();
  const name = raw.startsWith(prefix) ? raw.slice(1) : raw;
  if (name && !/^[/$]|[\s\p{Cc}]/u.test(name)) return name;
}

export interface SessionOptions {
  model?: { model?: string; models: { id: string; name: string }[] };
  settings: AgentSetting[];
}

export type AgentUpdate<T extends SessionOptions = SessionOptions> =
  | { type: "configuration"; options: T }
  | { type: "commands"; commands: AgentCommand[] }
  | { type: "model"; id: string }
  | { type: "mode"; id: string }
  | { type: "turn"; activity: AgentActivity }
  | { type: "text"; text: string; itemId?: string; replace?: boolean; activity?: AgentActivity }
  | ToolUpdate;
export type Configuration = Extract<AgentUpdate, { type: "configuration" | "model" | "mode" }>;

export type Approval = Omit<AgentPermission, "id"> & { kind: string; paths: string[]; toolCallId?: string };
export function approvalDetail(input: unknown) {
  return JSON.stringify(input, (key, value) =>
    /(?:password|secret|token|api[_-]?key|githubKey|authorization)/i.test(key) ? "[已隐去]" : value, 2) ?? "";
}
