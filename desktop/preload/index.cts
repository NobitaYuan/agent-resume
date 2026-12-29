import { contextBridge, ipcRenderer } from "electron";
import type { DesktopBridge } from "../bridge.cjs";

const bridge: DesktopBridge = {
  exportPdf: (payload) => ipcRenderer.invoke("resume:export-pdf", payload),
};

contextBridge.exposeInMainWorld("agentResume", bridge);
