import { app, ipcMain, type BrowserWindow } from "electron";
import { join } from "node:path";
import type { DesktopAgent } from "../bridge.cjs";
import { AgentHistory } from "./agent-history.cjs";
import { AgentImports } from "./agent-imports.cjs";
import { agentLifetime } from "./agent-lifetime.cjs";
import { readAgentCatalog } from "./agent-catalog.cjs";
import { adapterLaunch, discoverAgents } from "./agent-runtime.cjs";
import { AgentThreads } from "./agent-threads.cjs";
import { errorText, FileProblem } from "./files.cjs";
import type { ResumeLibrary } from "./library.cjs";
import { isAppPage } from "./paths.cjs";
import { verifyAttachments } from "./materials.cjs";

export function registerAgents(library: ResumeLibrary, getWindow: () => BrowserWindow | undefined, origin: string) {
  const history = new AgentHistory(join(app.getPath("userData"), "resumes.sqlite"));
  const workspaces = new Map<string, AgentThreads>();
  const imports = new AgentImports(library, history);
  const lifetime = agentLifetime(app, () => {
    imports.close();
    return Array.from(workspaces.values(), threads => threads.close());
  }, () => history.close());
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
    catalog: (provider, model) => readAgentCatalog(provider, model, lifetime.signal),
    discover: () => discoverAgents(),
    get: async id => workspace(id).view(),
    newThread: async (id, provider) => workspace(id).create(provider),
    selectThread: async (id, threadId) => workspace(id).select(threadId),
    externalChats: (id, query, cursor) => imports.list(id, query, cursor),
    importChat: async (id, token) => {
      const threadId = await imports.import(id, token);
      lifetime.signal.throwIfAborted();
      return workspace(id).imported(threadId);
    },
    connect: async (id, provider, fresh, threadId) => workspace(id).session(threadId).start(provider, undefined, fresh === true),
    send: async (id, provider, text, threadId, attachments, defaults) => {
      if (typeof text !== "string") throw new FileProblem("请输入消息。");
      const session = workspace(id).session(threadId);
      if (attachments === undefined) return session.start(provider, text, false, [], defaults);
      // Validate before accepting the draft, even if another thread becomes
      // active during this read. A failed preflight leaves the composer intact.
      return library.withMaterialFolder(id, async root => {
        await verifyAttachments(root, attachments);
        lifetime.signal.throwIfAborted();
        session.start(provider, text, false, [...new Set(attachments)], defaults);
      });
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
      return { ok: true, value: await lifetime.run(() => Reflect.apply(methods[method], methods, args)) };
    } catch (error) {
      return { ok: false, error: errorText(error) };
    }
  });
  return (id: string) => workspaces.get(id)?.beforeDirectoryChange();
}
