export interface DesktopPdf {
  title: string;
  content: string;
  styles: string;
  margin: number;
}

export interface DesktopBridge {
  exportPdf(payload: DesktopPdf): Promise<"saved" | "cancelled">;
  resumes: ResumeFiles;
  agent: DesktopAgent;
  saveBeforeUnload(id: string, base: unknown, edited: unknown): FileRecord;
  onResumeChange(listener: (record: FileRecord) => void): () => void;
}

export type VersionSource = "created" | "opened" | "imported" | "copied" | "manual" |
  "external" | "restored" | "recovered" | "migrated" | "agent";

export type AgentProvider = keyof typeof import("./main/agent-providers.json");
export type AgentAuth = "unknown" | "authenticated" | "unauthenticated" | "not_required";
export interface AgentInfo { provider: AgentProvider; available: boolean; detail: string }
export interface AgentSetting {
  id: string;
  name: string;
  kind: "effort" | "speed" | "permission" | "other";
  description?: string;
  value: string;
  choices: { id: string; name: string; description?: string }[];
}
// Each driver owns its presentation data. The command is kept separate from
// its one-line label. Do not forward arbitrary tool payloads or process output.
export interface CodexActivity {
  provider: "codex";
  kind: "turn" | "commentary" | "answer" | "command" | "skill" | "mcp" | "files" | "search" | "other";
  label?: string;
  command?: string;
  durationMs?: number;
  agents?: { id: string; label: string; status: "running" | "done" | "interrupted" }[];
}
export type AgentActivity = CodexActivity;
export interface AgentMessage {
  id: string;
  provider?: AgentProvider;
  activity?: AgentActivity;
  role: "user" | "assistant" | "tool" | "system" | "receipt";
  text: string;
  status?: "running" | "done" | "failed" | "denied" | "interrupted" | "unconfirmed";
  toolDetail?: string;
}
export interface AgentPermission {
  id: string;
  title: string;
  detail: string;
  options: { optionId: string; name: string; kind: string }[];
}
export interface AgentThread {
  id: string;
  title: string;
  updatedAt: number;
  provider: AgentProvider | null;
  phase: AgentState["phase"];
}
export interface AgentState {
  bindingId: string;
  threadId: string;
  threads: AgentThread[];
  revision: number;
  provider: AgentProvider | null;
  phase: "idle" | "connecting" | "configuring" | "ready" | "running" | "permission" | "error";
  error?: string;
  auth?: AgentAuth;
  retryId?: string;
  needsLogin?: boolean;
  resumeFailed?: boolean;
  toolReady: boolean;
  model?: string;
  models: { id: string; name: string }[];
  settings: AgentSetting[];
  messages: AgentMessage[];
  permission?: AgentPermission;
}
export interface DesktopAgent {
  discover(): Promise<AgentInfo[]>;
  get(id: string): Promise<AgentState>;
  newThread(id: string, provider: AgentProvider): Promise<AgentState>;
  selectThread(id: string, threadId: string): Promise<AgentState>;
  connect(id: string, provider: AgentProvider, fresh?: boolean, threadId?: string): Promise<void>;
  send(id: string, provider: AgentProvider, text: string, threadId?: string): Promise<void>;
  stop(id: string, threadId?: string): Promise<void>;
  respond(id: string, permissionId: string, optionId: string | null, threadId?: string): Promise<void>;
  setModel(id: string, model: string, threadId?: string): Promise<void>;
  setOption(id: string, settingId: string, value: string, threadId?: string): Promise<void>;
  onChange(listener: (state: AgentState) => void): () => void;
}

export interface VersionInfo {
  version: number;
  createdAt: string;
  source: VersionSource;
  changed: string[];
}

export interface Binding {
  bindingId: string;
  /** null marks an older binding whose folder ownership is unknown. */
  managed: boolean | null;
  directory: string;
  documentId: string;
  openedAt: string;
  status: "ok" | "missing" | "damaged" | "history-error" | "unavailable";
  error?: string;
}

export interface FileRecord extends Binding {
  document: unknown;
  revision: number;
}

export interface DirectoryChoice {
  token: string;
  directory: string;
  state: "parent" | "existing" | "damaged";
  title?: string;
  error?: string;
}

export interface DefaultLocation {
  directory: string;
  systemDirectory: string;
  custom: boolean;
}

export interface NameChoice {
  title?: string;
  keepTitle?: boolean;
  manageFolder?: boolean;
}

export type NamePrompt =
  | { kind: "legacy-folder"; title: string; directory: string }
  | { kind: "name-conflict"; title: string; suggestion: string; folderTaken: boolean };
export type NamedResult = FileRecord | NamePrompt;

export interface ResumeFiles {
  list(): Promise<FileRecord[]>;
  choose(purpose: "create" | "import" | "default"): Promise<DirectoryChoice | null>;
  defaultLocation(): Promise<DefaultLocation>;
  setDefaultLocation(token: string | null): Promise<DefaultLocation>;
  open(token: string): Promise<FileRecord>;
  refresh(id: string): Promise<FileRecord>;
  create(data: unknown, token?: string, name?: NameChoice): Promise<NamedResult>;
  importJson(text: string, token?: string, name?: NameChoice): Promise<NamedResult>;
  migrate(legacyId: string, data: unknown, name?: NameChoice): Promise<NamedResult | null>;
  pendingLegacy(ids: string[]): Promise<string[]>;
  copy(id: string, materials: boolean, name?: NameChoice): Promise<NamedResult>;
  save(id: string, base: unknown, edited: unknown, name?: NameChoice): Promise<NamedResult>;
  reveal(id: string): Promise<void>;
  copyPath(id: string): Promise<void>;
  remove(id: string, trashDirectory?: string): Promise<void>;
  relocate(id: string): Promise<FileRecord | null>;
  versions(id: string): Promise<VersionInfo[]>;
  version(id: string, version: number): Promise<unknown>;
  restore(id: string, version: number, name?: NameChoice): Promise<NamedResult>;
  exportJson(id: string): Promise<"saved" | "cancelled">;
}
