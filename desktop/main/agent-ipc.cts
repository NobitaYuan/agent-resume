import { app, ipcMain, type BrowserWindow } from "electron";
import { join } from "node:path";
import type { DesktopAgent } from "../bridge.cjs";
import { AgentHistory } from "./agent-history.cjs";
import { adapterLaunch, discoverAgents } from "./agent-runtime.cjs";
import { AgentThreads } from "./agent-threads.cjs";
import { errorText, FileProblem } from "./files.cjs";
import type { ResumeLibrary } from "./library.cjs";
import { isAppPage } from "./paths.cjs";

export function registerAgents(library: ResumeLibrary, getWindow: () => BrowserWindow | undefined, origin: string) {
  const history = new AgentHistory(join(app.getPath("userData"), "resumes.sqlite"));
  const workspaces = new Map<string, AgentThreads>();
  const script = join(app.isPackaged ? process.resourcesPath : join(__dirname, ".."), "mcp", "agentresume.cjs");
  function workspace(id: string) {
    // Look up the trusted binding even when a detached session is still in memory.
    library.path(id);
    let current = workspaces.get(id);
    if (!current) {
      current = new AgentThreads(id, { history, library, launch: adapterLaunch, script,
        emit: state => {
          const win = getWindow();
          if (win && !win.isDestroyed()) win.webContents.send("resume:agent-changed", state);
        },
      });
      workspaces.set(id, current);
    }
    return current;
  }

  const methods: Omit<DesktopAgent, "onChange"> = {
    discover: () => discoverAgents(),
    get: async id => workspace(id).view(),
    newThread: async (id, provider) => workspace(id).create(provider),
    selectThread: async (id, threadId) => workspace(id).select(threadId),
    connect: async (id, provider, fresh, threadId) => workspace(id).session(threadId).start(provider, undefined, fresh === true),
    send: async (id, provider, text, threadId) => {
      if (typeof text !== "string") throw new FileProblem("请输入消息。");
      workspace(id).session(threadId).start(provider, text);
    },
    stop: async (id, threadId) => workspace(id).session(threadId).stop(),
    respond: async (id, permission, option, threadId) => workspace(id).session(threadId).respond(permission, option),
    setModel: async (id, model, threadId) => workspace(id).session(threadId).setModel(model),
    setOption: async (id, settingId, value, threadId) => workspace(id).session(threadId).setOption(settingId, value),
  };

  ipcMain.handle("resume:agent", async (event, method: keyof typeof methods, ...args: unknown[]) => {
    try {
      const win = getWindow();
      if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
          !isAppPage(new URL(win.webContents.getURL()), origin) || typeof method !== "string" ||
          !Object.hasOwn(methods, method)) throw new FileProblem("不支持此操作。");
      return { ok: true, value: await Reflect.apply(methods[method], methods, args) };
    } catch (error) {
      return { ok: false, error: errorText(error) };
    }
  });
  app.once("will-quit", event => {
    const closing = Array.from(workspaces.values(), threads => threads.close());
    history.close();
    if (!closing.length) return;
    event.preventDefault();
    void Promise.allSettled(closing).then(() => {
      // Quit only after Electron has unwound the cancelled will-quit event.
      setImmediate(() => app.quit());
    });
  });
  return (id: string) => workspaces.get(id)?.beforeDirectoryChange();
}
