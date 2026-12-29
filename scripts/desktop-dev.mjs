import { spawn } from "node:child_process";
import { once } from "node:events";
import electron from "electron";
import { createServer } from "vite";

const server = await createServer({
  server: { host: "127.0.0.1", port: 5180, open: false },
});
try {
  await server.listen();
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  const env = { ...process.env, AGENTRESUME_DEV_ORIGIN: origin };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, ["."], { env, stdio: "inherit", windowsHide: true });
  const stop = () => child.kill();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const [code] = await once(child, "exit");
  process.exitCode = code ?? 0;
} finally {
  await server.close();
}
