/* global window, document */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { outputs } from "./build.mjs";
import { ROOT } from "./project.mjs";
// All requests are fulfilled locally or blocked; no account, cookies, or real game operations.
const directory = path.join(ROOT, ".workbench/calculator-browser");
fs.mkdirSync(directory, { recursive: true });
const engineSource = fs.readFileSync(path.join(ROOT, "src/calculator/combat-engine.js"), "utf8");
const embeddedData = JSON.parse(
  zlib.gunzipSync(Buffer.from(engineSource.match(/ctx\.MWISIM_DATA_GZ_BASE64\s*=\s*"([^"]+)"/)[1], "base64"))
);
const gameData = { ...embeddedData.fallbackData, ...embeddedData.originalMaps };
const runtime = outputs()["runtime.js"];
const html = fs
  .readFileSync(path.join(ROOT, "tools/harness/calculator.html"), "utf8")
  .replace("<title>", '<script src="/static/js/main.fixture.chunk.js"></script><title>');
// An optional local copy permits visual checks with real game art; offline runs still test every symbol link.
const spritePath = path.join(ROOT, ".workbench/skills-sprite.svg");
const skillSprite = fs.existsSync(spritePath)
  ? fs.readFileSync(spritePath, "utf8")
  : '<svg xmlns="http://www.w3.org/2000/svg">' +
    [
      "milking",
      "foraging",
      "woodcutting",
      "cheesesmithing",
      "crafting",
      "tailoring",
      "cooking",
      "brewing",
      "alchemy",
      "enhancing",
      "shadow_archer",
      "pyre_hunter",
      "frost_sniper",
      "siren",
      "salamander",
      "dryad",
      "giant_scorpion",
      "giant_mantis",
      "cyclops",
      "mimic"
    ]
      .map((key) => `<symbol id="${key}" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#a9baff"/></symbol>`)
      .join("") +
    "</svg>";
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.MWI_TEST_CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
});
try {
  for (const width of [1440, 390, 320]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 400 });
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/runtime.js")
        return route.fulfill({ contentType: "application/javascript", body: runtime });
      if (url.pathname.endsWith(".svg")) return route.fulfill({ contentType: "image/svg+xml", body: skillSprite });
      if (url.pathname.endsWith(".js")) return route.fulfill({ contentType: "application/javascript", body: "" });
      if (route.request().isNavigationRequest()) return route.fulfill({ contentType: "text/html", body: html });
      return route.abort();
    });
    await context.addInitScript((data) => {
      localStorage.setItem("initClientData", JSON.stringify(data));
      window.__layuUsage_mwi_labyrinth = true;
    }, gameData);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const panel = page.locator("#mwi-labyrinth-planner");
    const header = panel.locator("header.mwi-lab-launcher");
    const content = page.locator("#mwi-labyrinth-content");
    const toggle = panel.locator(".mwi-lab-panel-collapse");
    const key = "mwi-labyrinth:panel-layout:v1";
    const readState = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key);
    const inBounds = async () => {
      const box = await panel.boundingBox(),
        viewport = page.viewportSize();
      assert.ok(box.x >= 7 && box.y >= 7, JSON.stringify(box));
      assert.ok(box.x + box.width <= viewport.width - 7, JSON.stringify(box));
      assert.ok(box.y + box.height <= viewport.height - 7, JSON.stringify(box));
    };
    await page.goto("https://mwi-fixture.invalid/");
    await page.locator("#mwi-labyrinth-calc-dock").waitFor();
    assert.equal(await content.isVisible(), true);
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    await header.scrollIntoViewIfNeeded();
    const before = await header.boundingBox();
    await page.mouse.move(before.x + 25, before.y + 20);
    await page.mouse.down();
    await page.mouse.move(70, 120, { steps: 8 });
    await page.mouse.up();
    assert.equal(await panel.getAttribute("data-mwi-lab-floating"), "true");
    await inBounds();
    const moved = await readState();
    assert.ok(moved.position);
    await page.getByRole("button", { name: "放大地图", exact: true }).click();
    assert.deepEqual((await readState()).position, moved.position, "缩放按钮不触发拖动");
    await toggle.focus();
    await toggle.press("Space");
    assert.equal(await content.isVisible(), false);
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    assert.ok((await panel.boundingBox()).height < 60);
    await page.evaluate(() => {
      window.fixtureState.characterLabyrinth.currentFloor = 2;
      window.draw();
      window.dispatchEvent(new Event("scroll"));
    });
    await page.reload();
    await panel.waitFor();
    assert.equal(await content.isVisible(), false);
    assert.equal(await panel.getAttribute("data-mwi-lab-floating"), "true");
    assert.deepEqual((await readState()).position, moved.position);
    await panel.screenshot({ path: path.join(directory, `panel-collapsed-${width}.png`) });
    await toggle.click();
    assert.equal(await content.isVisible(), true);
    await inBounds();
    await panel.screenshot({ path: path.join(directory, `panel-expanded-${width}.png`) });
    assert.equal(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
    await page.setViewportSize({ width: 320, height: 210 });
    await page.waitForFunction(() => {
      const r = document.querySelector("#mwi-labyrinth-planner").getBoundingClientRect();
      return r.bottom <= window.innerHeight - 7;
    });
    await inBounds();
    await page.setViewportSize({ width, height: 900 });
    await header.focus();
    await header.press("ArrowRight");
    await header.press("ArrowDown");
    await inBounds();
    await header.press("Home");
    assert.equal(await panel.getAttribute("data-mwi-lab-floating"), "false");
    assert.equal((await readState()).position, null);
    assert.equal(await panel.evaluate((el) => el.parentElement.classList.contains("mwi-labyrinth-map-group")), true);
    if (width < 400) {
      await header.scrollIntoViewIfNeeded();
      const r = await header.boundingBox();
      const cdp = await context.newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: r.x + 30, y: r.y + 20 }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 65, y: 170 }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      assert.equal(await panel.getAttribute("data-mwi-lab-floating"), "true");
      await inBounds();
      await cdp.detach();
    } else {
      await header.focus();
      await header.press("ArrowDown");
    }
    await header.dblclick({ position: { x: 25, y: 20 } });
    assert.equal((await readState()).position, null);
    // A disconnected/hidden map must not revive the floating panel on resize.
    await header.focus();
    await header.press("ArrowDown");
    await page.evaluate(() => {
      document.querySelector("[class*=LabyrinthPanel_roomGrid]").style.display = "none";
      window.dispatchEvent(new Event("resize"));
    });
    await page.waitForFunction(() => document.querySelector("#mwi-labyrinth-planner").hidden);
    await page.evaluate(() => {
      document.querySelector("[class*=LabyrinthPanel_roomGrid]").style.display = "";
      window.dispatchEvent(new Event("resize"));
    });
    await panel.waitFor();
    // Corrupt local storage and storage denial keep the UI usable.
    await page.evaluate((key) => localStorage.setItem(key, "broken"), key);
    await page.reload();
    await panel.waitFor();
    assert.equal(await content.isVisible(), true);
    assert.equal(await panel.getAttribute("data-mwi-lab-floating"), "false");
    await page.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new Error("blocked");
      };
    });
    await toggle.click();
    assert.equal(await content.isVisible(), false);
    await toggle.click();
    assert.equal(await content.isVisible(), true);
    await page.evaluate(() => {
      window.__mwiLabyrinthAssistant.destroy();
      window.dispatchEvent(new Event("resize"));
      window.dispatchEvent(new Event("scroll"));
      window.dispatchEvent(new window.PointerEvent("pointermove", { pointerId: 1, clientX: 400, clientY: 400 }));
    });
    assert.equal(await panel.count(), 0);
    await page.addScriptTag({ content: runtime });
    await panel.waitFor();
    assert.equal(await panel.count(), 1);
    assert.equal(await toggle.count(), 1);
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`通过：${width}px 拖动、折叠、刷新与换层恢复、边界、键盘、触摸、隐藏和存储容错。`);
  }
} finally {
  await browser.close();
}
