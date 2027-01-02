import { mkdtemp, realpath, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AgentCatalog, AgentProvider } from "../bridge.cjs";
import { createDriver } from "./agent-driver.cjs";
import { AgentFailure, loginRequired } from "./agent-errors.cjs";
import { adapterLaunch } from "./agent-runtime.cjs";
import { FileProblem } from "./files.cjs";
import providers from "./agent-providers.json";

// The dashboard has no bound directory. Only probe after the user clicks
// Connect. Do not register tools, send a prompt, resume a chat or grant access.
export async function readAgentCatalog(provider: AgentProvider, model: string | undefined, signal: AbortSignal,
    launch = adapterLaunch): Promise<AgentCatalog> {
  if (typeof provider !== "string" || !Object.hasOwn(providers, provider)) throw new FileProblem("请选择可用的 Agent。");
  const adapter = await launch(provider);
  const directory = await mkdtemp(join(await realpath(tmpdir()), "agentresume-models-"));
  try {
    signal.throwIfAborted();
    let needsLogin = false;
    const client = createDriver(provider, adapter, directory, {
      auth(status) { needsLogin = status === "unauthenticated"; },
      update() {}, disconnected() {}, async permission() { return null; },
    });
    const close = () => client.close();
    signal.addEventListener("abort", close, { once: true });
    try {
      const session = await client.open({ catalogOnly: true, history: [], instructions: "" });
      if (needsLogin) throw loginRequired(provider);
      let { options } = session;
      if (model && model !== options.model?.model) {
        if (!options.model?.models.some(item => item.id === model)) throw new FileProblem("所选模型已不可用。");
        const result = await client.change(session.sessionId, "model", model);
        if (result.type === "configuration") options = result.options;
        else if (result.type === "model") options = { ...options, model: { ...options.model, model: result.id } };
      }
      if (needsLogin) throw loginRequired(provider);
      return { model: options.model?.model, models: options.model?.models ?? [], settings: options.settings };
    } finally {
      signal.removeEventListener("abort", close);
      close();
      await client.exited;
    }
  } catch (error) {
    if (error instanceof AgentFailure) throw new FileProblem(error.message);
    throw error;
  } finally {
    await rmdir(directory).catch(() => {});
  }
}
