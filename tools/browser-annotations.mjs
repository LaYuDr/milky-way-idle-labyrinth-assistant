/* global window, document */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { outputs } from "./build.mjs";
import { ROOT } from "./project.mjs";

const output = path.join(ROOT, ".workbench/annotations-browser");
fs.mkdirSync(output, { recursive: true });

const engineSource = fs.readFileSync(path.join(ROOT, "src/calculator/combat-engine.js"), "utf8");
const embeddedData = JSON.parse(
  zlib.gunzipSync(Buffer.from(engineSource.match(/ctx\.MWISIM_DATA_GZ_BASE64\s*=\s*"([^"]+)"/)[1], "base64"))
);
const gameData = { ...embeddedData.fallbackData, ...embeddedData.originalMaps };
const runtime = outputs()["runtime.js"];
const html = fs
  .readFileSync(path.join(ROOT, "tools/harness/calculator.html"), "utf8")
  .replace("<title>", '<script src="/static/js/main.fixture.chunk.js"></script><title>');

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.MWI_TEST_CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
});

try {
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/runtime.js")
        return route.fulfill({ contentType: "application/javascript", body: runtime });
      if (url.pathname.endsWith(".svg"))
        return route.fulfill({
          contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg"></svg>'
        });
      if (url.pathname.endsWith(".js")) return route.fulfill({ contentType: "application/javascript", body: "" });
      if (route.request().isNavigationRequest()) return route.fulfill({ contentType: "text/html", body: html });
      return route.abort();
    });
    await context.addInitScript((data) => {
      localStorage.setItem("initClientData", JSON.stringify(data));
    }, gameData);

    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await page.goto("https://mwi-fixture.invalid/");
    const panel = page.locator("#mwi-labyrinth-planner");
    await panel.locator(".mwi-lab-marks").waitFor();

    // No horizontal overflow at default state
    assert.equal(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth), true);

    // Make a few fixture cells genuinely unrevealed fog so beacon preview is exercised
    await page.evaluate(() => {
      for (const [x, y] of [
        [2, 2],
        [3, 2],
        [2, 3],
        [1, 2]
      ]) {
        const cell = document.querySelector(`[data-room-x="${x}"][data-room-y="${y}"]`);
        cell?.querySelector('[class*="LabyrinthPanel_roomIcon"]')?.remove();
      }
      window.dispatchEvent(new Event("resize"));
    });
    await page.waitForTimeout(80);

    // Attach click spy on room cells to prove edit-shield blocks game clicks
    await page.evaluate(() => {
      window.__roomClickCount = 0;
      const grid = document.querySelector('[class*="LabyrinthPanel_roomGrid"]');
      grid.addEventListener("click", (e) => {
        if (e.target.closest("[data-room-x][data-room-y]")) window.__roomClickCount++;
      });
    });

    // Zoom grid to 150% on desktop to test zoom alignment
    if (width >= 1000) {
      for (let i = 0; i < 5; i++) await page.getByRole("button", { name: "放大地图", exact: true }).click();
    }

    // Enter editing mode
    const toggleBtn = panel.locator(".mwi-lab-marks-toggle");
    await toggleBtn.click();
    assert.equal(await toggleBtn.getAttribute("aria-pressed"), "true");
    assert.equal(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
    assert.equal(await page.locator(".mwi-lab-mark-shield").count(), 1);

    const cellCenter = async (x, y) => {
      const loc = page.locator(`[data-room-x="${x}"][data-room-y="${y}"]`);
      await loc.scrollIntoViewIfNeeded();
      const box = await loc.boundingBox();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };

    // Fast-drag primary route with corner jump: (0,0) -> (2,0) -> (2,1) in single hops (tests interpolation + Q rounded curve)
    const p21 = await cellCenter(2, 1);
    const p2 = await cellCenter(2, 0);
    const p0 = await cellCenter(0, 0);
    await page.mouse.move(p0.x, p0.y);
    assert.equal(await page.locator(".mwi-lab-mark-hover").count(), 1);
    await page.mouse.down();
    await page.mouse.move(p2.x, p2.y, { steps: 1 });
    await page.mouse.move(p21.x, p21.y, { steps: 1 });
    await page.mouse.up();

    assert.equal(await page.locator(".mwi-lab-mark-step[data-slot='primary']").count(), 4);
    assert.equal(await page.locator(".mwi-lab-mark-svg > path").count(), 2);
    assert.ok((await page.locator(".mwi-lab-mark-svg > path").first().getAttribute("d")).includes("Q "));
    // Underlying game cells must NOT have received any click!
    assert.equal(await page.evaluate(() => window.__roomClickCount), 0);

    // Stamp shroud on (1,0), hover-preview & stamp beacon on (2,2), avoid on (0,1)
    await panel.locator('.mwi-lab-marks-tool[data-tool="shroud"]').click();
    const pShroud = await cellCenter(1, 0);
    await page.mouse.click(pShroud.x, pShroud.y);
    await panel.locator('.mwi-lab-marks-tool[data-tool="beacon"]').click();
    const pBeacon = await cellCenter(2, 2);
    await page.mouse.move(pBeacon.x, pBeacon.y);
    assert.ok((await page.locator(".mwi-lab-mark-hover-beacon").count()) > 0);
    await page.mouse.click(pBeacon.x, pBeacon.y);
    await panel.locator('.mwi-lab-marks-tool[data-tool="avoid"]').click();
    const pAvoid = await cellCenter(0, 1);
    await page.mouse.click(pAvoid.x, pAvoid.y);

    assert.equal(await page.locator('.mwi-lab-mark-badge[data-sticker="shroud"]').count(), 1);
    assert.equal(await page.locator('.mwi-lab-mark-badge[data-sticker="beacon"]').count(), 1);
    assert.equal(await page.locator(".mwi-lab-mark-veil").count(), 1);
    assert.ok((await page.locator(".mwi-lab-mark-beacon").count()) > 0);
    assert.equal(await page.evaluate(() => window.__roomClickCount), 0);

    await page.screenshot({ path: path.join(output, `annotations-editing-${width}.png`) });

    // Right-click erase on (0,1)
    const pAvoidErase = await cellCenter(0, 1);
    await page.mouse.click(pAvoidErase.x, pAvoidErase.y, { button: "right" });
    assert.equal(await page.locator(".mwi-lab-mark-veil").count(), 0);

    // Undo restores (0,1) avoid veil; Redo (Ctrl+Y) erases it again; Undo restores once more
    await panel.locator(".mwi-lab-marks-util", { hasText: "撤销" }).click();
    assert.equal(await page.locator(".mwi-lab-mark-veil").count(), 1);
    await page.keyboard.press("Control+y");
    assert.equal(await page.locator(".mwi-lab-mark-veil").count(), 0);
    await panel.locator(".mwi-lab-marks-util", { hasText: "撤销" }).click();
    assert.equal(await page.locator(".mwi-lab-mark-veil").count(), 1);

    // Esc exits editing mode
    await page.keyboard.press("Escape");
    assert.equal(await toggleBtn.getAttribute("aria-pressed"), "false");
    assert.equal(await page.locator(".mwi-lab-mark-shield").count(), 0);

    // Play-mode left click now reaches the game cell
    const pPlay = await cellCenter(1, 0);
    await page.mouse.click(pPlay.x, pPlay.y);
    assert.equal(await page.evaluate(() => window.__roomClickCount), 1);

    // Plain right-click in play mode must NOT open quick-stamp menu (reserved for simulator/planner handoff)
    const p11 = await cellCenter(1, 1);
    await page.mouse.click(p11.x, p11.y, { button: "right" });
    assert.equal(await page.locator(".mwi-lab-mark-menu").count(), 0);

    // Play-mode Shift+right-click opens quick-stamp menu on (1,1)
    await page.keyboard.down("Shift");
    await page.mouse.click(p11.x, p11.y, { button: "right" });
    await page.keyboard.up("Shift");
    const menu = page.locator(".mwi-lab-mark-menu");
    await menu.waitFor({ state: "visible" });
    await menu.locator('button[aria-label="标记为必去"]').click();
    assert.equal(await page.locator('.mwi-lab-mark-badge[data-sticker="star"]').count(), 1);

    // Reload restores marks for the same floor
    await page.reload();
    await panel.locator(".mwi-lab-marks").waitFor();
    assert.equal(await page.locator(".mwi-lab-mark-step[data-slot='primary']").count(), 4);
    assert.equal(await page.locator('.mwi-lab-mark-badge[data-sticker="star"]').count(), 1);

    // Switching floor clears canvas cleanly
    await page.evaluate(() => {
      window.fixtureState.characterLabyrinth.currentFloor = 2;
      window.draw();
    });
    await page.waitForFunction(() => document.querySelectorAll(".mwi-lab-mark-step").length === 0);
    assert.equal(await page.locator(".mwi-lab-mark-badge").count(), 0);

    // Destroy & re-inject cleanly
    await page.evaluate(() => window.__mwiLabyrinthAssistant.destroy());
    assert.equal(await page.locator(".mwi-lab-marks").count(), 0);
    await page.addScriptTag({ content: runtime });
    await panel.locator(".mwi-lab-marks").waitFor();
    assert.deepEqual(errors, []);

    await context.close();
    console.log(`通过：${width}px 标记模式防误触、画线/贴标/擦除/撤销、右键快标、刷新恢复与换层隔离。`);
  }
} finally {
  await browser.close();
}
