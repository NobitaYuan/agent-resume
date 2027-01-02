import { open, readFile, stat } from "node:fs/promises";
import { dirname, extname, join, sep } from "node:path";
import { errorText, FileProblem } from "./files.cjs";
import { materialPath } from "./materials.cjs";

type ReadOptions = { startPage?: number; endPage?: number; format?: "text" | "image"; signal?: AbortSignal };
type PdfJs = typeof import("pdfjs-dist");
export type DocumentPage = { text: string; jpeg: string };
type Extraction = { text: string } | DocumentPage | { error: string };

// Match the existing Markdown and PDF import limits. The desktop main process
// must not load the web app's configuration dependency graph.
const markdownLimit = 128 * 1024;
const pdfLimit = 20 * 1024 * 1024;

async function readSource(root: string, path: string, pdf: boolean) {
  const source = await materialPath(root, path);
  const file = await open(source, "r");
  try {
    const info = await file.stat({ bigint: true });
    if (!info.isFile()) throw new FileProblem("请选择 PDF 或 Markdown 文件。");
    if (info.size > (pdf ? pdfLimit : markdownLimit)) {
      throw new FileProblem(pdf ? "PDF 文件不能超过 20 MB。" : "Markdown 文件不能超过 128 KB。");
    }
    // Revalidate the opened handle before reading, including parent links.
    const current = await stat(await materialPath(root, path), { bigint: true });
    if (info.ino !== current.ino || info.dev !== current.dev) throw new FileProblem("素材已变更，请重新读取。");
    const bytes = new Uint8Array(Number(info.size));
    const result = await file.read(bytes);
    const after = await file.stat({ bigint: true });
    if (result.bytesRead !== bytes.length || info.size !== after.size || info.mtimeNs !== after.mtimeNs) {
      throw new FileProblem("素材已变更，请重新读取。");
    }
    return bytes;
  } finally {
    await file.close();
  }
}

function markdown(bytes: Uint8Array) {
  let source: string;
  try { source = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new FileProblem("Markdown 编码无效，请另存为 UTF-8 后重试。"); }
  if (!source.trim()) throw new FileProblem("Markdown 文件没有可读取的正文。");
  if (source.length > 30_000) throw new FileProblem("Markdown 正文不能超过 30000 个字符。");
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/.test(source)) {
    throw new FileProblem("Markdown 含有无效字符，请检查原文。");
  }
  return source;
}

// This function is shared by the isolated PDF view and Node tests. Keep it
// self-contained so that no Node or Electron capabilities enter the view.
async function extractPdf(pdf: PdfJs, data: Uint8Array, assets: string, start: number, end: number | undefined,
                          image: boolean): Promise<Extraction> {
  const browser = typeof window !== "undefined";
  if (browser) pdf.GlobalWorkerOptions.workerSrc = assets + "build/pdf.worker.min.mjs";
  const task = pdf.getDocument({
    data, isEvalSupported: false, useWasm: false, stopAtErrors: true, verbosity: 0,
    cMapUrl: assets + "cmaps/", cMapPacked: true, standardFontDataUrl: assets + "standard_fonts/",
    useWorkerFetch: browser,
  });
  try {
    const doc = await task.promise;
    const last = end ?? (image ? start : doc.numPages);
    if (start > doc.numPages || last > doc.numPages) return { error: "PDF 共 " + doc.numPages + " 页，请检查指定的页码。" };
    if (image) {
      if (!browser) return { error: "请在桌面版中读取 PDF 页图。" };
      const page = await doc.getPage(start);
      const canvas = document.createElement("canvas");
      try {
        // Bound both the memory used for rasterization and the size of the
        // image handed to the model. Do not write intermediate files.
        const { width, height } = page.getViewport({ scale: 1 });
        const scale = Math.min(3, 1800 / Math.max(width, height));
        const viewport = page.getViewport({ scale });
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvas, viewport, background: "white" }).promise;
        const data = canvas.toDataURL("image/jpeg", 0.9);
        if (!data.startsWith("data:image/jpeg;base64,")) return { error: "无法生成 PDF 页图，请更换文件。" };
        return { text: "第 " + start + " 页（共 " + doc.numPages + " 页）", jpeg: data.slice(data.indexOf(",") + 1) };
      } finally {
        canvas.width = canvas.height = 0;
        page.cleanup();
      }
    }
    if (last - start >= 10) return { error: "PDF 共 " + doc.numPages + " 页，每次最多读取 10 页，请指定页码范围分段读取。" };
    const sections: string[] = [];
    const empty: number[] = [];
    let total = 0;
    for (let number = start; number <= last; number++) {
      const page = await doc.getPage(number);
      try {
        const { items } = await page.getTextContent();
        const text = items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "").join("");
        if (!text.trim()) empty.push(number);
        total += new TextEncoder().encode(text).length;
        if (total > 16 * 1024 * 1024) return { error: "PDF 文本过长，请缩小读取页码范围。" };
        sections.push("第 " + number + " 页（共 " + doc.numPages + " 页）\n" + text);
      } finally { page.cleanup(); }
    }
    if (empty.length) {
      return { error: "PDF 第 " + empty.join("、") + " 页未提取到文字，可能是扫描件或空白页。支持看图时用 format=image 和 startPage 逐页核对，否则请提供可复制文字的 PDF 或 Markdown。" };
    }
    return { text: sections.join("\n\n") };
  } catch (error) {
    return { error: error instanceof Error && error.name === "PasswordException"
      ? "PDF 需要密码，请提供未加密的版本。" : "无法解析 PDF，请检查文件是否损坏。" };
  } finally { await task.destroy(); }
}

const origin = "agentresume://pdf-reader/";
let readerSession: Electron.Session | undefined;

async function readPdf(bytes: Uint8Array, start: number, end: number | undefined, image: boolean, signal?: AbortSignal): Promise<Extraction> {
  if (process.type !== "browser") {
    const pdf = await import("pdfjs-dist/legacy/build/pdf.mjs");
    return extractPdf(pdf, bytes, dirname(require.resolve("pdfjs-dist/package.json")) + sep, start, end, image);
  }
  const { app, BrowserWindow, session } = await import("electron");
  const { restrictSession } = await import("./protocol.cjs");
  signal?.throwIfAborted();
  if (!readerSession) {
    const root = app.isPackaged ? join(process.resourcesPath, "pdfjs") : dirname(require.resolve("pdfjs-dist/package.json"));
    readerSession = session.fromPartition("pdf-reader", { cache: false });
    restrictSession(readerSession);
    readerSession.protocol.handle("agentresume", async request => {
      if (request.url === origin) return new Response("<!doctype html><meta charset=utf-8>", { headers: {
        "Content-Type": "text/html",
        "Content-Security-Policy": "default-src 'none'; script-src 'self'; worker-src 'self' blob:; connect-src 'self'; font-src 'self' blob: data:",
      } });
      const path = request.url.slice(origin.length);
      if (!request.url.startsWith(origin) ||
          !/^(?:build\/pdf(?:\.worker)?\.min\.mjs|(?:cmaps|standard_fonts)\/[\w.-]+\.(?:bcmap|pfb|ttf))$/.test(path)) {
        return new Response(null, { status: 404 });
      }
      const mime = path.endsWith(".mjs") ? "text/javascript" : "application/octet-stream";
      return new Response(await readFile(join(root, path)), { headers: { "Content-Type": mime } });
    });
  }
  const view = new BrowserWindow({
    show: false, webPreferences: { session: readerSession, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  view.webContents.on("will-navigate", event => event.preventDefault());
  const timeout = AbortSignal.timeout(30_000);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const parse = async (): Promise<Extraction> => {
      await view.loadURL(origin);
      const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
      const args = JSON.stringify([origin, start, end, image]);
      return view.webContents.executeJavaScript(
        "import('/build/pdf.min.mjs').then(pdf => (" + extractPdf.toString() + ")(pdf, Uint8Array.fromBase64('" +
        data + "'), ..." + args + "))");
    };
    return await Promise.race([
      parse(),
      new Promise<never>((_, reject) => {
        const cancel = () => reject(new FileProblem(signal?.aborted
          ? "已停止读取 PDF。" : "读取 PDF 超时，请缩小读取页码范围。"));
        if (stop.aborted) cancel();
        else stop.onabort = cancel;
      }),
    ]);
  } catch (error) {
    if (error instanceof FileProblem) throw error;
    throw new FileProblem("无法启动本地 PDF 阅读器，请检查应用安装。");
  } finally {
    stop.onabort = null;
    if (!view.isDestroyed()) view.destroy();
  }
}

export async function readDocument(root: string, path: string, options: ReadOptions = {}): Promise<string | DocumentPage> {
  if (!path || typeof path !== "string") throw new FileProblem("请指定素材的相对路径。");
  const pdf = extname(path).toLowerCase() === ".pdf";
  if (!pdf && !/\.(?:md|markdown)$/i.test(path)) throw new FileProblem("只支持 PDF 或 Markdown 文件。");
  if (!options || typeof options !== "object" || Array.isArray(options)) throw new FileProblem("页码参数无效。");
  const { startPage = 1, endPage, format = "text", signal } = options;
  if (format !== "text" && format !== "image") throw new FileProblem("读取格式只能为 text 或 image。");
  if (!pdf && format === "image") throw new FileProblem("只有 PDF 支持读取页图。");
  if (!pdf && (options.startPage !== undefined || endPage !== undefined)) throw new FileProblem("只有 PDF 支持指定页码。");
  if (!Number.isSafeInteger(startPage) || startPage < 1 ||
      (endPage !== undefined && (!Number.isSafeInteger(endPage) || endPage < startPage))) {
    throw new FileProblem("页码必须是从 1 开始的整数，结束页不能早于起始页。");
  }
  if (format === "image" && endPage !== undefined && startPage !== endPage) {
    throw new FileProblem("每次只能读取一张 PDF 页图，请用 startPage 指定页码。");
  }
  signal?.throwIfAborted();
  const bytes = await readSource(root, path, pdf).catch(error => { throw new FileProblem(errorText(error)); });
  signal?.throwIfAborted();
  if (!pdf) return markdown(bytes);
  if (!bytes.byteLength) throw new FileProblem("PDF 文件为空。");
  const result = await readPdf(bytes, startPage, endPage, format === "image", signal);
  if ("error" in result) throw new FileProblem(result.error);
  return "jpeg" in result ? result : result.text;
}
