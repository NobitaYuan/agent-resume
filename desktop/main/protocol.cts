import { net, type Session } from "electron";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { appOrigin, assetPath, isAppPage } from "./paths.cjs";

const localOnly = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; " +
  "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:;";

function documentResponse(html: string, policy: string) {
  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": policy },
  });
}

export function restrictSession(ses: Session, devOrigin?: string) {
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
    ({ url }, callback) => {
      const request = new URL(url);
      callback({ cancel: !devOrigin || request.origin.replace(/^ws:/, "http:") !== devOrigin ||
        request.pathname.startsWith("/api/") });
    });
}

export async function serveClient(ses: Session, root: string, print: boolean) {
  const shell = print ? "" : await readFile(join(root, "_shell.html"), "utf8");
  // TanStack emits inline bootstrap scripts. Trust only the exact packaged contents.
  const hashes = Array.from(shell.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g), ([, script]) =>
    "'sha256-" + createHash("sha256").update(script).digest("base64") + "'").join(" ");
  ses.protocol.handle("agentresume", async request => {
    const url = new URL(request.url);
    if (request.method !== "GET") return new Response(null, { status: 405 });
    if (print && url.href === appOrigin + "/print") {
      return documentResponse("<!doctype html><meta charset=utf-8><body></body>", localOnly);
    }
    if (!print && isAppPage(url, appOrigin)) {
      return documentResponse(shell, localOnly + " connect-src 'self' data: blob:; worker-src 'self' blob:; script-src 'self' " + hashes);
    }
    const path = assetPath(root, url);
    if (!path) return new Response(null, { status: 404 });
    try {
      return await net.fetch(pathToFileURL(path).href);
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}
