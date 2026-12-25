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

// Offline browser verification for the redesigned 1..300 curve engine,
// native Worker runBatch + progress throttling, IndexedDB ArrayBuffer persistence,
// and on-demand hover combat upgrade calculation. No game/network requests.
await loadRuntimeScript();
const gameData = loadOfflineClientData();
const reference = JSON.parse(fs.readFileSync(path.join(ROOT, "test/fixtures/combat-engine-reference.json"), "utf8"));
const curveBundle = await bundleEsmSnippet(
  `
  export {
    LABYRINTH_COMBAT_ROOM_TYPE,
    LABYRINTH_UPGRADE_KEY_COMBAT_DAMAGE,
    LABYRINTH_UPGRADE_KEY_ATTACK_SPEED,
    LABYRINTH_UPGRADE_KEY_CAST_SPEED,
    LABYRINTH_UPGRADE_KEY_CRITICAL_RATE,
    LABYRINTH_UPGRADE_KEY_LABYRINTH_EXPERIENCE
  } from "./src/core/config.js";
  export { createCombatWorkerPool, prepareMwisimWorkerAssets } from "./src/engine/combat-worker-pool.js";
  export { createCurveStore } from "./src/engine/curve-store.js";
  export { createCurveEngine } from "./src/engine/curve-engine.js";
  export { createFingerprintTracker } from "./src/game/fingerprint.js";
  export { createStateReader } from "./src/game/state-reader.js";
  `,
  "MwiBrowserCurveHarness"
);

const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME_EXECUTABLE_PATH
});

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route("**/*", (route) =>
    route.request().isNavigationRequest()
      ? route.fulfill({
          contentType: "text/html",
          body: "<!doctype html><meta charset=utf-8><title>离线 1~300 级曲线引擎验证</title>"
        })
      : route.abort()
  );
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  async function boot() {
    await page.goto("https://mwi-curve.fixture.test/");
    await page.addScriptTag({ content: curveBundle });
    return page.evaluate(
      async ({ sampleParams, initData }) => {
        window.metrics = {
          batchMsgs: 0,
          singleMsgs: 0,
          progressMsgs: 0,
          batchProgressMsgs: 0,
          capabilities: null,
          workerCount: 0
        };
        const NativeWorker = window.Worker;
        window.Worker = class extends NativeWorker {
          constructor(...args) {
            super(...args);
            window.metrics.workerCount += 1;
            this.addEventListener("message", ({ data }) => {
              if (data?.type === "ready") window.metrics.capabilities = data.capabilities || null;
              if (data?.type === "progress") window.metrics.progressMsgs += 1;
              if (data?.type === "batchProgress") window.metrics.batchProgressMsgs += 1;
            });
          }
          postMessage(message, ...args) {
            if (message?.type === "runBatch") window.metrics.batchMsgs += 1;
            if (message?.type === "run") window.metrics.singleMsgs += 1;
            super.postMessage(message, ...args);
          }
        };

        const H = window.MwiBrowserCurveHarness;
        const assets = await H.prepareMwisimWorkerAssets({ cryptoObj: window.crypto });
        const initRaw = JSON.stringify(initData);
        const stateReader = H.createStateReader({ doc: document, win: window });
        stateReader.setOverrideInitClientData(initData, initRaw);
        const fingerprintTracker = H.createFingerprintTracker({
          getCachedInitClientDataRaw: () => initRaw,
          storage: window.localStorage
        });
        const upgradeLevels = {
          [H.LABYRINTH_UPGRADE_KEY_COMBAT_DAMAGE]: 2,
          [H.LABYRINTH_UPGRADE_KEY_ATTACK_SPEED]: 12,
          [H.LABYRINTH_UPGRADE_KEY_CAST_SPEED]: 12,
          [H.LABYRINTH_UPGRADE_KEY_CRITICAL_RATE]: 12,
          [H.LABYRINTH_UPGRADE_KEY_LABYRINTH_EXPERIENCE]: 0
        };
        const workerPool = H.createCombatWorkerPool({
          win: window,
          storage: window.localStorage,
          stateReader,
          prepareAssets: async () => assets,
          getIdentity: () => "browser-char-1"
        });
        const curveStore = H.createCurveStore({ indexedDB: window.indexedDB });
        const curveEngine = H.createCurveEngine({
          workerPool,
          curveStore,
          fingerprintTracker,
          stateReader,
          storage: window.localStorage,
          win: window,
          doc: document,
          getIdentity: () => "browser-char-1"
        });
        const characterItemByLocationMap = Object.fromEntries(
          Object.entries(sampleParams.playerDto.equipment || {})
            .filter(([, item]) => item?.hrid)
            .map(([eqType, item]) => [
              eqType.replace("/equipment_types/", "/item_locations/"),
              {
                itemHrid: item.hrid,
                enhancementLevel: Number(item.enhancementLevel) || 0,
                count: 1
              }
            ])
        );
        const mockState = {
          character: { id: "browser-char-1" },
          characterSkillMap: Object.fromEntries(
            Object.entries({
              stamina: sampleParams.playerDto.staminaLevel,
              intelligence: sampleParams.playerDto.intelligenceLevel,
              attack: sampleParams.playerDto.attackLevel,
              melee: sampleParams.playerDto.meleeLevel,
              defense: sampleParams.playerDto.defenseLevel,
              ranged: sampleParams.playerDto.rangedLevel,
              magic: sampleParams.playerDto.magicLevel
            }).map(([k, level]) => [`/skills/${k}`, { level: Number(level) || 100, experience: 100 }])
          ),
          characterInfo: {
            labyrinthCombatDamageLevel: 2,
            labyrinthAttackSpeedLevel: 12,
            labyrinthCastSpeedLevel: 12,
            labyrinthCriticalRateLevel: 12,
            labyrinthExperienceLevel: 0
          },
          characterItemByLocationMap,
          characterItemMap: characterItemByLocationMap,
          characterSetting: {},
          characterLabyrinth: {
            isActive: true,
            startedAt: "curve-run",
            currentFloor: 1,
            roomData: [[{}]]
          }
        };
        window.harness = {
          H,
          initData,
          mockState,
          upgradeLevels,
          workerPool,
          curveStore,
          curveEngine,
          fingerprintTracker,
          stateReader
        };
        return { hasWasmModule: Boolean(assets.wasmModule) };
      },
      { sampleParams: reference.cases[0].params, initData: gameData }
    );
  }

  const initInfo = await boot();
  assert.equal(initInfo.hasWasmModule, true, "browser must precompile shared WebAssembly.Module once");

  // 1. Build a full 1..300 curve in real Chrome Workers with multi-core batch + adaptive transition refinement
  const buildReport = await page.evaluate(async () => {
    const { H, initData, mockState, upgradeLevels, workerPool, curveEngine, fingerprintTracker } = window.harness;
    await curveEngine.clear();
    const profile = fingerprintTracker.extractCombatProfile(mockState, initData, "/monsters/shadow_archer", new Map(), {
      identity: "browser-char-1",
      labyrinthUpgradeLevels: upgradeLevels
    });
    let maxFrameGap = 0;
    let lastTick = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      maxFrameGap = Math.max(maxFrameGap, now - lastTick);
      lastTick = now;
    }, 20);
    const t0 = performance.now();
    const entry = await curveEngine.buildCombatCurve(profile, {
      minLevel: 1,
      maxLevel: 300,
      baseTrials: 250,
      targetTrials: 1000,
      priority: 1
    });
    const buildMs = performance.now() - t0;
    window.clearInterval(timer);
    await curveEngine.flush();

    // Measure 300x synchronous O(1) lookups
    const tLookup0 = performance.now();
    let totalWins = 0;
    for (let lv = 1; lv <= 300; lv++) {
      const s = curveEngine.lookupCombatLevelSync(profile, lv, 1);
      if (s) totalWins += s.successes;
    }
    const lookup300Ms = performance.now() - tLookup0;
    const lv1 = curveEngine.lookupCombatLevelSync(profile, 1, 1);
    const lv150 = curveEngine.lookupCombatLevelSync(profile, 150, 1);

    // Measure on-demand hover combat upgrades (only 1 non-maxed upgrade in fixture)
    const room = {
      roomType: H.LABYRINTH_COMBAT_ROOM_TYPE,
      monsterHrid: "/monsters/shadow_archer",
      recommendedLevel: 1
    };
    const tHover0 = performance.now();
    const hover1 = await curveEngine.ensureCombatUpgradeImpactOnHover(mockState, initData, room, {
      trials: 250,
      labyrinthUpgradeLevels: upgradeLevels
    });
    const hoverMs = performance.now() - tHover0;
    const batchesAfterHover1 = window.metrics.batchMsgs;
    const hover2 = await curveEngine.ensureCombatUpgradeImpactOnHover(mockState, initData, room, {
      trials: 250,
      labyrinthUpgradeLevels: upgradeLevels
    });
    const hoverCacheHit = window.metrics.batchMsgs === batchesAfterHover1;

    workerPool.reset();
    return {
      buildMs,
      maxFrameGap,
      lookup300Ms,
      completedLevels: entry.completedLevels,
      refinedComplete: entry.refinedComplete,
      lv1Trials: lv1?.trials,
      lv1Wins: lv1?.successes,
      lv150Trials: lv150?.trials,
      totalWins,
      hoverMs,
      hoverCacheHit,
      hoverDmgChance: hover1?.upgradeImpact?.[H.LABYRINTH_UPGRADE_KEY_COMBAT_DAMAGE]?.clearChance,
      hoverSpdCost: hover2?.upgradeImpact?.[H.LABYRINTH_UPGRADE_KEY_ATTACK_SPEED]?.cost,
      metrics: window.metrics
    };
  });

  assert.equal(buildReport.metrics.capabilities?.batch, true, "real Worker must activate batch capability");
  assert.equal(buildReport.metrics.capabilities?.throttledProgress, true);
  assert.equal(buildReport.completedLevels, 300);
  assert.equal(buildReport.refinedComplete, true);
  assert.equal(buildReport.lv1Trials, 1000, "transition Lv.1 refined to 1000 trials");
  assert.equal(buildReport.lv150Trials, 250, "deep 0% plateau kept at 250 trials");
  assert.ok(buildReport.lookup300Ms < 5, `300 lookups should be sub-5ms, got ${buildReport.lookup300Ms}ms`);
  assert.equal(buildReport.hoverCacheHit, true);
  assert.ok(Number.isFinite(buildReport.hoverDmgChance));
  assert.equal(buildReport.hoverSpdCost, null);

  // 2. Reload page and verify IndexedDB revives the entire 1..300 curve with 0 Worker runs!
  await boot();
  const reloadReport = await page.evaluate(async () => {
    const { H, initData, mockState, upgradeLevels, workerPool, curveEngine, stateReader } = window.harness;
    const room = {
      roomType: H.LABYRINTH_COMBAT_ROOM_TYPE,
      monsterHrid: "/monsters/shadow_archer",
      recommendedLevel: 1
    };
    const t0 = performance.now();
    const result = await curveEngine.queryCombatRoomViaCurve(mockState, initData, room, new Map(), null, 1000, "0,0", {
      identity: "browser-char-1",
      labyrinthUpgradeLevels: upgradeLevels
    });
    const hydrateAndLookupMs = performance.now() - t0;
    curveEngine.dispose();
    workerPool.dispose();
    stateReader.destroy();
    return {
      hydrateAndLookupMs,
      trials: result?.combatMeta?.trials,
      successes: result?.combatMeta?.successes,
      metrics: window.metrics
    };
  });

  assert.equal(reloadReport.metrics.workerCount, 0, "reload lookup must spawn 0 Workers");
  assert.equal(reloadReport.metrics.batchMsgs, 0);
  assert.equal(reloadReport.metrics.singleMsgs, 0);
  assert.equal(reloadReport.trials, buildReport.lv1Trials);
  assert.equal(reloadReport.successes, buildReport.lv1Wins);
  assert.deepEqual(pageErrors, []);

  console.log(
    JSON.stringify(
      {
        buildMs: Number(buildReport.buildMs.toFixed(1)),
        maxFrameGapMs: Number(buildReport.maxFrameGap.toFixed(1)),
        lookup300Ms: Number(buildReport.lookup300Ms.toFixed(3)),
        reloadHydrateMs: Number(reloadReport.hydrateAndLookupMs.toFixed(2)),
        hoverUpgradeMs: Number(buildReport.hoverMs.toFixed(1)),
        workerCount: buildReport.metrics.workerCount,
        batchMsgs: buildReport.metrics.batchMsgs,
        lv1Trials: buildReport.lv1Trials,
        lv150Trials: buildReport.lv150Trials
      },
      null,
      2
    )
  );
} finally {
  await browser.close();
}
