/* global document, window */
// Unified route planning browser matrix (speed + off strategies, v1->v2 migration,
// stale gain override fallback, unified single-style markers, floor reset, destroy cleanup,
// zero WebSocket sends, desktop 1440px & narrow 390px).
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { CHROME_EXECUTABLE_PATH, loadOfflineClientData, loadRuntimeScript } from "./browser-common.mjs";
import { ROOT } from "./project.mjs";

const output = path.join(ROOT, ".workbench/route-display");
fs.mkdirSync(output, { recursive: true });
const runtime = await loadRuntimeScript();
const gameData = loadOfflineClientData();

function buildFixtureHtml() {
  const cells = [];
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const id = y * 8 + x;
      let cls = "cell";
      let inner = "";
      if (id === 0) {
        cls += " LabyrinthPanel_clearedRoom_fixture";
      } else if (id === 1) {
        inner = '<span class="LabyrinthPanel_roomLevel_fixture LabyrinthPanel_roomLevelWarning_fixture">Lv.232</span>';
      } else if (id === 8) {
        inner = '<span class="LabyrinthPanel_roomLevel_fixture">Lv.222</span>';
      } else if (id === 9) {
        inner = '<div class="LabyrinthPanel_roomIcon_fixture"><svg><use href="#loot"></use></svg></div>';
      } else if (id === 63) {
        inner = '<div class="LabyrinthPanel_roomIcon_fixture"><svg><use href="#labyrinth_end"></use></svg></div>';
      }
      cells.push(`<div class="${cls}" data-room-x="${x}" data-room-y="${y}">${inner}</div>`);
    }
  }
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    body{margin:16px;background:#121318;color:#eee;font:14px system-ui}
    .LabyrinthPanel_activeRun_fixture{display:flex;flex-direction:column;align-items:center}
    .LabyrinthPanel_roomGrid_fixture{display:grid;grid-template-columns:repeat(8,46px);gap:2px}
    .cell{height:46px;position:relative;background:#30334c;font-size:10px}
    .LabyrinthPanel_clearedRoom_fixture{background:#1f3d2e}
    .LabyrinthPanel_roomLevelWarning_fixture{color:#ff8080}
    .LabyrinthPanel_bottomArea_fixture{margin-top:8px;text-align:center}
  </style></head><body>
    <main class="GamePage_fixture">
      <div class="LabyrinthPanel_activeRun_fixture">
        <div class="LabyrinthPanel_roomGrid_fixture">${cells.join("")}</div>
      </div>
      <div class="LabyrinthPanel_bottomArea_fixture">
        <div class="LabyrinthPanel_label_fixture">第 11 层 (宝箱 6 / 6)</div>
      </div>
    </main>
  </body></html>`;
}

const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME_EXECUTABLE_PATH
});

const summary = {};
try {
  const html = buildFixtureHtml();
  for (const width of process.argv.includes("--narrow") ? [390] : [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 880 } });
    await context.route("**/*", (route) =>
      route.request().isNavigationRequest() ? route.fulfill({ contentType: "text/html", body: html }) : route.abort()
    );
    await context.addInitScript((data) => {
      window.localStorage.setItem("initClientData", JSON.stringify(data));
    }, gameData);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("http://mwi.fixture.test/");

    // Pre-seed route-display:v1 to verify automatic v1 -> v2 migration on load.
    await page.evaluate(() => {
      window.localStorage.setItem(
        "mwi-labyrinth:route-display:v1",
        JSON.stringify({ automatic: true, override: { key: '["char-alpha","run-11",1]', value: true } })
      );
      window.__wsSendCount = 0;
      const origSend = WebSocket.prototype.send;
      WebSocket.prototype.send = function (...args) {
        window.__wsSendCount += 1;
        return origSend.apply(this, args);
      };
      window.__longTasks = [];
      if (typeof PerformanceObserver === "function") {
        try {
          const obs = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (entry.duration > 50) window.__longTasks.push(entry.duration);
            }
          });
          obs.observe({ entryTypes: ["longtask"] });
        } catch {
          /* Ignore unsupported longtask observer. */
        }
      }

      const roomData = Array.from({ length: 8 }, () => Array.from({ length: 8 }, () => ({})));
      roomData[0][0] = { roomType: "/labyrinth_room_types/start", isCleared: true };
      roomData[0][1] = {
        roomType: "/labyrinth_room_types/skilling",
        skillHrid: "/skills/milking",
        recommendedLevel: 232,
        isCleared: false,
        entryCount: 0,
        failCount: 0
      };
      roomData[1][0] = {
        roomType: "/labyrinth_room_types/skilling",
        skillHrid: "/skills/foraging",
        recommendedLevel: 222,
        isCleared: false,
        entryCount: 0,
        failCount: 0
      };
      roomData[1][1] = { roomType: "/labyrinth_room_types/treasure", isCleared: false, entryCount: 0, failCount: 0 };
      roomData[7][7] = { roomType: "/labyrinth_room_types/descend", isCleared: false, entryCount: 0, failCount: 0 };

      window.testState = {
        character: { id: "char-alpha" },
        characterSetting: { labyrinthManualPathIgnoreSkip: false },
        characterSkillMap: {
          "/skills/milking": { level: 100, experience: 1000 },
          "/skills/foraging": { level: 120, experience: 1000 }
        },
        characterLabyrinth: {
          startedAt: "run-11",
          currentFloor: 1,
          totalTreasureRooms: 6,
          remainingTreasureRooms: 6,
          torchItemHrid: "/items/expert_torch",
          torchCount: 40,
          shroudItemHrid: "/items/expert_shroud",
          shroudCount: 8,
          beaconItemHrid: "/items/expert_beacon",
          beaconCount: 5,
          roomData
        }
      };
      const game = document.querySelector(".GamePage_fixture");
      game.__reactFiber$fixture = { return: { stateNode: { state: window.testState } } };
    });

    await page.addScriptTag({ content: runtime });

    const input = page.locator("#mwi-labyrinth-route-stop-floor");
    const btnOff = page.locator('.mwi-lab-strategy-btn[data-strategy="off"]');
    const btnSpeed = page.locator('.mwi-lab-strategy-btn[data-strategy="speed"]');
    const btnGain = page.locator('.mwi-lab-strategy-btn[data-strategy="gain"]');
    const deepPanel = page.locator("#mwi-labyrinth-deep-panel");
    const waitMarkers = (shown) =>
      page.waitForFunction((expected) => Boolean(document.querySelector(".mwi-lab-route")) === expected, shown);
    const setStopFloor = async (value) => {
      await input.fill(value);
      await input.press("Tab");
    };
    const setFloor = async (n) => {
      await page.evaluate((f) => {
        window.testState.characterLabyrinth.currentFloor = f;
        window.__mwiLabyrinthAssistant.refresh();
      }, n);
    };

    // 1. Default speed strategy on floor 1 + v1->v2 migration verified + no gain button
    await waitMarkers(true);
    assert.equal(await page.locator(".mwi-lab-strategy-btn").count(), 2);
    assert.equal(await btnGain.count(), 0, "gain strategy button must be removed");
    assert.equal(await btnSpeed.getAttribute("aria-checked"), "true");
    assert.equal(await deepPanel.isHidden(), true);
    assert.equal(await page.locator(".mwi-lab-deep-marker").count(), 0);
    const migratedV2 = await page.evaluate(() =>
      JSON.parse(window.localStorage.getItem("mwi-labyrinth:route-display:v2"))
    );
    assert.equal(migratedV2.automatic, true);
    assert.equal(migratedV2.override?.value, "speed");

    // 2. Stop-before-floor = 6: floors 1-5 -> speed, floor 11 -> off (hidden)
    await setStopFloor("6");
    await setFloor(5);
    await waitMarkers(true);
    assert.equal(await btnSpeed.getAttribute("aria-checked"), "true");

    await setFloor(11);
    await waitMarkers(false);
    assert.equal(await btnOff.getAttribute("aria-checked"), "true");
    assert.equal(await page.locator(".mwi-lab-beacons").isHidden(), false);

    // 3. Manual speed override on floor 11, then floor change resets override; layout has zero horizontal overflow
    await page.evaluate(() => {
      window.__longTasks = [];
    });
    await btnSpeed.click();
    await waitMarkers(true);
    assert.equal(await btnSpeed.getAttribute("aria-checked"), "true");
    assert.equal(await deepPanel.isHidden(), true);
    assert.equal(await page.locator(".mwi-lab-deep-marker").count(), 0);
    assert.match(await page.locator(".mwi-lab-beacon-preview").textContent(), /格揭示/);

    const layoutCheck = await page.evaluate(() => {
      const panel = document.querySelector("#mwi-labyrinth-planner");
      const routeCard = document.querySelector(".mwi-lab-route-card");
      const buttons = [...document.querySelectorAll(".mwi-lab-strategy-btn")];
      const pRect = panel.getBoundingClientRect();
      const bRects = buttons.map((b) => b.getBoundingClientRect());
      return {
        docOverflow: document.documentElement.scrollWidth > window.innerWidth,
        panelOverflow: panel.scrollWidth - panel.clientWidth,
        routeFits: routeCard.getBoundingClientRect().right <= pRect.right + 1,
        buttonCount: buttons.length,
        sameRow: bRects.length === 2 && Math.abs(bRects[0].top - bRects[1].top) < 1,
        evenWidth: bRects.length === 2 && Math.abs(bRects[0].width - bRects[1].width) < 2
      };
    });
    assert.equal(layoutCheck.docOverflow, false, JSON.stringify(layoutCheck));
    assert.equal(layoutCheck.panelOverflow, 0, JSON.stringify(layoutCheck));
    assert.equal(layoutCheck.routeFits, true, JSON.stringify(layoutCheck));
    assert.equal(layoutCheck.buttonCount, 2, JSON.stringify(layoutCheck));
    assert.equal(layoutCheck.sameRow, true, JSON.stringify(layoutCheck));
    assert.equal(layoutCheck.evenWidth, true, JSON.stringify(layoutCheck));
    await page.screenshot({ path: path.join(output, `route-two-buttons-${width}.png`) });

    // 4. Switch speed -> off, then change floor -> resets per-floor override cleanly
    await btnOff.click();
    await waitMarkers(false);
    assert.equal(await btnOff.getAttribute("aria-checked"), "true");
    assert.equal(await deepPanel.isHidden(), true);

    await btnSpeed.click();
    await waitMarkers(true);
    await setFloor(12);
    await waitMarkers(false);
    assert.equal(await btnOff.getAttribute("aria-checked"), "true");
    assert.equal(await deepPanel.isHidden(), true);
    assert.equal(await page.locator(".mwi-lab-route").count(), 0);

    // 5. Legacy "gain" override in route-display:v2 falls back cleanly on reload without activating deep panel
    await page.evaluate(() => {
      window.localStorage.setItem(
        "mwi-labyrinth:route-display:v2",
        JSON.stringify({ automatic: true, override: { key: '["char-alpha","run-11",12]', value: "gain" } })
      );
      window.__mwiLabyrinthAssistant.destroy();
    });
    await page.addScriptTag({ content: runtime });
    await page.waitForSelector("#mwi-labyrinth-planner");
    assert.equal(await page.locator(".mwi-lab-strategy-btn").count(), 2);
    assert.equal(await btnGain.count(), 0);
    assert.equal(await btnOff.getAttribute("aria-checked"), "true");
    assert.equal(await deepPanel.isHidden(), true);
    assert.equal(await page.locator(".mwi-lab-route").count(), 0);

    // 6. Storage failure handling
    await page.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new Error("storage blocked");
      };
    });
    await setStopFloor("8");
    assert.match(await page.locator(".mwi-lab-display-error").textContent(), /未能保存/);

    // 7. Zero WebSocket sends & zero >50ms main-thread long tasks
    const metrics = await page.evaluate(() => ({
      wsSendCount: window.__wsSendCount,
      longTasks: window.__longTasks
    }));
    assert.equal(metrics.wsSendCount, 0, "Zero WebSocket messages allowed");
    assert.equal(metrics.longTasks.length, 0, `Long tasks >50ms: ${JSON.stringify(metrics.longTasks)}`);

    // 8. Destroy assistant -> zero leftover DOM/markers/styles
    await page.evaluate(() => window.__mwiLabyrinthAssistant.destroy());
    assert.equal(await page.locator("#mwi-labyrinth-planner").count(), 0);
    assert.equal(await page.locator(".mwi-lab-route").count(), 0);
    assert.equal(await page.locator(".mwi-lab-deep-marker").count(), 0);
    assert.equal(await page.locator(".mwi-lab-beacon-pin").count(), 0);
    assert.equal(await page.locator("[data-mwi-lab-beacon-fill]").count(), 0);
    assert.equal(await page.locator("#mwi-labyrinth-theme-style").count(), 0);
    assert.deepEqual(errors, [], `Page errors on width=${width}: ${errors.join("; ")}`);

    summary[`w${width}`] = {
      wsSendCount: metrics.wsSendCount,
      longTasks: metrics.longTasks.length,
      buttonCount: layoutCheck.buttonCount
    };
    await context.close();
  }
} finally {
  await browser.close();
}

fs.writeFileSync(path.join(output, "results.json"), JSON.stringify(summary, null, 2));
console.log("统一路线规划浏览器矩阵通过（桌面+窄屏）：", JSON.stringify(summary));
