import type { AgentCommand, AgentPermission, AgentSetting } from "../bridge.cjs";
import { decodeTool } from "./agent-tools.cjs";
import { fields, approvalDetail, commandName, type AgentUpdate, type Fields } from "./agent-protocol.cjs";

const items = (input: unknown): Fields[] => Array.isArray(input) ? input.filter(fields) : [];
const string = (value: unknown) => typeof value === "string" ? value : undefined;

export const initialize = {
  protocolVersion: 1,
  clientCapabilities: { session: { configOptions: { boolean: {} } } },
  clientInfo: { name: "AgentResume", version: "0.1.0" },
};

export function capabilities(init: Fields) {
  const caps = fields(init.agentCapabilities) ? init.agentCapabilities : {};
  const session = fields(caps.sessionCapabilities) ? caps.sessionCapabilities : {};
  return { load: caps.loadSession === true, resume: fields(session.resume), append: Boolean(session.systemPrompt) };
}

export function setupRequest(cwd: string, mcp: Fields | undefined, instructions?: string) {
  // New and restored sessions must mount the same tools, cwd and instructions.
  const params: Fields = { cwd, mcpServers: mcp ? [mcp] : [] };
  if (instructions) params.systemPrompt = { mode: "append", content: [{ type: "text", text: instructions }] };
  return { method: "session/new", params };
}

// A select may contain groups, e.g. Codex sandbox modes and named profiles.
function choices(options: unknown, key: "value" | "modelId" | "id"): AgentSetting["choices"] {
  return items(options)
    .flatMap(item => Array.isArray(item.options) ? items(item.options) : [item])
    .flatMap(item => {
      const id = string(item[key]);
      const description = string(item.description);
      return id ? [{ id, name: string(item.name) || id, ...(description && { description }) }] : [];
    });
}

function isModel(item: Fields) {
  return item.category === "model" || item.id === "model";
}

// ACP v1 supports both configuration options and legacy model lists.
export function modelOptions(input: Fields) {
  const config = items(input.configOptions).find(isModel);
  const legacy = fields(input.models) ? input.models : {};
  const options = config?.options ?? legacy.availableModels;
  if (!Array.isArray(options)) return;
  const models = choices(options, config ? "value" : "modelId").map(({ id, name }) => ({ id, name }));
  return {
    models, model: string(config?.currentValue ?? legacy.currentModelId), configId: string(config?.id),
  };
}

function settingKind(id: string, category: unknown): AgentSetting["kind"] {
  if (category === "mode" || id === "mode") return "permission";
  if (category === "thought_level" || id === "reasoning_effort" || id === "effort") return "effort";
  if (category === "speed" || id === "fast-mode" || id === "fast") return "speed";
  return "other";
}

// Keep wire types out of the renderer. A boolean and a two-value select
// can look identical, but only the former takes a tagged boolean request.
export function sessionOptions(input: Fields) {
  const settings: AgentSetting[] = [];
  const booleans = new Set<string>();
  const options = items(input.configOptions);
  for (const option of options) {
    const id = string(option.id);
    if (!id || isModel(option) || options.some(other => other !== option && other.id === id)) continue;
    const base = {
      id, name: string(option.name) || id, kind: settingKind(id, option.category),
      description: string(option.description),
    };
    if (option.type === "boolean" && typeof option.currentValue === "boolean") {
      booleans.add(id);
      settings.push({ ...base, value: option.currentValue ? "on" : "off",
        choices: [{ id: "off", name: "Off" }, { id: "on", name: "On" }] });
    } else if (option.type === "select" && typeof option.currentValue === "string") {
      const values = choices(option.options, "value");
      if (values.length) settings.push({ ...base, value: option.currentValue, choices: values });
    }
  }

  const modes = fields(input.modes) ? input.modes : {};
  const available = choices(modes.availableModes, "id");
  const legacyMode = available.length > 0 && typeof modes.currentModeId === "string" &&
    !options.some(item => item.id === "mode" || item.category === "mode");
  if (legacyMode) {
    settings.push({ id: "mode", name: "Mode", kind: "permission", value: String(modes.currentModeId), choices: available });
  }
  return { model: modelOptions(input), settings, booleans, legacyMode };
}

export type SessionOptions = ReturnType<typeof sessionOptions>;

export function modelRequest(sessionId: string, value: string, configId?: string) {
  return configId
    ? { method: "session/set_config_option", params: { sessionId, configId, value } }
    : { method: "session/set_model", params: { sessionId, modelId: value } };
}

export function settingRequest(sessionId: string, options: SessionOptions, configId: string, value: string) {
  if (!options.settings.find(item => item.id === configId)?.choices.some(item => item.id === value)) return;
  if (options.legacyMode && configId === "mode") {
    return { method: "session/set_mode", params: { sessionId, modeId: value } };
  }
  const params = options.booleans.has(configId)
    ? { sessionId, configId, type: "boolean", value: value === "on" }
    : { sessionId, configId, value };
  return { method: "session/set_config_option", params };
}

function availableCommands(input: unknown) {
  const commands = new Map<string, AgentCommand>();
  for (const item of items(input)) {
    const name = commandName(item.name, "/");
    if (!name || commands.has(name)) continue;
    const hint = fields(item.input) && string(item.input.hint);
    commands.set(name, { prefix: "/", name, description: string(item.description) ?? "", ...(hint && { hint }) });
  }
  return [...commands.values()];
}

export function decodeUpdate(update: unknown): AgentUpdate<SessionOptions> | undefined {
  if (!fields(update)) return;
  switch (update.sessionUpdate) {
    case "available_commands_update":
      if (Array.isArray(update.availableCommands)) return { type: "commands", commands: availableCommands(update.availableCommands) };
      return;
    case "config_option_update":
      if (Array.isArray(update.configOptions)) return { type: "configuration", options: sessionOptions(update) };
      return;
    case "current_mode_update":
      if (typeof update.currentModeId === "string") return { type: "mode", id: update.currentModeId };
      return;
    case "current_model_update":
      if (typeof update.currentModelId === "string") return { type: "model", id: update.currentModelId };
      return;
    case "agent_message_chunk": {
      const content = update.content;
      if (fields(content) && content.type === "text" && typeof content.text === "string") {
        return { type: "text", text: content.text };
      }
      return;
    }
    case "tool_call":
    case "tool_call_update":
      return decodeTool(update);
  }
}

export function decodePermission(params: Fields) {
  if (!fields(params.toolCall)) return;
  const options: AgentPermission["options"] = items(params.options).flatMap(option => {
    const { optionId, kind, name } = option;
    if (typeof optionId !== "string" || typeof name !== "string" || typeof kind !== "string") return [];
    return [{ optionId, name, kind }];
  });
  if (!options.length) return;
  const tool = params.toolCall;
  const kind = string(tool.kind) ?? "";
  const title = string(tool.title) || kind || "工具调用";
  const detail = approvalDetail(tool.rawInput);
  const paths = items(tool.locations).map(location => string(location.path) ?? "");
  return { options, kind, title, detail, paths, toolCallId: string(tool.toolCallId) };
}
