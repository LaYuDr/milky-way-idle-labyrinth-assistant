/* global document, window */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { CHROME_EXECUTABLE_PATH, loadRuntimeScript } from "./browser-common.mjs";
import { ROOT } from "./project.mjs";

const output = path.join(ROOT, ".workbench/exit-rewards");
fs.mkdirSync(output, { recursive: true });
const runtime = await loadRuntimeScript();
const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME_EXECUTABLE_PATH
});
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 700 } });
    await page.route("**/*", (route) => route.abort());
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent(
      `<style>body{background:#121318;color:#edf0fa;font:14px system-ui;margin:20px}.LabyrinthPanel_roomGrid_fixture{display:grid;grid-template-columns:repeat(3,70px);gap:2px;width:max-content}.LabyrinthPanel_roomCell_fixture{position:relative;height:70px;background:#2c3047}.LabyrinthPanel_clearedRoom_fixture{background:#484e80}</style><main class="GamePage_fixture"><p>终点奖励 · 离线验证</p><div class="LabyrinthPanel_roomGrid_fixture">${Array.from({ length: 9 }, (_, id) => `<div class="LabyrinthPanel_roomCell_fixture ${id === 0 ? "LabyrinthPanel_clearedRoom_fixture" : ""}" data-room-x="${id % 3}" data-room-y="${Math.floor(id / 3)}">${id === 8 ? "终点" : ""}</div>`).join("")}</div></main>`
    );
    await page.evaluate(() => {
      window.state = {
        character: { id: "exit-fixture" },
        characterLabyrinth: {
          startedAt: "exit-run",
          currentFloor: 1,
          roomData: Array.from({ length: 3 }, () => Array.from({ length: 3 }, () => ({})))
        }
      };
      document.querySelector(".GamePage_fixture").__reactFiber$fixture = {
        return: { stateNode: { state: window.state } }
      };
      window.clickCount = 0;
      document.querySelector('[class*="roomGrid"]').addEventListener("click", () => window.clickCount++);
    });
    await page.addScriptTag({ content: runtime });
    const exit = () => page.locator('[class*="LabyrinthPanel_roomCell"]').last();
    const tip = page.locator("#mwi-labyrinth-calc-clear-rate-preview");
    for (const [floor, expected] of [
      [1, ["5", "0", "0", "0"]],
      [4, ["20", "0.5", "0.5", "0"]],
      [6, ["35", "1.5", "1.5", "1"]],
      [8, ["70", "2.5", "2.5", "1.4", "2.00%"]]
    ]) {
      await page.evaluate((floor) => {
        window.state.characterLabyrinth.currentFloor = floor;
        window.__mwiLabyrinthAssistant.refresh();
      }, floor);
      await page.mouse.move(0, 0);
      await exit().hover();
      await tip.waitFor({ state: "visible" });
      assert.equal(await tip.locator('[class$="__title"]').textContent(), `第 ${floor} 层通关奖励`);
      assert.deepEqual(await tip.locator('[class$="__value"]').allTextContents(), expected);
      assert.equal(await page.evaluate(() => window.state.characterLabyrinth.roomData[2][2].roomType), undefined);
    }
    await page.screenshot({ path: path.join(output, `zh-${width}.png`) });
    assert.ok(await tip.evaluate((el) => el.scrollWidth <= el.clientWidth));
    const bounds = await tip.boundingBox();
    assert.ok(bounds.x >= 8 && bounds.x + bounds.width <= width - 8);
    await page.evaluate(() => {
      window.state.characterLabyrinth.currentFloor = null;
      window.__mwiLabyrinthAssistant.refresh();
    });
    await page.mouse.move(0, 0);
    await exit().hover();
    assert.equal(await tip.isVisible(), false);
    await page.evaluate(() => {
      window.state.characterLabyrinth.currentFloor = 6;
      const grid = document.querySelector('[class*="roomGrid"]');
      grid.replaceChildren(...[...grid.children].map((cell) => cell.cloneNode(true)));
      window.__mwiLabyrinthAssistant.refresh();
    });
    await page.mouse.move(0, 0);
    await exit().hover();
    await tip.waitFor({ state: "visible" });
    assert.deepEqual(await tip.locator('[class$="__value"]').allTextContents(), ["35", "1.5", "1.5", "1"]);
    await page.mouse.move(width - 1, 690);
    await page.waitForTimeout(200);
    assert.equal(await tip.isVisible(), false);
    assert.equal(await page.evaluate(() => window.clickCount), 0);
    await page.evaluate(() => window.__mwiLabyrinthAssistant.destroy());
    assert.deepEqual(errors, []);
    await page.close();
    console.log(
      `通过 ${width}px：未揭示终点直接悬浮奖励、分层奖励、即时换层、未知层数、DOM重建、移出隐藏，无游戏点击。`
    );
  }
} finally {
  await browser.close();
}
