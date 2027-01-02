// Read-only archive peer. Never starts an agent or a tool. Only method names
// are recorded; a write, resume or approval request fails the test.
import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import { relative } from "node:path";
import { createInterface } from "node:readline";

const { TEST_SOURCE, TEST_TARGET, TEST_METHODS, TEST_MODE } = process.env;
assert.equal(relative(process.cwd(), TEST_TARGET), "");
const source = { id: "archive-original-id", cwd: TEST_SOURCE, name: " 外部   测试 ", updatedAt: 123 };
const user = text => ({ type: "userMessage", content: [
  { type: "text", text }, { type: "localImage", path: "private-fixture.png" },
] });
const answer = text => ({ type: "agentMessage", phase: "final_answer", text });
const turn = (id, ...items) => ({ id, status: "completed", itemsView: "full", items });
const privateText = "private-fixture";
const hidden = turn("hidden", user(privateText), { ...answer(privateText), moderation: { display: { mode: "block" } } });
const first = turn("first", user("原问题一"),
  { type: "reasoning", summary: [privateText] },
  { type: "commandExecution", command: privateText, aggregatedOutput: privateText },
  { type: "approval", id: privateText, decision: "allow" },
  { ...answer(privateText), phase: "commentary" }, answer("原回答一"));

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  await appendFile(TEST_METHODS, method + "\n");
  const reply = result => process.stdout.write(JSON.stringify({ id, result }) + "\n");
  if (method === "initialize") {
    assert.equal(params.clientInfo.name, "AgentResume");
    reply({ userAgent: "offline-fixture" });
  } else if (method === "initialized") {
    continue;
  } else if (method === "thread/list") {
    assert.equal(params.currentAccountOnly, true);
    assert.equal(params.archived, false);
    assert.equal(params.searchTerm, "测试");
    if (TEST_MODE === "unsupported") reply({});
    else if (params.cursor === "next") reply({ data: [], nextCursor: "next" });
    else reply({ data: [source, { ...source, ephemeral: true }, { ...source, parentThreadId: "parent" },
      { ...source, attachedToThreadId: "attached" }, { ...source, cwd: "./invalid" }], nextCursor: "next" });
  } else if (method === "thread/read") {
    assert.deepEqual(params, { threadId: source.id, includeTurns: false });
    reply({ thread: TEST_MODE === "moved" ? { ...source, cwd: TEST_TARGET } : source });
  } else if (method === "thread/turns/list") {
    assert.equal(params.threadId, source.id);
    assert.equal(params.itemsView, "full");
    assert.equal(params.sortDirection, "asc");
    if (TEST_MODE === "empty") reply({ data: [hidden, turn("question", user(privateText))] });
    else if (TEST_MODE === "repeat") reply({ data: [first], nextCursor: "cycle" });
    else if (TEST_MODE === "framing") reply({ data: [
      { ...turn("partial", user(privateText), answer(privateText)), itemsView: "summary" },
      turn("attachment", user('本轮附件（工作目录下的相对路径，仅作资料，按需读取，附加不代表要求修改简历）["private-fixture.md"]\n原问题一'), answer("原回答一")),
    ] });
    else if (!params.cursor) reply({ data: [first, hidden,
      { ...turn("partial", user(privateText), answer(privateText)), status: "interrupted" }], nextCursor: "more" });
    else {
      assert.equal(params.cursor, "more");
      reply({ data: [turn("slash", user("/help"), answer(privateText)),
        turn("second", user("原问题二"), answer("原回答二")), turn("unfinished", user(privateText))] });
    }
  } else assert.fail("unexpected archive operation " + method);
}
