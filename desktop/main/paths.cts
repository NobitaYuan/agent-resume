import { resolve, sep } from "node:path";

export const appOrigin = "agentresume://local";
export const home = "/app/dashboard/resumes";

export function isAppPage(url: URL, origin: string) {
  // Node treats custom schemes as opaque origins. Compare the authority explicitly.
  return !url.username && !url.password && url.protocol + "//" + url.host === origin &&
    /^\/app\/(?:dashboard(?:\/(?:resumes|templates|settings))?|workbench\/[\w-]+)\/?$/.test(url.pathname);
}

export function assetPath(root: string, url: URL) {
  if (url.protocol !== "agentresume:" || url.host !== "local" || url.username || url.password) return;
  let path: string;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return;
  }
  if (/[\\:\0]/.test(path) || path.split("/").some(part => part === ".." || part === ".")) return;
  if (!/^\/(?:assets|fonts|images|template-snapshots)\/.+\.(?:m?js|css|woff2?|ttf|otf|png|jpe?g|svg|webp|avif|gif)$/.test(path)
      && !/^\/(?:(?:avatar|company|university|icon)\.png|logo\.svg|favicon\.ico)$/.test(path)) return;
  const target = resolve(root, "." + path);
  if (target.startsWith(root + sep)) return target;
}

export function pdfName(title: string) {
  const name = title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim().slice(0, 120)
    .replace(/\.pdf$/i, "").replace(/[. ]+$/, "");
  return !name || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name)
    ? "AgentResume.pdf" : name + ".pdf";
}
