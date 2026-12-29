import { app, dialog, ipcMain, shell, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DirectoryChoice, ResumeFiles } from "../bridge.cjs";
import { errorText, fileStamp, FileProblem, identify, official, parseDocument, readCurrent, safeName, type Folder } from "./files.cjs";
import { ResumeLibrary } from "./library.cjs";
import { isAppPage } from "./paths.cjs";

export async function registerResumeFiles(getWindow: () => BrowserWindow | undefined, origin: string) {
  const library = new ResumeLibrary(join(app.getPath("userData"), "resumes.sqlite"), join(homedir(), "AgentResume"),
    record => getWindow()?.webContents.send("resume:changed", record));
  await library.start();
  app.once("will-quit", () => library.close());

  // Only a native dialog can grant a directory. The renderer cannot supply a path.
  const choices = new Map<string, Folder>();
  const choice = (token: string) => {
    const folder = choices.get(token);
    if (!folder) throw new FileProblem("目录选择已失效，请重新选择。");
    return folder;
  };
  async function chooseFolder() {
    const result = await dialog.showOpenDialog(getWindow()!, {
      title: "选择简历文件夹", properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled || !result.filePaths[0] ? null : identify(result.filePaths[0]);
  }

  const methods: ResumeFiles = {
    list: async () => library.list(),
    async choose(): Promise<DirectoryChoice | null> {
      const folder = await chooseFolder();
      if (!folder) return null;
      const token = randomUUID();
      if (choices.size >= 32) choices.delete(choices.keys().next().value!);
      choices.set(token, folder);
      const base = { directory: folder.directory, token };
      try {
        if (!await fileStamp(official(folder)) && !library.isRegistered(folder.directory)) {
          return { ...base, state: "empty" };
        }
        const { document } = await readCurrent(folder);
        return { ...base, state: "existing", title: document.title };
      } catch (error) {
        return { ...base, state: "damaged", error: errorText(error) };
      }
    },
    open: token => library.open(choice(token)),
    refresh: id => library.refresh(id),
    create: (data, token) => library.create(data, "created", token === undefined ? undefined : choice(token)),
    importJson: (text, token) => library.create(parseDocument(text), "imported", token === undefined ? undefined : choice(token)),
    migrate: (legacyId, data) => library.migrate(legacyId, data),
    pendingLegacy: async ids => library.pendingLegacy(ids),
    copy: (id, materials) => library.copy(id, materials === true),
    save: (id, base, edited) => library.save(id, base, edited),
    async reveal(id) {
      if (await shell.openPath(await library.directory(id))) throw new FileProblem("无法显示所在文件夹。");
    },
    remove: id => library.remove(id),
    async relocate(id) {
      const folder = await chooseFolder();
      return folder ? library.relocate(id, folder) : null;
    },
    versions: async id => library.versions(id),
    version: async (id, version) => library.version(id, version),
    restore: (id, version) => library.restore(id, version),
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

  async function request(event: IpcMainInvokeEvent | IpcMainEvent, method: keyof ResumeFiles, args: unknown[]) {
    try {
      const win = getWindow();
      if (!win || event.sender !== win.webContents || event.senderFrame !== event.sender.mainFrame ||
          !isAppPage(new URL(event.sender.getURL()), origin) || typeof method !== "string" ||
          !Object.hasOwn(methods, method)) throw new FileProblem("不支持此操作。");
      const value = await Reflect.apply(methods[method], methods, args);
      return { ok: true, value };
    } catch (error) {
      return { ok: false, error: errorText(error) };
    }
  }

  ipcMain.handle("resume:files", (event, method, ...args) => request(event, method, args));
  // A renderer about to unload cannot wait on a promise. Only this last save
  // uses a synchronous reply; all normal edits go through the async queue.
  ipcMain.on("resume:before-unload", (event, ...args) => {
    void request(event, "save", args).then(result => { event.returnValue = result; });
  });
}
