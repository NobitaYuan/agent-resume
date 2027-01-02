import { isAbsolute } from "node:path";
import { handshake } from "./codex-driver.cjs";
import { codexQuestion } from "./codex-history.cjs";
import { attachmentPrefix } from "./agent-instructions.cjs";
import { fields, type Fields } from "./agent-protocol.cjs";
import { startRpc, type AdapterLaunch } from "./agent-rpc.cjs";
import { AgentFailure } from "./agent-errors.cjs";
import { FileProblem } from "./files.cjs";

export type ArchiveSource = { id: string; directory: string; title: string; updatedAt: number };
type Line = { role: "user" | "assistant"; text: string };
type Call = ReturnType<typeof startRpc>["call"];

function summary(thread: unknown): ArchiveSource | undefined {
  if (!fields(thread) || typeof thread.id !== "string" || !thread.id ||
      typeof thread.cwd !== "string" || !isAbsolute(thread.cwd) || thread.ephemeral ||
      thread.parentThreadId || thread.attachedToThreadId) return;
  const title = [thread.name, thread.preview].find(value => typeof value === "string" && value.trim());
  return {
    id: thread.id, directory: thread.cwd,
    title: typeof title === "string" ? title.trim().replace(/\s+/g, " ").slice(0, 120) : "",
    updatedAt: typeof thread.updatedAt === "number" ? thread.updatedAt * 1000 : 0,
  };
}

export async function listCodexChats(call: Call, query: string, cursor?: string) {
  const page = await call("thread/list", {
    limit: 30, cursor, currentAccountOnly: true, archived: false, sortKey: "updated_at", sortDirection: "desc",
    searchTerm: query.trim() || undefined,
  }, 12000);
  if (!Array.isArray(page.data)) throw new FileProblem("当前 Codex 版本不支持读取会话列表。");
  return {
    sources: page.data.map(summary).filter((source): source is ArchiveSource => !!source),
    cursor: typeof page.nextCursor === "string" && page.nextCursor !== cursor ? page.nextCursor : undefined,
  };
}

// Only import complete visible question/answer pairs. No tools, file payloads,
// environment messages, hidden reasoning, partial turns or authorizations.
function visibleText(turn: Fields): Line[] {
  if (turn.status !== "completed" || !Array.isArray(turn.items) || (turn.itemsView != null && turn.itemsView !== "full")) return [];
  let question = "";
  const replies: Line[] = [];
  for (const item of turn.items) {
    if (!fields(item)) continue;
    if (item.type === "userMessage" && Array.isArray(item.content)) {
      if (question) return [];
      question = codexQuestion(item.content.filter(block => fields(block) && block.type === "text"));
      if (question.startsWith(attachmentPrefix)) {
        const end = question.indexOf("\n");
        question = end < 0 ? "" : question.slice(end + 1).trimStart();
      }
    } else if (item.type === "agentMessage" && item.phase !== "commentary" && typeof item.text === "string") {
      if (fields(item.moderation)) {
        const { display, moderated } = item.moderation;
        if (fields(display) ? display.mode !== "show" : moderated === true) return [];
      }
      if (item.text.trim()) replies.push({ role: "assistant", text: item.text });
    }
  }
  if (!question || question.startsWith("/") || !replies.length) return [];
  return [{ role: "user", text: question }, ...replies];
}

export async function readCodexChat(call: Call, source: ArchiveSource) {
  const { thread } = await call("thread/read", { threadId: source.id, includeTurns: false }, 12000);
  const latest = summary(thread);
  if (!latest || latest.id !== source.id || latest.directory !== source.directory) {
    throw new FileProblem("原会话目录已变化，请刷新后重新选择。");
  }
  const messages: Line[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await call("thread/turns/list", {
      threadId: source.id, cursor, limit: 3, sortDirection: "asc", itemsView: "full",
    }, 15000);
    if (!Array.isArray(page.data)) throw new FileProblem("无法读取这条会话的历史。");
    for (const turn of page.data) if (fields(turn)) messages.push(...visibleText(turn));
    if (page.nextCursor == null) break;
    if (typeof page.nextCursor !== "string" || !page.nextCursor || seen.has(page.nextCursor)) {
      throw new FileProblem("读取历史时分页异常，未导入会话。");
    }
    cursor = page.nextCursor;
    seen.add(cursor);
  } while (cursor);
  return messages;
}

export async function withCodexArchive<T>(launch: AdapterLaunch, cwd: string, signal: AbortSignal,
    query: (call: Call) => Promise<T>) {
  signal.throwIfAborted();
  const rpc = startRpc("codex", launch, cwd, {
    notification() {}, disconnected() {}, async request() { return undefined; },
  });
  const stop = () => rpc.close();
  signal.addEventListener("abort", stop, { once: true });
  try {
    await handshake(rpc, 12000);
    return await query(rpc.call);
  } catch (error) {
    if (error instanceof AgentFailure) throw new FileProblem(error.message);
    throw error;
  } finally {
    signal.removeEventListener("abort", stop);
    rpc.close();
    await rpc.exited;
  }
}
