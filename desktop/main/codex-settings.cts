import type { AgentSetting } from "../bridge.cjs";
import { ConfigRejected } from "./agent-errors.cjs";
import { fields, type Fields, type SessionOptions } from "./agent-protocol.cjs";

type Choice = AgentSetting["choices"][number];
const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : undefined;
const rows = (value: unknown): Fields[] => Array.isArray(value) ? value.filter(fields) : [];
const has = (choices: Choice[], id: unknown) => choices.some(choice => choice.id === id);

// The model slug goes on the wire. A catalog row's id can be a different alias.
function readModel(row: Fields, requirements: Fields) {
  const id = text(row.model) ?? text(row.id);
  if (!id || row.hidden === true) return;
  const efforts: Choice[] = [];
  for (const option of rows(row.supportedReasoningEfforts)) {
    const level = text(option.reasoningEffort);
    if (level && !has(efforts, level)) {
      efforts.push({ id: level, name: level, description: text(option.description) });
    }
  }

  const features = fields(requirements.featureRequirements) ? requirements.featureRequirements : {};
  const tiers = rows(row.serviceTiers);
  if (!tiers.length && Array.isArray(row.additionalSpeedTiers)) {
    for (const tier of row.additionalSpeedTiers) tiers.push({ id: tier });
  }
  const speeds: Choice[] = [{ id: "off", name: "Standard" }];
  for (const tier of tiers) {
    const speed = speedId(tier.id);
    if (!speed || has(speeds, speed)) continue;
    if (speed === "fast" && features.fast_mode === false) continue;
    if (speed === "ultrafast" && (features.ultrafast_mode === false ||
        (requirements.supportsIndependentSpeedModes !== true && features.fast_mode === false))) continue;
    speeds.push({ id: speed, name: text(tier.name) ?? (speed === "fast" ? "Fast" : speed),
      description: text(tier.description) });
  }
  return { id, name: text(row.displayName) ?? id, alias: text(row.id), efforts, speeds,
    defaultEffort: text(row.defaultReasoningEffort), defaultSpeed: speedId(row.defaultServiceTier) };
}

function speedId(value: unknown) {
  // Codex may report priority for the fast tier. Null explicitly selects standard speed.
  if (value === "priority") return "fast";
  if (value === null || value === "default") return "off";
  return text(value);
}

const workspace = {
  type: "workspaceWrite", writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false,
};
const modes = [
  { id: "read-only", name: "Read-only", sandbox: "read-only", approvalPolicy: "on-request",
    approvalsReviewer: "user", sandboxPolicy: { type: "readOnly", networkAccess: false } },
  { id: "workspace-write", name: "Workspace access", sandbox: "workspace-write", approvalPolicy: "on-request",
    approvalsReviewer: "user", sandboxPolicy: workspace },
  { id: "agent", name: "Auto review", sandbox: "workspace-write", approvalPolicy: "on-request",
    approvalsReviewer: "auto_review", sandboxPolicy: workspace },
  { id: "agent-full-access", name: "Full access", sandbox: "danger-full-access", approvalPolicy: "never",
    approvalsReviewer: "user", sandboxPolicy: { type: "dangerFullAccess" } },
];

const allows = (list: unknown, value: string) => list == null || (Array.isArray(list) && list.includes(value));
const profile = (mode: typeof modes[number]) => mode.sandbox === "workspace-write" ? ":workspace" : ":" + mode.sandbox;

function availableModes(requirements: Fields, model: string | undefined) {
  const profiles = requirements.allowedPermissionProfiles;
  const required = fields(requirements.autoReview) ? requirements.autoReview.requiredOnModels : null;
  const autoOnly = Array.isArray(required) && (required.includes(model) || required.includes("*"));
  return modes.filter(mode =>
    (!autoOnly || mode.approvalsReviewer === "auto_review") &&
    allows(requirements.allowedSandboxModes, mode.sandbox) &&
    allows(requirements.allowedApprovalPolicies, mode.approvalPolicy) &&
    allows(requirements.allowedApprovalsReviewers, mode.approvalsReviewer) &&
    (profiles == null || (fields(profiles) && profiles[profile(mode)] === true)));
}

type Model = NonNullable<ReturnType<typeof readModel>>;

// Keep the reported thread separate from explicit turn overrides. Reading the
// model picker, or changing effort, must never replay a guessed permission preset.
export class CodexSettings {
  private readonly models: Model[] = [];
  private readonly requirements: Fields;
  private readonly overrides: Fields = {};
  private model: string | undefined;
  private mode: string | undefined;

  constructor(private readonly thread: Fields, models: Fields[], requirements: Fields | null) {
    this.requirements = requirements ?? {};
    for (const row of models) {
      const model = readModel(row, this.requirements);
      if (model && !has(this.models, model.id)) this.models.push(model);
    }
    const reported = text(thread.model);
    this.model = this.models.find(model => model.id === reported)?.id ??
      this.models.find(model => reported && model.alias === reported)?.id ?? reported;
    const sandbox = fields(thread.sandbox) ? thread.sandbox.type : undefined;
    const active = fields(thread.activePermissionProfile) ? thread.activePermissionProfile.id : undefined;
    this.mode = modes.find(mode => (!active || active === profile(mode)) &&
      mode.sandboxPolicy.type === sandbox && mode.approvalPolicy === thread.approvalPolicy &&
      mode.approvalsReviewer === thread.approvalsReviewer)?.id;
  }

  get options(): SessionOptions {
    const settings: AgentSetting[] = [];
    const model = this.models.find(item => item.id === this.model);
    if (model?.efforts.length) {
      const level = text(this.overrides.effort ?? this.thread.reasoningEffort) ?? model.defaultEffort;
      settings.push({ kind: "effort", id: "reasoning_effort", name: "Reasoning effort",
        value: level && has(model.efforts, level) ? level : model.defaultEffort ?? "",
        choices: model.efforts });
    }
    if (model && model.speeds.length > 1) {
      const tier = "serviceTier" in this.overrides ? this.overrides.serviceTier : this.thread.serviceTier;
      const speed = speedId(tier) ?? model.defaultSpeed;
      settings.push({ kind: "speed", id: "fast-mode", name: "Speed",
        value: speed && has(model.speeds, speed) ? speed : "off", choices: model.speeds });
    }
    const choices = availableModes(this.requirements, this.model).map(({ id, name }) => ({ id, name }));
    if (choices.length) {
      settings.push({ kind: "permission", id: "mode", name: "Permissions",
        value: this.mode && has(choices, this.mode) ? this.mode : "Codex", choices });
    }
    return {
      model: { model: this.model, models: this.models.map(({ id, name }) => ({ id, name })) },
      settings,
    };
  }

  change(settingId: string, value: string) {
    if (settingId === "model") {
      const next = this.models.find(model => model.id === value);
      if (!next) throw new ConfigRejected("当前会话不支持该模型。");
      if (this.model === next.id) return;
      if (this.overrides.sandboxPolicy && !availableModes(this.requirements, next.id).some(mode => mode.id === this.mode)) {
        throw new ConfigRejected("当前权限不适用于该模型，请先切换会话权限。");
      }
      this.model = this.overrides.model = next.id;
      if (!has(next.efforts, this.overrides.effort)) delete this.overrides.effort;
      if (!has(next.speeds, speedId(this.overrides.serviceTier))) delete this.overrides.serviceTier;
      return;
    }
    const setting = this.options.settings.find(item => item.id === settingId);
    if (!setting || !has(setting.choices, value)) throw new ConfigRejected("当前会话不支持该设置或档位。");
    if (setting.value === value) return;
    if (setting.kind === "effort") this.overrides.effort = value;
    if (setting.kind === "speed") this.overrides.serviceTier = value === "off" ? null : value;
    if (setting.kind === "permission") {
      const mode = modes.find(item => item.id === value)!;
      this.mode = mode.id;
      const { approvalPolicy, approvalsReviewer, sandboxPolicy } = mode;
      Object.assign(this.overrides, { approvalPolicy, approvalsReviewer, sandboxPolicy });
    }
  }

  turnParams(): Fields {
    return structuredClone(this.overrides);
  }
}
