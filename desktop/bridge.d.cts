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
