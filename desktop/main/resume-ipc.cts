import { app, clipboard, dialog, ipcMain, shell, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import type { DirectoryChoice, ResumeFiles } from "../bridge.cjs";
import { containsPath, errorText, fileStamp, FileProblem, identify, official, parseDocument, readCurrent, type Folder } from "./files.cjs";
import { safeName } from "./folder-name.cjs";
import { NameRequired, ResumeLibrary } from "./library.cjs";
import { isAppPage } from "./paths.cjs";
import { registerAgents } from "./agent-ipc.cjs";
import { registerMaterials } from "./material-ipc.cjs";

export async function registerResumeFiles(getWindow: () => BrowserWindow | undefined, origin: string) {
  let beforeDirectoryChange: ReturnType<typeof registerAgents>;
  const library = new ResumeLibrary(join(app.getPath("userData"), "resumes.sqlite"), join(homedir(), "AgentResume"),
    record => getWindow()?.webContents.send("resume:changed", record),
    async directory => {
      const systemFolders = ["desktop", "documents", "downloads", "pictures", "music", "videos", "temp"] as const;
      if (containsPath(directory, homedir()) || containsPath(directory, app.getAppPath()) ||
          containsPath(directory, app.getPath("exe")) || containsPath(app.getPath("userData"), directory) ||
          systemFolders.some(key => {
            // Windows may not have provisioned every known folder in a new profile.
            let path: string;
            try { path = app.getPath(key); }
            catch { path = join(homedir(), key[0].toUpperCase() + key.slice(1)); }
            return !relative(directory, path);
          })) {
        throw new FileProblem("不能将系统目录或应用目录移至回收站，请仅删除卡片。");
      }
      await shell.trashItem(directory);
    }, id => beforeDirectoryChange(id));
  await library.start();
  const disconnect = registerAgents(library, getWindow, origin);
  const releaseWatch = registerMaterials(library, getWindow, origin);
  beforeDirectoryChange = id => {
    releaseWatch(id);
    return disconnect(id);
  };
  app.once("will-quit", () => library.close());

  // Only a native dialog can grant a directory. The renderer cannot supply a path.
  const choices = new Map<string, Folder>();
  const choice = (token: string) => {
    const folder = choices.get(token);
    if (!folder) throw new FileProblem("目录选择已失效，请重新选择。");
    return folder;
  };
  async function chooseFolder(title: string) {
    const result = await dialog.showOpenDialog(getWindow()!, {
      title, properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled || !result.filePaths[0] ? null : identify(result.filePaths[0]);
  }

  const methods: ResumeFiles = {
    list: async () => library.list(),
    defaultLocation: async () => library.defaultLocation(),
    setDefaultLocation: token => library.setDefaultLocation(token === null ? null : choice(token)),
    async choose(purpose): Promise<DirectoryChoice | null> {
      const title = purpose === "default" ? "选择默认保存位置" :
        purpose === "import" ? "选择导入位置" : "选择保存位置或已有简历文件夹";
      const folder = await chooseFolder(title);
      if (!folder) return null;
      const token = randomUUID();
      if (choices.size >= 32) choices.delete(choices.keys().next().value!);
      choices.set(token, folder);
      const base = { directory: folder.directory, token };
      // Only the new-resume dialog also offers to open an existing document.
      if (purpose !== "create") return { ...base, state: "parent" };
      try {
        if (!await fileStamp(official(folder)) && !library.isRegistered(folder.directory)) {
          return { ...base, state: "parent" };
        }
        const { document } = await readCurrent(folder);
        return { ...base, state: "existing", title: document.title };
      } catch (error) {
        return { ...base, state: "damaged", error: errorText(error) };
      }
    },
    open: token => library.open(choice(token)),
    refresh: id => library.refresh(id),
    create: (data, token, name) => library.create(data, "created", token === undefined ? undefined : choice(token), name),
    importJson: (text, token, name) => library.create(parseDocument(text), "imported", token === undefined ? undefined : choice(token), name),
    migrate: (legacyId, data, name) => library.migrate(legacyId, data, name),
    pendingLegacy: async ids => library.pendingLegacy(ids),
    copy: (id, materials, name) => library.copy(id, materials === true, name),
    save: (id, base, edited, name) => library.save(id, base, edited, name),
    async reveal(id) {
      if (await shell.openPath(await library.directory(id))) throw new FileProblem("无法显示所在文件夹。");
    },
    async copyPath(id) {
      clipboard.writeText(library.path(id));
    },
    remove: (id, trashDirectory) => library.remove(id, trashDirectory),
    async relocate(id) {
      const folder = await chooseFolder("选择已有简历文件夹");
      return folder ? library.relocate(id, folder) : null;
    },
    versions: async id => library.versions(id),
    version: async (id, version) => library.version(id, version),
    restore: (id, version, name) => library.restore(id, version, name),
    async exportJson(id) {
      const current = await library.refresh(id);
      if (current.status !== "ok") throw new FileProblem(current.error ?? "请先修复简历。");
      const title = (current.document as { title: string }).title;
      const result = await dialog.showSaveDialog(getWindow()!, {
        defaultPath: safeName(title) + ".json", filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (result.canceled || !result.filePath) return "cancelled";
      if (!/\.json$/i.test(result.filePath)) throw new FileProblem("请选择 .json 文件名。");
      await library.exportJson(id, result.filePath);
      return "saved";
    },
  };

  async function request(event: IpcMainInvokeEvent | IpcMainEvent, method: keyof ResumeFiles, args: unknown[], unloading = false) {
    try {
      const win = getWindow();
      if (!win || event.sender !== win.webContents || event.senderFrame !== event.sender.mainFrame ||
          !isAppPage(new URL(event.sender.getURL()), origin) || typeof method !== "string" ||
          !Object.hasOwn(methods, method)) throw new FileProblem("不支持此操作。");
      const value = await Reflect.apply(methods[method], methods, args);
      return { ok: true, value };
    } catch (error) {
      if (error instanceof NameRequired && !unloading) {
        return { ok: true, value: error.prompt };
      }
      return { ok: false, error: errorText(error) };
    }
  }

  ipcMain.handle("resume:files", (event, method, ...args) => request(event, method, args));
  // A renderer about to unload cannot wait on a promise. Only this last save
  // uses a synchronous reply; all normal edits go through the async queue.
  ipcMain.on("resume:before-unload", (event, ...args) => {
    void request(event, "save", args, true).then(result => { event.returnValue = result; });
  });
}
