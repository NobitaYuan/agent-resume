import { constants, type BigIntStats, type Dirent } from "node:fs";
import { copyFile, lstat, mkdir, opendir, readdir, realpath, rmdir, unlink } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { MaterialEntry } from "../bridge.cjs";
import { containsPath, FileProblem, pathExists } from "./files.cjs";

const order = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
const temporary = /^\.agentresume-[\da-f-]+\.tmp$/i;
const unsupported = "素材包含链接、特殊文件或不支持的文件名，请选择普通文件或文件夹。";

function validName(name: string) {
  if (!name || name === "." || name === ".." || /[\\/\0\r\n]/.test(name)) return false;
  // Win32 trims trailing spaces and dots and interprets ':' as an alternate stream.
  return process.platform !== "win32" || !/[:<>?"*|\x00-\x1f]|[. ]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name);
}

function entry(parent: string, name: string, folder: boolean): MaterialEntry {
  return { name, path: parent ? parent + "/" + name : name, kind: folder ? "folder" : "file" };
}

function visible(item: Dirent) {
  return (item.isDirectory() || item.isFile()) && validName(item.name) && !temporary.test(item.name);
}

function compare(a: MaterialEntry, b: MaterialEntry) {
  return a.kind === b.kind ? order.compare(a.path, b.path) : a.kind === "folder" ? -1 : 1;
}

async function regular(path: string) {
  const info = await lstat(path, { bigint: true });
  if (info.isSymbolicLink() || !(info.isDirectory() || info.isFile())) throw new FileProblem(unsupported);
  return info;
}

// The renderer only names descendants of a verified binding, using '/' on every OS.
// Check every component, including links that happen to point back inside the tree.
export async function materialPath(root: string, path: string): Promise<string> {
  if (!isAbsolute(root) || typeof path !== "string") throw new FileProblem("素材路径无效。");
  let current = root;
  if (!(await regular(root)).isDirectory()) throw new FileProblem("找不到简历目录。");
  if (path) {
    const parts = path.split("/");
    if (!parts.every(validName) || temporary.test(parts.at(-1)!)) throw new FileProblem("素材路径无效。");
    for (const part of parts) {
      current = join(current, part);
      await regular(current);
    }
  }
  if (relative(current, await realpath(current))) throw new FileProblem(unsupported);
  return current;
}

export async function verifyAttachments(root: string, paths: string[]) {
  if (!Array.isArray(paths)) throw new FileProblem("附件列表无效。");
  for (const path of paths) {
    if (!path || typeof path !== "string") throw new FileProblem("附件路径无效。");
    try { await materialPath(root, path); }
    catch { throw new FileProblem("无法访问附件「" + path + "」，请移除或重新选择。"); }
  }
}

export async function listMaterials(root: string, parent: string): Promise<MaterialEntry[]> {
  const folder = await materialPath(root, parent);
  const children = await readdir(folder, { withFileTypes: true });
  return children.filter(visible).map(item => entry(parent, item.name, item.isDirectory())).sort(compare);
}

// Search names only. A huge folder must not force a full recursive index or
// even materialize the entire directory listing on every composer keystroke.
export async function searchMaterials(root: string, query: string): Promise<MaterialEntry[]> {
  if (typeof query !== "string") throw new FileProblem("请输入素材名称。");
  const target = query.trim().replaceAll("\\", "/").toLowerCase();
  const queue = [""];
  const matches: MaterialEntry[] = [];
  let remaining = 5000;
  search: for (const parent of queue) {
    try {
      const directory = await opendir(await materialPath(root, parent));
      for await (const item of directory) {
        if (--remaining < 0) break search;
        if (!visible(item)) continue;
        const candidate = entry(parent, item.name, item.isDirectory());
        if (candidate.kind === "folder" && queue.length < 256) queue.push(candidate.path);
        if (candidate.path.toLowerCase().includes(target)) matches.push(candidate);
        if (matches.length === 40) break search;
      }
    } catch (error) {
      // Descendants can disappear or become inaccessible during an external edit.
      if (!parent) throw error;
    }
  }
  return matches.sort(compare);
}

interface Created {
  path: string;
  info: BigIntStats;
}

// A user or Agent may have added or replaced a file while the copy was in
// progress. Never recursively delete a directory to undo a failed import.
async function undoCopies(created: Created[]) {
  for (const { path, info } of created.reverse()) {
    try {
      const current = await regular(path);
      if (current.ino !== info.ino || current.dev !== info.dev || relative(path, await realpath(path))) continue;
      if (info.isDirectory()) await rmdir(path);
      else if (current.ctimeNs === info.ctimeNs) await unlink(path);
    } catch { /* Keep changed files and nonempty directories. */ }
  }
}

function copyName(name: string, folder: boolean, number: number) {
  if (number === 1) return name;
  const extension = folder ? "" : extname(name);
  return name.slice(0, name.length - extension.length) + " (" + number + ")" + extension;
}

async function copyNew(source: string, destination: string, folder: boolean, created: Created[], atRoot = false) {
  if (relative(destination, await realpath(destination))) throw new FileProblem(unsupported);
  const originalName = basename(source);
  if (!validName(originalName) || temporary.test(originalName)) throw new FileProblem(unsupported);
  let path: string;
  // Never occupy the formal file name, even if the current document is missing.
  const reserved = atRoot && originalName.toLowerCase() === "resume.json";
  for (let i = reserved ? 2 : 1; ; i++) {
    const name = copyName(originalName, folder, i);
    path = join(destination, name);
    if (await pathExists(path)) continue;
    try {
      if (folder) await mkdir(path);
      else await copyFile(source, path, constants.COPYFILE_EXCL);
      break;
    } catch (error) {
      // The pre-check also covers collisions with a different file type. The
      // exclusive operation itself arbitrates concurrent drops of the same name.
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  created.push({ path, info: await regular(path) });
  if (folder) {
    for (const name of await readdir(source)) {
      const child = join(source, name);
      const info = await regular(child);
      if (relative(child, await realpath(child))) throw new FileProblem(unsupported);
      await copyNew(child, path, info.isDirectory(), created);
    }
  }
  return path;
}

export async function addMaterials(root: string, parent: string, sources: string[]): Promise<MaterialEntry[]> {
  if (!Array.isArray(sources)) throw new FileProblem("请选择要添加的素材。");
  const destination = await materialPath(root, parent);
  if (!(await regular(destination)).isDirectory()) throw new FileProblem("请选择要放入素材的文件夹。");
  const result: MaterialEntry[] = [];
  const created: Created[] = [];
  try {
    for (const source of new Set(sources)) {
      if (typeof source !== "string" || !isAbsolute(source) || source.includes("\0")) {
        throw new FileProblem("请选择本机文件或文件夹。");
      }
      const path = resolve(source);
      const info = await regular(path);
      const actual = await realpath(path);
      if (containsPath(actual, root)) throw new FileProblem("不能把简历目录本身或它的上级目录添加为素材。");
      if (containsPath(root, path) || containsPath(root, actual)) {
        const inside = containsPath(root, path) ? path : actual;
        const local = relative(root, inside).split(sep).join("/");
        await materialPath(root, local);
        result.push({ path: local, name: basename(inside), kind: info.isDirectory() ? "folder" : "file" });
        continue;
      }
      const folder = info.isDirectory();
      const copied = await copyNew(actual, destination, folder, created, !parent);
      result.push(entry(parent, basename(copied), folder));
    }
    return result;
  } catch (error) {
    await undoCopies(created);
    throw error;
  }
}
