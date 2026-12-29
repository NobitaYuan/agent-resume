import { randomUUID } from "node:crypto";
import { access, chmod, mkdtemp, rmdir } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitSchema, commitDescription } from "./agent-edit.cjs";
import { errorText, FileProblem } from "./files.cjs";

// Each session gets its own short-lived endpoint. No document path or
// binding ID from MCP is ever used to resolve a destination.
export async function openChannel(script: string, name: string, ready: (available: boolean) => void,
                                  commit: (args: unknown) => Promise<string>) {
  await access(script);
  const dir = process.platform === "win32" ? null : await mkdtemp(join(tmpdir(), "ar-"));
  const endpoint = dir ? join(dir, "mcp.sock") : "\\\\.\\pipe\\agentresume-" + randomUUID();
  const token = randomUUID();
  const clients = new Set<Socket>();
  const active = new Set<Socket>();
  let closed = false;
  const server = createServer(socket => {
    clients.add(socket);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      clients.delete(socket);
      if (active.delete(socket) && !closed && !active.size) ready(false);
    });
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", chunk => {
      buffer += chunk;
      if (buffer.length > 24 * 1024 * 1024) return socket.destroy();
      let pos;
      while ((pos = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, pos);
        buffer = buffer.slice(pos + 1);
        let req;
        try { req = JSON.parse(line); } catch { return socket.destroy(); }
        if (closed || req?.token !== token || req.id == null) return socket.destroy();
        const reply = (result: unknown) => {
          if (!closed && !socket.destroyed) socket.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\n");
        };
        if (req.method === "tools/list") {
          active.add(socket);
          ready(true);
          reply({ tools: [{ name: "commit-resume", description: commitDescription, inputSchema: commitSchema }] });
        } else {
          const finish = (text: string, isError: boolean) => reply({ isError, content: [{ type: "text", text }] });
          if (req.method !== "tools/call" || req.params?.name !== "commit-resume") {
            finish("此工具不可用。", true);
            continue;
          }
          void commit(req.params.arguments).then(text => finish(text, false), error => finish(errorText(error), true));
        }
      }
    });
  });
  const cleanup = () => { if (dir) void rmdir(dir).catch(() => {}); };
  const close = () => {
    if (closed) return;
    closed = true;
    for (const client of clients) client.destroy();
    server.close(cleanup);
  };
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(endpoint, resolve);
    });
    if (dir) await chmod(endpoint, 0o600);
    server.on("error", () => { close(); ready(false); });
  } catch {
    close();
    throw new FileProblem("简历提交工具无法启动。");
  }
  return {
    mcp: {
      name, command: process.execPath, args: [script, endpoint, name],
      env: [{ name: "ELECTRON_RUN_AS_NODE", value: "1" }, { name: "AGENTRESUME_CHANNEL", value: token }],
    },
    close,
  };
}
