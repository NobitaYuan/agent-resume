import { BrowserWindow, dialog, type Session } from "electron";
import { randomUUID } from "node:crypto";
import { rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { DesktopPdf } from "../bridge.cjs";
import { appOrigin, pdfName } from "./paths.cjs";

function validPdf(input: unknown): input is DesktopPdf {
  if (!input || typeof input !== "object") return false;
  const { content, styles, margin, title } = input as DesktopPdf;
  return typeof title === "string" && typeof content === "string" && content.length > 0 &&
    typeof styles === "string" && content.length + styles.length < 32 * 1024 * 1024 &&
    Number.isFinite(margin) && margin >= 0 && margin < 390;
}

// Runs only in the disposable print view. User content stays data, never source code.
async function renderSnapshot(content: string, css: string) {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  const template = document.createElement("template");
  template.innerHTML = content;
  template.content.querySelectorAll("script,style,link,meta,base,object,iframe,embed").forEach(el => el.remove());
  document.body.append(template.content);
  const images = Array.from(document.images, image => {
    image.loading = "eager";
    return image.decode();
  });
  await Promise.all(images);
  document.body.getBoundingClientRect();
  await document.fonts.ready;
  if (Array.from(document.fonts).some(font => font.status === "error")) throw new Error("Font unavailable");
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

async function printSnapshot(view: BrowserWindow, pdf: DesktopPdf) {
  await view.loadURL(appOrigin + "/print");
  const css = pdf.styles + "\n@page { size: A4; margin: " + pdf.margin + "px; padding: 0; }";
  const args = JSON.stringify([pdf.content, css]);
  await view.webContents.executeJavaScript(`(${renderSnapshot.toString()})(...${args})`);
  return view.webContents.printToPDF({
    pageSize: "A4", preferCSSPageSize: true, printBackground: true, displayHeaderFooter: false,
  });
}

export async function savePdf(owner: BrowserWindow, session: Session, input: unknown) {
  if (!validPdf(input)) throw new Error("Invalid PDF request");
  const { canceled, filePath } = await dialog.showSaveDialog(owner, {
    defaultPath: pdfName(input.title),
    filters: [{ name: "PDF", extensions: ["pdf"] }],
  });
  if (canceled || !filePath) return "cancelled";
  if (!/\.pdf$/i.test(filePath)) throw new Error("Expected a PDF filename");

  const view = new BrowserWindow({
    parent: owner, show: false, width: 794, height: 1123,
    webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  view.webContents.on("will-navigate", event => event.preventDefault());
  let timeout: NodeJS.Timeout | undefined;
  try {
    const pdf = await Promise.race([
      printSnapshot(view, input),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("PDF timeout")), 30_000);
      }),
    ]);
    const temp = join(dirname(filePath), "." + randomUUID() + ".tmp");
    try {
      await writeFile(temp, pdf, { flag: "wx" });
      await rename(temp, filePath);
    } finally {
      await unlink(temp).catch(() => {});
    }
    return "saved";
  } finally {
    clearTimeout(timeout);
    if (!view.isDestroyed()) view.destroy();
  }
}
