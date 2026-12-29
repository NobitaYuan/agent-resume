import { DatabaseSync } from "node:sqlite";
import type { VersionInfo, VersionSource } from "../bridge.cjs";
import type { NativeDocument } from "./document.cjs";
import type { Folder } from "./files.cjs";

export interface Link {
  bindingId: string;
  directory: string;
  identity: string;
  openedAt: string;
  documentId: string;
  attached: number;
  managed: number | null;
  legacyId: string | null;
}

const key = (directory: string) => process.platform === "win32" ? directory.toLowerCase() : directory;

export class Catalog {
  private db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS default_location (
        id INTEGER PRIMARY KEY CHECK (id = 1), directory TEXT NOT NULL, identity TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS resumes (
        bindingId TEXT PRIMARY KEY, directory TEXT NOT NULL, pathKey TEXT UNIQUE NOT NULL,
        identity TEXT NOT NULL, openedAt TEXT NOT NULL, documentId TEXT NOT NULL,
        attached INTEGER NOT NULL, legacyId TEXT UNIQUE, managed INTEGER
      );
      CREATE TABLE IF NOT EXISTS resume_versions (
        bindingId TEXT NOT NULL REFERENCES resumes(bindingId),
        version INTEGER NOT NULL, createdAt TEXT NOT NULL, source TEXT NOT NULL,
        changed TEXT NOT NULL, document TEXT NOT NULL,
        PRIMARY KEY(bindingId, version)
      );
    `);
    if (!this.db.prepare("PRAGMA table_info(resumes)").all().some(row => row.name === "managed")) {
      this.db.exec("ALTER TABLE resumes ADD COLUMN managed INTEGER");
    }
  }

  list() {
    return this.db.prepare("SELECT * FROM resumes WHERE attached = 1 ORDER BY openedAt DESC").all() as unknown as Link[];
  }

  defaultFolder() {
    return this.db.prepare("SELECT directory, identity FROM default_location WHERE id=1").get() as Folder | undefined;
  }

  setDefaultFolder(folder: Folder | null) {
    if (folder) {
      this.db.prepare("INSERT OR REPLACE INTO default_location (id, directory, identity) VALUES (1, ?, ?)")
        .run(folder.directory, folder.identity);
    } else {
      this.db.prepare("DELETE FROM default_location WHERE id=1").run();
    }
  }

  find(directory: string) {
    return this.db.prepare("SELECT * FROM resumes WHERE pathKey=?").get(key(directory)) as unknown as Link | undefined;
  }

  migrated(legacyId: string) {
    return !!this.db.prepare("SELECT 1 FROM resumes WHERE legacyId=?").get(legacyId);
  }

  releaseDetachedPath(id: string) {
    this.db.prepare("UPDATE resumes SET pathKey='detached:' || bindingId WHERE bindingId=? AND attached=0").run(id);
  }

  put(link: Link) {
    this.db.prepare(`INSERT INTO resumes (bindingId,directory,pathKey,identity,openedAt,documentId,attached,legacyId,managed)
      VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(bindingId) DO UPDATE SET directory=excluded.directory,
      pathKey=excluded.pathKey, identity=excluded.identity, openedAt=excluded.openedAt,
      documentId=excluded.documentId, attached=excluded.attached, managed=excluded.managed`)
      .run(link.bindingId, link.directory, key(link.directory), link.identity, link.openedAt,
        link.documentId, link.attached, link.legacyId, link.managed);
  }

  snapshot(id: string, document: NativeDocument, source: VersionSource, changed: string[]) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(`INSERT INTO resume_versions (bindingId,version,createdAt,source,changed,document)
        SELECT ?,COALESCE(MAX(version),0)+1,?,?,?,? FROM resume_versions WHERE bindingId=?`)
        .run(id, new Date().toISOString(), source, JSON.stringify(changed), JSON.stringify(document), id);
      this.db.prepare(`DELETE FROM resume_versions WHERE bindingId=? AND version <=
        (SELECT MAX(version)-30 FROM resume_versions WHERE bindingId=?)`).run(id, id);
      this.db.prepare("UPDATE resumes SET documentId=? WHERE bindingId=?").run(document.id, id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  versions(id: string): VersionInfo[] {
    return this.db.prepare(`SELECT version,createdAt,source,changed FROM resume_versions
      WHERE bindingId=? ORDER BY version DESC`).all(id).map(row => ({
        version: Number(row.version), createdAt: String(row.createdAt),
        source: row.source as VersionSource, changed: JSON.parse(String(row.changed)),
      }));
  }

  read(id: string, version?: number): NativeDocument | undefined {
    const row = version === undefined
      ? this.db.prepare("SELECT document FROM resume_versions WHERE bindingId=? ORDER BY version DESC LIMIT 1").get(id)
      : this.db.prepare("SELECT document FROM resume_versions WHERE bindingId=? AND version=?").get(id, version);
    return row && JSON.parse(String(row.document));
  }

  close() { this.db.close(); }
}
