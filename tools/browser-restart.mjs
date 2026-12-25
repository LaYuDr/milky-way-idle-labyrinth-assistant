/* global window, document */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import {
  CHROME_EXECUTABLE_PATH,
  bundleEsmSnippet,
  loadOfflineClientData,
  loadRuntimeScript
} from "./browser-common.mjs";
import { ROOT } from "./project.mjs";

const directory = path.join(ROOT, ".workbench/restart-browser");
fs.mkdirSync(directory, { recursive: true });
await loadRuntimeScript();
const gameData = loadOfflineClientData();
const assistantFactoryBundle = await bundleEsmSnippet(
  `export { createAssistant } from "./src/main.js";`,
  "MwiBrowserRestartHarness"
);
const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME_EXECUTABLE_PATH
});
const results = [];
try {
  for (const [width, enableRestartAdvice] of [[390, false], ...[1440, 390, 320].map((value) => [value, true])]) {
    const context = await browser.newContext({ viewport: { width, height: 640 } });
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/static/js/main.fixture.chunk.js") {
        return route.fulfill({
          contentType: "application/javascript",
          body: "window.fixtureTravel={LabyrinthTravelTimeSeconds:1,LabyrinthInitialTravelTimeSeconds:3};"
        });
      }
      if (route.request().isNavigationRequest()) {
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><meta charset="utf-8"><script src="/static/js/main.fixture.chunk.js"></script><style>body{margin:20px;background:#24273b;color:#edf0fa;font:14px/1.5 system-ui}h1{font-size:16px}.Header_displayName_fixture{padding:12px 0}.LabyrinthPanel_roomGrid_fixture{display:grid;grid-template-columns:repeat(2,46px);gap:2px;width:max-content;margin-top:8px}.LabyrinthPanel_roomCell_fixture{width:46px;height:46px;background:#2c3047}.LabyrinthPanel_clearedRoom_fixture{background:#484e80}</style><main class="GamePage_fixture"><h1>提前重开提醒 · 离线测试</h1><div class="Header_actionName_fixture"><div class="Header_displayName_fixture">挤奶</div></div><div class="LabyrinthPanel_roomGrid_fixture"><div class="LabyrinthPanel_roomCell_fixture LabyrinthPanel_clearedRoom_fixture" data-room-x="0" data-room-y="0"></div><div class="LabyrinthPanel_roomCell_fixture" data-room-x="1" data-room-y="0"></div><div class="LabyrinthPanel_roomCell_fixture" data-room-x="0" data-room-y="1"></div><div class="LabyrinthPanel_roomCell_fixture" data-room-x="1" data-room-y="1"></div></div></main>`
        });
      }
      return route.abort();
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.clock.install({ time: new Date("2026-11-11T00:00:00Z") });
    await page.clock.pauseAt(new Date("2026-11-11T00:00:01Z"));
    await page.goto("https://restart.fixture.invalid/");
    await page.evaluate(() => {
      window.__MWI_LABYRINTH_SKIP_AUTO_MOUNT__ = true;
      class FixtureSocket extends EventTarget {
        send() {}
      }
      window.WebSocket = FixtureSocket;
      window.socket = new FixtureSocket();
      window.socket.addEventListener("message", (event) => {
        void event.data;
      });
      window.emitWs = (msg) => window.socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(msg) }));
      window.qrCalls = [];
      window.progress = {
        actionCounter: 1,
        actionTimeMs: 10000,
        successRate: 0.65,
        doubleProgressChance: 0.1,
        progressPerAction: 100,
        targetWorkValue: 1000,
        currentWorkValue: 0,
        timeoutAt: new Date(Date.now() + 110000).toISOString()
      };
      window.gameState = {
        character: { id: "restart-fixture" },
        characterActions: [{ id: 501, actionHrid: "/actions/labyrinth/explore" }],
        characterSetting: { insertToFrontOnStartNow: false },
        characterInfo: { actionQueueCap: 3 },
        labyrinthRoomProgress: window.progress,
        characterLabyrinth: {
          startedAt: "2026-11-11T00:00:00Z",
          currentFloor: 3,
          isActive: true,
          torchCount: 4,
          pathData: JSON.stringify([{ x: 0, y: 0 }]),
          roomData: [
            [
              {
                roomType: "/labyrinth_room_types/skilling",
                skillHrid: "/skills/milking",
                recommendedLevel: 120,
                entryCount: 1,
                isCleared: false
              },
              {}
            ],
            [{}, {}]
          ]
        }
      };
      window.gamePageInstance = {
        state: window.gameState,
        handleCancelCharacterAction: (id) => window.qrCalls.push(["cancel", id]),
        handleNewCharacterAction: (...args) => window.qrCalls.push(["start", args[0], args[9]]),
        handleMoveCharacterActionToFront: (id) => window.qrCalls.push(["promote", id])
      };
      document.querySelector(".GamePage_fixture").__reactFiber$fixture = {
        return: { stateNode: window.gamePageInstance }
      };
    });
    await page.addScriptTag({ content: assistantFactoryBundle });
    await page.evaluate((enabled) => {
      window.testApi = window.MwiBrowserRestartHarness.createAssistant({
        enableRestartAdvice: enabled
      });
    }, enableRestartAdvice);
    await page.clock.runFor(100);
    await page.evaluate(() => window.testApi.refresh());

    const notice = page.locator("#mwi-labyrinth-calc-live-action-rate");
    const liveCard = page.locator("#mwi-labyrinth-calc-live-card");
    const assertNoOverflow = async (locator, label) => {
      const geometry = await locator.evaluate((el) => ({
        right: el.getBoundingClientRect().right,
        left: el.getBoundingClientRect().left,
        width: document.documentElement.clientWidth,
        scroll: el.scrollWidth,
        client: el.clientWidth
      }));
      assert.ok(
        geometry.right <= geometry.width + 0.5 && geometry.left >= -0.5 && geometry.scroll <= geometry.client + 1,
        `${label} (${width}px): ${JSON.stringify(geometry)}`
      );
    };
    const assertSingleLineNotice = async (label) => {
      const metrics = await notice.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const textRects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
        const lineHeight = Number.parseFloat(window.getComputedStyle(el).lineHeight) || 18;
        const box = el.getBoundingClientRect();
        return {
          rectCount: textRects.length,
          height: box.height,
          lineHeight,
          scroll: el.scrollWidth,
          client: el.clientWidth
        };
      });
      assert.ok(
        metrics.rectCount === 1 && metrics.height <= metrics.lineHeight * 1.5 && metrics.scroll <= metrics.client + 1,
        `${label} wrapped or truncated (${width}px): ${JSON.stringify(metrics)}`
      );
    };

    if (!enableRestartAdvice) {
      const before = await notice.innerText();
      assert.match(before, /19\.5%.*11/);
      assert.doesNotMatch(await notice.getAttribute("title"), /重开/);
      await page.clock.fastForward(1000);
      assert.equal(await notice.innerText(), before);
      await page.evaluate(() => {
        window.progress.actionCounter++;
        window.testApi.refresh();
      });
      assert.match(await notice.innerText(), /10/);
      assert.doesNotMatch(await notice.innerText(), /重开省|继续本场/);
      await page.evaluate(() => window.testApi.destroy());
      assert.deepEqual(errors, []);
      await context.close();
      console.log("关闭重开建议时，剩余胜率随行动更新");
      continue;
    }

    assert.equal(await page.locator(".mwi-labyrinth-calc-clear-rate-control__restart-toggle").count(), 0);
    assert.match(await notice.innerText(), /重开省 \d+s/);
    assert.equal(await notice.getAttribute("data-restart-advice"), "restart");
    assert.match(await notice.getAttribute("title"), /重开耗时 5 秒/);
    assert.equal(await liveCard.getAttribute("data-advice"), "restart");
    const skillingCardText = await liveCard.innerText();
    assert.match(skillingCardText, /建议重开 · 省 \d+s/);
    assert.match(skillingCardText, /打完约 \d+s · 重开约 \d+s/);
    await assertNoOverflow(notice, "skilling-notice");
    await assertSingleLineNotice("skilling-notice");
    await assertNoOverflow(liveCard, "skilling-card");
    await page.screenshot({ path: path.join(directory, `restart-${width}.png`) });

    await page.clock.fastForward(9000);
    assert.match(await notice.innerText(), /继续本场/);
    assert.equal(await notice.getAttribute("data-restart-advice"), "continue");
    await page.clock.fastForward(1000);
    assert.doesNotMatch(await notice.innerText(), /重开省|继续本场/);
    assert.match(await notice.getAttribute("title"), /等待新的动作结果/);

    await page.evaluate(() => {
      window.progress = {
        ...window.progress,
        actionCounter: 10,
        actionTimeMs: 11000,
        targetWorkValue: 500,
        timeoutAt: new Date(Date.now() + 10000).toISOString()
      };
      window.gameState.labyrinthRoomProgress = window.progress;
      window.testApi.refresh();
    });
    assert.match(await notice.innerText(), /剩 0 次.*重开省 6s/);
    await page.clock.fastForward(6000);
    assert.match(await notice.innerText(), /等待本场结束/);

    await page.evaluate(() => {
      window.progress.currentWorkValue = 500;
      window.testApi.refresh();
    });
    assert.match(await notice.innerText(), /已达目标/);

    await page.evaluate(() => {
      window.progress = {
        actionCounter: 5,
        actionTimeMs: 8000,
        successRate: 0.55,
        doubleProgressChance: 0.1,
        targetLevel: 5,
        currentEnhLevel: 0,
        timeoutAt: new Date(Date.now() + 80000).toISOString()
      };
      window.gameState.labyrinthRoomProgress = window.progress;
      window.testApi.refresh();
    });
    assert.match(await notice.innerText(), /\+0\/\+5/);
    await page.screenshot({ path: path.join(directory, `enhancing-${width}.png`) });

    // Combat restart with persisted baseline + real WASM resume + 2-eval confirmation + stale
    await page.evaluate((clientData) => {
      localStorage.setItem("initClientData", JSON.stringify(clientData));
      const startIso = new Date(Date.now()).toISOString();
      const scope = JSON.stringify(["restart-fixture", "2026-11-11T00:00:00Z", 10]);
      localStorage.setItem(
        "mwi-labyrinth:calculator:room-results:v1:character:restart-fixture",
        JSON.stringify({
          schema: 1,
          scope,
          rooms: [
            {
              key: "0,0",
              savedAt: Date.now(),
              combatPreview: {
                monsterHrid: "/monsters/frost_sniper",
                liveCombatBaseline: {
                  trials: 2500,
                  successes: 1200,
                  failedByDeath: 0,
                  failedByTimeout: 1300,
                  totalSpentSeconds: 1200 * 102 + 1300 * 120,
                  minElapsedSeconds: 74,
                  maxElapsedSeconds: 120,
                  durationM2SecondsSquared: 2500 * 115,
                  durationSuccessComomentSeconds: 1200 * (102 - 111.36)
                }
              }
            }
          ]
        })
      );
      window.gameState = {
        ...window.gameState,
        labyrinthRoomProgress: null,
        characterSkillMap: {
          "/skills/stamina": { level: 600, experience: 100 },
          "/skills/intelligence": { level: 100, experience: 100 },
          "/skills/attack": { level: 240, experience: 100 },
          "/skills/melee": { level: 240, experience: 100 },
          "/skills/defense": { level: 600, experience: 100 },
          "/skills/ranged": { level: 100, experience: 100 },
          "/skills/magic": { level: 100, experience: 100 }
        },
        characterItemByLocationMap: {
          "/item_locations/main_hand": { itemHrid: "/items/chaotic_flail_refined", enhancementLevel: 15, count: 1 }
        },
        characterLabyrinth: {
          ...window.gameState.characterLabyrinth,
          currentFloor: 10,
          pathData: JSON.stringify([{ x: 0, y: 0 }]),
          roomData: [
            [
              {
                roomType: "/labyrinth_room_types/combat",
                monsterHrid: "/monsters/frost_sniper",
                recommendedLevel: 120
              },
              {}
            ],
            [{}, {}]
          ]
        },
        battleId: "b-live-1",
        combatStartTime: startIso,
        labyrinthBattleMonsters: [
          { combatMonsterHrid: "/monsters/frost_sniper", currentHitpoints: 21120, maxHitpoints: 21120 }
        ],
        combatUnitInBattle: { character: { id: "restart-fixture" }, currentHitpoints: 6100, maxHitpoints: 6100 }
      };
      window.gamePageInstance.state = window.gameState;
      window.emitWs({ type: "new_battle", battleId: "b-live-1", combatStartTime: startIso });
      window.testApi.refresh();
    }, gameData);
    await page.clock.fastForward(40000);
    await page.evaluate(() => {
      window.gameState.labyrinthBattleMonsters[0].currentHitpoints = 19000;
      window.emitWs({ type: "battle_updated", battleId: "b-live-1" });
      window.testApi.refresh();
    });
    await page.clock.runFor(150);
    await page.waitForFunction(() => {
      const card = document.getElementById("mwi-labyrinth-calc-live-card");
      return Boolean(
        card && (card.getAttribute("title") || "").includes("WASM 续算") && card.innerText.includes("重开确认中")
      );
    });
    assert.equal(await liveCard.getAttribute("data-advice"), "continue");
    await page.clock.fastForward(1100);
    await page.evaluate(() => {
      window.emitWs({ type: "battle_updated", battleId: "b-live-1" });
      window.testApi.refresh();
    });
    assert.match(await notice.innerText(), /实时 \d+% · 开局 \d+% · 重开省 \d+s/);
    assert.equal(await liveCard.getAttribute("data-mode"), "combat");
    assert.equal(await liveCard.getAttribute("data-advice"), "restart");
    await page.screenshot({ path: path.join(directory, `combat-restart-${width}.png`) });

    // Stale (> 3s without battle_updated) withdraws advice and shows freshness status.
    await page.clock.fastForward(4000);
    assert.equal(await liveCard.getAttribute("data-advice"), "stale");
    assert.match(await liveCard.innerText(), /已停更/);

    // Quick-restart two-step button flow (zero shift across steps)
    await page.evaluate(() => {
      window.qrCalls = [];
      window.progress = {
        actionCounter: 1,
        actionTimeMs: 10000,
        successRate: 0.65,
        doubleProgressChance: 0.1,
        progressPerAction: 100,
        targetWorkValue: 1000,
        currentWorkValue: 0,
        timeoutAt: new Date(Date.now() + 110000).toISOString()
      };
      window.gameState = {
        character: { id: "restart-fixture" },
        characterActions: [{ id: 501, actionHrid: "/actions/labyrinth/explore" }],
        characterSetting: { insertToFrontOnStartNow: false },
        characterInfo: { actionQueueCap: 3 },
        labyrinthRoomProgress: window.progress,
        characterLabyrinth: {
          startedAt: "run-browser-1",
          currentFloor: 3,
          isActive: true,
          torchCount: 4,
          pathData: JSON.stringify([{ x: 0, y: 0 }]),
          roomData: [
            [
              {
                roomType: "/labyrinth_room_types/skilling",
                skillHrid: "/skills/milking",
                recommendedLevel: 120,
                entryCount: 1,
                isCleared: false
              },
              {}
            ],
            [{}, {}]
          ]
        }
      };
      window.gamePageInstance.state = window.gameState;
      window.testApi.refresh();
    });
    const cardRestartBtn = liveCard.locator(".mwi-labyrinth-calc-live-card__restart-btn");
    const cardCancelBtn = liveCard.locator(".mwi-labyrinth-calc-live-card__cancel-btn");
    assert.equal(await cardRestartBtn.isVisible(), true);
    assert.match(await cardRestartBtn.innerText(), /撤离重开（1\/2）/);
    const measureCardBtn = async () => {
      const btn = await cardRestartBtn.boundingBox();
      const card = await liveCard.boundingBox();
      return { relX: btn.x - card.x, relY: btn.y - card.y, width: btn.width, height: btn.height };
    };
    const step1CardBox = await measureCardBtn();

    await cardRestartBtn.click();
    assert.equal(await cardRestartBtn.isDisabled(), true);
    assert.equal(await cardRestartBtn.getAttribute("aria-busy"), "true");
    assert.match(await cardRestartBtn.innerText(), /撤离中…/);
    assert.deepEqual(await page.evaluate(() => window.qrCalls), [["cancel", 501]]);

    await page.evaluate(() => {
      window.gameState = {
        ...window.gameState,
        characterActions: [],
        labyrinthRoomProgress: null
      };
      window.gamePageInstance.state = window.gameState;
    });
    await page.clock.fastForward(160);
    assert.equal(await liveCard.isVisible(), true);
    assert.equal(await cardRestartBtn.isDisabled(), false);
    assert.match(await cardRestartBtn.innerText(), /重新进入（2\/2）/);
    assert.equal(await cardCancelBtn.isVisible(), true);
    const step2CardBox = await measureCardBtn();
    assert.ok(
      Math.abs(step2CardBox.relX - step1CardBox.relX) <= 1 &&
        Math.abs(step2CardBox.relY - step1CardBox.relY) <= 1 &&
        Math.abs(step2CardBox.width - step1CardBox.width) <= 1 &&
        Math.abs(step2CardBox.height - step1CardBox.height) <= 1,
      `card restart button shifted (${width}px): ${JSON.stringify({ step1CardBox, step2CardBox })}`
    );

    await cardRestartBtn.click();
    assert.deepEqual(await page.evaluate(() => window.qrCalls), [
      ["cancel", 501],
      ["start", "/actions/labyrinth/explore", true]
    ]);

    // Three-step multi-queue flow (insertToFrontOnStartNow=false with >=2 queued actions)
    await page.evaluate(() => {
      window.qrCalls = [];
      window.gameState = {
        ...window.gameState,
        labyrinthRoomProgress: {
          ...window.progress,
          actionCounter: 0,
          timeoutAt: new Date(Date.now() + 120000).toISOString()
        },
        characterActions: [
          { id: 601, actionHrid: "/actions/labyrinth/explore" },
          { id: 602, actionHrid: "/actions/alchemy/transmute" },
          { id: 603, actionHrid: "/actions/foraging/volcanic_coffee_bean" }
        ],
        characterSetting: { insertToFrontOnStartNow: false },
        characterInfo: { actionQueueCap: 13 }
      };
      window.gamePageInstance.state = window.gameState;
      window.testApi.refresh();
    });
    assert.match(await cardRestartBtn.innerText(), /添加队列（1\/3）/);
    await cardRestartBtn.click();
    assert.deepEqual(await page.evaluate(() => window.qrCalls), [["start", "/actions/labyrinth/explore", false]]);

    await page.evaluate(() => {
      window.gameState = {
        ...window.gameState,
        characterActions: [
          { id: 601, actionHrid: "/actions/labyrinth/explore" },
          { id: 602, actionHrid: "/actions/alchemy/transmute" },
          { id: 603, actionHrid: "/actions/foraging/volcanic_coffee_bean" },
          { id: 604, actionHrid: "/actions/labyrinth/explore" }
        ]
      };
      window.gamePageInstance.state = window.gameState;
    });
    await page.clock.fastForward(160);
    assert.match(await cardRestartBtn.innerText(), /重开（2\/3）/);
    await cardRestartBtn.click();
    assert.deepEqual(await page.evaluate(() => window.qrCalls[1]), ["cancel", 601]);

    await page.evaluate(() => {
      window.gameState = {
        ...window.gameState,
        characterActions: [
          { id: 602, actionHrid: "/actions/alchemy/transmute" },
          { id: 603, actionHrid: "/actions/foraging/volcanic_coffee_bean" },
          { id: 604, actionHrid: "/actions/labyrinth/explore" }
        ],
        labyrinthRoomProgress: null
      };
      window.gamePageInstance.state = window.gameState;
    });
    await page.clock.fastForward(160);
    assert.match(await cardRestartBtn.innerText(), /置顶重进（3\/3）/);
    await cardRestartBtn.click();
    assert.deepEqual(await page.evaluate(() => window.qrCalls[2]), ["promote", 604]);

    await page.evaluate(() => window.testApi.destroy());
    await page.clock.fastForward(2000);
    assert.equal(await notice.count(), 0);
    assert.equal(await page.locator("#mwi-labyrinth-calc-quick-restart-header").count(), 0);
    assert.deepEqual(errors, []);
    results.push({ width, passed: true });
    await context.close();
  }
} finally {
  await browser.close();
}
fs.writeFileSync(path.join(directory, "results.json"), JSON.stringify(results, null, 2) + "\n");
console.log(JSON.stringify(results));
