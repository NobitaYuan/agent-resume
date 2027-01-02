// The first list supplies a selectable chat. Later list and read requests wait
// for EOF. The catalog peer ignores EOF to exercise the forced-exit fallback.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const { MARKERS, CATALOG } = process.env;
if (CATALOG) setTimeout(() => process.exit(2), 12000);
for await (const line of createInterface({ input: process.stdin })) {
  const { method, params, id } = JSON.parse(line);
  const respond = result => process.stdout.write(JSON.stringify({ id, result }) + "\n");
  if (method === "initialized") continue;
  if (!CATALOG && method === "initialize") respond({});
  else if (method === "thread/list" && !params.searchTerm) {
    respond({ data: [{ id: "first", name: "Demo", cwd: MARKERS }] });
  } else {
    writeFileSync(join(MARKERS, method.replace("/", "-")), process.cwd());
  }
}
