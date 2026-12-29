import assert from "node:assert/strict";
import test from "node:test";
import { codexActivity } from "../build/desktop/main/codex-activity.cjs";

function command(value, extra) {
  const row = codexActivity({ type: "commandExecution", command: value, ...extra });
  assert.ok(row?.command === value, "the expandable command must match the original exactly");
  return row;
}

test("Codex rows preserve paths, quoting and pipelines while unwrapping the launcher for display", () => {
  const windows = "'C:\\Program Files\\PowerShell\\7\\pwsh.exe' -NoProfile -Command " +
    "'Select-String -LiteralPath '\"'\"'C:\\Users\\Demo User\\resume-test.json'\"'\"' -Pattern details | Select-Object -First 5'";
  const row = command(windows, { durationMs: 0 });
  assert.ok(row.label === "Select-String -LiteralPath 'C:\\Users\\Demo User\\resume-test.json' -Pattern details | Select-Object -First 5");
  assert.equal(row.durationMs, 0);
  assert.ok(command('cmd.exe /d /s /c "type resume-test.json"').label === "type resume-test.json");
  assert.ok(command('/bin/bash -lc "cat /home/demo/resume.json"').label === "cat /home/demo/resume.json");
  assert.ok(command("zsh -c 'head -n 2 /Users/demo/notes.md'").label === "head -n 2 /Users/demo/notes.md");
  assert.ok(command("cmd /c pwsh.exe -NoLogo -NonInteractive -Command 'git status'").label === "git status");
});

test("PowerShell assignments and property access distinguish similar reads", () => {
  const read = "$r = Get-Content -LiteralPath '.\\resume.json' -Raw -Encoding UTF8 | ConvertFrom-Json; ";
  for (const script of [
    "$m = Get-Content -LiteralPath 'C:\\Users\\Demo\\project-files\\NOTES.md' -Encoding UTF8; for ($i=0;$i -lt 3;$i++) { $m[$i] }",
    read + "$r.basic.fields | Select-Object Name",
    read + "$r.projects.items | Select-Object Name",
  ]) {
    const row = command('powershell.exe -Command "' + script + '"');
    assert.ok(row.kind === "command" && row.label === script);
  }
});

test("only the label folds whitespace and clips long or multiline commands", () => {
  const multiline = "  cat   first.md\r\ncat second.md  ";
  assert.ok(command(multiline).label === "cat first.md …");
  const wrapped = "bash -lc 'cat " + "long-path/".repeat(500) + "notes.md'";
  const row = command(wrapped, { aggregatedOutput: "ignored output", cwd: "ignored path", error: { message: "ignored error" } });
  assert.ok(row.label.startsWith("cat long-path/") && row.label.endsWith("…") && row.label.length === 400);
  assert.ok(!JSON.stringify(row).includes("ignored"));
  const missing = codexActivity({ type: "commandExecution", commandActions: [{ command: "ignored" }], aggregatedOutput: "ignored" });
  assert.ok(missing.command === undefined && !JSON.stringify(missing).includes("ignored"));
});

test("a skill read retains its command, but requesting a skill is not proof of completion", () => {
  const path = "C:\\Users\\demo\\.codex\\skills\\interview-review\\SKILL.md";
  for (const row of [
    command("some-reader", { commandActions: [{ type: "read", path }] }),
    command('pwsh -Command "Get-Content -Raw -LiteralPath \'' + path + '\'"'),
    command("cat ~/.agents/skills/interview_review/SKILL.md"),
  ]) {
    assert.ok(row.kind === "skill" && row.label === "Interview review");
  }
  assert.equal(command("echo " + path).kind, "command");
  assert.equal(command("rg -n SKILL.md").kind, "command");
  assert.equal(command("cat document.md | grep other/SKILL.md").kind, "command");
  assert.equal(command("cat SKILL.md").kind, "command");
  const input = { type: "skill", name: "example:interview-review", path };
  const message = { type: "userMessage", content: [input] };
  assert.equal(codexActivity(message), undefined);
  assert.equal(codexActivity(input), undefined);
  assert.equal(codexActivity({ type: "skills/changed" }), undefined);
});

test("non-shell tools display names and elapsed time, without arguments, diffs or results", () => {
  assert.deepEqual(codexActivity({
    type: "mcpToolCall", server: "demo-service", tool: "commit-resume",
    arguments: { description: "ignored" }, result: "ignored", startedAtMs: 1000, completedAtMs: 1260,
  }), { provider: "codex", kind: "mcp", label: "demo-service: commit-resume", durationMs: 260 });
  assert.deepEqual(codexActivity({
    type: "fileChange", changes: [{ path: "/home/demo/notes.md", diff: "ignored" }],
  }), { provider: "codex", kind: "files", label: "修改 notes.md" });
  assert.deepEqual(codexActivity({
    type: "webSearch", query: "demo", action: { type: "search" }, results: ["ignored"],
  }), { provider: "codex", kind: "search", label: "搜索网页 demo" });
  assert.equal(codexActivity({ type: "collabAgentToolCall", tool: "spawnAgent", prompt: "ignored" }).label, "启动子任务");
  assert.equal(command("pwd", { durationMs: -2 }).durationMs, undefined);
  assert.equal(codexActivity({ type: "functionCallOutput", output: "ignored" }), undefined);
  assert.equal(codexActivity({ type: "reasoning", summary: "ignored" }), undefined);
  assert.equal(codexActivity({ type: "futureTool", name: "ignored" }), undefined);
});
