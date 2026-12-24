/* global window, document */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import sources from "./runtime-sources.mjs";
import { ROOT } from "./project.mjs";
const directory = path.join(ROOT, ".workbench/restart-browser");
fs.mkdirSync(directory, { recursive: true });
const scripts = sources
  .filter((file) => file.startsWith("src/calculator/") || file.startsWith("src/vendor/") || file == "src/ui/theme.js")
  .map((file) => fs.readFileSync(path.join(ROOT, file), "utf8"))
  .join("\n");
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.MWI_TEST_CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
});
const results = [];
try {
  for (const [width, enableRestartAdvice] of [[390, false], ...[1440, 390, 320].map((value) => [value, true])]) {
    const page = await browser.newPage({ viewport: { width, height: 640 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) => route.abort());
    await page.clock.install({ time: new Date("2026-11-11T00:00:00Z") });
    await page.clock.pauseAt(new Date("2026-11-11T00:00:01Z"));
    await page.setContent(
      '<style>body{margin:20px;background:#24273b;color:#edf0fa;font:14px/1.5 system-ui}h1{font-size:16px}.Header_displayName_fixture{padding:12px 0}#mwi-labyrinth-calc-dock{width:248px;max-width:100%;margin-top:12px}</style><h1>提前重开提醒 · 离线测试</h1><div class="Header_actionName_fixture"><div class="Header_displayName_fixture">挤奶</div></div><section id="mwi-labyrinth-calc-dock"></section>'
    );
    await page.addScriptTag({ content: scripts });
    await page.evaluate((enableRestartAdvice) => {
      window.testApi = window.MwiLabyrinthCalculator.create(
        enableRestartAdvice ? { start: false } : { start: false, enableRestartAdvice: false }
      );
      const ctx = window.testApi.context;
      ctx.gameTravelTiming = { restart: 3, retry: 1 };
      if (!enableRestartAdvice) {
        ctx.estimateRestart = () => {
          throw new Error("Disabled restart advice must not run");
        };
      }
      ctx.ensureStyle();
      const dock = document.getElementById("mwi-labyrinth-calc-dock");
      const panel = ctx.createControlPanel();
      if (panel && dock) dock.append(panel);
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
      window.combatState = null;
      ctx.getGameState = () =>
        window.combatState || (window.progress ? { labyrinthRoomProgress: window.progress } : null);
      window.refreshLive = () => {
        if (window.combatState) ctx.refreshLiveActionRateDisplay(window.combatState);
        else if (window.progress) ctx.refreshLiveActionRateDisplay({ labyrinthRoomProgress: window.progress });
        else ctx.refreshLiveActionRateDisplay(null);
      };
      window.refreshLive();
      // Use the same one-second cadence as the lifecycle's panel polling.
      ctx.setInterval(window.refreshLive, ctx.PANEL_REFRESH_POLL_MS);
    }, enableRestartAdvice);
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
    const assertSingleLineCard = async (label) => {
      const metrics = await liveCard.evaluate((card) => {
        const measure = (sel) => {
          const el = card.querySelector(sel);
          if (!el) return null;
          const range = document.createRange();
          range.selectNodeContents(el);
          const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
          const box = el.getBoundingClientRect();
          return {
            top: box.top,
            height: box.height,
            rectCount: rects.length,
            scroll: el.scrollWidth,
            client: el.clientWidth
          };
        };
        return {
          title: measure(".mwi-labyrinth-calc-live-card__title"),
          pill: measure(".mwi-labyrinth-calc-live-card__pill"),
          chance: measure(".mwi-labyrinth-calc-live-card__chance"),
          fresh: measure(".mwi-labyrinth-calc-live-card__fresh"),
          eta: measure(".mwi-labyrinth-calc-live-card__eta"),
          reason: measure(".mwi-labyrinth-calc-live-card__reason")
        };
      });
      if (metrics.title && metrics.pill) {
        assert.ok(
          Math.abs(metrics.title.top - metrics.pill.top) < 6 &&
            metrics.title.rectCount === 1 &&
            metrics.pill.rectCount === 1 &&
            metrics.title.scroll <= metrics.title.client + 1 &&
            metrics.pill.scroll <= metrics.pill.client + 1,
          `${label} head wrapped (${width}px): ${JSON.stringify(metrics)}`
        );
      }
      if (metrics.chance && metrics.fresh) {
        assert.ok(
          Math.abs(metrics.chance.top - metrics.fresh.top) < 8 &&
            metrics.chance.rectCount === 1 &&
            metrics.fresh.rectCount === 1,
          `${label} metrics wrapped (${width}px): ${JSON.stringify(metrics)}`
        );
      }
      for (const key of ["eta", "reason"]) {
        if (metrics[key]) {
          assert.ok(
            metrics[key].rectCount === 1 && metrics[key].scroll <= metrics[key].client + 1,
            `${label} ${key} wrapped (${width}px): ${JSON.stringify(metrics[key])}`
          );
        }
      }
    };
    if (!enableRestartAdvice) {
      const before = await notice.innerText();
      assert.match(before, /19\.5%.*11/);
      assert.doesNotMatch(await notice.getAttribute("title"), /重开/);
      await page.clock.fastForward(1000);
      assert.equal(await notice.innerText(), before);
      await page.evaluate(() => {
        window.progress.actionCounter++;
        window.refreshLive();
      });
      assert.match(await notice.innerText(), /10/);
      assert.doesNotMatch(await notice.innerText(), /重开省|继续本场/);
      assert.deepEqual(errors, []);
      await page.close();
      console.log("关闭重开建议时，剩余胜率随行动更新");
      continue;
    }

    // Restart advice toggle has been removed from the control panel; advice stays active by default.
    assert.equal(await page.locator(".mwi-labyrinth-calc-clear-rate-control__restart-toggle").count(), 0);

    assert.match(await notice.innerText(), /重开省 \d+s/);
    assert.equal(await notice.getAttribute("data-restart-advice"), "restart");
    assert.match(await notice.getAttribute("title"), /重开耗时 5 秒/);
    assert.doesNotMatch(await notice.getAttribute("title"), /火把|尝试次数/);
    assert.equal(await liveCard.getAttribute("data-advice"), "restart");
    const skillingCardText = await liveCard.innerText();
    assert.match(skillingCardText, /建议重开 · 省 \d+s/);
    assert.match(skillingCardText, /打完约 \d+s · 重开约 \d+s/);
    assert.equal(await liveCard.locator(".mwi-labyrinth-calc-live-card__branch").count(), 0);
    assert.doesNotMatch(skillingCardText, /继续一步约|不会自动操作|置信：/);
    assert.match(await liveCard.getAttribute("title"), /继续一步约.*打完本场约.*不会自动撤离或重新开始/s);
    await assertNoOverflow(notice, "skilling-notice");
    await assertSingleLineNotice("skilling-notice");
    await assertNoOverflow(liveCard, "skilling-card");
    await assertSingleLineCard("skilling-card");
    await page.screenshot({ path: path.join(directory, `restart-${width}.png`) });

    // Advance one action (single success +100 work) and verify internal precomputed result replaces directly.
    const precomputedCheck = await page.evaluate(() => {
      const ctx = window.testApi.context;
      const before = ctx.latestLiveRoomEstimate?.restart?.nextOutcomes?.find((o) => o.key === "single");
      const savedHealth = { ...ctx.liveSkillingHealth };
      const savedClockOffset = ctx.liveServerClockOffsetMs;
      const savedTimeoutAt = window.progress.timeoutAt;
      window.progress = {
        ...window.progress,
        actionCounter: window.progress.actionCounter + 1,
        currentWorkValue: window.progress.currentWorkValue + 100
      };
      ctx.recordLiveSkillingPacket(window.progress, Date.now());
      const nextEst = ctx.computeLabyrinthLiveSkillingEstimate(window.progress);
      // Restore progress and WS anchor state for subsequent timing assertions.
      window.progress = {
        ...window.progress,
        actionCounter: window.progress.actionCounter - 1,
        currentWorkValue: window.progress.currentWorkValue - 100,
        timeoutAt: savedTimeoutAt
      };
      Object.assign(ctx.liveSkillingHealth, savedHealth);
      ctx.liveServerClockOffsetMs = savedClockOffset;
      ctx.refreshLiveActionRateDisplay(null, window.progress);
      return {
        beforeChance: before?.chance ?? null,
        beforeDecision: before?.decision ?? null,
        hit: Boolean(nextEst?.precomputedHit),
        restartHit: Boolean(nextEst?.restart?.precomputedHit),
        nextChance: nextEst?.clearChance ?? null,
        nextDecision: nextEst?.restart?.decision ?? null
      };
    });
    assert.equal(precomputedCheck.hit, true);
    assert.equal(precomputedCheck.restartHit, true);
    assert.equal(precomputedCheck.nextDecision, precomputedCheck.beforeDecision);
    assert.ok(Math.abs(precomputedCheck.beforeChance - precomputedCheck.nextChance) < 1e-12);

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
      window.refreshLive();
    });
    // C = 3s initial travel + 2s operation delay = 5s -> 10 + 1 - 5 = 6s saving.
    assert.match(await notice.innerText(), /剩 0 次.*重开省 6s/);
    await page.clock.fastForward(6000);
    assert.match(await notice.innerText(), /等待本场结束/);
    await page.evaluate(() => {
      window.progress.currentWorkValue = 500;
      window.refreshLive();
    });
    assert.match(await notice.innerText(), /已达目标/);
    await page.evaluate(() => {
      window.progress = {
        ...window.progress,
        actionCounter: 1,
        actionTimeMs: 10000,
        targetWorkValue: 1000,
        currentWorkValue: 0,
        timeoutAt: new Date(Date.now() + 110000).toISOString()
      };
      window.testApi.context.gameTravelTiming = null;
      window.refreshLive();
    });
    assert.doesNotMatch(await notice.innerText(), /重开省/);
    await page.evaluate(() => {
      window.testApi.context.gameTravelTiming = { restart: 3, retry: 1 };
      window.refreshLive();
    });
    assert.match(await notice.innerText(), /重开省/);
    // A repaired partial packet within the same second must not hit the old rounded token.
    await page.evaluate(() => {
      delete window.progress.actionCounter;
      window.refreshLive();
    });
    assert.doesNotMatch(await notice.innerText(), /重开省/);
    await page.evaluate(() => {
      window.progress.actionCounter = 1;
      window.refreshLive();
    });
    assert.match(await notice.innerText(), /重开省/);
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
      window.refreshLive();
    });
    assert.match(await notice.innerText(), /\+0\/\+5/);
    await page.screenshot({ path: path.join(directory, `enhancing-${width}.png`) });

    // 1) Combat restart (with 2-evaluation >= 1s confirmation, integer %, and flat card details).
    await page.evaluate(() => {
      const ctx = window.testApi.context;
      ctx.resetLiveRoomHealth();
      ctx.getSavedRoomResult = () => ({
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
      });
      window.progress = null;
      const startIso = new Date(Date.now() - 40000).toISOString();
      ctx.recordLiveCombatPacket(
        { type: "new_battle", battleId: "b-live-1", combatStartTime: startIso },
        Date.now() - 40000
      );
      ctx.recordLiveCombatPacket({ type: "battle_updated", battleId: "b-live-1" }, Date.now());
      window.combatState = {
        character: { id: "fixture" },
        characterLabyrinth: {
          startedAt: "2026-11-11T00:00:00Z",
          currentFloor: 10,
          pathData: JSON.stringify([{ x: 0, y: 0 }]),
          roomData: [
            [
              {
                roomType: ctx.LABYRINTH_COMBAT_ROOM_TYPE,
                monsterHrid: "/monsters/frost_sniper",
                recommendedLevel: 120
              }
            ]
          ]
        },
        battleId: "b-live-1",
        combatStartTime: startIso,
        labyrinthBattleMonsters: [
          { combatMonsterHrid: "/monsters/frost_sniper", currentHitpoints: 8800, maxHitpoints: 10000 }
        ],
        combatUnitInBattle: { character: { id: "fixture" }, currentHitpoints: 950, maxHitpoints: 1000 }
      };
      window.refreshLive();
    });
    // First evaluation waits for confirmation.
    assert.equal(await liveCard.getAttribute("data-advice"), "continue");
    // Second evaluation >= 1s later with fresh battle_updated triggers restart.
    await page.clock.fastForward(1000);
    await page.evaluate(() => {
      window.testApi.context.recordLiveCombatPacket({ type: "battle_updated", battleId: "b-live-1" }, Date.now());
      window.refreshLive();
    });
    assert.match(await notice.innerText(), /实时约 \d+% · 开局 \d+% · 重开省 \d+s/);
    assert.equal(await notice.getAttribute("data-restart-advice"), "restart");
    assert.equal(await liveCard.getAttribute("data-mode"), "combat");
    assert.equal(await liveCard.getAttribute("data-advice"), "restart");
    const combatCardText = await liveCard.innerText();
    assert.match(combatCardText, /霜冻狙击手 Lv\.120/);
    assert.match(combatCardText, /建议重开 · 省 \d+s/);
    assert.match(combatCardText, /打完约 \d+s · 重开约 \d+s/);
    assert.doesNotMatch(combatCardText, /继续一步约|不会自动操作|置信：/);
    assert.match(await liveCard.getAttribute("title"), /置信：常规（2500 场）.*不会自动撤离或重新开始/s);
    await assertNoOverflow(notice, "combat-restart-notice");
    await assertSingleLineNotice("combat-restart-notice");
    await assertNoOverflow(liveCard, "combat-restart-card");
    await assertSingleLineCard("combat-restart-card");
    await page.screenshot({ path: path.join(directory, `combat-restart-${width}.png`) });

    // 2) Combat low-confidence card state (trials < 200): shows integer win rate + flat "低置信", no restart.
    await page.evaluate(() => {
      const ctx = window.testApi.context;
      ctx.resetLiveRoomHealth();
      ctx.getSavedRoomResult = () => ({
        combatPreview: {
          monsterHrid: "/monsters/frost_sniper",
          liveCombatBaseline: {
            trials: 80,
            successes: 38,
            failedByDeath: 0,
            failedByTimeout: 42,
            totalSpentSeconds: 38 * 100 + 42 * 120,
            minElapsedSeconds: 78,
            maxElapsedSeconds: 120,
            durationSuccessComomentSeconds: 38 * (100 - (38 * 100 + 42 * 120) / 80)
          }
        }
      });
      const startIso = new Date(Date.now() - 45000).toISOString();
      ctx.recordLiveCombatPacket(
        { type: "new_battle", battleId: "b-low-1", combatStartTime: startIso },
        Date.now() - 45000
      );
      ctx.recordLiveCombatPacket({ type: "battle_updated", battleId: "b-low-1" }, Date.now());
      window.combatState = {
        ...window.combatState,
        battleId: "b-low-1",
        combatStartTime: startIso,
        labyrinthBattleMonsters: [
          { combatMonsterHrid: "/monsters/frost_sniper", currentHitpoints: 9000, maxHitpoints: 10000 }
        ]
      };
      window.refreshLive();
    });
    assert.equal(await liveCard.getAttribute("data-advice"), "low-confidence");
    assert.match(await notice.innerText(), /实时约 \d+% · 开局 \d+% · 低置信/);
    const lowCardText = await liveCard.innerText();
    assert.match(lowCardText, /低置信/);
    assert.match(lowCardText, /样本 80 场 \(<200\)/);
    assert.doesNotMatch(lowCardText, /建议重开|不会自动操作/);
    assert.match(await liveCard.getAttribute("title"), /不会自动撤离或重新开始/);
    await assertNoOverflow(notice, "combat-low-notice");
    await assertSingleLineNotice("combat-low-notice");
    await assertNoOverflow(liveCard, "combat-low-card");
    await assertSingleLineCard("combat-low-card");
    await page.screenshot({ path: path.join(directory, `combat-low-confidence-${width}.png`) });

    // 3) Combat Dryad card state (healing monster): shows integer win rate + flat "怪物会回血，估算偏差较大", no restart.
    await page.evaluate(() => {
      const ctx = window.testApi.context;
      ctx.resetLiveRoomHealth();
      ctx.getSavedRoomResult = () => ({
        combatPreview: {
          monsterHrid: "/monsters/dryad",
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
      });
      const startIso = new Date(Date.now() - 50000).toISOString();
      ctx.recordLiveCombatPacket(
        { type: "new_battle", battleId: "b-dryad-1", combatStartTime: startIso },
        Date.now() - 50000
      );
      ctx.recordLiveCombatPacket({ type: "battle_updated", battleId: "b-dryad-1" }, Date.now());
      window.combatState = {
        ...window.combatState,
        characterLabyrinth: {
          ...window.combatState.characterLabyrinth,
          roomData: [
            [
              {
                roomType: ctx.LABYRINTH_COMBAT_ROOM_TYPE,
                monsterHrid: "/monsters/dryad",
                recommendedLevel: 95
              }
            ]
          ]
        },
        battleId: "b-dryad-1",
        combatStartTime: startIso,
        labyrinthBattleMonsters: [{ combatMonsterHrid: "/monsters/dryad", currentHitpoints: 8400, maxHitpoints: 10000 }]
      };
      window.refreshLive();
    });
    assert.equal(await liveCard.getAttribute("data-advice"), "dryad");
    assert.match(await notice.innerText(), /实时约 \d+% · 开局 \d+% · 怪物回血/);
    const dryadCardText = await liveCard.innerText();
    assert.match(dryadCardText, /树精 Lv\.95/);
    assert.match(dryadCardText, /怪物会回血/);
    assert.doesNotMatch(dryadCardText, /建议重开|不会自动操作|原地连点/);
    assert.match(await liveCard.getAttribute("title"), /不会自动撤离或重新开始/);
    await assertNoOverflow(notice, "combat-dryad-notice");
    await assertSingleLineNotice("combat-dryad-notice");
    await assertNoOverflow(liveCard, "combat-dryad-card");
    await assertSingleLineCard("combat-dryad-card");
    await page.screenshot({ path: path.join(directory, `combat-dryad-${width}.png`) });

    // Stale (> 3s without battle_updated) withdraws advice and shows freshness status.
    await page.clock.fastForward(4000);
    assert.equal(await liveCard.getAttribute("data-advice"), "stale");
    assert.match(await liveCard.innerText(), /已停更/);

    await page.evaluate(() => {
      window.combatState = null;
      window.progress = null;
      window.refreshLive();
    });
    assert.equal(await notice.count(), 0);
    assert.equal(await liveCard.isHidden(), true);

    // Quick-restart two-step button flow (sidebar live card + top Header button).
    await page.evaluate(() => {
      window.qrCalls = [];
      const ctx = window.testApi.context;
      ctx.gameTravelTiming = { restart: 3, retry: 1 };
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
      window.qrState = {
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
                roomType: ctx.LABYRINTH_SKILLING_ROOM_TYPE,
                skillHrid: "/skills/milking",
                recommendedLevel: 120,
                entryCount: 1,
                isCleared: false
              }
            ]
          ]
        }
      };
      ctx.getGameState = () => window.qrState;
      ctx.getQuickRestartHandlers = () => ({
        cancel: (id) => window.qrCalls.push(["cancel", id]),
        start: (...args) => window.qrCalls.push(["start", args[0], args[9]])
      });
      ctx.refreshLiveActionRateDisplay(window.qrState);
    });
    const cardRestartBtn = liveCard.locator(".mwi-labyrinth-calc-live-card__restart-btn");
    const cardCancelBtn = liveCard.locator(".mwi-labyrinth-calc-live-card__cancel-btn");
    const headerQuickRestart = page.locator("#mwi-labyrinth-calc-quick-restart");
    assert.equal(await cardRestartBtn.isVisible(), true);
    assert.match(await cardRestartBtn.innerText(), /撤离重开（1\/2）/);
    assert.equal(await cardRestartBtn.getAttribute("data-emphasis"), "primary");
    assert.equal(await headerQuickRestart.count(), 0);
    await assertNoOverflow(liveCard, "quick-restart-step1-card");
    const measureCardBtn = async () => {
      const btn = await cardRestartBtn.boundingBox();
      const card = await liveCard.boundingBox();
      return { relX: btn.x - card.x, relY: btn.y - card.y, width: btn.width, height: btn.height };
    };
    const step1CardBox = await measureCardBtn();

    // Step 1 click: cancels current explore action and stays pending until server state updates.
    await cardRestartBtn.click();
    assert.equal(await cardRestartBtn.isDisabled(), true);
    assert.equal(await cardRestartBtn.getAttribute("aria-busy"), "true");
    assert.match(await cardRestartBtn.innerText(), /撤离中…/);
    assert.deepEqual(await page.evaluate(() => window.qrCalls), [["cancel", 501]]);

    // Server clears action & progress -> card stays visible at Step 2 with ZERO button shift!
    await page.evaluate(() => {
      window.qrState = {
        ...window.qrState,
        characterActions: [],
        labyrinthRoomProgress: null
      };
    });
    await page.clock.fastForward(160);
    assert.equal(await liveCard.isVisible(), true);
    assert.equal(await cardRestartBtn.isDisabled(), false);
    assert.match(await cardRestartBtn.innerText(), /重新进入（2\/2）/);
    assert.equal(await cardCancelBtn.isVisible(), true);
    assert.equal(await headerQuickRestart.count(), 0);
    const step2CardBox = await measureCardBtn();
    assert.ok(
      Math.abs(step2CardBox.relX - step1CardBox.relX) <= 1 &&
        Math.abs(step2CardBox.relY - step1CardBox.relY) <= 1 &&
        Math.abs(step2CardBox.width - step1CardBox.width) <= 1 &&
        Math.abs(step2CardBox.height - step1CardBox.height) <= 1,
      `card restart button shifted (${width}px): ${JSON.stringify({ step1CardBox, step2CardBox })}`
    );
    await assertNoOverflow(liveCard, "quick-restart-step2-card");
    await page.screenshot({ path: path.join(directory, `quick-restart-step2-${width}.png`) });

    // Step 2 click on the same card button: dispatches new explore action with isStartNow=true.
    await cardRestartBtn.click();
    assert.equal(await cardRestartBtn.isDisabled(), true);
    assert.deepEqual(await page.evaluate(() => window.qrCalls), [
      ["cancel", 501],
      ["start", "/actions/labyrinth/explore", true]
    ]);
    // Server starts explore (3s travel): stays visible in anti-misclick reentering lock!
    await page.evaluate(() => {
      window.qrState = {
        ...window.qrState,
        characterActions: [{ id: 502, actionHrid: "/actions/labyrinth/explore" }]
      };
    });
    await page.clock.fastForward(160);
    assert.equal(await liveCard.isVisible(), true);
    assert.equal(await cardRestartBtn.isDisabled(), true);
    assert.match(await cardRestartBtn.innerText(), /重返房间中…/);
    const reenterCardBox = await measureCardBtn();
    assert.ok(
      Math.abs(reenterCardBox.relY - step1CardBox.relY) <= 1 &&
        Math.abs(reenterCardBox.width - step1CardBox.width) <= 1,
      `reentering button shifted (${width}px): ${JSON.stringify({ step1CardBox, reenterCardBox })}`
    );

    // New room attempt arrives -> unlocks seamlessly back to Step 1 (1/2) at the exact same position!
    await page.evaluate(() => {
      window.qrState = {
        ...window.qrState,
        labyrinthRoomProgress: {
          ...window.progress,
          actionCounter: 0,
          timeoutAt: new Date(Date.now() + 120000).toISOString()
        }
      };
      window.testApi.context.refreshLiveActionRateDisplay(window.qrState);
    });
    assert.equal(await cardRestartBtn.isDisabled(), false);
    assert.match(await cardRestartBtn.innerText(), /重开（1\/2）/);
    const nextRoundCardBox = await measureCardBtn();
    assert.ok(
      Math.abs(nextRoundCardBox.relY - step1CardBox.relY) <= 1 &&
        Math.abs(nextRoundCardBox.width - step1CardBox.width) <= 1,
      `next-round button shifted (${width}px): ${JSON.stringify({ step1CardBox, nextRoundCardBox })}`
    );

    // Three-step multi-queue flow (insertToFrontOnStartNow=false with >=2 queued actions):
    // Step 1/3 add to queue -> Step 2/3 stop -> Step 3/3 promote without clearing queue or shifting button.
    await page.evaluate(() => {
      window.qrCalls = [];
      const ctx = window.testApi.context;
      window.qrState = {
        ...window.qrState,
        characterActions: [
          { id: 601, actionHrid: "/actions/labyrinth/explore" },
          { id: 602, actionHrid: "/actions/alchemy/transmute" },
          { id: 603, actionHrid: "/actions/foraging/volcanic_coffee_bean" }
        ],
        characterSetting: { insertToFrontOnStartNow: false },
        characterInfo: { actionQueueCap: 13 }
      };
      ctx.getQuickRestartHandlers = () => ({
        cancel: (id) => window.qrCalls.push(["cancel", id]),
        start: (...args) => window.qrCalls.push(["start", args[0], args[9]]),
        promote: (id) => window.qrCalls.push(["promote", id])
      });
      ctx.refreshLiveActionRateDisplay(window.qrState);
    });
    assert.equal(await cardRestartBtn.isDisabled(), false);
    assert.match(await cardRestartBtn.innerText(), /添加队列（1\/3）/);
    await cardRestartBtn.click();
    assert.equal(await cardRestartBtn.isDisabled(), true);
    assert.match(await cardRestartBtn.innerText(), /添加队列中…/);
    assert.deepEqual(await page.evaluate(() => window.qrCalls), [["start", "/actions/labyrinth/explore", false]]);

    await page.evaluate(() => {
      window.qrState = {
        ...window.qrState,
        characterActions: [
          { id: 601, actionHrid: "/actions/labyrinth/explore" },
          { id: 602, actionHrid: "/actions/alchemy/transmute" },
          { id: 603, actionHrid: "/actions/foraging/volcanic_coffee_bean" },
          { id: 604, actionHrid: "/actions/labyrinth/explore" }
        ]
      };
    });
    await page.clock.fastForward(160);
    assert.equal(await cardRestartBtn.isDisabled(), false);
    assert.match(await cardRestartBtn.innerText(), /重开（2\/3）/);
    await cardRestartBtn.click();
    assert.deepEqual(await page.evaluate(() => window.qrCalls[1]), ["cancel", 601]);

    await page.evaluate(() => {
      window.qrState = {
        ...window.qrState,
        characterActions: [
          { id: 602, actionHrid: "/actions/alchemy/transmute" },
          { id: 603, actionHrid: "/actions/foraging/volcanic_coffee_bean" },
          { id: 604, actionHrid: "/actions/labyrinth/explore" }
        ],
        labyrinthRoomProgress: null
      };
    });
    await page.clock.fastForward(160);
    assert.equal(await cardRestartBtn.isDisabled(), false);
    assert.match(await cardRestartBtn.innerText(), /置顶重进（3\/3）/);
    const step3CardBox = await measureCardBtn();
    assert.ok(
      Math.abs(step3CardBox.relX - step1CardBox.relX) <= 1 &&
        Math.abs(step3CardBox.relY - step1CardBox.relY) <= 1 &&
        Math.abs(step3CardBox.width - step1CardBox.width) <= 1 &&
        Math.abs(step3CardBox.height - step1CardBox.height) <= 1,
      `step3 restart button shifted (${width}px): ${JSON.stringify({ step1CardBox, step3CardBox })}`
    );
    await cardRestartBtn.click();
    assert.deepEqual(await page.evaluate(() => window.qrCalls[2]), ["promote", 604]);

    // WASM mid-fight resume UI check: death-dominated Dryad room unlocks restart & displays honest tooltip boundary.
    await page.evaluate(() => {
      const ctx = window.testApi.context;
      ctx.resetLiveRoomHealth();
      const nowMs = Date.now();
      const dryadRoom = {
        roomType: "/labyrinth_room_types/combat",
        monsterHrid: "/monsters/dryad",
        recommendedLevel: 88
      };
      const baseline = {
        trials: 400,
        successes: 220,
        failedByDeath: 140,
        failedByTimeout: 40,
        totalSpentSeconds: 220 * 55 + 140 * 40 + 40 * 120,
        minElapsedSeconds: 25,
        maxElapsedSeconds: 120,
        durationM2SecondsSquared: 400 * 300,
        durationSuccessComomentSeconds: 220 * (55 - (220 * 55 + 140 * 40 + 40 * 120) / 400)
      };
      ctx.getSavedRoomResult = () => ({
        combatPreview: { monsterHrid: "/monsters/dryad", liveCombatBaseline: baseline }
      });
      ctx.getCombatMonsterDisplayName = () => "树精";
      const startMs = nowMs - 30000;
      ctx.recordLiveCombatPacket(
        {
          type: "new_battle",
          battleId: "b-wasm-ui",
          combatStartTime: new Date(startMs).toISOString(),
          players: [{ currentHitpoints: 200, maxHitpoints: 1000, currentManapoints: 150, maxManapoints: 600 }],
          monsters: [{ combatMonsterHrid: "/monsters/dryad", currentHitpoints: 3200, maxHitpoints: 4400 }]
        },
        startMs
      );
      ctx.recordLiveCombatPacket({ type: "battle_updated", battleId: "b-wasm-ui" }, nowMs);
      ctx.liveCombatResume.result = {
        seq: 1,
        battleId: "b-wasm-ui",
        roomKey: "0,0",
        monsterHrid: "/monsters/dryad",
        roomLevel: 88,
        profileHash: "",
        solvedAtMs: nowMs,
        trackingCompleteness: "full",
        stats: {
          trials: 4000,
          completedTrials: 4000,
          successes: 320,
          failedByDeath: 3280,
          failedByTimeout: 400,
          clearChance: 0.08,
          deathRate: 0.82,
          timeoutRate: 0.1,
          elapsedSeconds: 30,
          meanRemainingSpentSeconds: 26,
          meanWinRemainingSeconds: 38,
          remainingM2SecondsSquared: 4000 * 20
        }
      };
      window.combatState = {
        character: { id: "browser-wasm" },
        characterLabyrinth: {
          startedAt: "2026-12-20T00:00:00Z",
          currentFloor: 12,
          pathData: JSON.stringify([{ x: 0, y: 0 }]),
          roomData: [[dryadRoom]]
        },
        battleId: "b-wasm-ui",
        combatStartTime: new Date(startMs).toISOString(),
        labyrinthBattleMonsters: [{ combatMonsterHrid: "/monsters/dryad", currentHitpoints: 3200, maxHitpoints: 4400 }],
        combatUnitInBattle: {
          character: { id: "browser-wasm" },
          currentHitpoints: 200,
          maxHitpoints: 1000,
          currentManapoints: 150,
          maxManapoints: 600
        }
      };
      window.refreshLive();
    });
    await page.clock.fastForward(1100);
    await page.evaluate(() => {
      const ctx = window.testApi.context;
      ctx.liveCombatResume.result.solvedAtMs = Date.now();
      ctx.recordLiveCombatPacket({ type: "battle_updated", battleId: "b-wasm-ui" }, Date.now());
      window.refreshLive();
    });
    assert.equal(await liveCard.getAttribute("data-advice"), "restart");
    assert.match(await notice.innerText(), /实时 8% · 开局 55% · 重开省 \d+s/);
    const wasmTitle = await liveCard.getAttribute("title");
    assert.match(wasmTitle, /WASM 续算 4000 场/);
    assert.match(wasmTitle, /开局全程追踪/);
    assert.match(wasmTitle, /角色蓝量 25%/);
    assert.match(wasmTitle, /battle_updated/);
    await assertNoOverflow(notice, "wasm-resume-notice");
    await assertSingleLineNotice("wasm-resume-notice");
    await assertNoOverflow(liveCard, "wasm-resume-card");
    await assertSingleLineCard("wasm-resume-card");

    await page.evaluate(() => window.testApi.destroy());
    await page.clock.fastForward(2000);
    assert.equal(await notice.count(), 0);
    assert.equal(await headerQuickRestart.count(), 0);
    assert.deepEqual(errors, []);
    results.push({ width, passed: true });
    await page.close();
  }
} finally {
  await browser.close();
}
fs.writeFileSync(path.join(directory, "results.json"), JSON.stringify(results, null, 2) + "\n");
console.log(JSON.stringify(results));
