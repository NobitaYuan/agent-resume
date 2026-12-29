import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { watch, type FSWatcher } from "node:fs";
import type { Binding, FileRecord, VersionSource } from "../bridge.cjs";
import { Catalog, type Link } from "./catalog.cjs";
import { changedSections, mergeEdit, sameDocument, type NativeDocument } from "./document.cjs";
import { checkedDocument, copyMaterials, errorText, FileProblem, fileStamp, type Folder, identify,
  newFolder, official, readCurrent, verifyFolder, writeDocument } from "./files.cjs";

interface Entry {
  link: Link;
  document?: NativeDocument;
  stamp?: string | null;
  status: Binding["status"];
  error?: string;
  revision: number;
  watcher?: FSWatcher;
  timer?: NodeJS.Timeout;
}

const now = () => new Date().toISOString();

export class ResumeLibrary {
  private catalog: Catalog;
  private entries = new Map<string, Entry>();
  private queues = new Map<string, Promise<unknown>>();
  private polling?: NodeJS.Timeout;
  private sequence = 0;
  private closed = false;

  constructor(database: string, private root: string, private notify: (record: FileRecord) => void) {
    this.catalog = new Catalog(database);
  }

  private async serial<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(key) ?? Promise.resolve();
    const job = previous.then(task, task);
    this.queues.set(key, job);
    try { return await job; }
    finally { if (this.queues.get(key) === job) this.queues.delete(key); }
  }

  private entry(id: string) {
    const entry = this.entries.get(id);
    if (!entry) throw new FileProblem("找不到该简历关联，请返回首页。");
    return entry;
  }

  private record(entry: Entry): FileRecord {
    const { bindingId, directory, openedAt, documentId } = entry.link;
    return { bindingId, directory, openedAt, documentId, status: entry.status, error: entry.error,
      document: entry.document, revision: entry.revision };
  }

  private touch(entry: Entry) {
    const link = { ...entry.link, openedAt: now() };
    this.catalog.put(link);
    entry.link = link;
    entry.revision = ++this.sequence;
    return this.record(entry);
  }

  private observe(entry: Entry, document: NativeDocument, source: VersionSource) {
    const previous = entry.document;
    const changed = !previous || !sameDocument(previous, document);
    const retry = entry.status === "history-error";
    if (changed || entry.status !== "ok") entry.revision = ++this.sequence;
    entry.document = document;
    entry.link.documentId = document.id;
    entry.status = "ok";
    entry.error = undefined;
    if (!changed && !retry && source !== "restored") return;
    try {
      this.catalog.snapshot(entry.link.bindingId, document, retry ? "recovered" : source,
        previous ? changedSections(previous, document) : []);
    } catch {
      entry.status = "history-error";
      entry.error = "文件已在磁盘上，历史记录写入失败。请检查磁盘空间后重试。";
    }
  }

  private async sync(entry: Entry, source: VersionSource = "external") {
    try {
      const { document, stamp } = await readCurrent(entry.link);
      entry.stamp = stamp;
      this.observe(entry, document, source);
    } catch (error) {
      const status = error instanceof FileProblem ? error.status : "unavailable";
      const message = errorText(error);
      if (status !== entry.status || message !== entry.error) entry.revision = ++this.sequence;
      entry.status = status;
      entry.error = message;
      entry.stamp = undefined;
    }
    return this.record(entry);
  }

  // A user action may read an external edit before the debounced watcher.
  // Publish it here as well, since the next watcher read will deduplicate it.
  private async resync(entry: Entry) {
    const before = entry.revision;
    const result = await this.sync(entry);
    if (entry.revision !== before && !this.closed) this.notify(result);
  }

  private ensureValid(entry: Entry): NativeDocument {
    if (!entry.document || entry.status !== "ok") throw new FileProblem(entry.error ?? "请先修复简历文件。", entry.status);
    return entry.document;
  }

  private stop(entry: Entry) {
    clearTimeout(entry.timer);
    entry.watcher?.close();
    entry.watcher = undefined;
  }

  private listen(entry: Entry) {
    if (this.closed || entry.watcher || entry.status === "missing") return;
    try {
      const watcher = watch(entry.link.directory, { persistent: false }, (_, file) => {
        if (file && file.toLowerCase() !== "resume.json") return;
        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => this.check(entry), 300);
      });
      watcher.on("error", () => {
        watcher.close();
        if (entry.watcher === watcher) entry.watcher = undefined;
      });
      entry.watcher = watcher;
    } catch { /* Polling also covers missing folders and filesystems without watch support. */ }
  }

  private check(entry: Entry, poll = false) {
    const id = entry.link.bindingId;
    if (this.closed || (poll && this.queues.has(id))) return;
    void this.serial(id, async () => {
      if (this.closed || this.entries.get(id) !== entry) return;
      if (poll && entry.status === "ok" && entry.watcher) {
        try {
          await verifyFolder(entry.link);
          if (entry.stamp === await fileStamp(official(entry.link))) return;
        } catch { /* Re-read and report the state change below. */ }
      }
      await this.resync(entry);
      if (entry.status === "missing") this.stop(entry);
      else this.listen(entry);
    }).catch(() => {});
  }

  async start() {
    for (const link of this.catalog.list()) {
      const document = this.catalog.read(link.bindingId);
      const entry: Entry = { link, document, status: "ok", revision: ++this.sequence };
      this.entries.set(link.bindingId, entry);
      await this.sync(entry, "recovered");
      this.listen(entry);
    }
    this.polling = setInterval(() => {
      for (const entry of this.entries.values()) this.check(entry, true);
    }, 2500);
    this.polling.unref();
  }

  list() { return Array.from(this.entries.values(), entry => this.record(entry)); }
  isRegistered(directory: string) { return !!this.catalog.find(directory)?.attached; }
  pendingLegacy(ids: string[]) { return ids.filter(id => !this.catalog.migrated(id)); }

  private register(folder: Folder, document: NativeDocument, source: VersionSource,
                   existing?: Link, legacyId?: string) {
    const bindingId = existing?.bindingId ?? randomUUID();
    const link: Link = { ...folder, bindingId, documentId: document.id, attached: 1, openedAt: now(),
      legacyId: legacyId ?? existing?.legacyId ?? null };
    this.catalog.put(link);
    const previous = existing && this.catalog.read(bindingId);
    const entry: Entry = { link, document: previous, status: "ok", revision: ++this.sequence };
    this.entries.set(bindingId, entry);
    this.observe(entry, document, source);
    this.listen(entry);
    return this.record(entry);
  }

  open(folder: Folder) {
    return this.serial("registration", async () => {
      const existing = this.catalog.find(folder.directory);
      if (existing?.attached) {
        if (existing.identity !== folder.identity) throw new FileProblem("此路径对应另一份简历，请先重新定位原卡片。");
        return this.refresh(existing.bindingId);
      }
      const { document } = await readCurrent(folder);
      if (existing && (existing.identity !== folder.identity || existing.documentId !== document.id)) {
        this.catalog.releaseDetachedPath(existing.bindingId);
        return this.register(folder, document, "opened");
      }
      return this.register(folder, document, "opened", existing);
    });
  }

  refresh(id: string) {
    return this.serial(id, async () => {
      const entry = this.entry(id);
      await this.resync(entry);
      return this.touch(entry);
    });
  }

  private async initialize(data: unknown, source: VersionSource, choice?: Folder, materials?: Folder, legacyId?: string) {
    const candidate = checkedDocument(data);
    const time = now();
    const document = { ...candidate, id: randomUUID(), createdAt: time, updatedAt: time };
    const folder = choice ?? await newFolder(this.root, document.title, path => !!this.catalog.find(path));
    await verifyFolder(folder);
    const existing = this.catalog.find(folder.directory);
    if (existing?.attached || await fileStamp(official(folder))) {
      throw new FileProblem("该目录已有简历或关联，请打开已有简历或改选保存位置。");
    }
    if (materials) await copyMaterials(materials, folder);
    await writeDocument(official(folder), document, null, folder);
    if (existing) this.catalog.releaseDetachedPath(existing.bindingId);
    return this.register(folder, document, source, undefined, legacyId);
  }

  create(data: unknown, source: "created" | "imported", choice?: Folder) {
    return this.serial("registration", () => this.initialize(data, source, choice));
  }

  migrate(legacyId: string, data: unknown) {
    return this.serial("registration", async () => this.catalog.migrated(legacyId)
      ? null : this.initialize(data, "migrated", undefined, undefined, legacyId));
  }

  copy(id: string, materials: boolean) {
    return this.serial("registration", () => this.serial(id, async () => {
      const entry = this.entry(id);
      await this.resync(entry);
      const document = this.ensureValid(entry);
      return this.initialize({ ...document, title: document.title + " - 副本" }, "copied",
        undefined, materials ? entry.link : undefined);
    }));
  }

  remove(id: string) {
    return this.serial("registration", () => this.serial(id, async () => {
      const entry = this.entry(id);
      this.catalog.put({ ...entry.link, attached: 0 });
      this.stop(entry);
      this.entries.delete(id);
    }));
  }

  relocate(id: string, folder: Folder) {
    return this.serial("registration", () => this.serial(id, async () => {
      const entry = this.entry(id);
      const conflict = this.catalog.find(folder.directory);
      if (conflict && conflict.bindingId !== id) throw new FileProblem("该文件夹已有其他简历关联。");
      const { document, stamp } = await readCurrent(folder);
      if (document.id !== entry.link.documentId) throw new FileProblem("所选文件夹中的简历 ID 与原简历不一致。");
      const link = { ...entry.link, ...folder, openedAt: now() };
      this.catalog.put(link);
      this.stop(entry);
      entry.link = link;
      entry.stamp = stamp;
      entry.revision = ++this.sequence;
      this.observe(entry, document, "recovered");
      this.listen(entry);
      return this.record(entry);
    }));
  }

  versions(id: string) { this.entry(id); return this.catalog.versions(id); }

  version(id: string, version: number) {
    this.entry(id);
    const doc = Number.isSafeInteger(version) && this.catalog.read(id, version);
    if (!doc) throw new FileProblem("找不到该版本，请刷新历史列表。");
    return checkedDocument(doc);
  }

  private async commit(entry: Entry, document: NativeDocument, source: "manual" | "restored", stamp: string | null) {
    const next = checkedDocument({ ...document, updatedAt: now() });
    await writeDocument(official(entry.link), next, stamp, entry.link);
    this.observe(entry, next, source);
    return this.record(entry);
  }

  save(id: string, base: unknown, edited: unknown) {
    return this.serial(id, async () => {
      const entry = this.entry(id);
      await this.resync(entry);
      const latest = this.ensureValid(entry);
      const next = mergeEdit(checkedDocument(base), checkedDocument(edited), latest);
      if (sameDocument(latest, next)) return this.record(entry);
      return this.commit(entry, next, "manual", entry.stamp!);
    });
  }

  restore(id: string, version: number) {
    return this.serial(id, async () => {
      const entry = this.entry(id);
      const selected = this.version(id, version);
      await verifyFolder(entry.link);
      const stamp = await fileStamp(official(entry.link));
      await this.resync(entry);
      if (entry.status !== "damaged") this.ensureValid(entry);
      return this.commit(entry, selected, "restored", stamp);
    });
  }

  async directory(id: string) {
    const folder = this.entry(id).link;
    await verifyFolder(folder);
    return folder.directory;
  }

  exportJson(id: string, destination: string) {
    return this.serial(id, async () => {
      const entry = this.entry(id);
      await this.resync(entry);
      const document = this.ensureValid(entry);
      const stamp = await fileStamp(destination);
      if (/[\\/]resume\.json$/i.test(destination) &&
          (stamp || this.isRegistered((await identify(dirname(destination))).directory))) {
        throw new FileProblem("导出副本不能覆盖已有的 resume.json，请换一个文件名。");
      }
      await writeDocument(destination, document, stamp);
    });
  }

  close() {
    this.closed = true;
    clearInterval(this.polling);
    for (const entry of this.entries.values()) this.stop(entry);
    this.catalog.close();
  }
}
