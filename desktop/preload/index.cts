import { contextBridge, ipcRenderer } from "electron";
import type { DesktopBridge, FileRecord, ResumeFiles } from "../bridge.cjs";

async function invoke<K extends keyof ResumeFiles>(method: K, ...args: Parameters<ResumeFiles[K]>):
  Promise<Awaited<ReturnType<ResumeFiles[K]>>> {
  const result = await ipcRenderer.invoke("resume:files", method, ...args);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

const bridge: DesktopBridge = {
  exportPdf: (payload) => ipcRenderer.invoke("resume:export-pdf", payload),
  saveBeforeUnload(id, base, edited) {
    const result = ipcRenderer.sendSync("resume:before-unload", id, base, edited);
    if (!result.ok) throw new Error(result.error);
    return result.value;
  },
  resumes: {
    list: () => invoke("list"),
    defaultLocation: () => invoke("defaultLocation"),
    setDefaultLocation: token => invoke("setDefaultLocation", token),
    choose: purpose => invoke("choose", purpose),
    open: token => invoke("open", token),
    refresh: id => invoke("refresh", id),
    create: (data, token, name) => invoke("create", data, token, name),
    importJson: (text, token, name) => invoke("importJson", text, token, name),
    migrate: (legacyId, data, name) => invoke("migrate", legacyId, data, name),
    pendingLegacy: ids => invoke("pendingLegacy", ids),
    copy: (id, materials, name) => invoke("copy", id, materials, name),
    save: (id, base, edited, name) => invoke("save", id, base, edited, name),
    reveal: id => invoke("reveal", id),
    copyPath: id => invoke("copyPath", id),
    remove: (id, trashDirectory) => invoke("remove", id, trashDirectory),
    relocate: id => invoke("relocate", id),
    versions: id => invoke("versions", id),
    version: (id, version) => invoke("version", id, version),
    restore: (id, version, name) => invoke("restore", id, version, name),
    exportJson: id => invoke("exportJson", id),
  },
  onResumeChange(listener) {
    const receive = (_event: Electron.IpcRendererEvent, record: FileRecord) => listener(record);
    ipcRenderer.on("resume:changed", receive);
    return () => ipcRenderer.removeListener("resume:changed", receive);
  },
};

contextBridge.exposeInMainWorld("agentResume", bridge);
