import { randomUUID } from "node:crypto";
import { dirname, join, relative } from "node:path";
import { access, mkdir, realpath, rmdir } from "node:fs/promises";
import { constants, watch, type FSWatcher } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import type { Binding, DefaultLocation, FileRecord, NameChoice, NamePrompt, VersionSource } from "../bridge.cjs";
import { applyAgentEdit } from "./agent-edit.cjs";
import { applyAgentImport } from "./agent-import.cjs";
import { Catalog, type Link } from "./catalog.cjs";
import { changedSections, mergeEdit, sameDocument, type NativeDocument } from "./document.cjs";
import { checkedDocument, copyMaterials, errorText, FileProblem, fileStamp, type Folder, identify,
  containsPath, moveFolder, newFolder, official, pathExists, readCurrent, verifyFolder, writeDocument } from "./files.cjs";
import { safeName } from "./folder-name.cjs";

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

export type AgentTarget = Folder & { bindingId: string };

const now = () => new Date().toISOString();
const titleKey = (title: string) => title.trim().normalize("NFC").toLowerCase();

// The history/receipt keys name document fields. The preview instead needs the
// IDs of visible sections, including the individual changed custom collections.
function previewSections(before: NativeDocument, after: NativeDocument, changed: string[]) {
  type Section = { id: string; enabled: boolean; title: string; icon: string };
  const previous = new Map((before.menuSections as Section[]).map(section => [section.id, section]));
  const oldCustom = before.customData as Record<string, unknown>;
  const newCustom = after.customData as Record<string, unknown>;
  return (after.menuSections as Section[]).filter(({ id, enabled, title, icon }) => {
    if (!enabled) return false;
    const old = previous.get(id);
    if (!old?.enabled || old.title !== title || old.icon !== icon) return true;
    if (id.startsWith("custom")) return changed.includes("customData") && !isDeepStrictEqual(oldCustom[id], newCustom[id]);
    const field = id === "skills" ? "skillContent" : id === "selfEvaluation" ? "selfEvaluationContent" : id;
    return changed.includes(field);
  }).map(section => section.id);
}

// A choice ends the operation without writing anything. A retry must repeat
// all checks because the user may leave the prompt open while the disk changes.
export class NameRequired extends FileProblem {
  constructor(readonly prompt: NamePrompt) {
    super(prompt.kind === "name-conflict" ? "名称已被使用，请确认简历名称。" : "请确认是否同步修改文件夹名称。");
  }
}

export class ResumeLibrary {
  private catalog: Catalog;
  private entries = new Map<string, Entry>();
  private queues = new Map<string, Promise<unknown>>();
  private polling?: NodeJS.Timeout;
  private sequence = 0;
  private closed = false;

  constructor(private database: string, private root: string, private notify: (record: FileRecord) => void,
              private trash?: (path: string) => Promise<void>,
              private beforeDirectoryChange?: (id: string) => Promise<void> | undefined) {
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
    const { bindingId, directory, openedAt, documentId, managed } = entry.link;
    return { bindingId, directory, openedAt, documentId, managed: managed === null ? null : !!managed,
      status: entry.status, error: entry.error,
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

  private async classify(link: Link) {
    if (link.managed !== null) return;
    // Old P2 stored the source but not whether an import/create used a picker.
    // A path alone is never enough evidence to move someone's materials.
    const parent = await realpath(this.root).catch(() => this.root);
    const initial = this.catalog.versions(link.bindingId).find(item => item.version === 1)?.source;
    if (relative(parent, dirname(link.directory)) || initial === "opened") link.managed = 0;
    else if (initial === "copied" || initial === "migrated" || link.legacyId) link.managed = 1;
    if (link.managed !== null) this.catalog.put(link);
  }

  async start() {
    for (const link of this.catalog.list()) {
      await this.classify(link);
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

  defaultLocation(): DefaultLocation {
    const folder = this.catalog.defaultFolder();
    return { directory: folder?.directory ?? this.root, systemDirectory: this.root, custom: !!folder };
  }

  setDefaultLocation(folder: Folder | null) {
    return this.serial("registration", async () => {
      if (folder) {
        await verifyFolder(folder);
        await access(folder.directory, constants.W_OK);
      }
      this.catalog.setDefaultFolder(folder);
      return this.defaultLocation();
    });
  }

  private async creationParent(choice?: Folder) {
    if (choice) {
      await verifyFolder(choice);
      return choice;
    }
    const folder = this.catalog.defaultFolder();
    if (folder) {
      // Never recreate a missing custom path on a different drive or mount.
      try { await verifyFolder(folder); }
      catch { throw new FileProblem("默认保存位置不可用或已被替换，请在「我的简历」右上角重新选择。"); }
      return folder;
    }
    await mkdir(this.root, { recursive: true });
    return identify(this.root);
  }

  private register(folder: Folder, document: NativeDocument, source: VersionSource,
                   existing?: Link, legacyId?: string, managed = false) {
    const bindingId = existing?.bindingId ?? randomUUID();
    const link: Link = { ...folder, bindingId, documentId: document.id, attached: 1, openedAt: now(),
      managed: existing ? existing.managed : Number(managed), legacyId: legacyId ?? existing?.legacyId ?? null };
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
      if (existing) await this.classify(existing);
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

  private async checkName(title: string, parent: string | null, name?: NameChoice, current?: Link) {
    const taken = async (candidate: string) => {
      if (!parent) return false;
      const path = join(parent, safeName(candidate));
      if (current && !relative(path, current.directory)) return false;
      return this.isRegistered(path) || await pathExists(path);
    };
    const otherTitles = new Set<string>();
    for (const entry of this.entries.values()) {
      if (entry.document && entry.link.bindingId !== current?.bindingId) otherTitles.add(titleKey(entry.document.title));
    }
    const folderTaken = await taken(title);
    if (!folderTaken && (name?.keepTitle === true || !otherTitles.has(titleKey(title)))) return;
    // Keep enough room for the suggestion even for sanitized or very long names.
    const stem = safeName(title).replace(/ \(\d+\)$/, "");
    for (let i = 2; ; i++) {
      const suffix = " (" + i + ")";
      const suggestion = stem.slice(0, 80 - suffix.length) + suffix;
      if (!otherTitles.has(titleKey(suggestion)) && !await taken(suggestion)) {
        throw new NameRequired({ kind: "name-conflict", title, suggestion, folderTaken });
      }
    }
  }

  private async initialize(data: unknown, source: VersionSource, choice?: Folder, materials?: Folder,
                           legacyId?: string, name?: NameChoice) {
    const candidate = checkedDocument(data);
    const time = now();
    const document = checkedDocument({ ...candidate, title: name?.title ?? candidate.title,
      id: randomUUID(), createdAt: time, updatedAt: time });
    // The picker grants a parent. Only open() and relocate() bind an existing folder directly.
    const parent = await this.creationParent(choice);
    if (materials && containsPath(materials.directory, parent.directory)) {
      throw new FileProblem("默认保存位置在原简历目录内，请更改位置后再复制素材。");
    }
    await this.checkName(document.title, parent.directory, name);
    let folder: Folder;
    try { folder = await newFolder(parent, document.title); }
    catch (error) {
      // A different process may have claimed the name since the first check.
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        await this.checkName(document.title, parent.directory, name);
      }
      throw error;
    }
    await verifyFolder(folder);
    const existing = this.catalog.find(folder.directory);
    if (existing?.attached || await fileStamp(official(folder))) {
      throw new FileProblem("该目录已有简历或关联，请打开已有简历或改选保存位置。");
    }
    try {
      if (materials) await copyMaterials(materials, folder);
      await writeDocument(official(folder), document, null, folder);
    } catch (error) {
      // Don't leave a name collision after a failed first save. A replaced
      // directory or one containing even a single file must remain untouched.
      try {
        await verifyFolder(folder);
        await rmdir(folder.directory);
      } catch { /* Keep the original write error. */ }
      throw error;
    }
    if (existing) this.catalog.releaseDetachedPath(existing.bindingId);
    return this.register(folder, document, source, undefined, legacyId, true);
  }

  create(data: unknown, source: "created" | "imported", choice?: Folder, name?: NameChoice) {
    return this.serial("registration", () => this.initialize(data, source, choice, undefined, undefined, name));
  }

  migrate(legacyId: string, data: unknown, name?: NameChoice) {
    return this.serial("registration", async () => this.catalog.migrated(legacyId)
      ? null : this.initialize(data, "migrated", undefined, undefined, legacyId, name));
  }

  copy(id: string, materials: boolean, name?: NameChoice) {
    return this.serial("registration", () => this.serial(id, async () => {
      const entry = this.entry(id);
      await this.resync(entry);
      const document = this.ensureValid(entry);
      return this.initialize({ ...document, title: document.title + " - 副本" }, "copied",
        undefined, materials ? entry.link : undefined, undefined, name);
    }));
  }

  private checkNested(link: Link) {
    const parent = this.catalog.defaultFolder();
    if (parent && containsPath(link.directory, parent.directory)) {
      throw new FileProblem("此文件夹是默认保存位置或包含它，请先更改默认保存位置。");
    }
    if (this.catalog.list().some(other => other.bindingId !== link.bindingId &&
        containsPath(link.directory, other.directory))) {
      throw new FileProblem("此文件夹还包含其他已关联的简历，请先处理嵌套目录。");
    }
  }

  remove(id: string, trashDirectory?: string) {
    return this.serial("registration", () => this.serial(id, async () => {
      const entry = this.entry(id);
      await this.beforeDirectoryChange?.(id);
      if (trashDirectory !== undefined) {
        const { directory } = entry.link;
        // Renderer echoes the path shown at confirmation. Only use the verified
        // binding as the target, even if the user moved it under an open dialog.
        if (!this.trash || trashDirectory !== directory || containsPath(directory, this.root) ||
            containsPath(directory, this.database) || directory === dirname(directory)) {
          throw new FileProblem("该目录无法移至回收站，请检查路径或仅删除卡片。");
        }
        this.checkNested(entry.link);
        await verifyFolder(entry.link);
        this.stop(entry);
        try { await this.trash(directory); }
        catch (error) {
          this.listen(entry);
          if (error instanceof FileProblem) throw error;
          throw new FileProblem("无法移至系统回收站，卡片已保留。请检查权限或文件占用。");
        }
      }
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
      await this.beforeDirectoryChange?.(id);
      const link = { ...entry.link, ...folder, openedAt: now(), managed: 0 };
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

  private async commit(entry: Entry, document: NativeDocument, source: "manual" | "restored" | "agent",
                       stamp: string | null, name?: NameChoice, signal?: AbortSignal) {
    const next = checkedDocument({ ...document, title: name?.title ?? document.title, updatedAt: now() });
    const original = entry.link;
    let link = original;
    if (next.title !== entry.document?.title) {
      if (original.managed === null && typeof name?.manageFolder !== "boolean") {
        throw new NameRequired({ kind: "legacy-folder", title: next.title, directory: original.directory });
      }
      const managed = original.managed ?? Number(name?.manageFolder === true);
      const parent = managed ? dirname(original.directory) : null;
      await this.checkName(next.title, parent, name, original);
      const directory = parent ? join(parent, safeName(next.title)) : original.directory;
      if (directory !== original.directory || managed !== original.managed) link = { ...original, directory, managed };
    }
    if (source === "manual" && entry.document && sameDocument(entry.document, next)) return this.record(entry);

    const moving = link.directory !== original.directory;
    if (moving) {
      this.checkNested(original);
      await this.beforeDirectoryChange?.(original.bindingId);
      this.stop(entry);
    }
    let moved = false;
    try {
      if (moving) {
        await moveFolder(original, link.directory);
        moved = true;
        const detached = this.catalog.find(link.directory);
        if (detached && !detached.attached) this.catalog.releaseDetachedPath(detached.bindingId);
      }
      // Persist the new location before publishing the new title. On failure
      // the previous document remains intact and the folder is moved back.
      if (link !== original) this.catalog.put(link);
      entry.link = link;
      await writeDocument(official(link), next, stamp, link, signal);
    } catch (error) {
      if (moved) {
        try { await moveFolder(link, original.directory); }
        catch {
          entry.link = link;
          entry.revision = ++this.sequence;
          await this.sync(entry);
          this.notify(this.record(entry));
          throw new FileProblem("目录已改名，但无法写入简历或还原目录。请检查当前路径后重试。");
        }
      }
      entry.link = original;
      if (link !== original) this.catalog.put(original);
      throw error;
    } finally {
      if (moving) this.listen(entry);
    }
    this.observe(entry, next, source);
    return this.record(entry);
  }

  save(id: string, base: unknown, edited: unknown, name?: NameChoice) {
    const before = checkedDocument(base);
    const after = checkedDocument(edited);
    const save = () => this.serial(id, async () => {
      const entry = this.entry(id);
      await this.resync(entry);
      const latest = this.ensureValid(entry);
      const next = mergeEdit(before, after, latest);
      return this.commit(entry, next, "manual", entry.stamp!, name);
    });
    return before.title !== after.title || name?.title !== undefined ? this.serial("registration", save) : save();
  }

  agentTarget(bindingId: string): Promise<AgentTarget> {
    return this.serial(bindingId, async () => {
      if (this.closed) throw new FileProblem("简历服务已关闭。");
      const entry = this.entry(bindingId);
      await this.resync(entry);
      this.ensureValid(entry);
      const { directory, identity } = entry.link;
      return { bindingId, directory, identity };
    });
  }

  agentCommit({ bindingId, directory, identity }: AgentTarget, input: unknown, signal: AbortSignal,
              tool: "commit-resume" | "import-resume" = "commit-resume") {
    return this.serial(bindingId, async () => {
      signal.throwIfAborted();
      if (this.closed) throw new FileProblem("简历服务已关闭。");
      const entry = this.entry(bindingId);
      if (entry.link.directory !== directory || entry.link.identity !== identity) {
        throw new FileProblem("简历目录已变化，请在当前目录重新开始对话。");
      }
      // readCurrent rechecks the actual folder identity and the file stamp.
      // Never apply a tool call to the version that was current at launch.
      await this.resync(entry);
      signal.throwIfAborted();
      const latest = this.ensureValid(entry);
      let next: NativeDocument;
      try { next = tool === "import-resume" ? applyAgentImport(latest, input) : applyAgentEdit(latest, input); }
      catch (error) {
        throw new FileProblem((error as Error).message + "。请核对最新的 resume.json 和工具参数后重试。");
      }
      const changed = changedSections(latest, next);
      if (!changed.length) return { changedSections: changed, historySaved: true, changed: false };
      const saved = await this.commit(entry, next, "agent", entry.stamp!, undefined, signal);
      if (!this.closed) this.notify({ ...saved, agentSections: previewSections(latest, next, changed) });
      return { changedSections: changed, historySaved: saved.status === "ok", changed: true };
    });
  }

  restore(id: string, version: number, name?: NameChoice) {
    return this.serial("registration", () => this.serial(id, async () => {
      const entry = this.entry(id);
      const selected = this.version(id, version);
      await verifyFolder(entry.link);
      const stamp = await fileStamp(official(entry.link));
      await this.resync(entry);
      if (entry.status !== "damaged") this.ensureValid(entry);
      return this.commit(entry, selected, "restored", stamp, name);
    }));
  }

  path(id: string) { return this.entry(id).link.directory; }

  async directory(id: string) {
    const folder = this.entry(id).link;
    await verifyFolder(folder);
    return folder.directory;
  }

  // A picker can stay open while the binding moves. Queue the actual copy
  // alongside rename/remove and verify the original folder when it starts.
  withMaterialFolder<T>(id: string, operation: (directory: string) => Promise<T>) {
    const { directory, identity } = this.entry(id).link;
    return this.serial(id, async () => {
      const current = this.entry(id).link;
      if (current.directory !== directory || current.identity !== identity) {
        throw new FileProblem("简历目录已变化，请重新选择素材。");
      }
      await verifyFolder(current);
      return operation(directory);
    });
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
