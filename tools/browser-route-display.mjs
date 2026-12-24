/* global document, window */
// Unified route planning browser matrix (speed + gain + off strategies, v1->v2 migration,
// unified single-style markers, beacon menu quantity cap, floor/run/char reset, destroy cleanup,
// zero WebSocket sends, desktop 1440px & narrow 390px).
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { ROOT } from "./project.mjs";

const output = path.join(ROOT, ".workbench/route-display");
fs.mkdirSync(output, { recursive: true });

const files = [
  "src/core.js",
  "src/ui/sidebar.js",
  "src/runtime/map-reader.js",
  "src/runtime/shrouds.js",
  "src/runtime/beacons.js",
  "src/planner/rules.js",
  "src/planner/steiner.js",
  "src/planner/belief.js",
  "src/planner/rollout.js",
  "src/planner/values.js",
  "src/planner/route-plan.js",
  "src/runtime/deep-planner-worker.js",
  "src/ui/theme.js",
  "src/ui/companion-tools.js",
  "src/ui/beacon-view.js",
  "src/ui/deep-planner-view.js",
  "src/ui/panel-layout.js",
  "src/ui/planner-view.js",
  "src/userscript.js"
];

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
    <main>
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
  executablePath: process.env.MWI_TEST_CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
});

const summary = {};
try {
  const html = buildFixtureHtml();
  for (const width of process.argv.includes("--narrow") ? [390] : [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 880 } });
    await context.route("**/*", (route) =>
      route.request().isNavigationRequest() ? route.fulfill({ contentType: "text/html", body: html }) : route.abort()
    );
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
      // Read-only room evaluations via getRoomEvaluations (no DOM badge parsing, G3!).
      window.MwiLabyrinthCalculator = {
        create: () => ({
          getRoomEvaluations: () => ({
            "1,0": { p: 0.45, t_s: 60, t_f: 120, σ: 1, queueable: false },
            "0,1": { p: 0.95, t_s: 32, t_f: 120, σ: 1, queueable: true }
          }),
          context: {
            getGameState: () => window.testState
          },
          destroy() {}
        })
      };
    });

    for (const file of files) {
      await page.addScriptTag({ content: fs.readFileSync(path.join(ROOT, file), "utf8") });
    }

    const markers = page.locator(".mwi-lab-route");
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
      }, n);
      await page.waitForTimeout(1100);
    };

    // 1. Default speed strategy on floor 1 + v1->v2 migration verified
    await waitMarkers(true);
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

    // 3. Switch to GAIN strategy on floor 11 -> unified .mwi-lab-route markers, beacon menu visible, zero .mwi-lab-deep-marker!
    await page.evaluate(() => {
      window.__longTasks = [];
    });
    const t0 = Date.now();
    await btnGain.click();
    await page.waitForFunction(() => {
      const stage = document.querySelector("#mwi-labyrinth-deep-panel")?.dataset.stage;
      return stage === "coarse" || stage === "refined";
    });
    const firstResultMs = Date.now() - t0;
    await page.waitForFunction(() => document.querySelector("#mwi-labyrinth-deep-panel")?.dataset.stage === "refined", {
      timeout: 6000
    });

    assert.equal(await btnGain.getAttribute("aria-checked"), "true");
    assert.equal(await deepPanel.isHidden(), false);
    assert.equal(
      await page.locator(".mwi-lab-beacons").isHidden(),
      false,
      "beacon menu must stay visible in gain strategy"
    );
    assert.equal(await page.locator(".mwi-lab-deep-marker").count(), 0, "legacy deep markers must not exist");
    assert.ok((await markers.count()) > 0, "gain strategy renders via unified .mwi-lab-route markers");
    assert.equal(await page.locator("#mwi-labyrinth-deep-panel details, #mwi-labyrinth-deep-panel summary").count(), 0);
    assert.equal(await page.locator(".mwi-lab-deep-caliber").count(), 0);

    const rowTexts = await page.locator("#mwi-labyrinth-deep-panel tbody tr td:first-child").allTextContents();
    assert.ok(rowTexts.some((t) => t.includes("收益推荐") || t.includes("止损推荐")));
    assert.equal(await page.locator("#mwi-labyrinth-deep-panel .mwi-lab-deep-pref-btn").count(), 3);
    assert.equal(await page.locator("#mwi-labyrinth-deep-panel .mwi-lab-deep-unknown").isHidden(), false);
    // Verify zero fog cells are marked as route steps in gain mode!
    const fogSteps = await page.evaluate(() => {
      const nodes = [...document.querySelectorAll("[data-room-x][data-room-y]")];
      return nodes.filter((el) => {
        if (!el.querySelector(".mwi-lab-route")) return false;
        const x = Number(el.dataset.roomX);
        const y = Number(el.dataset.roomY);
        const isExit = x === 7 && y === 7;
        const hasLevel = Boolean(el.querySelector('[class*="LabyrinthPanel_roomLevel"]')?.textContent?.trim());
        const hasIcon = Boolean(el.querySelector('[class*="LabyrinthPanel_roomIcon"]'));
        const cleared = el.className.includes("LabyrinthPanel_clearedRoom");
        return !isExit && !hasLevel && !hasIcon && !cleared;
      }).length;
    });
    assert.equal(fogSteps, 0, "gain strategy must never route through unrevealed fog cells");

    // Check beacon quantity cap = 0 disables gain beacon recommendation
    await page.locator("#mwi-lab-beacon-quantity").fill("0");
    await page.locator("#mwi-lab-beacon-quantity").dispatchEvent("change");
    await page.waitForFunction(() => document.querySelector(".mwi-lab-beacon-preview")?.textContent === "未启用");
    assert.equal(await page.locator(".mwi-lab-beacon-pin").count(), 0);
    await page.locator("#mwi-lab-beacon-quantity").fill("1");
    await page.locator("#mwi-lab-beacon-quantity").dispatchEvent("change");

    // Verify layout integrity (zero horizontal overflow)
    const layoutCheck = await page.evaluate(() => {
      const panel = document.querySelector("#mwi-labyrinth-planner");
      const deep = document.querySelector("#mwi-labyrinth-deep-panel");
      const routeCard = document.querySelector(".mwi-lab-route-card");
      const table = document.querySelector("#mwi-labyrinth-deep-panel table");
      const pRect = panel.getBoundingClientRect();
      return {
        docOverflow: document.documentElement.scrollWidth > window.innerWidth,
        panelOverflow: panel.scrollWidth - panel.clientWidth,
        deepOverflow: deep.scrollWidth - deep.clientWidth,
        routeFits: routeCard.getBoundingClientRect().right <= pRect.right + 1,
        tableFits: table.getBoundingClientRect().right <= pRect.right + 1
      };
    });
    assert.equal(layoutCheck.docOverflow, false, JSON.stringify(layoutCheck));
    assert.equal(layoutCheck.panelOverflow, 0, JSON.stringify(layoutCheck));
    assert.equal(layoutCheck.deepOverflow, 0, JSON.stringify(layoutCheck));
    assert.equal(layoutCheck.routeFits, true, JSON.stringify(layoutCheck));
    assert.equal(layoutCheck.tableFits, true, JSON.stringify(layoutCheck));
    await page.screenshot({ path: path.join(output, `unified-gain-${width}.png`) });

    // 4. Switch gain -> speed -> off: zero stale markers & clean transitions
    await btnSpeed.click();
    await waitMarkers(true);
    assert.equal(await deepPanel.isHidden(), true);
    assert.equal(await page.locator(".mwi-lab-deep-marker").count(), 0);
    assert.match(await page.locator(".mwi-lab-beacon-preview").textContent(), /格揭示/);

    await btnOff.click();
    await waitMarkers(false);
    assert.equal(await deepPanel.isHidden(), true);

    // 5. Switch to gain, then change floor -> resets per-floor override to off (floor 12 >= 6), zero leftover markers!
    await btnGain.click();
    await page.waitForFunction(() => document.querySelectorAll(".mwi-lab-route").length > 0);
    await setFloor(12);
    await waitMarkers(false);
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

    // 7. Zero WebSocket sends & zero >50ms main-thread long tasks during planning
    const metrics = await page.evaluate(() => ({
      wsSendCount: window.__wsSendCount,
      longTasks: window.__longTasks
    }));
    assert.equal(metrics.wsSendCount, 0, "Zero WebSocket messages allowed");
    assert.equal(metrics.longTasks.length, 0, `Long tasks >50ms: ${JSON.stringify(metrics.longTasks)}`);
    assert.ok(firstResultMs <= 200, `First browser Worker result took ${firstResultMs}ms`);

    // 8. Destroy assistant -> zero leftover DOM/markers/styles
    await page.evaluate(() => window.__mwiLabyrinthAssistant.destroy());
    assert.equal(await page.locator("#mwi-labyrinth-planner").count(), 0);
    assert.equal(await page.locator(".mwi-lab-route").count(), 0);
    assert.equal(await page.locator(".mwi-lab-deep-marker").count(), 0);
    assert.equal(await page.locator(".mwi-lab-beacon-pin").count(), 0);
    assert.equal(await page.locator("[data-mwi-lab-beacon-fill]").count(), 0);
    assert.equal(await page.locator("#mwi-labyrinth-deep-planner-style").count(), 0);
    assert.deepEqual(errors, [], `Page errors on width=${width}: ${errors.join("; ")}`);

    summary[`w${width}`] = {
      firstResultMs,
      wsSendCount: metrics.wsSendCount,
      longTasks: metrics.longTasks.length,
      rowCount: rowTexts.length
    };
    await context.close();
  }
} finally {
  await browser.close();
}

fs.writeFileSync(path.join(output, "results.json"), JSON.stringify(summary, null, 2));
console.log("统一路线规划浏览器矩阵通过（桌面+窄屏）：", JSON.stringify(summary));
