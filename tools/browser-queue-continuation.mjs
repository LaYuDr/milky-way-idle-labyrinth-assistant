/* global document, window */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { CHROME_EXECUTABLE_PATH, loadRuntimeScript } from "./browser-common.mjs";
import { ROOT } from "./project.mjs";

const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "test/fixtures/queue-continuation.json"), "utf8"));
const whiteOrigin = JSON.parse(fs.readFileSync(path.join(ROOT, "test/fixtures/queued-white-origin.json"), "utf8"));
const output = path.join(ROOT, ".workbench/queue-continuation");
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
    const page = await context.newPage(),
      errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent(
      `<style>body{margin:16px;background:#111218;color:#eee;font:13px system-ui}main{max-width:620px;margin:auto}#map{overflow:auto}.LabyrinthPanel_roomGrid_fixture{display:grid;grid-template-columns:repeat(7,64px);gap:3px;width:max-content}.cell{position:relative;height:64px;background:#191a23}.LabyrinthPanel_clearedRoom_fixture{background:#474774}.LabyrinthPanel_visibleRoom_fixture{background:#303047}.queued{background:#4955a4}.LabyrinthPanel_queueNumber_fixture{position:absolute;left:24px;top:24px;font-size:22px}.LabyrinthPanel_roomLevelWarning_fixture{color:#ff4c57}</style><main class="GamePage_fixture"><p>队列续接截图复现 · 本地测试</p><div id="map"><div class="LabyrinthPanel_roomGrid_fixture">${
        fixture.initialPath.length &&
        Array.from({ length: 49 }, (_, id) => {
          const level = fixture.red[id] ?? fixture.white[id];
          return `<div class="cell ${fixture.cleared.includes(id) ? "LabyrinthPanel_clearedRoom_fixture" : ""}" data-room-x="${id % 7}" data-room-y="${Math.floor(id / 7)}">${id === 0 ? "入口" : id === 48 ? '<span class="LabyrinthPanel_roomIcon_fixture">出口</span>' : level ? `<span class="LabyrinthPanel_roomLevel_fixture ${fixture.red[id] ? "LabyrinthPanel_roomLevelWarning_fixture" : ""}">Lv.${level}</span>` : ""}</div>`;
        }).join("")
      }</div></div></main>`
    );
    await page.evaluate(() => {
      window.fixtureState = {
        character: { id: "fixture" },
        characterLabyrinth: {
          roomData: Array.from({ length: 7 }, () => Array(7).fill(null)),
          currentFloor: 1,
          startedAt: "first"
        }
      };
      const game = document.querySelector(".GamePage_fixture");
      game.__reactFiber$fixture = { return: { stateNode: { state: window.fixtureState } } };
      window.cell = (id) => document.querySelector(`[data-room-x="${id % 7}"][data-room-y="${Math.floor(id / 7)}"]`);
      const neighbors7 = (id) => {
        const x = id % 7;
        const y = Math.floor(id / 7);
        const out = [];
        if (x > 0) out.push(id - 1);
        if (x < 6) out.push(id + 1);
        if (y > 0) out.push(id - 7);
        if (y < 6) out.push(id + 7);
        return out;
      };
      window.setQueue = (ids) => {
        document.querySelectorAll(".LabyrinthPanel_queueNumber_fixture").forEach((node) => node.remove());
        document
          .querySelectorAll(".cell")
          .forEach((node) => node.classList.remove("queued", "LabyrinthPanel_visibleRoom_fixture"));
        ids.forEach((id, index) => {
          window.cell(id).classList.add("queued");
          window
            .cell(id)
            .insertAdjacentHTML("beforeend", `<span class="LabyrinthPanel_queueNumber_fixture">${index + 1}</span>`);
          neighbors7(id).forEach((next) => window.cell(next).classList.add("LabyrinthPanel_visibleRoom_fixture"));
        });
        window.__mwiLabyrinthAssistant?.refresh?.();
      };
      window.orderedRouteIds = () =>
        [...document.querySelectorAll(".mwi-lab-route")]
          .filter((el) => el.dataset.treasure !== "true")
          .map((el) => {
            const cell = el.closest("[data-room-x][data-room-y]");
            return {
              id: Number(cell.dataset.roomY) * 7 + Number(cell.dataset.roomX),
              order: Number.parseInt(el.querySelector("b")?.textContent || "0", 10)
            };
          })
          .sort((a, b) => a.order - b.order)
          .map((item) => item.id);
      window.setQueue([2]);
      window.gameClicks = 0;
      document.querySelector(".LabyrinthPanel_roomGrid_fixture").addEventListener("click", () => window.gameClicks++);
    });
    const beforeSize = await page.locator(".LabyrinthPanel_roomGrid_fixture").boundingBox();
    await page.addScriptTag({ content: runtime });
    await page.waitForFunction(() => document.querySelectorAll(".mwi-lab-route").length > 0);
    const before = await page.locator(".LabyrinthPanel_roomGrid_fixture").boundingBox();
    assert.equal(before.width, beforeSize.width);
    assert.equal(before.height, beforeSize.height);
    assert.deepEqual(await page.evaluate(() => window.orderedRouteIds()), fixture.initialPath.slice(1));

    for (const count of [5, 6, 7, 8, 9, 10, 11]) {
      const queue = fixture.initialPath.slice(0, count);
      await page.evaluate((ids) => window.setQueue(ids), queue);
      const expectedSteps = fixture.initialPath.slice(count);
      assert.deepEqual(await page.evaluate(() => window.orderedRouteIds()), expectedSteps);
      assert.deepEqual(
        await page.locator(".mwi-lab-route b").allTextContents(),
        Array.from({ length: expectedSteps.length }, (_, i) => String(i + 1))
      );
      if (count <= 6) await page.screenshot({ path: path.join(output, `prefix-${count}-${width}.png`) });
    }

    async function changeQueue(ids) {
      await page.evaluate((ids) => window.setQueue(ids), ids);
    }

    await changeQueue(fixture.queues[3]);
    assert.equal(await page.locator('[data-room-x="4"][data-room-y="3"] .mwi-lab-route').count(), 0);

    await changeQueue([2]);
    assert.deepEqual(await page.evaluate(() => window.orderedRouteIds()), fixture.initialPath.slice(1));

    await changeQueue([3, 2]);
    assert.ok((await page.evaluate(() => window.orderedRouteIds())).length > 0);

    await changeQueue([2, 3, 10, 17, 24]);
    await page.evaluate(() => {
      window
        .cell(31)
        .insertAdjacentHTML(
          "beforeend",
          '<span class="LabyrinthPanel_roomLevel_fixture LabyrinthPanel_roomLevelWarning_fixture">Lv.150</span>'
        );
      window.__mwiLabyrinthAssistant.refresh();
    });
    assert.equal((await page.evaluate(() => window.orderedRouteIds())).includes(31), false);

    await page.evaluate(() => {
      window.fixtureState.characterLabyrinth.currentFloor = 2;
      window.__mwiLabyrinthAssistant.refresh();
    });
    assert.deepEqual(await page.locator(".LabyrinthPanel_roomGrid_fixture").boundingBox(), before);
    assert.equal(await page.evaluate(() => window.gameClicks), 0);

    // A second screenshot starts with no queue and several white frontier rooms.
    await page.evaluate((fixture) => {
      window.fixtureState.characterLabyrinth.currentFloor = 3;
      for (let id = 0; id < 49; id++) {
        const cell = window.cell(id),
          level = fixture.red[id] ?? fixture.white[id];
        cell.className = `cell ${fixture.cleared.includes(id) ? "LabyrinthPanel_clearedRoom_fixture" : ""}`;
        cell.innerHTML =
          id === 0
            ? "入口"
            : id === 48
              ? '<span class="LabyrinthPanel_roomIcon_fixture">出口</span>'
              : level
                ? `<span class="LabyrinthPanel_roomLevel_fixture ${fixture.red[id] ? "LabyrinthPanel_roomLevelWarning_fixture" : ""}">Lv.${level}</span>`
                : "";
      }
      window.__mwiLabyrinthAssistant.refresh();
    }, whiteOrigin);
    assert.deepEqual(await page.evaluate(() => window.orderedRouteIds()), whiteOrigin.initialPath.slice(1));
    await changeQueue([39]);
    assert.deepEqual(await page.evaluate(() => window.orderedRouteIds()), whiteOrigin.initialPath.slice(1));
    assert.deepEqual(await page.locator(".mwi-lab-route b").allTextContents(), ["1", "2", "3"]);
    assert.equal(await page.locator('[data-room-x="6"][data-room-y="4"] .mwi-lab-route').count(), 0);
    await page.screenshot({ path: path.join(output, `white-origin-selected-${width}.png`) });

    await page.evaluate(() => window.__mwiLabyrinthAssistant.destroy());
    await page.addScriptTag({ content: runtime });
    await page.waitForFunction(() => document.querySelectorAll(".mwi-lab-route").length === 3);
    assert.deepEqual(await page.evaluate(() => window.orderedRouteIds()), whiteOrigin.initialPath.slice(1));

    await changeQueue([39, 40]);
    assert.deepEqual(await page.evaluate(() => window.orderedRouteIds()), [41, 48]);
    await changeQueue([39, 33]);
    assert.equal(await page.locator('[data-room-x="5"][data-room-y="4"] .mwi-lab-route').count(), 0);
    await changeQueue([]);
    assert.deepEqual(await page.evaluate(() => window.orderedRouteIds()), whiteOrigin.initialPath.slice(1));

    await page.evaluate(() => window.__mwiLabyrinthAssistant.destroy());
    assert.equal(await page.locator(".mwi-lab-route").count(), 0);
    assert.deepEqual(errors, []);
    await context.close();
    console.log(
      `通过 ${width}px：截图前段批量/逐格入队稳定续接、标记连续、可选格不误判揭示、改选/取消/重排/变红/换层重新规划。`
    );
  }
} finally {
  await browser.close();
}
