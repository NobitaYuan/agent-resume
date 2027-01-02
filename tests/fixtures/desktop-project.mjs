import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";

// Playwright quotes each Electron argument on Windows. A trailing backslash
// can swallow the closing quote and merge the project and profile arguments.
export const project = resolve(fileURLToPath(new URL("../../", import.meta.url)));

export async function launchDesktop(options) {
  const app = await electron.launch(options);
  try {
    // In development Playwright can attach before the async main process
    // has registered IPC. Install test handlers only after the editor exists.
    await app.evaluate(({ app, BrowserWindow }) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Desktop editor did not open")), 15000);
      const prepare = win => {
        clearTimeout(timer);
        win.webContents.setBackgroundThrottling(false);
        win.show = () => {};
        win.hide();
        resolve();
      };
      const [editor] = BrowserWindow.getAllWindows();
      if (editor) prepare(editor);
      else app.once("browser-window-created", (_, win) => prepare(win));
    }));
    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}
