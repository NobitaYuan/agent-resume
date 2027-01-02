import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { AgentState, DesktopAgent, DesktopBridge, FileRecord, ResumeFiles } from "../bridge.cjs";

async function agentCall<K extends Exclude<keyof DesktopAgent, "onChange">>(method: K, ...args: Parameters<DesktopAgent[K]>):
  Promise<Awaited<ReturnType<DesktopAgent[K]>>> {
  const result = await ipcRenderer.invoke("resume:agent", method, ...args);
  if (!result.ok) throw new Error(result.error);
  return result.value as Awaited<ReturnType<DesktopAgent[K]>>;
}

async function invoke<K extends keyof ResumeFiles>(method: K, ...args: Parameters<ResumeFiles[K]>):
  Promise<Awaited<ReturnType<ResumeFiles[K]>>> {
  const result = await ipcRenderer.invoke("resume:files", method, ...args);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

async function materialCall<T>(method: string, ...args: unknown[]): Promise<T> {
  const result = await ipcRenderer.invoke("resume:materials", method, ...args);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

function pathsOf(files: File[]) {
  if (!Array.isArray(files)) throw new Error("请从文件管理器选择素材。");
  const sources = Array.from(files, file => webUtils.getPathForFile(file));
  if (sources.some(path => !path)) throw new Error("请从文件管理器拖入本地文件或文件夹。");
  return sources;
}

const bridge: DesktopBridge = {
  materials: {
    stage: async files => materialCall("stage", pathsOf(files)),
    stageMarkdown: text => materialCall("stageMarkdown", text),
    choose: kind => materialCall("choose", kind),
    release: tokens => materialCall("release", tokens),
    place: (id, tokens) => materialCall("place", id, tokens),
    list: (id, parent) => materialCall("list", id, parent),
    search: (id, query) => materialCall("search", id, query),
    pick: (id, parent, kind) => materialCall("pick", id, parent, kind),
    async drop(id, parent, files) {
      return materialCall("drop", id, parent, pathsOf(files));
    },
    open: (id, path) => materialCall("open", id, path),
    reveal: (id, path) => materialCall("reveal", id, path),
    onChange(id, listener) {
      const receive = (_event: Electron.IpcRendererEvent, changed: string) => {
        if (id === changed) listener();
      };
      ipcRenderer.on("resume:materials-changed", receive);
      ipcRenderer.send("resume:materials-watch", id, true);
      return () => {
        ipcRenderer.removeListener("resume:materials-changed", receive);
        ipcRenderer.send("resume:materials-watch", id, false);
      };
    },
  },
  agent: {
    catalog: (...args) => agentCall("catalog", ...args),
    discover: () => agentCall("discover"),
    get: id => agentCall("get", id),
    newThread: (id, provider) => agentCall("newThread", id, provider),
    selectThread: (id, threadId) => agentCall("selectThread", id, threadId),
    externalChats: (...args) => agentCall("externalChats", ...args),
    importChat: (id, token) => agentCall("importChat", id, token),
    connect: (...args) => agentCall("connect", ...args),
    send: (...args) => agentCall("send", ...args),
    stop: (...args) => agentCall("stop", ...args),
    respond: (...args) => agentCall("respond", ...args),
    setModel: (...args) => agentCall("setModel", ...args),
    setOption: (...args) => agentCall("setOption", ...args),
    onChange(listener) {
      const receive = (_event: Electron.IpcRendererEvent, state: AgentState) => listener(state);
      ipcRenderer.on("resume:agent-changed", receive);
      return () => ipcRenderer.removeListener("resume:agent-changed", receive);
    },
  },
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
