/* global document, window */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { CHROME_EXECUTABLE_PATH, loadRuntimeScript } from "./browser-common.mjs";
import { ROOT } from "./project.mjs";

const output = path.join(ROOT, ".workbench/beacon-browser");
fs.mkdirSync(output, { recursive: true });
const runtime = await loadRuntimeScript();
const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME_EXECUTABLE_PATH
});
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.route("**/*", (route) => route.abort());
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent(
      `<style>body{margin:20px;background:#121318;color:#eee;font:14px system-ui}main{max-width:1000px;margin:auto}h1{font-size:18px}.LabyrinthPanel_roomGrid_fixture{display:grid;grid-template-columns:repeat(8,64px);gap:3px;width:max-content;margin:40px auto}.LabyrinthPanel_roomCell_fixture{position:relative;height:64px;background:#191b24}.LabyrinthPanel_clearedRoom_fixture{background:#494b75}.LabyrinthPanel_roomLevel_fixture{position:absolute;left:2px;top:2px}.LabyrinthPanel_beaconPreview_fixture{background:#28665e}#map-scroll{overflow:auto}</style><main class="GamePage_fixture"><h1>探照灯推荐 · 本地模拟地图</h1><div class="LabyrinthPanel_activeRun_fixture"><div id="map-scroll"><div class="LabyrinthPanel_roomGrid_fixture">${Array.from({ length: 64 }, (_, id) => `<div class="LabyrinthPanel_roomCell_fixture ${[0, 1, 9].includes(id) ? "LabyrinthPanel_clearedRoom_fixture" : ""}" data-room-x="${id % 8}" data-room-y="${Math.floor(id / 8)}">${id === 0 ? "入口" : id === 63 ? '<span class="LabyrinthPanel_roomIcon_fixture">出口</span>' : [2, 8, 10, 17].includes(id) ? '<span class="LabyrinthPanel_roomLevel_fixture">Lv.101</span>' : ""}</div>`).join("")}</div></div></div><div class="LabyrinthPanel_bottomArea_fixture"><div class="LabyrinthPanel_supplyWithButton_fixture"><svg><use href="#expert_beacon"></use></svg><button id="beacon-use">使用</button></div></div></main>`
    );
    await page.evaluate(() => {
      window.fixtureState = {
        character: { id: "beacon-fixture" },
        characterLabyrinth: {
          startedAt: "run-beacon",
          currentFloor: 1,
          beaconItemHrid: "/items/expert_beacon",
          beaconCount: 2,
          roomData: Array.from({ length: 8 }, () => Array.from({ length: 8 }, () => ({})))
        }
      };
      const game = document.querySelector(".GamePage_fixture");
      game.__reactFiber$fixture = { return: { stateNode: { state: window.fixtureState } } };

      const button = document.querySelector("#beacon-use");
      button.addEventListener("click", () => {
        button.textContent = button.textContent === "X" ? "使用" : "X";
        document
          .querySelectorAll("[data-room-x]")
          .forEach((node) =>
            node.classList.remove("LabyrinthPanel_beaconPreview_fixture", "LabyrinthPanel_supplyHover_fixture")
          );
      });
      document.querySelectorAll("[data-room-x]").forEach((cell) =>
        cell.addEventListener("pointerover", () => {
          if (button.textContent !== "X") return;
          const x = Number(cell.dataset.roomX);
          const y = Number(cell.dataset.roomY);
          const nodes = [...document.querySelectorAll("[data-room-x]")];
          nodes.forEach((node, id) => {
            const dx = Math.abs((id % 8) - x);
            const dy = Math.abs(Math.floor(id / 8) - y);
            const revealed =
              id === 0 ||
              node.className.includes("LabyrinthPanel_clearedRoom") ||
              Boolean(node.querySelector('[class*="LabyrinthPanel_roomLevel"]'));
            node.classList.toggle("LabyrinthPanel_beaconPreview_fixture", dx + dy <= 2 && !revealed && id !== 63);
            node.classList.toggle("LabyrinthPanel_supplyHover_fixture", node === cell);
          });
        })
      );
    });
    await page.addScriptTag({ content: runtime });
    await page.locator(".mwi-lab-beacons").waitFor({ state: "visible" });
    assert.equal(await page.locator(".mwi-lab-beacons details,.mwi-lab-beacon-prepare").count(), 0);
    const quantity = page.getByLabel("规划使用数量", { exact: true });
    await quantity.fill("2");
    await quantity.dispatchEvent("change");
    assert.equal(await page.locator(".mwi-lab-beacon-pin").count(), 2);
    assert.ok((await page.locator("[data-mwi-lab-beacon-fill]").count()) > 0);

    const routeBefore = await page.locator(".mwi-lab-route b").allTextContents();
    await page.locator("#beacon-use").click();
    await page.locator("[data-room-x]").nth(22).hover();
    await page.evaluate(() => window.__mwiLabyrinthAssistant.refresh());
    await page.locator("#mwi-labyrinth-beacon-hover").waitFor({ state: "visible" });
    assert.equal(await page.locator("[data-mwi-lab-beacon-fill]").count(), 0);
    assert.deepEqual(await page.locator(".mwi-lab-route b").allTextContents(), routeBefore);
    assert.equal(await page.locator(".mwi-lab-beacon-pin").count(), 2);

    await page.locator("#beacon-use").click();
    await page.evaluate(() => window.__mwiLabyrinthAssistant.refresh());
    assert.equal(await page.locator(".mwi-lab-beacons").isVisible(), true);
    assert.ok((await page.locator("[data-mwi-lab-beacon-fill]").count()) > 0);
    await page.screenshot({ path: path.join(output, `joint-${width}.png`), fullPage: true });
    await page.evaluate(() => window.__mwiLabyrinthAssistant.destroy());
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`通过 ${width}px：原生预览开关不影响联合菜单与路线规划，销毁清理完整。`);
  }
} finally {
  await browser.close();
}
