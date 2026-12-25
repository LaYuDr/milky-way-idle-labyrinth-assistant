/* global document, window, getComputedStyle */
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { CHROME_EXECUTABLE_PATH, loadRuntimeScript } from "./browser-common.mjs";

const runtime = await loadRuntimeScript();
const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME_EXECUTABLE_PATH
});
try {
  for (const [width, height, size] of [
    [1440, 900, 20],
    [390, 600, 8]
  ]) {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.route("**/*", (route) => route.abort());
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.setContent(
      `<style>body{margin:8px;background:#121318;color:#eee}main{margin:8px auto;width:max-content}.LabyrinthPanel_roomGrid_fixture{display:grid;grid-template-columns:repeat(${size},24px);gap:2px}.LabyrinthPanel_roomCell_fixture{position:relative;display:grid;width:24px;height:24px;background:#30334c}.LabyrinthPanel_roomCell_fixture>*{grid-area:1/1}.native{font:9px system-ui;align-self:start}.badge{font:8px system-ui;align-self:end}</style><main class="GamePage_fixture"><div class="LabyrinthPanel_roomGrid_fixture">${Array.from({ length: size * size }, (_, id) => `<div class="LabyrinthPanel_roomCell_fixture ${id === 0 ? "LabyrinthPanel_clearedRoom_fixture" : ""}" data-room-x="${id % size}" data-room-y="${Math.floor(id / size)}">${id % 7 === 0 ? '<span class="native">Lv.99</span><span class="badge">100% 25s</span>' : ""}</div>`).join("")}</div></main>`
    );
    const before = await page.locator(".LabyrinthPanel_roomGrid_fixture").boundingBox();
    await page.evaluate((size) => {
      window.fixtureState = {
        character: { id: "beacon-layout" },
        characterLabyrinth: {
          startedAt: "run",
          currentFloor: 1,
          beaconItemHrid: "/items/expert_beacon",
          beaconCount: 3,
          roomData: Array.from({ length: size }, () => Array(size).fill(null))
        }
      };
      document.querySelector(".GamePage_fixture").__reactFiber$fixture = {
        return: { stateNode: { state: window.fixtureState } }
      };
    }, size);
    await page.addScriptTag({ content: runtime });
    await page.locator(".mwi-lab-beacons").waitFor({ state: "visible" });
    const quantity = page.getByLabel("规划使用数量", { exact: true });
    await quantity.fill("3");
    await quantity.dispatchEvent("change");
    assert.equal(await page.locator(".mwi-lab-beacons details").count(), 0);
    // Crowded cells with native content must not receive beacon pins overlapping text.
    assert.equal(await page.locator(".LabyrinthPanel_roomCell_fixture:has(.native) .mwi-lab-beacon-pin").count(), 0);
    assert.equal(await page.locator(".mwi-lab-beacons").evaluate((n) => n.scrollWidth <= n.clientWidth + 1), true);
    const map = await page.locator(".LabyrinthPanel_roomGrid_fixture").boundingBox(),
      panel = await page.locator("#mwi-labyrinth-planner").boundingBox();
    assert.equal(map.width, before.width);
    assert.equal(map.height, before.height);
    assert.ok(panel.x + panel.width <= map.x || panel.y >= map.y + map.height || panel.y + panel.height <= map.y);

    assert.equal(
      await page
        .locator(".mwi-lab-beacon-pin")
        .evaluateAll((ns) => ns.every((n) => getComputedStyle(n).pointerEvents === "none")),
      true
    );
    await page.evaluate(() => {
      window.fixtureState.characterLabyrinth.currentFloor = 2;
      window.__mwiLabyrinthAssistant.refresh();
    });
    assert.equal(await quantity.inputValue(), "3");
    await page.evaluate(() => window.__mwiLabyrinthAssistant.destroy());
    assert.equal(
      await page.locator("#mwi-labyrinth-theme-style,.mwi-lab-beacon-pin,[data-mwi-lab-beacon-fill]").count(),
      0
    );
    assert.deepEqual(errors, []);
    console.log(`通过 ${width}×${height} / ${size}×${size}：三盏规划、拥挤房间避让、面板不遮地图、换层与清理。`);
    await page.close();
  }
} finally {
  await browser.close();
}
