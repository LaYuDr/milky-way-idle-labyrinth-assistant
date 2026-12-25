/* global document, window */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { CHROME_EXECUTABLE_PATH, loadRuntimeScript } from "./browser-common.mjs";
import { ROOT } from "./project.mjs";

const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "test/fixtures/isolated-origin.json"), "utf8"));
const output = path.join(ROOT, ".workbench/path-connectivity");
fs.mkdirSync(output, { recursive: true });
const runtime = await loadRuntimeScript();
const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME_EXECUTABLE_PATH
});
try {
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    await context.route("**/*", (route) => route.abort());
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent(
      `<style>body{margin:16px;background:#111218;color:#eee;font:13px system-ui}main{max-width:620px;margin:auto}#map{overflow:auto}.LabyrinthPanel_roomGrid_fixture{display:grid;grid-template-columns:repeat(8,64px);gap:3px;width:max-content}.cell{position:relative;height:64px;background:#191a23}.LabyrinthPanel_clearedRoom_fixture{background:#474774}.LabyrinthPanel_roomLevelWarning_fixture{color:#ff4c57}</style><main class="GamePage_fixture"><p>用户截图复现 · 本地模拟，不操作游戏</p><div id="map"><div class="LabyrinthPanel_roomGrid_fixture">${Array.from(
        { length: 64 },
        (_, id) => {
          const level = fixture.red[id] ?? fixture.white[id];
          return `<div class="cell ${fixture.cleared.includes(id) ? "LabyrinthPanel_clearedRoom_fixture" : ""}" data-room-x="${id % 8}" data-room-y="${Math.floor(id / 8)}">${id === 0 ? "入口" : id === 63 ? '<span class="LabyrinthPanel_roomIcon_fixture">出口</span>' : level ? `<span class="LabyrinthPanel_roomLevel_fixture ${fixture.red[id] ? "LabyrinthPanel_roomLevelWarning_fixture" : ""}">Lv.${level}</span>` : fixture.treasures.includes(id) ? '<span class="LabyrinthPanel_roomIcon_fixture"><svg><use href="#loot"></use></svg>宝箱</span>' : ""}</div>`;
        }
      ).join("")}</div></div></main>`
    );
    await page.evaluate(() => {
      window.fixtureState = {
        character: { id: "connectivity-fixture" },
        characterLabyrinth: {
          startedAt: "run-connectivity",
          currentFloor: 1,
          roomData: Array.from({ length: 8 }, () => Array(8).fill(null)),
          shroudItemHrid: "/items/expert_shroud",
          shroudCount: 1
        }
      };
      const game = document.querySelector(".GamePage_fixture");
      game.__reactFiber$fixture = { return: { stateNode: { state: window.fixtureState } } };
      window.cell = (id) => document.querySelector(`[data-room-x="${id % 8}"][data-room-y="${Math.floor(id / 8)}"]`);
      window.setQueue = (ids) => {
        document.querySelectorAll(".LabyrinthPanel_queueNumber_fixture").forEach((node) => node.remove());
        ids.forEach((id, index) =>
          window
            .cell(id)
            .insertAdjacentHTML("beforeend", `<span class="LabyrinthPanel_queueNumber_fixture">${index + 1}</span>`)
        );
        window.__mwiLabyrinthAssistant?.refresh?.();
      };
      window.readRouteIds = () =>
        [...document.querySelectorAll(".mwi-lab-route")]
          .filter((el) => el.dataset.treasure !== "true")
          .map((el) => {
            const cell = el.closest("[data-room-x][data-room-y]");
            return {
              id: Number(cell.dataset.roomY) * 8 + Number(cell.dataset.roomX),
              text: el.querySelector("b")?.textContent || "",
              force: el.dataset.force === "true"
            };
          });
      window.gameClicks = 0;
      document.querySelector(".LabyrinthPanel_roomGrid_fixture").addEventListener("click", () => window.gameClicks++);
    });
    await page.addScriptTag({ content: runtime });
    await page.waitForFunction(() => document.querySelectorAll('.mwi-lab-route[data-force="true"]').length === 1);
    const forcedInitial = await page.evaluate(() =>
      window
        .readRouteIds()
        .filter((r) => r.force)
        .map((r) => r.id)
    );
    assert.deepEqual(forcedInitial, [61]);
    assert.deepEqual(await page.locator('.mwi-lab-route:not([data-treasure="true"]) b').allTextContents(), [
      "1篷",
      "2",
      "3"
    ]);
    assert.equal(await page.locator('[data-room-x="5"][data-room-y="3"] .mwi-lab-route').count(), 0);
    const before = await page.locator(".LabyrinthPanel_roomGrid_fixture").boundingBox();
    await page.screenshot({ path: path.join(output, `screenshot-corrected-${width}.png`) });

    await page.evaluate(() => {
      window.fixtureState.characterLabyrinth.shroudCount = 0;
      window.__mwiLabyrinthAssistant.refresh();
    });
    await page.waitForFunction(() => document.querySelector(".mwi-lab-route-notice")?.textContent.includes("道具不足"));
    assert.match(await page.locator(".mwi-lab-route-notice").innerText(), /参考路线/);

    await page.evaluate(() => {
      window.fixtureState.characterLabyrinth.shroudItemHrid = "/items/missing";
      window.__mwiLabyrinthAssistant.refresh();
    });
    await page.waitForFunction(() =>
      document.querySelector(".mwi-lab-route-notice")?.textContent.includes("未识别当前道具")
    );
    assert.equal(await page.locator(".mwi-lab-route").count(), 0);

    await page.evaluate(() => {
      window.fixtureState.characterLabyrinth.shroudCount = 1;
      window.fixtureState.characterLabyrinth.shroudItemHrid = "/items/expert_shroud";
      window.cell(21).querySelector("span").classList.remove("LabyrinthPanel_roomLevelWarning_fixture");
      window.__mwiLabyrinthAssistant.refresh();
    });
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.mwi-lab-route[data-force="true"]').length === 0 &&
        document.querySelectorAll(".mwi-lab-route").length > 0
    );

    await page.evaluate(() => window.setQueue([21, 22, 30, 38, 46, 54, 62]));
    await page.waitForFunction(
      () => document.querySelectorAll('.mwi-lab-route:not([data-treasure="true"])').length === 1
    );
    assert.deepEqual(await page.locator('.mwi-lab-route:not([data-treasure="true"]) b').allTextContents(), ["1"]);

    await page.evaluate(() => {
      window.cell(21).querySelector("span").classList.add("LabyrinthPanel_roomLevelWarning_fixture");
      window.__mwiLabyrinthAssistant.refresh();
    });
    await page.waitForFunction(() => document.querySelectorAll('.mwi-lab-route[data-force="true"]').length === 1);
    assert.deepEqual(
      await page.evaluate(() =>
        window
          .readRouteIds()
          .filter((r) => r.force)
          .map((r) => r.id)
      ),
      [61]
    );

    await page.evaluate(() => {
      window.cell(21).querySelector("span").classList.remove("LabyrinthPanel_roomLevelWarning_fixture");
      window.setQueue([22, 21, 30, 38, 46, 54, 62]);
    });
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.mwi-lab-route[data-force="true"]').length === 0 &&
        document.querySelectorAll('.mwi-lab-route:not([data-treasure="true"])').length > 1
    );
    // Pending room 21 is accepted; unqueued white room 29 is not another free origin.
    assert.equal(await page.locator('[data-room-x="5"][data-room-y="2"] .mwi-lab-route').count(), 0);

    await page.evaluate(() => window.setQueue([22, 30, 38, 46, 54, 62]));
    await page.waitForFunction(
      () => document.querySelectorAll('.mwi-lab-route:not([data-treasure="true"])').length > 1
    );
    assert.equal(await page.locator('[data-room-x="5"][data-room-y="2"] .mwi-lab-route').count(), 0);
    assert.deepEqual(await page.locator(".LabyrinthPanel_roomGrid_fixture").boundingBox(), before);
    assert.equal(await page.evaluate(() => window.gameClicks), 0);
    await page.evaluate(() => window.__mwiLabyrinthAssistant.destroy());
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`通过 ${width}px：截图连通判断、破局与库存、队列接通/变红/重排/取消、连续编号和地图无位移。`);
  }
} finally {
  await browser.close();
}
