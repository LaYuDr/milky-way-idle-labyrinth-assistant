/* global window, document, getComputedStyle */
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { CHROME_EXECUTABLE_PATH, loadRuntimeScript } from "./browser-common.mjs";

const runtime = await loadRuntimeScript();
const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME_EXECUTABLE_PATH
});
try {
  const page = await browser.newPage();
  await page.route("**/*", (r) => r.abort());
  await page.setContent(
    `<style>.LabyrinthPanel_roomGrid_fixture{display:grid;grid-template-columns:repeat(8,76px);gap:2px;width:max-content}.LabyrinthPanel_roomCell_fixture{position:relative;box-sizing:border-box;width:76px;height:76px;border:1px solid black}.native{position:absolute;inset:0}</style><main class="GamePage_fixture"><div class="LabyrinthPanel_activeRun_fixture"><div class="LabyrinthPanel_roomGrid_fixture">${Array.from({ length: 64 }, (_, i) => `<div class="LabyrinthPanel_roomCell_fixture ${i === 0 ? "LabyrinthPanel_clearedRoom_fixture" : ""}" data-room-x="${i % 8}" data-room-y="${Math.floor(i / 8)}">${[1, 8].includes(i) ? '<span class="LabyrinthPanel_roomLevel_fixture">Lv.10</span>' : i === 27 ? '<span class="native">Lv.141</span>' : ""}</div>`).join("")}</div></div></main>`
  );
  await page.evaluate(() => {
    window.fixtureState = {
      character: { id: "beacon-zoom" },
      characterLabyrinth: {
        startedAt: "zoom",
        currentFloor: 1,
        beaconItemHrid: "/items/expert_beacon",
        beaconCount: 3,
        roomData: Array.from({ length: 8 }, () => Array(8).fill(null))
      }
    };
    document.querySelector(".GamePage_fixture").__reactFiber$fixture = {
      return: { stateNode: { state: window.fixtureState } }
    };
  });
  await page.addScriptTag({ content: runtime });
  await page.locator(".mwi-lab-beacons").waitFor({ state: "visible" });

  for (const scale of [1, 0.5, 1.5, 2, 1]) {
    const result = await page.evaluate((scale) => {
      document.querySelector(".LabyrinthPanel_roomGrid_fixture").style.zoom = String(scale);
      window.__mwiLabyrinthAssistant.refresh();
      const marks = [...document.querySelectorAll(".mwi-lab-beacon-pin")];
      return {
        count: marks.length,
        pin: marks[0]?.textContent,
        crowded: document.querySelector(".native").parentElement.querySelectorAll(".mwi-lab-beacon-pin").length,
        contained: marks.every((el) => {
          const r = el.getBoundingClientRect(),
            p = el.parentElement.getBoundingClientRect();
          return r.left >= p.left && r.right <= p.right + 0.5 && r.top >= p.top && r.bottom <= p.bottom + 0.5;
        })
      };
    }, scale);
    assert.ok(result.count >= 1);
    assert.equal(result.pin, "1");
    assert.equal(result.crowded, 0);
    assert.ok(result.contained, JSON.stringify({ scale, result }));
  }

  assert.equal(await page.locator(".mwi-lab-beacons").isVisible(), true);
  assert.equal(await page.locator(".mwi-lab-beacons details").count(), 0);
  const quantity = page.getByLabel("规划使用数量", { exact: true });
  for (const count of [1, 2, 3]) {
    await quantity.fill(String(count));
    await quantity.dispatchEvent("change");
    assert.equal(await page.locator(".mwi-lab-beacon-pin").count(), count);
    assert.equal(await page.locator("[data-mwi-lab-beacon-fill]").count(), [0, 13, 26, 37][count]);
    assert.equal(
      await page.evaluate(() =>
        [...document.querySelectorAll(".mwi-lab-beacon-pin")].every((n) => getComputedStyle(n).pointerEvents === "none")
      ),
      true
    );
  }

  await page.evaluate(() => {
    window.fixtureState.characterLabyrinth.beaconCount = 1;
    window.__mwiLabyrinthAssistant.refresh();
  });
  assert.equal(await quantity.inputValue(), "1");
  assert.equal(await page.locator(".mwi-lab-beacon-pin").count(), 1);

  await page.evaluate(() => {
    window.fixtureState.characterLabyrinth.beaconCount = 0;
    window.__mwiLabyrinthAssistant.refresh();
  });
  assert.equal(await page.locator(".mwi-lab-beacon-pin,[data-mwi-lab-beacon-fill]").count(), 0);

  await page.evaluate(() => window.__mwiLabyrinthAssistant.destroy());
  assert.equal(await page.locator(".mwi-lab-beacons").count(), 0);
  console.log("通过：一至三盏规划、库存变化、清理及 50%—200% 缩放。");
} finally {
  await browser.close();
}
