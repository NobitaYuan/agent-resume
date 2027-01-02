import { app, dialog, ipcMain, shell, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import { watch, type FSWatcher } from "node:fs";
import { lstat } from "node:fs/promises";
import { extname } from "node:path";
import { PendingMaterials } from "./pending-materials.cjs";
import type { DesktopMaterials } from "../bridge.cjs";
import { errorText, FileProblem } from "./files.cjs";
import type { ResumeLibrary } from "./library.cjs";
import { addMaterials, listMaterials, materialPath, searchMaterials } from "./materials.cjs";
import { isAppPage } from "./paths.cjs";

type Methods = Omit<DesktopMaterials, "onChange" | "drop" | "stage"> & {
  stage(paths: string[]): ReturnType<DesktopMaterials["stage"]>;
  drop(id: string, parent: string, paths: string[]): ReturnType<DesktopMaterials["drop"]>;
};

// Unknown types can be executable or shell shortcuts. Reveal them instead of
// launching arbitrary programs on behalf of a renderer.
const documents = new Set([
  ".pdf", ".doc", ".docx", ".ppt", ".pptx", ".xls", ".xlsx", ".odt", ".ods", ".odp",
  ".txt", ".md", ".markdown", ".rtf", ".csv", ".json", ".png", ".jpg", ".jpeg",
  ".webp", ".gif", ".bmp", ".heic", ".mp3", ".wav", ".m4a", ".mp4", ".mov",
]);

export function registerMaterials(library: ResumeLibrary, getWindow: () => BrowserWindow | undefined, origin: string) {
  function trusted(event: IpcMainEvent | IpcMainInvokeEvent) {
    const win = getWindow();
    return win && !win.isDestroyed() && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame &&
      isAppPage(new URL(win.webContents.getURL()), origin);
  }

  // There is one visible workbench. Only watch its tree while mounted.
  let active: { id: string; close: () => void; invalidate: () => void } | undefined;
  function subscribe(id: string, sender: Electron.WebContents) {
    let watcher: FSWatcher | undefined;
    let poll: NodeJS.Timeout | undefined;
    let timer: NodeJS.Timeout | undefined;
    const notify = () => {
      if (!sender.isDestroyed()) sender.send("resume:materials-changed", id);
    };
    const invalidate = () => {
      watcher?.close();
      watcher = undefined;
      if (!poll) poll = setInterval(notify, 2500);
      notify();
    };
    const close = () => {
      clearInterval(poll);
      clearTimeout(timer);
      watcher?.close();
      sender.removeListener("did-start-loading", close);
      sender.removeListener("destroyed", close);
      if (active?.close === close) active = undefined;
    };
    active = { id, close, invalidate };
    sender.once("did-start-loading", close);
    sender.once("destroyed", close);
    // Rebind only after pending directory operations have finished. On Linux
    // avoid a recursive JS watcher that might walk symlinked directories.
    void library.withMaterialFolder(id, async root => {
      if (active?.close !== close) return;
      if (process.platform === "linux") return invalidate();
      watcher = watch(root, { recursive: true }, () => {
        clearTimeout(timer);
        timer = setTimeout(notify, 150);
      });
      watcher.once("error", () => { if (active?.close === close) invalidate(); });
    }).catch(() => { if (active?.close === close) invalidate(); });
  }
  ipcMain.on("resume:materials-watch", (event, id, enabled) => {
    if (!trusted(event) || typeof id !== "string") return;
    if (enabled === true) {
      active?.close();
      subscribe(id, event.sender);
    } else if (active?.id === id) active.close();
  });
  app.once("will-quit", () => active?.close());

  // Only the editor owns picker grants. PDF and print windows have separate
  // lifetimes and must never affect an unsent draft.
  let owner: Electron.WebContents | undefined;
  let pending = new PendingMaterials();
  function bindEditor(sender: Electron.WebContents) {
    if (owner === sender) return;
    owner = sender;
    pending = new PendingMaterials();
    sender.on("did-navigate", () => {
      if (owner === sender) pending = new PendingMaterials();
    });
    sender.once("destroyed", () => {
      if (owner !== sender) return;
      owner = undefined;
      pending = new PendingMaterials();
    });
  }
  const methods: Methods = {
    stage: paths => pending.stage(paths),
    stageMarkdown: async text => pending.stageMarkdown(text),
    release: async tokens => pending.release(tokens),
    place: (id, tokens) => library.withMaterialFolder(id, root => pending.place(root, tokens)),
    async choose(kind) {
      const grants = pending;
      const document = kind === "document";
      const result = await dialog.showOpenDialog(getWindow()!, {
        title: document ? "选择 PDF 或 Markdown 简历" : "选择素材",
        properties: document ? ["openFile"] : [kind === "folder" ? "openDirectory" : "openFile", "multiSelections"],
        filters: document ? [{ name: "PDF / Markdown", extensions: ["pdf", "md", "markdown"] }] : [],
      });
      return result.canceled ? [] : grants.stage(result.filePaths);
    },
    list: async (id, parent) => listMaterials(await library.directory(id), parent),
    search: async (id, query) => searchMaterials(await library.directory(id), query),
    async pick(id, parent, kind) {
      const expected = await library.directory(id);
      const folder = kind === "folder";
      const result = await dialog.showOpenDialog(getWindow()!, {
        title: folder ? "添加素材文件夹" : "添加素材文件",
        properties: [folder ? "openDirectory" : "openFile", "multiSelections"],
      });
      if (result.canceled) return [];
      if (expected !== library.path(id)) throw new FileProblem("简历目录已变化，请重新选择素材。");
      return methods.drop(id, parent, result.filePaths);
    },
    drop: (id, parent, paths) => library.withMaterialFolder(id, root => addMaterials(root, parent, paths)),
    async open(id, path) {
      const target = await materialPath(await library.directory(id), path);
      if (!documents.has(extname(target).toLowerCase()) && !(await lstat(target)).isDirectory()) {
        shell.showItemInFolder(target);
        return;
      }
      if (await shell.openPath(target)) throw new FileProblem("无法打开该素材，请检查默认应用。");
    },
    async reveal(id, path) {
      if (!path) return methods.open(id, "");
      shell.showItemInFolder(await materialPath(await library.directory(id), path));
    },
  };
  ipcMain.handle("resume:materials", async (event, method: keyof Methods, ...args: unknown[]) => {
    try {
      if (!trusted(event) || typeof method !== "string" || !Object.hasOwn(methods, method)) {
        throw new FileProblem("不支持此操作。");
      }
      bindEditor(event.sender);
      return { ok: true, value: await Reflect.apply(methods[method], methods, args) };
    } catch (error) {
      return { ok: false, error: errorText(error) };
    }
  });
  return (id: string) => { if (active?.id === id) active.invalidate(); };
}
