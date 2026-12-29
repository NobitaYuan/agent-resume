import assert from "node:assert/strict";
import test from "node:test";
import { answerCodexRequest, CodexEvents } from "../build/desktop/main/codex-events.cjs";

function turn() {
  const updates = [];
  const events = new CodexEvents(update => updates.push(update));
  return { events, updates };
}

const command = "item/commandExecution/requestApproval";
const patch = "item/fileChange/requestApproval";
const permissions = "item/permissions/requestApproval";
const mcp = "mcpServer/elicitation/request";
const unexpected = async () => assert.fail("an unsupported request must never solicit blanket approval");

test("Codex text deltas and completed snapshots contribute only the missing suffix per item", () => {
  const { events, updates } = turn();
  const delta = (itemId, text) => events.notify("item/agentMessage/delta", { itemId, delta: text });
  const complete = (id, text) => events.notify("item/completed", { item: { id, type: "agentMessage", text } });
  events.notify("item/reasoning/textDelta", { itemId: "private", delta: "internal" });
  events.notify("item/started", { item: { id: "a", type: "agentMessage", text: "初稿" } });
  delta("a", "你好");
  assert.deepEqual(updates, [{ type: "text", itemId: "a", text: "你好" }]);
  delta("a", "，");
  complete("a", "你好，世界");
  complete("a", "你好，世界");
  delta("a", "迟到的分片");
  complete("b", "仅有完整结果");
  delta("c", "重复");
  complete("c", "重复");
  events.notify("item/completed", { item: {
    id: "d", type: "agentMessage", text: "hidden", moderation: { moderated: true },
  } });
  assert.deepEqual(updates.map(update => update.text), ["你好", "，", "世界", "仅有完整结果", "重复"]);
});

test("a hidden final answer replaces the matching streamed item", () => {
  const { events, updates } = turn();
  events.notify("item/agentMessage/delta", { itemId: "a", delta: "初稿" });
  events.notify("item/completed", { item: {
    id: "a", type: "agentMessage", text: "初稿", moderation: { display: { mode: "hide" } },
  } });
  assert.equal(updates.at(-1).itemId, "a");
  assert.equal(updates.at(-1).replace, true);
  assert.doesNotMatch(updates.at(-1).text, /初稿/);
});

test("Codex command presentation keeps the actual command without persisting output, patches or MCP arguments", () => {
  const { events, updates } = turn();
  const shell = {
    id: "cmd", type: "commandExecution", command: "Get-Content notes.md | Select-Object -First 3", commandActions: [{ type: "search" }],
  };
  events.notify("item/started", { item: { ...shell, status: "inProgress" } });
  events.notify("item/commandExecution/outputDelta", { itemId: shell.id, delta: "private-output" });
  events.notify("item/completed", { item: {
    ...shell, status: "failed", exitCode: 5, aggregatedOutput: "private: app runtime provisioning service is unavailable",
  } });
  events.notify("item/completed", { item: {
    type: "mcpToolCall", id: "js", server: "node_repl", tool: "js", status: "failed",
    error: { message: "ENOENT private-file" }, arguments: { text: "private-args" },
  } });
  events.notify("item/completed", { item: {
    type: "mcpToolCall", id: "done", server: "demo", tool: "lookup", status: "completed",
    result: { content: [{ text: "private-answer" }] },
  } });
  events.notify("item/completed", { item: {
    type: "fileChange", id: "files", changes: [{ path: "notes.md", diff: "private-diff" }], status: "declined",
  } });
  events.notify("item/completed", { item: { type: "webSearch", id: "web", query: "示例岗位", results: ["private-result"] } });
  events.notify("item/completed", { item: { type: "functionCallOutput", id: "o", output: "private-output" } });
  assert.deepEqual(updates.map(({ id, status }) => [id, status]), [
    ["cmd", "running"], ["cmd", "failed"], ["js", "failed"], ["done", "done"], ["files", "denied"], ["web", "done"],
  ]);
  assert.equal(updates[0].activity.command, shell.command);
  assert.equal(updates[1].activity.command, shell.command);
  assert.match(updates[1].toolDetail, /运行时.*5/);
  assert.equal(updates[2].title, "node_repl: js");
  assert.equal(updates.at(-1).activity.label, "搜索网页 示例岗位");
  assert.match(updates[2].toolDetail, /找不到/);
  assert.doesNotMatch(JSON.stringify(updates), /private/);
});

test("Codex automatic reviews are tied to explicit targets and do not expose review actions", () => {
  const { events, updates } = turn();
  const review = {
    reviewId: "g", targetItemId: "target", action: { type: "command", command: "private-action" },
  };
  events.notify("item/autoApprovalReview/started", { ...review, review: { status: "inProgress" } });
  assert.equal(updates.length, 0);
  events.notify("item/autoApprovalReview/completed", {
    ...review, review: { status: "denied", rationale: "范围外 C:\\Users\\private-name\\notes.txt secret=private-value" },
  });
  events.notify("item/autoApprovalReview/completed", {
    reviewId: "network", targetItemId: null, review: { status: "timedOut" },
  });
  assert.equal(updates[0].reviewFor, "target");
  assert.equal(updates[0].status, "denied");
  assert.match(updates[0].toolDetail, /范围外/);
  assert.equal(updates[1].reviewFor, undefined);
  assert.equal(updates[1].status, "interrupted");
  assert.doesNotMatch(JSON.stringify(updates), /private/);
});

test("Codex command decisions cannot exceed the offered set or approve a policy rewrite", async () => {
  const params = {
    itemId: "op", command: "echo test", cwd: "/example", reason: "测试命令",
    availableDecisions: ["accept", { acceptWithExecpolicyAmendment: {} }, "decline"],
  };
  const accepted = await answerCodexRequest(command, params, async request => {
    assert.equal(request.toolCallId, "op");
    assert.match(request.detail, /echo test/);
    assert.deepEqual(request.options.map(option => option.optionId), ["accept", "decline"]);
    return "accept";
  });
  assert.deepEqual(accepted, { decision: "accept" });
  assert.deepEqual(await answerCodexRequest(command, params, async () => "acceptForSession"), { decision: "decline" });
  assert.deepEqual(await answerCodexRequest(command, { ...params, availableDecisions: [] }, unexpected), { decision: "cancel" });
  assert.deepEqual(await answerCodexRequest(command, { ...params, availableDecisions: ["accept", "cancel"] }, async () => null),
    { decision: "cancel" });
});

test("file approvals use current paths and rename destinations without transporting patch bodies", async () => {
  const { events } = turn();
  const params = { itemId: "patch" };
  events.notify("item/started", { item: { id: "patch", type: "fileChange", changes: [{ path: "old.txt" }] } });
  events.notify("item/fileChange/patchUpdated", {
    itemId: "patch", changes: [{ path: "notes.txt", kind: { type: "update", move_path: "resume.json" }, diff: "private" }],
  });
  const reply = await answerCodexRequest(patch, events.approvalParams(patch, params), async request => {
    assert.deepEqual(request.paths, ["notes.txt", "resume.json"]);
    assert.equal(request.kind, "edit");
    assert.doesNotMatch(request.detail, /private|old.txt/);
    return null; // the host's resume.json protection
  });
  assert.deepEqual(reply, { decision: "decline" });
  events.notify("item/completed", { item: { type: "fileChange", id: "patch", status: "declined" } });
  assert.deepEqual(await answerCodexRequest(patch, events.approvalParams(patch, params), unexpected), { decision: "decline" });
});

test("Codex extra permission grants are scoped to the selected lifetime and requested permissions", async () => {
  const requested = { fileSystem: { read: ["/example/notes"], write: null }, network: { enabled: true } };
  const params = { itemId: "access", permissions: requested };
  const denied = { permissions: {}, scope: "turn" };
  assert.deepEqual(await answerCodexRequest(permissions, params, async () => null), denied);
  assert.deepEqual(await answerCodexRequest(permissions, { permissions: { other: true } }, unexpected), denied);
  for (const [decision, scope] of [["accept", "turn"], ["acceptForSession", "session"]]) {
    const result = await answerCodexRequest(permissions, params, async item => {
      assert.match(item.detail, /example/);
      return decision;
    });
    assert.deepEqual(result, { permissions: requested, scope });
  }
});

test("MCP approvals use null content, mask sensitive fields and require advertised session persistence", async () => {
  const params = { mode: "form", serverName: "demo", message: "读取素材",
    _meta: { codex_approval_kind: "mcp_tool_call", tool_params: { token: "private" } },
    requestedSchema: { type: "object", properties: {} },
  };
  const denied = await answerCodexRequest(mcp, params, async request => {
    assert.doesNotMatch(request.detail, /private/);
    assert.ok(!request.options.some(option => option.optionId === "acceptForSession"));
    return "acceptForSession";
  });
  assert.deepEqual(denied, { action: "cancel", content: null, _meta: null });
  params._meta.persist = ["session"];
  assert.deepEqual(await answerCodexRequest(mcp, params, async () => "acceptForSession"),
    { action: "accept", content: null, _meta: { persist: "session" } });
  assert.deepEqual(await answerCodexRequest(mcp, params, async () => "cancel"),
    { action: "cancel", content: null, _meta: { codex_approval_cancellation_reason: "user" } });
});

test("Codex choice forms preserve typed answers and cancel unsupported or incomplete requests", async () => {
  const params = { mode: "form", message: "请选择", requestedSchema: {
    type: "object", properties: { enabled: { type: "boolean" }, choice: { type: "string", enum: ["A", "B"] } },
  } };
  const second = async request => request.options[1].optionId;
  assert.deepEqual(await answerCodexRequest(mcp, params, second),
    { action: "accept", content: { enabled: false, choice: "B" }, _meta: null });
  params.requestedSchema.properties = { note: { type: "string" } };
  assert.equal((await answerCodexRequest(mcp, params, unexpected)).action, "cancel");
  assert.equal((await answerCodexRequest(mcp, { mode: "url" }, unexpected)).action, "cancel");
  const questions = [{ id: "q", header: "选择", options: [{ label: "甲" }, { label: "乙" }] }];
  assert.deepEqual(await answerCodexRequest("item/tool/requestUserInput", { questions }, second),
    { answers: { q: { answers: ["乙"] } } });
  questions[0].isSecret = true;
  assert.deepEqual(await answerCodexRequest("item/tool/requestUserInput", { questions }, unexpected), { answers: {} });
  assert.deepEqual(await answerCodexRequest("item/tool/call", {}, unexpected), { success: false, contentItems: [] });
  assert.equal(await answerCodexRequest("future/request", {}, unexpected), undefined);
});
