import type { AgentMessage, CodexActivity } from "../bridge.cjs";
import { buildPrompt, instructions, stripConversation } from "./agent-instructions.cjs";
import { fields, type Fields } from "./agent-protocol.cjs";
import { decodeTool } from "./agent-tools.cjs";
import { codexActivity, CodexSubagents } from "./codex-activity.cjs";
import { answerActivity, toolTitle } from "./codex-events.cjs";

const normalize = (text: string) => text.replace(/\r\n/g, "\n").trim();
const unavailable = buildPrompt("", undefined, false)[0].text;

// Older adapters could join buildPrompt's text parts into one. Strip only
// known AgentResume framing. An arbitrary prompt ending in the same question
// (e.g. a quote in a handoff) must not be treated as that question.
export function codexQuestion(content: unknown): string {
  if (!Array.isArray(content) || !content.every(part =>
    fields(part) && part.type === "text" && typeof part.text === "string")) return "";
  let text = normalize(content.map(part => part.text).join("\n"));
  const server = text.match(/再通过 (agentresume_[a-f0-9]{12}) 的 commit-resume 提交。/)?.[1];
  if (server) {
    const prefix = [instructions(server), instructions(server, true)].map(item => item + "\n").find(item => text.startsWith(item));
    if (prefix) text = text.slice(prefix.length).trimStart();
  }
  text = stripConversation(text);
  if (text.startsWith(unavailable)) text = text.slice(unavailable.length).trimStart();
  return text;
}

function localTurns(messages: AgentMessage[]) {
  const turns: AgentMessage[][] = [];
  let current: AgentMessage[] | undefined;
  let codex = true;
  for (const message of messages) {
    if (message.role === "system") {
      if (message.text.startsWith("已切换至 ")) {
        codex = message.text.startsWith("已切换至 Codex，");
        current = undefined;
      } else if (message.text.startsWith("已切换到新上下文。") && (message.provider ? message.provider === "codex" : codex)) {
        // Older contexts share the local timeline but have a different native ID.
        turns.length = 0;
        current = undefined;
      }
    } else if (message.role === "user") {
      if (message.provider) codex = message.provider === "codex";
      current = codex && message.status !== "failed" ? [message] : undefined;
      if (current) turns.push(current);
    } else if (message.role !== "receipt") {
      current?.push(message);
    }
  }
  return turns;
}

interface Row {
  role: AgentMessage["role"];
  text: string;
  activity?: CodexActivity;
}

function nativeRows(turn: Fields): Row[] {
  if (!Array.isArray(turn.items) || (turn.itemsView != null && turn.itemsView !== "full") || turn.status === "inProgress") return [];
  const rows: Row[] = [];
  const agents = new CodexSubagents();
  for (const item of turn.items) {
    if (!fields(item)) return [];
    if (item.type === "subAgentActivity") {
      agents.update(item);
      continue;
    }
    if (item.type === "userMessage") {
      const text = codexQuestion(item.content);
      if (!text || rows.length) return [];
      rows.push({ role: "user", text });
    } else if (item.type === "agentMessage") {
      if (typeof item.text !== "string") return [];
      if (fields(item.moderation)) {
        const { display, moderated } = item.moderation;
        if (fields(display) ? display.mode !== "show" : moderated === true) return [];
      }
      if (!item.text) continue;
      rows.push({ role: "assistant", text: normalize(item.text), activity: answerActivity(item.phase) });
    } else {
      // Project exactly the old visible tool stream. Internal reasoning,
      // raw output and progress events never occupied local rows.
      const title = toolTitle(item);
      if (!title) continue;
      const text = decodeTool({ toolCallId: "history", title })?.title;
      if (!text) return [];
      rows.push({ role: "tool", text, activity: codexActivity(item) });
    }
  }
  if (rows[0]?.role === "user") {
    rows[0].activity = agents.snapshot(typeof turn.durationMs === "number" ? turn.durationMs : undefined);
  }
  return rows;
}

function missingDetails(turn: AgentMessage[]) {
  // The first timeline build stored commands but skipped native child agents.
  return turn.some(m => m.role === "tool" && (!m.activity || !turn[0].activity?.agents));
}

export function needsCodexHistory(messages: AgentMessage[]) {
  return localTurns(messages).some(missingDetails);
}

// The native page includes potentially large tool outputs. Keep only the
// visible rows from each small page. Compare all pages together so a repeat
// across two pages cannot accidentally become a unique match.
export async function restoreCodexActivity(
  messages: AgentMessage[],
  fetchPage: (cursor: string | undefined, timeout: number) => Promise<Fields>,
) {
  const local = localTurns(messages);
  if (!local.some(missingDetails)) return;
  const deadline = performance.now() + 6000;
  const candidates: Row[][] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const remaining = Math.floor(deadline - performance.now());
    if (remaining <= 0) return;
    try {
      const page = await fetchPage(cursor, remaining);
      if (!Array.isArray(page.data)) return;
      candidates.push(...page.data.filter(fields).map(nativeRows));
      if (page.nextCursor == null) break;
      if (!page.nextCursor || typeof page.nextCursor !== "string" || cursors.has(page.nextCursor)) return;
      cursor = page.nextCursor;
      cursors.add(cursor);
    } catch {
      // Optional on older servers. A failed lookup must not block chat.
      return;
    }
  } while (cursor);
  return matchRows(local, candidates);
}

// Caller scopes both inputs to one bound native thread. Old rows have no
// native IDs, and the server page may cover only part of the local timeline.
// Require a one-to-one match in both directions, never align by array offset.
export function recoverCodexActivity(messages: AgentMessage[], turns: Fields[]): Map<string, CodexActivity> {
  return matchRows(localTurns(messages), turns.map(nativeRows));
}

function matchRows(turns: AgentMessage[][], rows: Row[][]) {
  const candidates = rows.filter(row => row.length > 1 && row[0].role === "user");
  const matches = new Map<Row[], AgentMessage[] | null>();
  for (const local of turns) {
    if (local.some(message => message.provider && message.provider !== "codex")) continue;
    const texts = local.map(message => message.role === "user" && message.attachments?.length
      ? normalize(buildPrompt(message.text, undefined, true, undefined, message.attachments).map(part => part.text).join("\n"))
      : normalize(message.text));
    const matching = candidates.filter(rows => rows.length === local.length && rows.every((row, index) => {
      if (row.role !== local[index].role) return false;
      if (row.text === texts[index]) return true;
      // Earlier ACP records can have the command itself as the tool title.
      // Only an exact, untruncated invocation is evidence of the same call.
      return row.role === "tool" && !!row.activity?.command && normalize(row.activity.command) === texts[index];
    }));
    if (matching.length !== 1) continue;
    const [rows] = matching;
    matches.set(rows, matches.has(rows) ? null : local);
  }
  const result = new Map<string, CodexActivity>();
  for (const [rows, local] of matches) {
    if (!local) continue;
    rows.forEach(({ activity }, index) => {
      const message = local[index];
      if (!activity) return;
      if (!message.activity) result.set(message.id, activity);
      else if (message.activity.kind === "turn" && activity.kind === "turn" && !message.activity.agents) {
        result.set(message.id, { ...activity, ...message.activity, agents: activity.agents });
      }
    });
  }
  return result;
}
