import assert from "node:assert/strict";
import test from "node:test";
import { CodexSettings } from "../build/desktop/main/codex-settings.cjs";
import { ConfigRejected } from "../build/desktop/main/agent-errors.cjs";

const thread = {
  model: "catalog-id", serviceTier: "priority", reasoningEffort: "high",
  sandbox: { type: "workspaceWrite" }, approvalPolicy: "on-request", approvalsReviewer: "auto_review",
};
const models = [
  {
    id: "catalog-id", model: "full", displayName: "Full",
    defaultReasoningEffort: "medium",
    supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }],
    serviceTiers: [{ id: "priority", name: "Fast" }, { id: "ultrafast", name: "Ultra Fast" }],
    additionalSpeedTiers: ["legacy-only"],
  },
  { id: "lite", serviceTiers: [], additionalSpeedTiers: ["fast"] },
  { model: "basic", serviceTiers: [] },
  { model: "hidden", hidden: true },
];

const setting = (session, kind) => session.options.settings.find(item => item.kind === kind);
const choices = (session, kind) => setting(session, kind)?.choices.map(choice => choice.id);

test("the thread reports native settings without overriding them in turn/start", () => {
  const session = new CodexSettings(thread, models, null);
  assert.equal(session.options.model.model, "full");
  assert.deepEqual(session.options.model.models.map(item => item.id), ["full", "lite", "basic"]);
  assert.equal(setting(session, "effort").value, "high");
  assert.equal(setting(session, "speed").value, "fast");
  assert.equal(setting(session, "permission").value, "agent");
  assert.deepEqual(choices(session, "speed"), ["off", "fast", "ultrafast"]);
  assert.deepEqual(session.turnParams(), {});
  session.change("reasoning_effort", "medium");
  session.change("fast-mode", "off");
  assert.deepEqual(session.turnParams(), { effort: "medium", serviceTier: null });
  session.change("fast-mode", "ultrafast");
  assert.deepEqual(session.turnParams(), { effort: "medium", serviceTier: "ultrafast" });
  assert.deepEqual(new CodexSettings(thread, models, null).turnParams(), {});
});

test("model changes use the model slug and discard unsupported settings", () => {
  const session = new CodexSettings({ ...thread, serviceTier: null }, models, null);
  session.change("reasoning_effort", "medium");
  session.change("fast-mode", "ultrafast");
  session.change("model", "lite");
  assert.equal(setting(session, "effort"), undefined);
  assert.deepEqual(choices(session, "speed"), ["off", "fast"]);
  assert.deepEqual(session.turnParams(), { model: "lite" });
  session.change("fast-mode", "fast");
  assert.deepEqual(session.turnParams(), { model: "lite", serviceTier: "fast" });
  session.change("model", "basic");
  assert.equal(setting(session, "speed"), undefined);
  for (const pair of [["model", "hidden"], ["fast-mode", "fast"], ["reasoning_effort", "high"], ["unknown", "x"]]) {
    assert.throws(() => session.change(...pair), ConfigRejected);
  }
  assert.deepEqual(session.turnParams(), { model: "basic" });
  session.change("model", "full");
  assert.deepEqual(session.turnParams(), { model: "full" });
});

test("managed requirements constrain sandbox, reviewer, approval policy and speed", () => {
  const rules = {
    allowedSandboxModes: ["workspace-write", "danger-full-access"],
    allowedApprovalPolicies: ["on-request"],
    allowedApprovalsReviewers: ["user"],
    featureRequirements: { fast_mode: false },
  };
  const session = new CodexSettings(thread, models, rules);
  assert.deepEqual(choices(session, "permission"), ["workspace-write"]);
  assert.equal(setting(session, "speed"), undefined);
  assert.throws(() => session.change("mode", "agent-full-access"), ConfigRejected);
  assert.throws(() => session.change("mode", "agent"), ConfigRejected);
  assert.throws(() => session.change("fast-mode", "ultrafast"), ConfigRejected);
  assert.deepEqual(session.turnParams(), {});
  const independent = new CodexSettings(thread, models, { ...rules, supportsIndependentSpeedModes: true });
  assert.deepEqual(choices(independent, "speed"), ["off", "ultrafast"]);
  const locked = new CodexSettings(thread, models, { allowedPermissionProfiles: { ":read-only": true } });
  assert.deepEqual(choices(locked, "permission"), ["read-only"]);
  const unavailable = new CodexSettings(thread, models, { allowedSandboxModes: [] });
  assert.equal(setting(unavailable, "permission"), undefined);
  assert.throws(() => unavailable.change("mode", "agent-full-access"), ConfigRejected);
});

test("custom native permissions survive model changes and only explicit presets override them", () => {
  const session = new CodexSettings({ ...thread, activePermissionProfile: { id: "custom" } }, models,
    { autoReview: { requiredOnModels: ["basic"] } });
  assert.deepEqual(session.turnParams(), {});
  session.change("model", "lite");
  assert.deepEqual(session.turnParams(), { model: "lite" });
  session.change("mode", "agent-full-access");
  assert.deepEqual(session.turnParams(), {
    model: "lite", sandboxPolicy: { type: "dangerFullAccess" }, approvalPolicy: "never", approvalsReviewer: "user",
  });
  assert.throws(() => session.change("model", "basic"), ConfigRejected);
  assert.equal(session.options.model.model, "lite");
  session.change("mode", "agent");
  session.change("model", "basic");
  assert.deepEqual(choices(session, "permission"), ["agent"]);
  assert.equal(session.turnParams().approvalsReviewer, "auto_review");
  assert.equal(session.turnParams().sandboxPolicy.type, "workspaceWrite");
});
