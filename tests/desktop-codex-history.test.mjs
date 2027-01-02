import assert from "node:assert/strict";
import test from "node:test";
import { buildPrompt, instructions, recentConversation } from "../build/desktop/main/agent-instructions.cjs";
import { recoverCodexActivity, restoreCodexActivity } from "../build/desktop/main/codex-history.cjs";

const message = (id, role, text) => ({ id, role, text });
const question = text => ({ type: "userMessage", content: [{ type: "text", text }] });
const answer = (text, phase = "final_answer") => ({ type: "agentMessage", text, phase });
const command = (command, ...commandActions) => ({ type: "commandExecution", command, commandActions });
const turn = (...items) => ({ status: "completed", itemsView: "full", durationMs: 8000, items });
const local = (key, reply = "已读取。") => [
  message(key + "u", "user", "继续"),
  message(key + "t", "tool", "执行命令"),
  message(key + "a", "assistant", reply),
];
const native = (file, reply = "已读取。") => turn(question("继续"), command("cat " + file), answer(reply));

test("recover the exact visible sequence and leave receipts, hidden items and existing activity alone", () => {
  const messages = [
    message("u", "user", "查看项目"),
    message("c", "assistant", "先看资料。"),
    message("skill", "tool", "读取文件"),
    message("t", "tool", "搜索内容"),
    message("m", "tool", "demo: commit-resume"),
    message("r", "receipt", "已保存 · 项目经历"),
    message("a", "assistant", "好了。"),
  ];
  const path = "skills/demo-skill/SKILL.md";
  const script = "rg demo notes.md";
  const snapshot = turn(
    question("查看项目"), { type: "reasoning", content: ["internal"] }, answer("先看资料。", "commentary"),
    command("cat " + path, { type: "read", path }),
    { ...command(script, { type: "search" }), aggregatedOutput: "raw output", durationMs: 13 },
    { type: "mcpToolCall", server: "demo", tool: "commit-resume", arguments: { data: "raw args" } },
    answer("好了。"),
  );
  const before = structuredClone([messages, snapshot]);
  const result = recoverCodexActivity(messages, [snapshot]);
  assert.deepEqual([messages, snapshot], before);
  assert.deepEqual([...result.keys()], ["u", "c", "skill", "t", "m", "a"]);
  assert.deepEqual(result.get("u"), { provider: "codex", kind: "turn", durationMs: 8000, agents: [] });
  assert.equal(result.get("c").kind, "commentary");
  assert.equal(result.get("skill").kind, "skill");
  assert.equal(result.get("t").command, script);
  assert.equal(result.get("t").durationMs, 13);
  assert.equal(result.get("m").kind, "mcp");
  assert.equal(result.get("a").kind, "answer");
  assert.doesNotMatch(JSON.stringify([...result]), /internal|raw output|raw args/);
  messages[3].activity = { provider: "codex", kind: "command", label: "already recorded" };
  assert.equal(recoverCodexActivity(messages, [snapshot]).has("t"), false);
});

test("recognize AgentResume prompt framing without accepting quoted or suffix-only questions", () => {
  const fresh = recentConversation(local("past"));
  const returning = recentConversation(local("past"), undefined, "codex");
  const legacy = fresh.replace("已开启独立会话。", "原生上下文未恢复。");
  for (const context of [fresh, returning, legacy]) {
    const parts = buildPrompt("继续", instructions("agentresume_123456abcdef"), false, context);
    for (const content of [parts, [{ type: "text", text: parts.map(part => part.text).join("").replaceAll("\n", "\r\n") }]]) {
      const snapshot = native("one.md");
      snapshot.items[0].content = content;
      assert.equal(recoverCodexActivity(local(""), [snapshot]).get("t").command, "cat one.md");
    }
  }
  const wrong = native("two.md");
  wrong.items[0] = question("另一个请求里引用了\n继续");
  assert.equal(recoverCodexActivity(local(""), [wrong]).size, 0);
});

test("handoff keeps only bounded ordinary exchanges, without tool, attachment or interrupted-turn metadata", () => {
  const messages = [
    { ...message("u", "user", "用户问题"), attachments: ["附件标记.md"] },
    { ...message("c", "assistant", "过程标记"), activity: { kind: "commentary" } },
    { ...message("t", "tool", "工具标记"), toolDetail: "审批标记", activity: { command: "命令标记" } },
    message("r", "receipt", "回执标记"),
    message("s", "system", "系统标记"),
    message("a", "assistant", "有效回答"),
    message("slash", "user", "/help"),
    message("help", "assistant", "命令回复标记"),
    { ...message("pending", "user", "未结束标记"), status: "unconfirmed" },
    message("partial", "assistant", "不完整标记"),
    { ...message("failed", "user", "中断标记"), status: "interrupted" },
    message("answer", "assistant", "部分标记"),
    message("retry", "user", "本轮重试标记"),
  ];
  const excerpt = recentConversation(messages, "retry", "claude");
  assert.match(excerpt, /用户问题/);
  assert.match(excerpt, /有效回答/);
  assert.doesNotMatch(excerpt, /标记|\/help|未恢复/);
  assert.equal(recentConversation(messages.slice(7)), undefined);
  const many = Array.from({ length: 500 }, (_, i) => [
    message("u" + i, "user", "问题" + i + " " + "甲".repeat(1000)), message("a" + i, "assistant", "乙".repeat(1000)),
  ]).flat();
  const limited = recentConversation(many, undefined, "codex");
  assert.ok(limited.length < 8200);
  assert.match(limited, /问题499/);
  assert.doesNotMatch(limited, /问题400/);
});

test("repeated questions need unique matches in both directions, even with a partial history page", () => {
  const messages = [...local("1", "第一段"), ...local("2", "第二段")];
  const second = native("two.md", "第二段");
  const result = recoverCodexActivity(messages, [second]);
  assert.equal(result.has("1u"), false);
  assert.equal(result.get("2t").command, "cat two.md");
  assert.equal(recoverCodexActivity(messages, [second, native("other.md", "第二段")]).size, 0);
  assert.equal(recoverCodexActivity([...local("1"), ...local("2")], [native("one.md")]).size, 0);
});

test("provider switches and a new native context prevent filling older rows", () => {
  const messages = [
    ...local("old"), message("reset", "system", "已切换到新上下文。下次发送时将附带本对话的近期文字，原生上下文未恢复。"),
    message("claude", "system", "已切换至 Claude Code，使用各自的原生上下文。"), ...local("claude"),
    message("codex", "system", "已切换至 Codex，使用各自的原生上下文。"), ...local("new"),
  ];
  const snapshot = native("new.md");
  assert.deepEqual([...recoverCodexActivity(messages, [snapshot]).keys()], ["newu", "newt", "newa"]);
  for (const index of [0, 1, 2]) {
    const mixed = local("");
    mixed[index].provider = "claude";
    assert.equal(recoverCodexActivity(mixed, [snapshot]).size, 0);
  }
});

test("preserve local history for partial, reordered, moderated or mismatched native items", () => {
  const snapshot = native("one.md");
  const [user, tool, reply] = snapshot.items;
  for (const candidate of [
    { ...snapshot, itemsView: "summary" }, { ...snapshot, status: "inProgress" },
    turn(user, reply, tool), turn(user, tool, tool, reply), turn(user, user, tool, reply),
    turn(user, { type: "fileChange" }, reply), turn(user, tool, { ...reply, moderation: { moderated: true } }),
    turn(user, tool, answer("另一个回答")), turn(user, null, tool, reply),
  ]) {
    assert.equal(recoverCodexActivity(local(""), [candidate]).size, 0);
  }
  const partial = recoverCodexActivity(local(""), [{ ...turn(user, tool, { ...reply, phase: null }), durationMs: -1 }]);
  assert.equal(partial.has("a"), false);
  assert.equal(partial.get("u").durationMs, undefined);
});

test("reconnect considers duplicates across pages, stops on repeated cursors and skips earlier contexts", async () => {
  const calls = [];
  const pages = async (cursor, timeout) => {
    assert.ok(timeout > 0 && timeout <= 6000);
    calls.push(cursor);
    return { data: [native(cursor ? "earlier.md" : "later.md")], nextCursor: "older" };
  };
  const result = await restoreCodexActivity(local("one"), pages);
  assert.deepEqual(calls, [undefined, "older"]);
  assert.equal(result, undefined);
  const messages = [...local("old"), message("reset", "system", "已切换到新上下文。")];
  assert.equal(await restoreCodexActivity(messages, pages), undefined);
  assert.equal(calls.length, 2);
  const earlier = await restoreCodexActivity(local("old"), async cursor => cursor
    ? { data: [native("early.md")] } : { data: [native("recent.md", "另一条回答。")], nextCursor: "older" });
  assert.equal(earlier.get("oldt").command, "cat early.md");
  const unavailable = await restoreCodexActivity(local("old"), async () => { throw Error("not supported"); });
  assert.equal(unavailable, undefined);
  const duplicate = await restoreCodexActivity(local("old"), async cursor => cursor
    ? { data: [native("early.md")] } : { data: [native("recent.md")], nextCursor: "older" });
  assert.equal(duplicate.size, 0);
});

test("older ACP tool labels must contain the whole native command to match", () => {
  const messages = local("old");
  messages[1].text = "cat notes.md";
  assert.equal(recoverCodexActivity(messages, [native("notes.md")]).get("oldt").command, "cat notes.md");
  assert.equal(recoverCodexActivity(messages, [native("notes.md extra.md")]).size, 0);
});

test("timeline-era records already containing commands can still recover a missing child agent", async () => {
  const messages = local("past");
  messages[0].activity = { provider: "codex", kind: "turn", durationMs: 81000 };
  messages[1].activity = { provider: "codex", kind: "command", command: "cat notes.md" };
  messages[2].activity = { provider: "codex", kind: "answer" };
  const child = { type: "subAgentActivity", agentThreadId: "reviewer", agentPath: "/root/review_notes" };
  const snapshot = turn(question("继续"), { ...child, kind: "started", id: "x" }, command("cat notes.md"),
    { ...child, kind: "completed", id: "y" }, answer("已读取。"));
  const updates = await restoreCodexActivity(messages, async () => ({ data: [snapshot] }));
  assert.deepEqual([...updates.keys()], ["pastu"]);
  assert.deepEqual(updates.get("pastu"), {
    provider: "codex", kind: "turn", durationMs: 81000,
    agents: [{ id: "reviewer", label: "Review notes", status: "done" }],
  });
  messages[0].activity = updates.get("pastu");
  assert.equal(await restoreCodexActivity(messages, async () => assert.fail("already populated")), undefined);
});
