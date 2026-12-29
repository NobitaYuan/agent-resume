export interface DesktopPdf {
  title: string;
  content: string;
  styles: string;
  margin: number;
}

export interface DesktopBridge {
  exportPdf(payload: DesktopPdf): Promise<"saved" | "cancelled">;
  resumes: ResumeFiles;
  saveBeforeUnload(id: string, base: unknown, edited: unknown): FileRecord;
  onResumeChange(listener: (record: FileRecord) => void): () => void;
}

export type VersionSource = "created" | "opened" | "imported" | "copied" | "manual" |
  "external" | "restored" | "recovered" | "migrated";

export interface VersionInfo {
  version: number;
  createdAt: string;
  source: VersionSource;
  changed: string[];
}

export interface Binding {
  bindingId: string;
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
  state: "empty" | "existing" | "damaged";
  title?: string;
  error?: string;
}

export interface ResumeFiles {
  list(): Promise<FileRecord[]>;
  choose(): Promise<DirectoryChoice | null>;
  open(token: string): Promise<FileRecord>;
  refresh(id: string): Promise<FileRecord>;
  create(data: unknown, token?: string): Promise<FileRecord>;
  importJson(text: string, token?: string): Promise<FileRecord>;
  migrate(legacyId: string, data: unknown): Promise<FileRecord | null>;
  pendingLegacy(ids: string[]): Promise<string[]>;
  copy(id: string, materials: boolean): Promise<FileRecord>;
  save(id: string, base: unknown, edited: unknown): Promise<FileRecord>;
  reveal(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  relocate(id: string): Promise<FileRecord | null>;
  versions(id: string): Promise<VersionInfo[]>;
  version(id: string, version: number): Promise<unknown>;
  restore(id: string, version: number): Promise<FileRecord>;
  exportJson(id: string): Promise<"saved" | "cancelled">;
}
