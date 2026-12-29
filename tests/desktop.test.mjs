import assert from "node:assert/strict";
import { stat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";
import { appOrigin, assetPath, home, isAppPage, pdfName } from "../build/desktop/main/paths.cjs";

const client = resolve("build/renderer/client");

test("every script and stylesheet in the desktop shell belongs to this build", async () => {
  const shell = await readFile(join(client, "_shell.html"), "utf8");
  const resources = new Set(shell.match(/\/assets\/[\w.-]+/g));
  assert.ok([...resources].some(name => name.endsWith(".js")));
  assert.ok([...resources].some(name => name.endsWith(".css")));
  for (const resource of resources) {
    const path = assetPath(client, new URL(resource, appOrigin));
    assert.ok(path && (await stat(path)).isFile(), resource);
  }
});

test("only the desktop editor routes have access to privileged operations", () => {
  for (const path of [home, "/app/dashboard/settings", "/app/dashboard/templates", "/app/workbench/id-1?tab=basic"]) {
    assert.ok(isAppPage(new URL(path, appOrigin), appOrigin));
  }
  for (const value of ["/app/dashboard/ai", "/app/workbench/", "/app/workbench/a%2Fb", "/api/proxy",
    "/print", "/zh", "https://local" + home, "agentresume://user@local" + home, "agentresume://other" + home]) {
    assert.equal(isAppPage(new URL(value, appOrigin), appOrigin), false);
  }
  const dev = "http://127.0.0.1:5180";
  assert.ok(isAppPage(new URL(home, dev), dev));
  assert.equal(isAppPage(new URL("http://127.0.0.1:5181" + home), dev), false);
});

test("static resource paths stay in the client and reject Windows path escapes", () => {
  const lookup = name => assetPath(client, new URL(name, appOrigin));
  assert.equal(lookup("/fonts/resume/demo.woff2?v=2"), join(client, "fonts", "resume", "demo.woff2"));
  for (const path of ["/assets/..%2F..%2Fapp.js", "/assets/..%5csecret.js", "/assets/c%3Afile.js",
    "/assets/%00foo.js", "/assets/%xx.js", "/assets/settings.json", "/_shell.html", "/api/proxy",
    "agentresume://other/assets/main.js", "file:///assets/main.js"]) {
    assert.equal(lookup(path), undefined, path);
  }
});

test("PDF save dialog uses one safe filename, never a directory from the title", () => {
  assert.equal(pdfName(" 测试简历.PDF "), "测试简历.pdf");
  assert.equal(pdfName("C:\\公司/岗位?"), "C__公司_岗位_.pdf");
  for (const name of ["", "CON", "NUL.pdf", "Lpt1", "..."]) assert.equal(pdfName(name), "AgentResume.pdf");
});
