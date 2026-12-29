import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, link, lstat, mkdir, open, readdir, readFile, realpath, rename, stat, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { normalizeDocument, type NativeDocument } from "./document.cjs";
import { safeName } from "./folder-name.cjs";
import type { Binding } from "../bridge.cjs";

export class FileProblem extends Error {
  constructor(message: string, readonly status: Binding["status"] = "unavailable") { super(message); }
}

export function errorText(error: unknown) {
  if (error instanceof FileProblem) return error.message;
  switch ((error as NodeJS.ErrnoException)?.code) {
    case "ENOSPC": return "磁盘空间不足，请释放空间后重试。";
    case "EBUSY": return "文件被占用，请关闭占用它的程序后重试。";
    case "EACCES": case "EPERM": case "EROFS": return "无法访问文件，请检查权限或文件占用后重试。";
    case "EEXIST": return "该位置已有文件，请重新选择保存位置。";
    case "ENOENT": return "找不到文件或目录，请检查位置后重试。";
    case "ERR_SQLITE_ERROR": return "无法更新本机记录，请检查磁盘空间和应用数据目录权限。";
    default: return "简历操作失败，请检查文件和目录后重试。";
  }
}

export interface Folder { directory: string; identity: string }

export async function identify(path: string): Promise<Folder> {
  try {
    const directory = await realpath(path);
    const info = await stat(directory, { bigint: true });
    if (!info.isDirectory()) throw new FileProblem("请选择一个文件夹。", "missing");
    return { directory, identity: info.dev + ":" + info.ino };
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) {
      throw new FileProblem("找不到文件夹，请重新定位。", "missing");
    }
    throw error;
  }
}

export async function verifyFolder(folder: Folder) {
  const current = await identify(folder.directory);
  if (current.identity !== folder.identity || relative(current.directory, folder.directory)) {
    throw new FileProblem("原文件夹已被替换，请重新定位。", "missing");
  }
}

export function containsPath(parent: string, path: string) {
  const rest = relative(parent, path);
  return !isAbsolute(rest) && rest !== ".." && !rest.startsWith(".." + sep);
}

export async function pathExists(path: string) {
  try { await lstat(path); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function newFolder(parent: Folder, title: string) {
  await verifyFolder(parent);
  const path = join(parent.directory, safeName(title));
  await mkdir(path);
  const folder = await identify(path);
  await verifyFolder(parent);
  if (relative(path, folder.directory)) throw new FileProblem("新建文件夹的位置已变化，请重新选择保存位置。");
  return folder;
}

export async function moveFolder(folder: Folder, destination: string) {
  await verifyFolder(folder);
  if (relative(dirname(folder.directory), dirname(destination))) throw new FileProblem("只能在当前目录内改名。");
  if (relative(folder.directory, destination) && await pathExists(destination)) {
    throw new FileProblem("目标文件夹已存在，请使用其他名称。");
  }
  await rename(folder.directory, destination);
}

export function parseDocument(text: string) {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new FileProblem("resume.json 的 JSON 格式有误，请修复文件或从历史版本恢复。", "damaged");
  }
  return checkedDocument(raw);
}

export function checkedDocument(value: unknown) {
  try { return normalizeDocument(value); }
  catch (error) { throw new FileProblem((error as Error).message, "damaged"); }
}

export const official = (folder: Folder) => join(folder.directory, "resume.json");

// Destructive replacement is permitted only for a regular file in the bound folder.
export async function fileStamp(path: string): Promise<string | null> {
  try {
    const info = await lstat(path, { bigint: true });
    if (!info.isFile() || info.isSymbolicLink()) throw new FileProblem("正式文件必须是普通文件，不能为目录或链接。", "damaged");
    return [info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function readCurrent(folder: Folder) {
  await verifyFolder(folder);
  const path = official(folder);
  const stamp = await fileStamp(path);
  if (!stamp) throw new FileProblem("找不到 resume.json，请检查文件或从历史版本恢复。", "damaged");
  const text = await readFile(path, "utf8");
  if (await fileStamp(path) !== stamp) throw new FileProblem("文件正在被其他程序写入，请重试。");
  return { document: parseDocument(text), stamp };
}

export async function writeDocument(path: string, doc: NativeDocument, previous: string | null, folder?: Folder,
                                    signal?: AbortSignal) {
  signal?.throwIfAborted();
  const temp = join(dirname(path), ".agentresume-" + randomUUID() + ".tmp");
  const handle = await open(temp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(doc, null, 2) + "\n", "utf8");
      await handle.sync();
    } finally { await handle.close(); }
    if (folder) await verifyFolder(folder);
    if (previous === null) {
      signal?.throwIfAborted();
      // Publish a new file exclusively. A concurrently created original must win.
      try { await link(temp, path); }
      catch (error) {
        if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        signal?.throwIfAborted();
        await copyFile(temp, path, constants.COPYFILE_EXCL);
      }
    } else {
      if (await fileStamp(path) !== previous) throw new FileProblem("磁盘文件已变化，请重试以应用最新编辑。");
      // Once rename starts, the result must be observed even if the caller cancels.
      signal?.throwIfAborted();
      await rename(temp, path);
    }
  } finally { await unlink(temp).catch(() => {}); }
}

export async function copyMaterials(source: Folder, destination: Folder) {
  if (containsPath(source.directory, destination.directory)) {
    throw new FileProblem("复制目标不能在原简历目录内。");
  }
  await verifyFolder(source);
  async function visit(from: string, to: string) {
    for (const entry of await readdir(from, { withFileTypes: true })) {
      const path = join(from, entry.name);
      if (from === source.directory && (relative(path, official(source)) === "" ||
          /^\.agentresume-[\da-f-]+\.tmp$/.test(entry.name))) continue;
      const target = join(to, basename(path));
      if (entry.isDirectory()) {
        await mkdir(target);
        await visit(path, target);
      } else if (entry.isFile()) {
        await copyFile(path, target, constants.COPYFILE_EXCL);
      } else throw new FileProblem("素材包含链接或特殊文件，无法安全复制。可选择仅复制简历。");
    }
  }
  await visit(source.directory, destination.directory);
}
