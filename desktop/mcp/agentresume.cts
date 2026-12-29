// Standalone stdio transport. The desktop process owns the tool schema, file and session.
import { connect } from "node:net";
import { createInterface } from "node:readline";

const endpoint = process.argv[2];
const name = process.argv[3];
const token = process.env.AGENTRESUME_CHANNEL;
if (!endpoint || !token || !/^agentresume_[a-f0-9]{12}$/.test(name)) process.exit(1);
const pipe = connect(endpoint);
pipe.on("error", () => process.exit(1));
pipe.on("close", () => process.exit(0));
process.stdin.on("end", () => pipe.end());
process.stdout.on("error", () => process.exit(0));
const send = (reply: unknown) => process.stdout.write(JSON.stringify(reply) + "\n");
createInterface({ input: pipe }).on("line", line => process.stdout.write(line + "\n"));
createInterface({ input: process.stdin }).on("line", line => {
  let message;
  try { message = JSON.parse(line); }
  catch { return; }
  if (message?.id == null || !message.method) return;
  const { id, method, params } = message;
  const reply = { jsonrpc: "2.0", id };
  if (method === "initialize") {
    send({ ...reply, result: {
      protocolVersion: params?.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name, version: "1.0.0" },
    } });
  } else if (method === "ping") {
    send({ ...reply, result: {} });
  } else if (method === "tools/list" || method === "tools/call") {
    pipe.write(JSON.stringify({ token, id, method, params }) + "\n");
  } else {
    send({ ...reply, error: { code: -32601, message: "Method not supported" } });
  }
});
