import { spawn } from "node:child_process";
import { join } from "node:path";
import type { AgentProvider } from "../bridge.cjs";
import { fields, type Fields } from "./agent-protocol.cjs";
import { AgentFailure, rpcFailure } from "./agent-errors.cjs";

export type AdapterLaunch = {
  command: string; args: string[]; env: NodeJS.ProcessEnv; protocol: "acp" | "codex";
};
type CallId = string | number;
export const resolvedByServer = Symbol("resolvedByServer");

// A CLI can have its own subprocesses. Give the adapter a chance to finish
// on EOF first, then only terminate the tree belonging to this exact launch.
function terminate(child: ReturnType<typeof spawn>) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    const executable = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
    const kill = spawn(executable, ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    kill.once("error", () => child.kill());
    kill.once("exit", code => { if (code) child.kill(); });
  } else {
    // detached starts a separate process group on POSIX.
    try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill(); }
  }
}

type Callbacks = {
  notification: (method: string, params: Fields) => void;
  request: (method: string, params: Fields, id: CallId) => Promise<Fields | typeof resolvedByServer | undefined>;
  disconnected: (error: AgentFailure) => void;
};

// One peer per open native session. App Server uses JSONL without a jsonrpc
// field. Both protocols have independent client and server request IDs.
export function startRpc(provider: AgentProvider, launch: AdapterLaunch, cwd: string, events: Callbacks) {
  const native = launch.protocol === "codex";
  const child = spawn(launch.command, launch.args, {
    cwd, env: launch.env, windowsHide: true, shell: false, detached: process.platform !== "win32", stdio: "pipe",
  });
  const pending = new Map<number, {
    method: string; timer: NodeJS.Timeout;
    resolve: (result: Fields) => void; reject: (error: Error) => void;
  }>();
  const exited = new Promise<void>(resolve => child.once("close", () => resolve()));
  let sequence = 0;
  let closed = false;
  let buffer = "";
  const send = (message: Fields) => {
    if (!closed) child.stdin.write(JSON.stringify(native ? message : { jsonrpc: "2.0", ...message }) + "\n");
  };
  function close(reason?: AgentFailure) {
    if (closed) return;
    closed = true;
    for (const call of pending.values()) {
      clearTimeout(call.timer);
      call.reject(reason ?? new AgentFailure("会话已停止。"));
    }
    pending.clear();
    child.stdin.end();
    const timeout = setTimeout(() => terminate(child), 2000);
    timeout.unref();
    child.once("exit", () => clearTimeout(timeout));
    if (reason) events.disconnected(reason);
  }
  function call(method: string, params: Fields, ms = 90000) {
    return new Promise<Fields>((resolve, reject) => {
      if (closed) return reject(new AgentFailure("连接已关闭，请重新连接。"));
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new AgentFailure("Agent 响应超时，请检查连接后重试。"));
      }, ms);
      timer.unref();
      pending.set(id, { method, timer, resolve, reject });
      send({ id, method, params });
    });
  }
  function notify(method: string, params?: Fields) { send({ method, params }); }
  async function respond(id: CallId, method: string, params: Fields) {
    try {
      const result = await events.request(method, params, id);
      if (result === resolvedByServer) return;
      if (result) send({ id, result });
      else send({ id, error: { code: -32601, message: "Unsupported client method" } });
    } catch {
      send({ id, error: { code: -32603, message: "Client request failed" } });
    }
  }
  function receive(message: unknown) {
    if (!fields(message) || (!native && message.jsonrpc !== "2.0")) throw new Error("Invalid RPC packet");
    const { id, method, params } = message;
    if (typeof method === "string") {
      if (id == null) {
        if (fields(params)) events.notification(method, params);
      } else if (typeof id === "number" || typeof id === "string") {
        void respond(id, method, fields(params) ? params : {});
      }
      return;
    }
    if (typeof id !== "number") return;
    const call = pending.get(id);
    if (!call) return;
    pending.delete(id);
    clearTimeout(call.timer);
    if (fields(message.error)) call.reject(rpcFailure(provider, call.method, message.error));
    else if (fields(message.result)) call.resolve(message.result);
    else call.reject(new AgentFailure("Agent 返回的协议响应无效。"));
  }
  const offline = () => close(new AgentFailure("Agent 进程已断开，请检查命令、登录和版本后重新连接。"));
  child.on("error", offline);
  child.on("exit", offline);
  child.stdin.on("error", offline);
  child.stderr.on("error", offline);
  child.stderr.resume();
  child.stdout.on("error", offline);
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", chunk => {
    if (closed) return;
    buffer += chunk;
    if (buffer.length > 32 * 1024 * 1024) return close(new AgentFailure("Agent 消息过大，请缩短输入。"));
    let pos;
    while (!closed && (pos = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, pos);
      buffer = buffer.slice(pos + 1);
      if (!line.trim()) continue;
      try { receive(JSON.parse(line)); }
      catch { close(new AgentFailure("无法解析 Agent 消息，请检查适配器是否兼容。")); }
    }
  });
  return { call, notify, close, exited };
}
