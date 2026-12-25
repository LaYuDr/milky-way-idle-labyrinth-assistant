/* global window, document, getComputedStyle */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { CHROME_EXECUTABLE_PATH, loadOfflineClientData, loadRuntimeScript } from "./browser-common.mjs";
import { ROOT } from "./project.mjs";

const directory = path.join(ROOT, ".workbench/native-room-status");
fs.mkdirSync(directory, { recursive: true });
const runtime = await loadRuntimeScript();
const gameData = loadOfflineClientData();
const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME_EXECUTABLE_PATH
});
try {
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 800 } });
    await context.route("**/*", (route) =>
      route.request().isNavigationRequest()
        ? route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><meta charset="utf-8"><style>
body{margin:16px;background:#121318;color:#eee;font:14px system-ui}
.LabyrinthPanel_roomGrid_fixture{display:grid;grid-template-columns:repeat(4,46px);gap:3px;width:max-content}
.LabyrinthPanel_roomCell_fixture{position:relative;width:46px;height:46px;display:grid;background:#2d2e43;border-radius:3px}
.LabyrinthPanel_roomCell_fixture>*{grid-area:1/1}
.LabyrinthPanel_roomLevel_fixture{justify-self:start;align-self:start;font-size:12px;line-height:1}
.icon{justify-self:center;align-self:center;font-size:18px}
.LabyrinthPanel_roomEntered_fixture,.LabyrinthPanel_roomFailCount_fixture{justify-self:center;align-self:end;margin-bottom:1px;font-size:10px;line-height:1}
.LabyrinthPanel_roomFailCount_fixture{color:#f99}
.LabyrinthPanel_roomProgress_fixture{justify-self:stretch;align-self:end;height:4px;background:#38bdf8}
.LabyrinthPanel_clearedRoom_fixture{background:#484872}
</style><main class="GamePage_fixture"><p>原生房间状态 · 离线回归</p><div class="LabyrinthPanel_roomGrid_fixture"></div></main>`
          })
        : route.abort()
    );
    await context.addInitScript((data) => localStorage.setItem("initClientData", JSON.stringify(data)), gameData);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("https://native-status.fixture.invalid/");
    await page.evaluate(() => {
      const grid = document.querySelector(".LabyrinthPanel_roomGrid_fixture");
      const roomData = Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => ({})));
      roomData[0][0] = { roomType: "/labyrinth_room_types/start", isCleared: true };
      roomData[0][1] = {
        roomType: "/labyrinth_room_types/skilling",
        skillHrid: "/skills/milking",
        recommendedLevel: 80
      };
      roomData[0][2] = {
        roomType: "/labyrinth_room_types/skilling",
        skillHrid: "/skills/milking",
        recommendedLevel: 80
      };
      roomData[0][3] = {
        roomType: "/labyrinth_room_types/skilling",
        skillHrid: "/skills/milking",
        recommendedLevel: 80
      };
      roomData[1][0] = {
        roomType: "/labyrinth_room_types/skilling",
        skillHrid: "/skills/milking",
        recommendedLevel: 80
      };
      for (let y = 0; y < 4; y++) {
        for (let x = 0; x < 4; x++) {
          const cell = document.createElement("div");
          cell.className = `LabyrinthPanel_roomCell_fixture${x === 0 && y === 0 ? " LabyrinthPanel_clearedRoom_fixture" : ""}`;
          cell.dataset.roomX = String(x);
          cell.dataset.roomY = String(y);
          if ((y === 0 && x >= 1) || (y === 1 && x === 0)) {
            cell.innerHTML = '<span class="LabyrinthPanel_roomLevel_fixture">Lv.80</span><span class="icon">♟</span>';
          }
          grid.append(cell);
        }
      }
      document
        .querySelector('[data-room-x="2"][data-room-y="0"]')
        .insertAdjacentHTML(
          "beforeend",
          '<span class="LabyrinthPanel_roomEntered_fixture">已进入</span><div class="LabyrinthPanel_roomProgress_fixture"></div>'
        );
      document
        .querySelector('[data-room-x="3"][data-room-y="0"]')
        .insertAdjacentHTML("beforeend", '<span class="LabyrinthPanel_roomFailCount_fixture">失败: 3</span>');

      window.fixtureState = {
        character: { id: "status-fixture" },
        characterSkillMap: { "/skills/milking": { level: 100, experience: 1000 } },
        characterLabyrinth: {
          isActive: true,
          startedAt: "run-status",
          currentFloor: 1,
          roomData
        }
      };
      document.querySelector(".GamePage_fixture").__reactFiber$fixture = {
        return: { stateNode: { state: window.fixtureState } }
      };
    });
    await page.addScriptTag({ content: runtime });
    await page.waitForFunction(() => document.querySelectorAll(".mwi-labyrinth-calc-clear-rate-badge").length === 4);
    await page.evaluate(() => {
      document.querySelector('[data-room-x="0"][data-room-y="1"]').classList.add("LabyrinthPanel_clearedRoom_fixture");
    });

    for (const zoom of [0.75, 1, 1.4, 2]) {
      await page.locator(".LabyrinthPanel_roomGrid_fixture").evaluate((grid, value) => (grid.style.zoom = value), zoom);
      const state = await page.evaluate(() => ({
        badges: [
          '[data-room-x="1"][data-room-y="0"] .mwi-labyrinth-calc-clear-rate-badge',
          '[data-room-x="2"][data-room-y="0"] .mwi-labyrinth-calc-clear-rate-badge',
          '[data-room-x="3"][data-room-y="0"] .mwi-labyrinth-calc-clear-rate-badge',
          '[data-room-x="0"][data-room-y="1"] .mwi-labyrinth-calc-clear-rate-badge'
        ].map((sel) => {
          const node = document.querySelector(sel);
          return Boolean(node && getComputedStyle(node).display !== "none");
        }),
        nativeHidden: [
          ...document.querySelectorAll('[class*="roomEntered"],[class*="roomFailCount"],[class*="roomProgress"]')
        ].map((node) => getComputedStyle(node).display === "none")
      }));
      assert.deepEqual(state, { badges: [true, true, true, false], nativeHidden: [true, true, true] });
    }

    await page.locator('[data-room-x="2"][data-room-y="0"]').hover();
    await page.locator("#mwi-labyrinth-calc-clear-rate-preview").waitFor({ state: "visible" });
    assert.match(await page.locator("#mwi-labyrinth-calc-clear-rate-preview").innerText(), /%/);
    assert.equal(
      await page
        .locator("#mwi-labyrinth-calc-clear-rate-preview .mwi-labyrinth-calc-clear-rate-preview__entered-badge")
        .innerText(),
      "进入过"
    );
    await page.locator('[data-room-x="3"][data-room-y="0"]').hover();
    assert.equal(
      await page
        .locator("#mwi-labyrinth-calc-clear-rate-preview .mwi-labyrinth-calc-clear-rate-preview__entered-badge")
        .innerText(),
      "进入过 · 失败: 3"
    );
    await page.locator('[data-room-x="1"][data-room-y="0"]').hover();
    assert.equal(
      await page
        .locator("#mwi-labyrinth-calc-clear-rate-preview .mwi-labyrinth-calc-clear-rate-preview__entered-badge")
        .count(),
      0
    );
    await page.mouse.move(width - 5, 750);
    await page.screenshot({ path: path.join(directory, `${width}.png`) });
    await page.evaluate(() => {
      const cell = document.querySelector('[data-room-x="2"][data-room-y="0"]');
      cell.querySelector('[class*="roomEntered"]').remove();
    });
    await page.locator('[data-room-x="2"][data-room-y="0"]').hover();
    assert.equal(
      await page
        .locator("#mwi-labyrinth-calc-clear-rate-preview .mwi-labyrinth-calc-clear-rate-preview__entered-badge")
        .count(),
      0
    );
    assert.equal(
      await page.locator('[data-room-x="2"][data-room-y="0"] .mwi-labyrinth-calc-clear-rate-badge').isVisible(),
      true
    );
    assert.deepEqual(errors, []);
    await page.evaluate(() => window.__mwiLabyrinthAssistant.destroy());
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.querySelector('[class*="roomProgress"]')).display !== "none"),
      true
    );
    await context.close();
  }
  console.log("Entered badge moved to hover tooltip top-right; native progress bar hidden and restored on teardown.");
} finally {
  await browser.close();
}
