import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { launchDesktop, project } from "./fixtures/desktop-project.mjs";

async function measureGallery(page, width, home, height = 850) {
  await page.setViewportSize({ width, height });
  const grid = page.locator("main .grid:has(.resume-preview)").first();
  await grid.waitFor();
  const layout = await grid.evaluate(grid => {
    const bounds = el => {
      const { x, width } = el.getBoundingClientRect();
      return { width, center: x + width / 2 };
    };
    const composer = document.querySelector("[data-first-turn]")?.firstElementChild;
    const main = grid.closest("main");
    const card = grid.firstElementChild;
    return {
      main: bounds(main), gallery: bounds(grid), composer: composer && bounds(composer),
      composerTop: composer?.getBoundingClientRect().top,
      composerBackground: composer && getComputedStyle(composer).backgroundColor,
      dark: document.documentElement.classList.contains("dark"),
      inputHeight: composer?.querySelector("[data-agent-composer]")?.clientHeight,
      cardWidth: card.offsetWidth,
      gap: parseFloat(getComputedStyle(grid).columnGap),
      overflow: grid.scrollWidth - grid.clientWidth,
      clipped: Array.from(main.querySelectorAll("button")).some(b => b.scrollWidth > b.clientWidth + 1),
    };
  });
  const { main, gallery, composer, cardWidth, gap, overflow, clipped } = layout;
  const context = JSON.stringify({ width, height, ...layout });
  assert.ok(Math.abs(main.center - gallery.center) < 1, context);
  assert.ok(main.width - gallery.width >= 48 && gallery.width <= 1280, context);
  assert.ok(cardWidth >= 196 && cardWidth <= 270 && gap >= 24, context);
  assert.ok(overflow <= 1 && !clipped, context);
  if (home) {
    assert.ok(Math.abs(composer.center - gallery.center) < 1, context);
    assert.ok(Math.abs(composer.width - Math.min(832, gallery.width)) < 1, context);
    assert.ok(layout.inputHeight >= 72 && layout.inputHeight <= 120, context);
    if (!layout.dark) assert.equal(layout.composerBackground, "rgb(255, 255, 255)", context);
  }
  return layout;
}

test("desktop galleries stay centered and share card sizing as the available space changes", {
  timeout: 90_000,
}, async t => {
  const temp = await realpath(tmpdir());
  const home = await mkdtemp(join(temp, "agentresume-gallery-"));
  t.after(async () => {
    assert.equal(dirname(home), temp);
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  });
  const profile = join(home, "profile");
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(?:HOME|USERPROFILE|AGENTRESUME_.+|ELECTRON_RUN_AS_NODE|CODEX_.+|CLAUDE_.+)$/i.test(key)) delete env[key];
  }
  const executablePath = process.env.AGENTRESUME_TEST_EXE;
  const app = await launchDesktop({
    executablePath, env: { ...env, HOME: home, USERPROFILE: home },
    args: [...(executablePath ? [] : [project]), "--user-data-dir=" + profile],
  });
  try {
    assert.deepEqual(await app.evaluate(({ app }) => [
      app.getPath("userData"), process.getBuiltinModule("os").homedir(),
    ]), [profile, home]);
    const page = await app.firstWindow();
    await page.locator("[data-first-turn]").waitFor();
    await page.evaluate(async () => {
      for (const title of ["产品设计", "数据分析", "前端开发"]) {
        await window.agentResume.resumes.create({ title, basic: { name: "示例姓名" } });
      }
    });
    await page.reload();
    await page.locator("[data-resume-id]").nth(2).waitFor();
    const widths = [960, 1280, 1440, 1920];
    const layouts = new Map();
    for (const width of widths) layouts.set(width, await measureGallery(page, width, true));
    const compact = await measureGallery(page, 1440, true, 640);
    const tall = await measureGallery(page, 1440, true, 1080);
    assert.equal(layouts.get(1440).inputHeight, 120);
    assert.ok(compact.inputHeight < tall.inputHeight);
    const offset = layouts.get(1440).composerTop - compact.composerTop;
    assert.ok(offset >= 24 && offset <= 40);
    assert.ok(tall.composerTop >= layouts.get(1440).composerTop && tall.composerTop - compact.composerTop <= 40);
    await page.locator('[data-sidebar="sidebar"]').getByText("简历模板", { exact: true }).click();
    await page.waitForURL(/dashboard\/templates$/);
    await page.getByRole("button", { name: "预览", exact: true }).first().waitFor();
    for (const width of widths) {
      const templates = await measureGallery(page, width, false);
      assert.equal(templates.cardWidth, layouts.get(width).cardWidth);
    }
    await page.locator('[data-sidebar="trigger"]').click();
    await page.waitForFunction(() => document.querySelector("main").getBoundingClientRect().left <= 65);
    await measureGallery(page, 1440, false);
    await page.locator('[data-sidebar="trigger"]').click();
    await page.waitForFunction(() => document.querySelector("main").getBoundingClientRect().left >= 255);

    // The English primary action needs more room than the preview button.
    const sidebar = page.locator('[data-sidebar="sidebar"]');
    await sidebar.getByText("通用设置").click();
    await page.locator('label:has(input[name="language"][value="en"])').click();
    await page.getByRole("heading", { name: "Language", exact: true }).waitFor();
    await sidebar.getByText("Resumes", { exact: true }).click();
    await page.locator("[data-first-turn]").waitFor();
    const englishCard = await measureGallery(page, 960, true);
    await sidebar.getByText("Templates", { exact: true }).click();
    await page.getByRole("button", { name: "Use Template", exact: true }).first().waitFor();
    assert.equal((await measureGallery(page, 960, false)).cardWidth, englishCard.cardWidth);
  } finally {
    await app.close();
  }
});
