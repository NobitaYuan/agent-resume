import { randomUUID } from "node:crypto";
import { lstat, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import type { StagedMaterial } from "../bridge.cjs";
import { FileProblem } from "./files.cjs";
import { addMaterials } from "./materials.cjs";

async function inspect(source: string) {
  if (typeof source !== "string" || !isAbsolute(source)) throw new FileProblem("请选择本地素材。");
  const info = await lstat(source, { bigint: true });
  if (!info.isFile() && !info.isDirectory()) throw new FileProblem("请拖入普通文件或文件夹。");
  return { source, identity: info.dev + ":" + info.ino, folder: info.isDirectory() };
}

// The dashboard has no resume yet. Hold only in-memory grants from the
// system picker/preload. No directory, material copy or upload until Send.
export class PendingMaterials {
  private entries = new Map<string, Awaited<ReturnType<typeof inspect>>>();
  private notes = new Map<string, string>();
  private placing = new Set<string>();

  stageMarkdown(text: string): StagedMaterial {
    if (typeof text !== "string" || !text.trim()) throw new FileProblem("请先粘贴 Markdown 正文。");
    if (text.length > 30000 || Buffer.byteLength(text) > 128 * 1024) {
      throw new FileProblem("Markdown 内容过长，请精简到 3 万字以内。");
    }
    const token = randomUUID();
    this.notes.set(token, text);
    return { token, name: "简历原文.md", kind: "file" };
  }

  async stage(paths: string[]): Promise<StagedMaterial[]> {
    if (!Array.isArray(paths)) throw new FileProblem("请选择要添加的文件。");
    const items = await Promise.all(Array.from(new Set(paths), inspect));
    return items.map(item => {
      const token = randomUUID();
      this.entries.set(token, item);
      return { token, name: basename(item.source), kind: item.folder ? "folder" : "file" };
    });
  }

  release(tokens: string[]) {
    if (Array.isArray(tokens)) for (const token of tokens) {
      this.entries.delete(token);
      this.notes.delete(token);
    }
  }

  async place(root: string, tokens: string[]) {
    if (!Array.isArray(tokens) || new Set(tokens).size !== tokens.length) throw new FileProblem("无效的附件列表。");
    // Different resume bindings have independent write queues. Claim all
    // grants before the first await so a second submission can't reuse them.
    if (tokens.some(token => this.placing.has(token))) throw new FileProblem("正在添加这些附件，请勿重复提交。");
    for (const token of tokens) this.placing.add(token);
    try {
      const placed = await this.copy(root, tokens);
      this.release(tokens);
      return placed;
    } finally {
      for (const token of tokens) this.placing.delete(token);
    }
  }

  private async copy(root: string, tokens: string[]) {
    const note = tokens.length === 1 && this.notes.get(tokens[0]);
    if (note) {
      for (let index = 1; ; index++) {
        const name = index === 1 ? "简历原文.md" : "简历原文 (" + index + ").md";
        try {
          await writeFile(join(root, name), note, { flag: "wx", encoding: "utf8" });
          return [{ name, path: name, kind: "file" as const }];
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
      }
    }
    const sources = await Promise.all(tokens.map(async token => {
      const entry = this.entries.get(token);
      if (!entry || (await inspect(entry.source)).identity !== entry.identity) {
        throw new FileProblem("附件已被替换或选择已失效，请重新选择。");
      }
      return entry.source;
    }));
    return addMaterials(root, "", sources);
  }
}
