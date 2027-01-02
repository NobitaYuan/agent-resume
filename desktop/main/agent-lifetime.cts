import { FileProblem } from "./files.cjs";

// Catalog and archive probes run independently of workbench sessions. Keep
// Electron alive while their RPC clients close (including the 2s EOF fallback).
export function agentLifetime(
  app: Pick<Electron.App, "on" | "removeListener" | "quit">,
  stop: () => Promise<unknown>[],
  dispose: () => void,
  timeoutMs = 4000,
) {
  const controller = new AbortController();
  const { signal } = controller;
  const pending = new Set<Promise<unknown>>();

  async function run<T>(start: () => Promise<T>): Promise<T> {
    if (signal.aborted) throw new FileProblem("应用正在退出，无法开始新的 Agent 操作。");
    const task = start();
    pending.add(task);
    try { return await task; }
    finally { pending.delete(task); }
  }

  function finish() {
    app.removeListener("will-quit", willQuit);
    dispose();
  }

  function willQuit(event: Electron.Event) {
    // A second quit request during shutdown must not skip the pending cleanup.
    if (signal.aborted) return event.preventDefault();
    controller.abort();
    const closing = [...pending, ...stop()];
    if (!closing.length) return finish();
    event.preventDefault();
    let timer: NodeJS.Timeout;
    void Promise.race([
      Promise.allSettled(closing),
      new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs); }),
    ]).then(() => {
      clearTimeout(timer);
      finish();
      setImmediate(() => app.quit());
    });
  }

  app.on("will-quit", willQuit);
  return { signal, run };
}
