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
    choose: () => invoke("choose"),
    open: token => invoke("open", token),
    refresh: id => invoke("refresh", id),
    create: (data, token) => invoke("create", data, token),
    importJson: (text, token) => invoke("importJson", text, token),
    migrate: (legacyId, data) => invoke("migrate", legacyId, data),
    pendingLegacy: ids => invoke("pendingLegacy", ids),
    copy: (id, materials) => invoke("copy", id, materials),
    save: (id, base, edited) => invoke("save", id, base, edited),
    reveal: id => invoke("reveal", id),
    remove: id => invoke("remove", id),
    relocate: id => invoke("relocate", id),
    versions: id => invoke("versions", id),
    version: (id, version) => invoke("version", id, version),
    restore: (id, version) => invoke("restore", id, version),
    exportJson: id => invoke("exportJson", id),
  },
  onResumeChange(listener) {
    const receive = (_event: Electron.IpcRendererEvent, record: FileRecord) => listener(record);
    ipcRenderer.on("resume:changed", receive);
    return () => ipcRenderer.removeListener("resume:changed", receive);
  },
};

contextBridge.exposeInMainWorld("agentResume", bridge);
