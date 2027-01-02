import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { AgentActivity, AgentDefaults, AgentMessage, AgentProvider, AgentThread } from "../bridge.cjs";
import { FileProblem } from "./files.cjs";
import { readCodexActivity } from "./codex-activity.cjs";

type ThreadInfo = Omit<AgentThread, "phase">;

// Version 1 of the flag meant "continue from local history" after an
// explicit reset. A resumed provider only needs the turns it missed.
const handoffs = { fresh: 1, switch: 2 } as const;
export type Handoff = keyof typeof handoffs;

function pendingHandoff(value: unknown): Handoff | undefined {
  if (value === handoffs.fresh) return "fresh";
  if (value === handoffs.switch) return "switch";
}

// Older rows have no activity. A malformed optional label must not prevent
// opening the conversation, or leak arbitrary JSON fields over IPC.
function readActivity(raw: unknown, provider: AgentProvider): AgentActivity | undefined {
  if (typeof raw !== "string") return;
  try {
    if (provider === "codex") return readCodexActivity(JSON.parse(raw));
  } catch { return; }
}

function readAttachments(raw: unknown): string[] | undefined {
  if (typeof raw !== "string") return;
  try {
    const paths: unknown = JSON.parse(raw);
    if (Array.isArray(paths) && paths.length && paths.every(path => typeof path === "string" && path)) return paths;
  } catch { /* A bad optional field must not break the transcript. */ }
}

function readUnsentDefaults(raw: unknown): AgentDefaults | undefined {
  if (typeof raw !== "string") return;
  try {
    const { model, options } = JSON.parse(raw);
    if (model !== undefined && typeof model !== "string") return;
    if (options !== undefined && (!options || typeof options !== "object" || Array.isArray(options) ||
        !Object.values(options).every(value => typeof value === "string"))) return;
    if (model || options) return { ...(model && { model }), ...(options && { options }) };
  } catch { /* Ignore unreadable draft metadata without losing the text. */ }
}

function titleFor(text: string) {
  const chars = Array.from(text.trim().replace(/\s+/g, " "));
  return chars.length > 48 ? chars.slice(0, 47).join("") + "…" : chars.join("");
}

function requireChange(changes: number | bigint) {
  if (!changes) throw new FileProblem("找不到当前简历的对话，请重新选择。");
}

// Local threads outlive the native sessions of individual providers. A composite
// key on every link prevents an operation on one resume from targeting another.
export class AgentHistory {
  private db: DatabaseSync;

  constructor(database: string) {
    this.db = new DatabaseSync(database);
    try {
      this.db.exec("PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;");
      this.transaction(() => this.initialize());
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private initialize() {
    // The catalog shares this database, so do not change its schema version or
    // disable foreign keys. Either old table can be empty or absent.
    const legacy = (table: string) => {
      const columns = this.db.prepare("SELECT name FROM pragma_table_info(?)").all(table);
      return columns.length > 0 && !columns.some(column => column.name === "threadId");
    };
    const messages = legacy("agent_messages");
    const sessions = legacy("agent_sessions");
    if (messages) this.db.exec("ALTER TABLE agent_messages RENAME TO agent_messages_v1");
    if (sessions) this.db.exec("ALTER TABLE agent_sessions RENAME TO agent_sessions_v1");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agent_threads (
        id TEXT PRIMARY KEY NOT NULL, bindingId TEXT NOT NULL, provider TEXT,
        title TEXT NOT NULL, updatedAt INTEGER NOT NULL, UNIQUE(bindingId,id)
      );
      CREATE INDEX IF NOT EXISTS agent_threads_recent ON agent_threads(bindingId,updatedAt DESC);
      CREATE TABLE IF NOT EXISTS agent_active_threads (
        bindingId TEXT PRIMARY KEY NOT NULL, threadId TEXT NOT NULL,
        FOREIGN KEY(bindingId,threadId) REFERENCES agent_threads(bindingId,id)
      );
      CREATE TABLE IF NOT EXISTS agent_messages (
        seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, bindingId TEXT NOT NULL, threadId TEXT NOT NULL,
        provider TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, status TEXT, toolDetail TEXT, activity TEXT, attachments TEXT, unsentDefaults TEXT,
        FOREIGN KEY(bindingId,threadId) REFERENCES agent_threads(bindingId,id)
      );
      CREATE INDEX IF NOT EXISTS agent_messages_thread ON agent_messages(bindingId,threadId,seq);
      CREATE TABLE IF NOT EXISTS agent_imports (
        bindingId TEXT NOT NULL, threadId TEXT NOT NULL, provider TEXT NOT NULL, sourceId TEXT NOT NULL,
        directory TEXT NOT NULL, PRIMARY KEY(bindingId,provider,sourceId),
        FOREIGN KEY(bindingId,threadId) REFERENCES agent_threads(bindingId,id)
      );
      CREATE TABLE IF NOT EXISTS agent_sessions (
        bindingId TEXT NOT NULL, threadId TEXT NOT NULL, provider TEXT NOT NULL,
        directory TEXT NOT NULL, identity TEXT NOT NULL, sessionId TEXT NOT NULL,
        attempted INTEGER NOT NULL DEFAULT 0, handoff INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(bindingId,threadId,provider),
        FOREIGN KEY(bindingId,threadId) REFERENCES agent_threads(bindingId,id)
      );
    `);
    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('agent_messages') WHERE name='toolDetail'").get()) {
      this.db.exec("ALTER TABLE agent_messages ADD COLUMN toolDetail TEXT");
    }
    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('agent_messages') WHERE name='activity'").get()) {
      this.db.exec("ALTER TABLE agent_messages ADD COLUMN activity TEXT");
    }
    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('agent_messages') WHERE name='attachments'").get()) {
      this.db.exec("ALTER TABLE agent_messages ADD COLUMN attachments TEXT");
    }
    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('agent_messages') WHERE name='unsentDefaults'").get()) {
      this.db.exec("ALTER TABLE agent_messages ADD COLUMN unsentDefaults TEXT");
    }
    if (!messages && !sessions) return;

    // Old versions had one continuous timeline per resume, even after switching
    // providers. Preserve its order and the native ID of every provider.
    const bindings = new Set<string>();
    if (messages) {
      for (const row of this.db.prepare("SELECT DISTINCT bindingId FROM agent_messages_v1").all()) {
        bindings.add(String(row.bindingId));
      }
    }
    if (sessions) {
      for (const row of this.db.prepare("SELECT DISTINCT bindingId FROM agent_sessions_v1").all()) {
        bindings.add(String(row.bindingId));
      }
    }
    for (const bindingId of bindings) {
      const last = messages && this.db.prepare(
        "SELECT provider FROM agent_messages_v1 WHERE bindingId=? ORDER BY rowid DESC LIMIT 1"
      ).get(bindingId);
      const native = !last && sessions && this.db.prepare(
        "SELECT provider FROM agent_sessions_v1 WHERE bindingId=? ORDER BY rowid DESC LIMIT 1"
      ).get(bindingId);
      const first = messages && this.db.prepare(
        "SELECT text FROM agent_messages_v1 WHERE bindingId=? AND role='user' ORDER BY rowid LIMIT 1"
      ).get(bindingId);
      const provider = (last || native || undefined)?.provider as AgentProvider | undefined;
      const threadId = this.insert(bindingId, provider ?? null, first ? titleFor(String(first.text)) : "");
      if (messages) this.db.prepare(`
        INSERT INTO agent_messages(seq,id,bindingId,threadId,provider,role,text,status)
        SELECT rowid,id,bindingId,?,provider,role,text,status FROM agent_messages_v1 WHERE bindingId=?
      `).run(threadId, bindingId);
      if (sessions) this.db.prepare(`
        INSERT INTO agent_sessions(bindingId,threadId,provider,directory,identity,sessionId,attempted)
        SELECT s.bindingId,?,s.provider,s.directory,s.identity,s.sessionId,EXISTS (
          SELECT 1 FROM agent_messages m WHERE m.bindingId=s.bindingId AND m.threadId=?
            AND m.provider=s.provider AND m.role IN ('user','assistant','tool','receipt')
        ) FROM agent_sessions_v1 s WHERE s.bindingId=?
      `).run(threadId, threadId, bindingId);
    }
    if (messages) this.db.exec("DROP TABLE agent_messages_v1");
    if (sessions) this.db.exec("DROP TABLE agent_sessions_v1");
  }

  private timestamp(bindingId: string) {
    const row = this.db.prepare("SELECT MAX(updatedAt) AS last FROM agent_threads WHERE bindingId=?").get(bindingId);
    return Math.max(Date.now(), Number(row?.last ?? 0) + 1);
  }

  private insert(bindingId: string, provider: AgentProvider | null, title: string) {
    const id = randomUUID();
    this.db.prepare("INSERT INTO agent_threads(id,bindingId,provider,title,updatedAt) VALUES(?,?,?,?,?)")
      .run(id, bindingId, provider, title, this.timestamp(bindingId));
    this.select(bindingId, id);
    return id;
  }

  create(bindingId: string, provider: AgentProvider | null): string {
    return this.transaction(() => this.insert(bindingId, provider, ""));
  }

  needsImportHandoff(bindingId: string, threadId: string) {
    return !!this.db.prepare(`
      SELECT 1 FROM agent_imports i WHERE i.bindingId=? AND i.threadId=?
        AND NOT EXISTS (SELECT 1 FROM agent_sessions s WHERE s.bindingId=i.bindingId AND s.threadId=i.threadId)
    `).get(bindingId, threadId);
  }

  importedThread(bindingId: string, provider: AgentProvider, sourceId: string) {
    const row = this.db.prepare("SELECT threadId FROM agent_imports WHERE bindingId=? AND provider=? AND sourceId=?")
      .get(bindingId, provider, sourceId);
    return row ? String(row.threadId) : undefined;
  }

  // The source ID is provenance only. Never install it as a writable native
  // session or pass it to resume. Retrying an import reopens its local copy.
  importConversation(bindingId: string, provider: AgentProvider, source: { id: string; directory: string; title: string },
                     messages: { role: "user" | "assistant"; text: string }[]) {
    return this.transaction(() => {
      const existing = this.importedThread(bindingId, provider, source.id);
      if (existing) return existing;
      if (!messages.length) throw new FileProblem("这条会话没有已完成的文字问答。");
      const threadId = this.insert(bindingId, provider, titleFor(source.title || messages[0].text));
      this.db.prepare("INSERT INTO agent_imports(bindingId,threadId,provider,sourceId,directory) VALUES(?,?,?,?,?)")
        .run(bindingId, threadId, provider, source.id, source.directory);
      const add = this.db.prepare("INSERT INTO agent_messages(id,bindingId,threadId,provider,role,text) VALUES(?,?,?,?,?,?)");
      for (const { role, text } of messages) add.run(randomUUID(), bindingId, threadId, provider, role, text);
      add.run(randomUUID(), bindingId, threadId, provider, "system",
        "已从「" + source.directory + "」导入文字记录。将在当前简历目录开启独立会话，并在首次普通消息中附带近期问答。");
      return threadId;
    });
  }

  current(bindingId: string): string {
    const active = this.db.prepare("SELECT threadId FROM agent_active_threads WHERE bindingId=?").get(bindingId);
    return active ? String(active.threadId) : this.create(bindingId, null);
  }

  select(bindingId: string, threadId: string) {
    requireChange(this.db.prepare(`
      INSERT INTO agent_active_threads(bindingId,threadId)
      SELECT bindingId,id FROM agent_threads WHERE bindingId=? AND id=?
      ON CONFLICT(bindingId) DO UPDATE SET threadId=excluded.threadId
    `).run(bindingId, threadId).changes);
  }

  list(bindingId: string): ThreadInfo[] {
    return this.db.prepare(`
      SELECT id,title,provider,updatedAt FROM agent_threads WHERE bindingId=? ORDER BY updatedAt DESC
    `).all(bindingId).map(row => ({
      id: String(row.id), title: String(row.title), updatedAt: Number(row.updatedAt),
      provider: row.provider as AgentProvider | null,
    }));
  }

  private thread(bindingId: string, threadId: string) {
    const row = this.db.prepare("SELECT provider FROM agent_threads WHERE bindingId=? AND id=?").get(bindingId, threadId);
    if (!row) throw new FileProblem("找不到当前简历的对话，请重新选择。");
    return row;
  }

  load(bindingId: string, threadId = this.current(bindingId)) {
    const { provider } = this.thread(bindingId, threadId);
    const rows = this.db.prepare(`
      SELECT id,provider,role,text,status,toolDetail,activity,attachments,unsentDefaults FROM agent_messages WHERE bindingId=? AND threadId=? ORDER BY seq
    `).all(bindingId, threadId) as unknown as (Omit<AgentMessage, "activity" | "attachments" | "unsentDefaults"> & {
      provider: AgentProvider; activity: string | null; attachments: string | null; unsentDefaults: string | null;
    })[];
    const messages: AgentMessage[] = rows.map(({ id, provider, role, text, status, toolDetail, activity, attachments, unsentDefaults }) => {
      const display = readActivity(activity, provider);
      const paths = role === "user" && readAttachments(attachments);
      // A crash before dispatch is safe to retry. After dispatch we cannot
      // infer delivery and must not offer to repeat the operation as unsent.
      const unsent = role === "user" && (status === "pending" || status === "failed");
      const defaults = unsent && readUnsentDefaults(unsentDefaults);
      return { id, provider, role, text, status: unsent ? "failed" : status === "running" ? "unconfirmed" : status ?? undefined,
        ...(defaults && { unsentDefaults: defaults }),
        ...(paths && { attachments: paths }),
        ...(role === "tool" && toolDetail ? { toolDetail } : {}), ...(display && { activity: display }),
      };
    });
    return { messages, provider: provider as AgentProvider | null };
  }

  write(bindingId: string, provider: AgentProvider, message: AgentMessage, threadId = this.current(bindingId)) {
    const { id, role, text, status } = message;
    this.transaction(() => {
      this.thread(bindingId, threadId);
      requireChange(this.db.prepare(`
        INSERT INTO agent_messages(id,bindingId,threadId,provider,role,text,status,toolDetail,activity,attachments,unsentDefaults) VALUES(?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET text=excluded.text,status=excluded.status,toolDetail=excluded.toolDetail,
          activity=excluded.activity,attachments=excluded.attachments,unsentDefaults=excluded.unsentDefaults
        WHERE bindingId=excluded.bindingId AND threadId=excluded.threadId
          AND provider=excluded.provider AND role=excluded.role
      `).run(id, bindingId, threadId, provider, role, text, status ?? null,
        role === "tool" ? message.toolDetail ?? null : null, message.activity ? JSON.stringify(message.activity) : null,
        role === "user" && message.attachments?.length ? JSON.stringify(message.attachments) : null,
        role === "user" && message.unsentDefaults ? JSON.stringify(message.unsentDefaults) : null).changes);
      this.db.prepare(`
        UPDATE agent_threads SET provider=?, updatedAt=?, title=CASE WHEN title='' THEN ? ELSE title END
        WHERE bindingId=? AND id=?
      `).run(provider, this.timestamp(bindingId), role === "user" ? titleFor(text) : "", bindingId, threadId);
    });
  }

  // Updating display metadata cannot change thread order, transcript text or save receipts.
  fillActivity(bindingId: string, threadId: string, updates: Map<string, AgentActivity>) {
    this.transaction(() => {
      const update = this.db.prepare(`
        UPDATE agent_messages SET activity=? WHERE bindingId=? AND threadId=? AND provider=? AND id=?
          AND (activity IS NULL OR (role='user' AND json_valid(activity)
            AND json_extract(activity,'$.kind')='turn' AND json_type(activity,'$.agents') IS NULL))
      `);
      for (const [id, activity] of updates) {
        update.run(JSON.stringify(activity), bindingId, threadId, activity.provider, id);
      }
    });
  }

  native(bindingId: string, provider: AgentProvider, threadId = this.current(bindingId)) {
    const row = this.db.prepare(`
      SELECT directory,identity,sessionId,attempted,handoff FROM agent_sessions
      WHERE bindingId=? AND provider=? AND threadId=?
    `).get(bindingId, provider, threadId);
    if (!row) return;
    return {
      directory: String(row.directory), identity: String(row.identity), sessionId: String(row.sessionId),
      attempted: row.attempted === 1, handoff: pendingHandoff(row.handoff),
    };
  }

  remember(bindingId: string, provider: AgentProvider, directory: string, identity: string,
           sessionId: string, threadId = this.current(bindingId), handoff?: Handoff) {
    this.transaction(() => {
      this.thread(bindingId, threadId);
      this.db.prepare(`
        INSERT INTO agent_sessions(bindingId,threadId,provider,directory,identity,sessionId,handoff)
        VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(bindingId,threadId,provider) DO UPDATE SET
          directory=excluded.directory, identity=excluded.identity, sessionId=excluded.sessionId,
          attempted=CASE WHEN sessionId=excluded.sessionId THEN attempted ELSE 0 END,
          handoff=CASE WHEN sessionId=excluded.sessionId AND excluded.handoff=0 THEN handoff ELSE excluded.handoff END
      `).run(bindingId, threadId, provider, directory, identity, sessionId, handoff ? handoffs[handoff] : 0);
      this.db.prepare("UPDATE agent_threads SET provider=? WHERE bindingId=? AND id=?")
        .run(provider, bindingId, threadId);
    });
  }

  markAttempted(bindingId: string, provider: AgentProvider, threadId: string) {
    requireChange(this.db.prepare(`
      UPDATE agent_sessions SET attempted=1 WHERE bindingId=? AND provider=? AND threadId=?
    `).run(bindingId, provider, threadId).changes);
  }

  finishHandoff(bindingId: string, provider: AgentProvider, threadId: string) {
    requireChange(this.db.prepare(`
      UPDATE agent_sessions SET handoff=0 WHERE bindingId=? AND provider=? AND threadId=?
    `).run(bindingId, provider, threadId).changes);
  }

  close() { this.db.close(); }
}
