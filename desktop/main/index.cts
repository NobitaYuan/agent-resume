import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session } from "electron";
import { join } from "node:path";
import { appOrigin, home, isAppPage } from "./paths.cjs";
import { restrictSession, serveClient } from "./protocol.cjs";
import { savePdf } from "./pdf.cjs";
import { registerResumeFiles } from "./resume-ipc.cjs";

app.setName("AgentResume");
app.setAppUserModelId("app.agentresume.desktop");
protocol.registerSchemesAsPrivileged([{
  scheme: "agentresume", privileges: { standard: true, secure: true, supportFetchAPI: true },
}]);

const devOrigin = !app.isPackaged && /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.AGENTRESUME_DEV_ORIGIN ?? "")
  ? process.env.AGENTRESUME_DEV_ORIGIN : undefined;
const origin = devOrigin ?? appOrigin;
let editor: BrowserWindow | undefined;

async function openEditor() {
  const window = new BrowserWindow({
    title: "AgentResume", width: 1440, height: 960, minWidth: 960, minHeight: 640,
    autoHideMenuBar: true, show: false,
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
    },
  });
  editor = window;
  window.on("page-title-updated", event => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, target) => {
    if (!isAppPage(new URL(target), origin)) event.preventDefault();
  });
  window.once("ready-to-show", () => window.show());
  window.on("closed", () => {
    editor = undefined;
    // A hidden PDF reader must not keep Agent tasks alive after the only
    // visible window closes. macOS keeps the application open by design.
    if (process.platform !== "darwin" && BrowserWindow.getAllWindows().length) app.quit();
  });
  await window.loadURL(origin + home);
}

async function start() {
  await app.whenReady();
  const client = app.isPackaged ? join(app.getAppPath(), "client") : join(__dirname, "../../renderer/client");
  restrictSession(session.defaultSession, devOrigin);
  if (!devOrigin) await serveClient(session.defaultSession, client, false);
  const printSession = session.fromPartition("printing");
  restrictSession(printSession);
  await serveClient(printSession, devOrigin ? join(app.getAppPath(), "public") : client, true);
  await registerResumeFiles(() => editor, origin);

  let printing = false;
  ipcMain.handle("resume:export-pdf", async (event, payload: unknown) => {
    if (!editor || event.sender !== editor.webContents || event.senderFrame !== event.sender.mainFrame ||
        !isAppPage(new URL(event.sender.getURL()), origin) || printing) {
      throw new Error("PDF export unavailable");
    }
    printing = true;
    try {
      return await savePdf(editor, printSession, payload);
    } catch {
      // Avoid logging file paths, resume content or system dialog details.
      throw new Error("Local PDF export failed");
    } finally {
      printing = false;
    }
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === "darwin" ? [{ role: "appMenu" as const }] : []),
    { role: "editMenu" },
    { label: "View", submenu: [{ role: "reload" }, { role: "togglefullscreen" }] },
  ]));
  await openEditor();
  app.on("activate", () => { if (!editor) void openEditor(); });
}

app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
start().catch(() => {
  dialog.showErrorBox("AgentResume", app.isPackaged ? "无法加载应用资源，请检查应用文件是否完整。" :
    "无法加载编辑器，请先运行 pnpm desktop:build 或使用 pnpm desktop:dev。");
  app.exit(1);
});
