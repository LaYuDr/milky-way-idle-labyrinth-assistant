/* global document, window */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { CHROME_EXECUTABLE_PATH, bundleEsmSnippet, loadRuntimeScript } from "./browser-common.mjs";
import { ROOT } from "./project.mjs";

// Route markers remain bounded inside their cells across room contents and zoom levels.
const output = path.join(ROOT, ".workbench/route-chips");
fs.mkdirSync(output, { recursive: true });
await loadRuntimeScript();
const plannerPanelScript = await bundleEsmSnippet(
  `export { createPlannerPanel } from "./src/ui/planner-panel.js";`,
  "MwiBrowserChipHelpers"
);
const level = (text) => `<span class="LabyrinthPanel_roomLevel_fixture">${text}</span>`;
const icon =
  '<div class="LabyrinthPanel_roomIcon_fixture"><svg width="34" height="34"><circle cx="17" cy="17" r="15" fill="#7c8ce0"/></svg></div>';
const badge = (text) => `<span class="mwi-labyrinth-calc-clear-rate-badge"><b>${text}</b></span>`;
const room = (lv, rate) => level(lv) + icon + badge(rate);
const contents = {
  1: room("Lv.188", "10% 999+"),
  2: level("Lv.196") + icon, // badge arrives later
  5: room("Lv.181", "24% 437s"),
  9: '<div class="LabyrinthPanel_pendingQueueOverlay_fixture"></div>',
  13: room("Lv.194", "17% 678s"),
  15: '<div class="LabyrinthPanel_roomIcon_fixture"><svg width="26" height="26"><path d="M4 2v22M4 3h16l-4 6 4 6H4" stroke="#fff" fill="none"/></svg></div>'
};
const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME_EXECUTABLE_PATH
});
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.route("**/*", (route) => route.abort());
    await page.setContent(
      `<style>body{background:#161722;color:white;font:14px system-ui}main{margin:60px auto;width:330px}#grid{display:grid;grid-template-columns:repeat(4,76px);gap:4px}
.cell{height:76px;position:relative;background:#30334c}.cleared{background:#484e80}
.LabyrinthPanel_roomLevel_fixture{position:absolute;left:4px;top:2px;color:#e05555;font-size:15px;line-height:18px}
.LabyrinthPanel_roomIcon_fixture{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);line-height:0}
.mwi-labyrinth-calc-clear-rate-badge{position:absolute;right:1px;bottom:1px;z-index:9;padding:1px 3px;border-radius:3px;background:#d64545;font:700 10px/12px sans-serif;white-space:nowrap}
.LabyrinthPanel_pendingQueueOverlay_fixture{position:absolute;inset:0;background:rgba(145,216,228,.15)}</style>
<main><div id="grid">${Array.from({ length: 16 }, (_, id) => `<div class="cell ${id === 0 ? "cleared" : ""}" data-id="${id}">${contents[id] || ""}</div>`).join("")}</div></main>`
    );
    await page.addScriptTag({ content: plannerPanelScript });
    await page.evaluate(() => {
      const cells = Array.from({ length: 16 }, (_, id) => ({
        type: id === 0 ? "start" : id === 15 ? "exit" : "challenge",
        visited: id === 0,
        entered: id === 0,
        revealed: true,
        passable: true
      }));
      window.chipMap = {
        size: 4,
        cells,
        grid: document.querySelector("#grid"),
        nodes: [...document.querySelectorAll(".cell")]
      };
      window.chipView = window.MwiBrowserChipHelpers.createPlannerPanel({ doc: document, win: window });
      window.chipView.update(window.chipMap, {
        main: { source: 0, path: [0, 1, 2, 6, 5, 9, 13, 14, 15], cost: 8, explorationOptimal: true },
        treasures: []
      });
      window.chipBoundsProblems = () => {
        const problems = [];
        for (const chip of document.querySelectorAll(".mwi-lab-route b")) {
          if (chip.hidden) continue;
          const cell = chip.closest(".cell"),
            a = chip.getBoundingClientRect(),
            box = cell.getBoundingClientRect();
          if (
            a.left < box.left - 0.5 ||
            a.right > box.right + 0.5 ||
            a.top < box.top - 0.5 ||
            a.bottom > box.bottom + 0.5
          )
            problems.push(`${cell.dataset.id}: outside`);
        }
        return problems;
      };
    });
    const chipText = (id) => page.locator(`[data-id="${id}"] .mwi-lab-route b`).textContent();
    // DOM order: rooms 1, 2, 5, 6, 9, 13, 14, 15 carry route numbers 1, 2, 4, 3, 5, 6, 7, 8.
    assert.deepEqual(await page.locator(".mwi-lab-route b").allTextContents(), [
      "1",
      "2",
      "4",
      "3",
      "5",
      "6",
      "7",
      "8"
    ]);
    assert.deepEqual(await page.evaluate(() => window.chipBoundsProblems()), []);
    assert.equal(await chipText(5), "4");
    await page.screenshot({ path: path.join(output, `chips-${width}.png`) });
    // A win-rate badge rendered after drawing keeps route numbers inside cells on refresh.
    await page.evaluate(() => {
      document
        .querySelector('[data-id="2"]')
        .insertAdjacentHTML("beforeend", '<span class="mwi-labyrinth-calc-clear-rate-badge"><b>8% 999+</b></span>');
      window.chipView.updateReveal(window.chipMap);
    });
    assert.deepEqual(await page.evaluate(() => window.chipBoundsProblems()), []);
    assert.equal(await chipText(2), "2");
    for (const zoom of ["0.5", "2", "1"]) {
      await page.evaluate((value) => {
        window.chipMap.grid.style.zoom = value;
        window.chipView.updateReveal(window.chipMap);
      }, zoom);
      assert.deepEqual(await page.evaluate(() => window.chipBoundsProblems()), [], `zoom ${zoom}`);
      if (zoom === "2")
        await page.screenshot({ path: path.join(output, `chips-zoom200-${width}.png`), fullPage: true });
    }
    await page.evaluate(() => window.chipView.destroy());
    assert.equal(await page.locator(".mwi-lab-route").count(), 0);
    await page.close();
  }
  console.log("已验证桌面与窄屏：路线序号按顺序渲染在房间格内、50%/200% 缩放不越界、销毁完全清理。");
} finally {
  await browser.close();
}
