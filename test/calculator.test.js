const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  DEFAULT_COMBAT_SIM_TRIALS,
  DEFAULT_AUTOMATION_COMBAT_SIM_TRIALS,
  HOVER_UPGRADE_COMBAT_SIM_TRIALS,
  LABYRINTH_AUTOMATION_SKILL_ROOM_TYPES,
  LABYRINTH_COMBAT_ROOM_TYPE,
  LABYRINTH_DESCEND_ROOM_TYPE,
  LABYRINTH_SKILLING_ROOM_TYPE,
  LABYRINTH_UPGRADE_KEY_CAST_SPEED,
  LABYRINTH_UPGRADE_KEY_COMBAT_DAMAGE,
  LABYRINTH_UPGRADE_KEY_LABYRINTH_EXPERIENCE,
  LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS,
  LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS,
  ROOM_DURATION_SECONDS,
  STORAGE_KEYS,
  normalizeCombatSimTrials
} = require("../src/core/config.js");
const { clamp01, createCharacterStorage } = require("../src/core/utils.js");
const { toWorkerResult, wilsonLower } = require("../src/engine/combat-stats.js");
const { createCombatWorkerPool } = require("../src/engine/combat-worker-pool.js");
const { createCombatRunner } = require("../src/engine/combat-runner.js");
const { createCurveEngine } = require("../src/engine/curve-engine.js");
const experiencePolicy = require("../src/engine/experience-policy.js");
const restartModelModule = require("../src/engine/restart-model.js");
const {
  computeEnhancingClearStats,
  computeNonEnhancingClearStats,
  createRoomRewardPreview,
  evaluateSkillingRoom,
  getBadgeColor,
  skillingSuccessChance
} = require("../src/engine/skilling-solver.js");
const {
  buildCombatPlayerDtoForRoom,
  buildLoadoutNoncombatStatTotals,
  buildMaxEnhancementByItem,
  buildSimulatorLabyrinthUpgrades,
  getCombatUpgradeOptions,
  getLabyrinthStatUpgradeTokenCost
} = require("../src/game/character-snapshot.js");
const { createFingerprintTracker } = require("../src/game/fingerprint.js");
const { parseGameTravelTiming, createGameTimingLoader } = require("../src/game/game-timing.js");
const { parseInitClientDataRaw } = require("../src/game/state-reader.js");
const {
  createAutomationSolver,
  createCalculationRunSnapshot,
  findExperienceRecommendation,
  findRecommendedLevelDelta,
  getAutomationCombatBaseLevel
} = require("../src/features/automation-solver.js");
const {
  createResultsStore,
  experienceInputToTarget,
  experienceTargetToInput,
  formatNextLevelTime
} = require("../src/features/results-store.js");
const {
  createProgressTracker,
  formatLiveEstimateText,
  formatLiveEstimateTitle,
  getEffectiveRestartTiming,
  getRestartAdviceState
} = require("../src/live/progress-tracker.js");
const { getAutomationAdjustment } = require("../src/ui/automation-view.js");
const { normalizeDistributionStep, summarizeRoomDistribution } = require("../src/ui/distribution-view.js");
const { THEME_CSS } = require("../src/ui/theme.js");

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);
}

function createMemoryRawStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(String(k), String(v)),
    removeItem: (k) => map.delete(String(k))
  };
}

function createRestartAdapter() {
  return {
    ...restartModelModule,
    solveSkilling: restartModelModule.solveSkillingRestart,
    solve: restartModelModule.solveSkillingRestart,
    calibrateFromStats(rawStats, duration = ROOM_DURATION_SECONDS) {
      const stats = restartModelModule.extractBaselineCombatStats(rawStats);
      if (!stats) return null;
      const meanSpent = Math.max(1, stats.meanSpentSeconds);
      const drift = 1 / meanSpent;
      const sigma = 0.08 * Math.sqrt(drift);
      const deathHazard = stats.failedByDeath > 0 ? stats.failedByDeath / Math.max(1, stats.totalSpentSeconds) : 0;
      return {
        stats,
        freshChance: stats.clearChance,
        lowConfidence: stats.trials < restartModelModule.MIN_PRIOR_TRIALS,
        dominantFailure: stats.dominantFailure,
        drift,
        sigma,
        deathHazard,
        duration
      };
    },
    clearProbability(remainingHpRatio, remainingSeconds, drift, sigma, deathHazard) {
      if (remainingHpRatio <= 0) return 1;
      if (remainingSeconds <= 0) return 0;
      const expectedSec = drift > 0 ? remainingHpRatio / drift : Infinity;
      const stdSec = Math.max(1, (sigma * Math.sqrt(Math.max(1, remainingSeconds))) / Math.max(1e-6, drift));
      const timeProb = restartModelModule.normalCdf((remainingSeconds - expectedSec) / stdSec);
      const survive = Math.exp(-Math.max(0, deathHazard) * Math.min(remainingSeconds, expectedSec));
      return clamp01(timeProb * survive);
    },
    solveCombatRestart(rawStats, opts = {}) {
      return {
        evaluate(stateInput) {
          return restartModelModule.evaluateCombatBaselineState(rawStats, stateInput, opts);
        }
      };
    }
  };
}

function enumerate({ attempts, p, d, goal, start = 0, enhancing = false }) {
  let win = 0,
    moment = 0;
  function visit(n, x, weight) {
    if (x >= goal) {
      win += weight;
      moment += (attempts - n) * weight;
      return;
    }
    if (!n) return;
    visit(n - 1, enhancing ? Math.max(0, x - 1) : x, weight * (1 - p));
    visit(n - 1, x + 1, weight * p * (1 - d));
    visit(n - 1, x + 2, weight * p * d);
  }
  visit(attempts, start, 1);
  return { win, mean: win ? moment / win : null };
}

test("战斗房的四种升级共用基准场景，独立升一级且跳过已满级项", async () => {
  const levels = {
    [LABYRINTH_UPGRADE_KEY_COMBAT_DAMAGE]: 2,
    [LABYRINTH_UPGRADE_KEY_CAST_SPEED]: 11,
    [LABYRINTH_UPGRADE_KEY_LABYRINTH_EXPERIENCE]: 4
  };
  const room = {
    roomType: LABYRINTH_COMBAT_ROOM_TYPE,
    monsterHrid: "/monsters/shadow_archer",
    recommendedLevel: 91
  };
  const calls = [];
  let active = 0;
  let peak = 0;
  let delayNext = false;

  const workerPool = {
    runChunked: async (params) => {
      active += 1;
      peak = Math.max(peak, active);
      const idx = calls.length + 1;
      calls.push(structuredClone(params));
      if (delayNext) {
        await new Promise((resolve) => {
          setImmediate(resolve);
        });
      }
      active -= 1;
      return {
        trials: params.trials,
        successes: idx,
        failedByDeath: 0,
        failedByTimeout: params.trials - idx,
        totalSpentSeconds: params.trials * 70,
        minElapsedSeconds: 50,
        maxElapsedSeconds: 120,
        xp: [idx * 100, 0, 0, 5, 0, 0, 0]
      };
    }
  };
  const makeProfile = (upgradeLevels) => {
    const playerDto = {
      hrid: "player1",
      equipment: { "/equipment_types/main_hand": { hrid: "/items/cheese_sword", enhancementLevel: 0 } },
      labyrinthUpgrades: buildSimulatorLabyrinthUpgrades(upgradeLevels)
    };
    return {
      characterId: "fixture",
      monsterHrid: room.monsterHrid,
      profileHash: `h-${JSON.stringify(upgradeLevels)}`,
      curveKey: `fixture:${room.monsterHrid}:h-${JSON.stringify(upgradeLevels)}`,
      engineSignature: "sig",
      gameDataHash: "gd",
      playerData: { playerDto, loadoutInfo: { loadoutId: 1, source: "room" } },
      playerDto,
      mazeCrateItemHrids: ["/items/expert_food_crate"],
      combatCrate: {
        combatCrateItemHrids: ["/items/expert_food_crate"],
        combatBuffs: [],
        combatCrateSignature: "/items/expert_food_crate"
      },
      combatCrateSignature: "/items/expert_food_crate",
      guildCombatShrineLevels: {},
      labyrinthUpgradeLevels: upgradeLevels
    };
  };

  const curveEngine = createCurveEngine({
    workerPool,
    fingerprintTracker: { extractCombatProfile: (_s, _i, _m, _e, opts) => makeProfile(opts.labyrinthUpgradeLevels) },
    getIdentity: () => "fixture"
  });
  const runner = createCombatRunner({ curveEngine, workerPool });

  const run = (options = {}) =>
    runner.evaluateCombatRoom({}, {}, room, new Map(), null, 100, "0,0", {
      labyrinthUpgradeLevels: levels,
      ...options
    });

  // Serial run to inspect deterministic per-upgrade deltas
  const result = await run({ combatUpgrades: getCombatUpgradeOptions(levels), parallel: false });
  assert.equal(calls.length, 5);
  assert.ok(calls.every((p) => p.seed === 88421001));
  assert.equal(result.clearChance, 0.01);
  for (const [i, suffix] of ["combat_damage", "attack_speed", "cast_speed", "critical_rate"].entries()) {
    const key = "/labyrinth_upgrades/" + suffix;
    const buff = "/buff_uniques/labyrinth_upgrade_" + suffix;
    const expected = structuredClone(calls[0]);
    delete expected.chunkSize;
    const level = levels[key] || 0;
    expected.playerDto.labyrinthUpgrades[buff] = level + 1;
    assert.deepEqual(calls[i + 1], expected);
    assert.deepEqual(result.upgradeImpact[key], {
      level,
      cost: 40 * (level + 1),
      clearChance: (i + 2) / 100,
      experiencePerHour: (((i + 2) * 100 + 5) / 7100) * 3600
    });
  }

  // Parallel execution runs all 4 upgrades concurrently (base level already cached in curveEngine)
  calls.length = 0;
  peak = 0;
  delayNext = true;
  const concurrent = await run({ combatUpgrades: getCombatUpgradeOptions(levels), parallel: true });
  assert.equal(peak, 4);
  assert.equal(calls.length, 4);
  assert.ok(calls.every((p) => p.parallel === true));
  assert.equal(Object.keys(concurrent.upgradeImpact).length, 4);

  // Maxed upgrade (level 12) is skipped
  delayNext = false;
  calls.length = 0;
  const cappedLevels = { ...levels, [LABYRINTH_UPGRADE_KEY_CAST_SPEED]: 12 };
  const capped = await run({
    labyrinthUpgradeLevels: cappedLevels,
    combatUpgrades: getCombatUpgradeOptions(cappedLevels),
    parallel: false
  });
  assert.equal(calls.length, 4, "1 base + 3 non-maxed upgrades");
  assert.deepEqual(capped.upgradeImpact[LABYRINTH_UPGRADE_KEY_CAST_SPEED], {
    level: 12,
    cost: null,
    clearChance: null,
    experiencePerHour: null
  });

  // Without combatUpgrades, upgradeImpact is undefined and cached base hits 0 worker runs
  calls.length = 0;
  assert.equal((await run({ labyrinthUpgradeLevels: cappedLevels })).upgradeImpact, undefined);
  assert.equal(calls.length, 0);

  curveEngine.dispose();
});

test("普通生活和强化的概率、条件耗时与独立路径枚举一致", () => {
  for (const enhancing of [false, true]) {
    for (const p of [0.15, 0.65, 1]) {
      for (const d of [0, 0.2, 1]) {
        const expected = enumerate({ attempts: 5, p, d, goal: 4, enhancing });
        const result = enhancing
          ? computeEnhancingClearStats({
              attempts: 5,
              successChance: p,
              doubleChance: d,
              targetLevel: 4,
              startLevel: 0
            })
          : computeNonEnhancingClearStats({
              attempts: 5,
              successChance: p,
              doubleChance: d,
              targetProgress: 40,
              progressPerSuccess: 10
            });
        close(result.clearChance, expected.win);
        close(result.expectedAttemptsOnClear, expected.mean);
      }
    }
  }
  assert.equal(computeEnhancingClearStats({ attempts: 0, targetLevel: 5, startLevel: 5 }).clearChance, 1);
  assert.equal(
    computeNonEnhancingClearStats({
      attempts: 3,
      successChance: 1,
      doubleChance: 1,
      progressPerSuccess: 10,
      targetProgress: 61
    }).clearChance,
    0
  );
});

test("重开动态规划与独立更新周期结果一致，低胜率并不总该重开", () => {
  const m = restartModelModule.solveSkillingRestart({
    kind: "skilling",
    goal: 10,
    success: 0.65,
    double: 0.1,
    interval: 10,
    restart: 5
  });
  close(m.fresh, 278.26883666998117);
  close(m.baseline, 365.78030379435774);
  assert.equal(m.evaluate(11, 0).decision, "restart");
  assert.equal(m.evaluate(1, 8).decision, "continue");
  close(m.evaluate(1, 8).chance, 0.065);
  assert.equal(m.evaluate(7, 3).decision, "continue");

  const enh = restartModelModule.solveSkillingRestart({
    kind: "enhancing",
    goal: 5,
    success: 0.55,
    double: 0.1,
    interval: 8,
    restart: 5
  });
  close(enh.fresh, 152.04889468347795);
  assert.equal(enh.evaluate(5, 0).decision, "restart");
  assert.equal(
    restartModelModule.solveSkillingRestart({ kind: "skilling", goal: 3, success: 0, double: 0, interval: 10 }),
    null
  );
  assert.equal(
    restartModelModule.solveSkillingRestart({ kind: "skilling", goal: 3, success: 0.7, double: 0, interval: 0 }),
    null
  );
});

test("实时估算读取当前进度；过期数据不给重开建议", () => {
  const tracker = createProgressTracker({
    getGameTravelTiming: () => ({ restart: 3, retry: 1 }),
    isRestartAdviceEnabled: () => true,
    restartModel: createRestartAdapter(),
    skillingMath: { computeEnhancingClearStats, computeNonEnhancingClearStats }
  });
  const now = Date.now();
  const progress = {
    timeoutAt: new Date(now + 110000).toISOString(),
    actionCounter: 1,
    actionTimeMs: 10000,
    successRate: 0.65,
    doubleProgressChance: 0.1,
    progressPerAction: 100,
    targetWorkValue: 1000,
    currentWorkValue: 0
  };
  let result = tracker.computeLiveSkillingEstimate(progress, now);
  close(result.clearChance, 0.19466615807025361);
  assert.equal(result.restart.decision, "restart");

  result = tracker.computeLiveSkillingEstimate({ ...progress, timeoutAt: new Date(now - 20000).toISOString() }, now);
  assert.equal(result.restart, null);

  result = tracker.computeLiveSkillingEstimate(
    { ...progress, actionCounter: 11, currentWorkValue: 800, timeoutAt: new Date(now + 10000).toISOString() },
    now
  );
  assert.equal(result.restart.decision, "continue");
  assert.equal(tracker.computeLiveSkillingEstimate({ ...progress, actionTimeMs: 0 }, now), null);
  tracker.destroy();
});

test("推荐使用未取整胜率，返回达标样本；全部不达标时不伪装推荐；耗时不先四舍五入且战斗用置信下限", async () => {
  let result = await findRecommendedLevelDelta({
    state: {},
    initClientData: {},
    entry: { key: "milking", skillHrid: "/skills/milking", isCombat: false },
    effectiveLevel: 100,
    targetChance: 0.7,
    targetSeconds: 0,
    evaluateSkillingRoom: ({ room }) => ({
      clearChance: room.recommendedLevel <= 100 ? 0.72 : 0.699,
      expectedSecondsPerClear: 100
    })
  });
  assert.equal(result.roomLevel, 100);
  assert.equal(result.targetMet, true);

  result = await findRecommendedLevelDelta({
    state: {},
    initClientData: {},
    entry: { key: "milking", skillHrid: "/skills/milking", isCombat: false },
    effectiveLevel: 100,
    targetChance: 0.7,
    targetSeconds: 0,
    evaluateSkillingRoom: () => ({ clearChance: 0.699, expectedSecondsPerClear: 100 })
  });
  assert.equal(result, null);

  const bySeconds = await findRecommendedLevelDelta({
    state: {},
    initClientData: {},
    entry: { key: "milking", skillHrid: "/skills/milking", isCombat: false },
    effectiveLevel: 100,
    targetChance: 0,
    targetSeconds: 300,
    evaluateSkillingRoom: ({ room }) => ({
      clearChance: 1,
      expectedSecondsPerClear: room.recommendedLevel <= 100 ? 299.9 : 300.1
    })
  });
  assert.equal(bySeconds.roomLevel, 100);
  assert.ok(wilsonLower(100, 100) < 1);
  assert.ok(wilsonLower(70, 100) < 0.7);
});

test("设置使用独立键，不迁移或重置参考插件数据；压缩客户端数据（UTF-16/Base64/JSON）可读取", () => {
  const rawStore = createMemoryRawStorage();
  const storage = createCharacterStorage(
    () => "fixture",
    () => rawStore
  );
  rawStore.setItem("mwi_lab_clear_rate_combat_trials", "1234");
  storage.setItem(STORAGE_KEYS.AUTO_TARGET_WIN_RATE, "85");
  assert.equal(storage.getItem(STORAGE_KEYS.AUTO_TARGET_WIN_RATE), "85");
  assert.equal(rawStore.getItem("mwi_lab_clear_rate_combat_trials"), "1234");
  assert.ok([...rawStore.map.keys()].some((k) => k.startsWith("mwi-labyrinth:calculator:")));

  const utf16 = "ᯡࡅ䁼઀嬡ॢȹ䀻Ƅ䠣䐢犠޾倣奃ੜ∭ᗔ૝ठ⾳† ";
  const base64 = "N4IglgLgpgtgIlCBDMAbAskgDiAXKADz1ADskYo8RBpW0FXokAXyaA==";
  assert.equal(parseInitClientDataRaw(utf16).itemDetailMap.x.name, "测试");
  assert.equal(parseInitClientDataRaw(base64).itemDetailMap.x.name, "测试");
  assert.equal(parseInitClientDataRaw('{"itemDetailMap":{"x":{"name":"测试"}}}').itemDetailMap.x.name, "测试");
});

test("角色等级或方案变化触发局部指纹变更，经验增长与跳过等级不触发无关重算", () => {
  const tracker = createFingerprintTracker();
  const state = {
    character: { id: "char-fp" },
    characterLabyrinth: { currentFloor: 1, startedAt: "fixture" },
    characterSkillMap: { "/skills/milking": { level: 10, experience: 0 } },
    characterSetting: { labyrinthSkipMilking: 20, labyrinthSkipEnhancing: 30, labyrinthLoadoutMilking: 1 },
    characterLoadoutDict: {
      1: {
        id: 1,
        actionTypeHrid: "/action_types/milking",
        useExactEnhancement: true,
        wearableMap: { "/item_locations/milking_tool": "1::/item_locations/milking_tool::/items/a::0" }
      },
      2: {
        id: 2,
        actionTypeHrid: "/action_types/milking",
        useExactEnhancement: true,
        wearableMap: { "/item_locations/milking_tool": "1::/item_locations/milking_tool::/items/b::0" }
      }
    }
  };
  const initData = {
    itemDetailMap: {
      "/items/a": {
        hrid: "/items/a",
        equipmentDetail: { type: "/equipment_types/milking_tool", noncombatStats: { milkingSpeed: 0.1 } }
      },
      "/items/b": {
        hrid: "/items/b",
        equipmentDetail: { type: "/equipment_types/milking_tool", noncombatStats: { milkingSpeed: 0.25 } }
      }
    }
  };

  const first = tracker.detectRoomProfileChanges(state, initData);
  assert.equal(first.identityChanged, true);

  // Experience ticks & skip threshold edits do not trigger profile diffs
  state.characterSkillMap["/skills/milking"].experience = 10;
  state.characterSetting.labyrinthSkipMilking = 78;
  state.characterSetting.labyrinthSkipEnhancing = -5;
  const unchanged = tracker.detectRoomProfileChanges(state, initData);
  assert.deepEqual(unchanged.changedSkills, []);

  // Level up changes milking profile
  state.characterSkillMap["/skills/milking"].level = 11;
  assert.deepEqual(tracker.detectRoomProfileChanges(state, initData).changedSkills, ["/skills/milking"]);

  // Loadout switch changes milking profile
  state.characterSetting.labyrinthLoadoutMilking = 2;
  assert.deepEqual(tracker.detectRoomProfileChanges(state, initData).changedSkills, ["/skills/milking"]);
});

test("同帧并发只创建一个战斗 Worker；销毁拒绝未完成请求且不再启动待准备 Worker", async () => {
  let created = 0;
  let terminated = 0;
  const fakeWorkerFactory = () => {
    created += 1;
    const target = new EventTarget();
    target.postMessage = (message) => {
      if (message.type === "init") {
        queueMicrotask(() => {
          const event = new Event("message");
          event.data = { id: message.id, type: "ready" };
          target.dispatchEvent(event);
        });
      }
    };
    target.terminate = () => {
      terminated += 1;
    };
    return target;
  };
  const pool = createCombatWorkerPool({
    stateReader: { getInitClientData: () => ({ combatMonsterDetailMap: {} }) },
    prepareAssets: async () => ({ workerBuffer: new ArrayBuffer(0), wasmBuffer: new ArrayBuffer(0), data: {} }),
    workerFactory: fakeWorkerFactory
  });
  await Promise.all([pool.ensureWorker(), pool.ensureWorker()]);
  assert.equal(created, 1);
  const pending = pool.runSingle({ trials: 10, playerDto: {}, monsterHrid: "/monsters/cyclops", mazeDifficulty: 10 });
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  pool.reset(new Error("cancelled"));
  await assert.rejects(pending, /cancelled/);
  assert.equal(terminated, 1);
  pool.dispose();

  // Dispose during pending asset decompression rejects without creating worker
  let release;
  let createdAfterDispose = 0;
  const pool2 = createCombatWorkerPool({
    stateReader: { getInitClientData: () => ({ combatMonsterDetailMap: {} }) },
    prepareAssets: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
    workerFactory: () => {
      createdAfterDispose += 1;
      return fakeWorkerFactory();
    }
  });
  const pendingInit = pool2.ensureWorker();
  pool2.dispose();
  release({ workerBuffer: new ArrayBuffer(0), wasmBuffer: new ArrayBuffer(0), data: {} });
  await assert.rejects(pendingInit, /计算已停止/);
  assert.equal(createdAfterDispose, 0);
  close(skillingSuccessChance(0), 0.05);
});

test("战斗模拟场数采用分层固定值并规范化边界值；角色切换与未识别角色隔离存储", () => {
  assert.equal(DEFAULT_COMBAT_SIM_TRIALS, 2500);
  assert.equal(DEFAULT_AUTOMATION_COMBAT_SIM_TRIALS, 2500);
  assert.equal(HOVER_UPGRADE_COMBAT_SIM_TRIALS, 1000);
  assert.equal(normalizeCombatSimTrials(3001), 3000);
  assert.equal(normalizeCombatSimTrials(0), 1);
  assert.equal(normalizeCombatSimTrials(NaN), 2500);

  const rawStore = createMemoryRawStorage();
  let id = "1001";
  const storage = createCharacterStorage(
    () => id,
    () => rawStore
  );
  storage.setItem(STORAGE_KEYS.AUTO_TARGET_WIN_RATE, "85");
  id = "1002";
  storage.setItem(STORAGE_KEYS.AUTO_TARGET_WIN_RATE, "60");
  assert.equal(storage.getItem(STORAGE_KEYS.AUTO_TARGET_WIN_RATE), "60");
  id = "1001";
  assert.equal(storage.getItem(STORAGE_KEYS.AUTO_TARGET_WIN_RATE), "85");
  id = "";
  const before = JSON.stringify([...rawStore.map]);
  storage.setItem(STORAGE_KEYS.AUTO_TARGET_WIN_RATE, "90");
  assert.equal(JSON.stringify([...rawStore.map]), before);
  assert.equal(storage.getItem(STORAGE_KEYS.AUTO_TARGET_WIN_RATE), null);
});

test("经验效率与非单调区间扫描策略、K/h 输入、升级耗时与角色隔离", async () => {
  const { rate, scan } = experiencePolicy;
  close(rate({ chance: 0.5, successSeconds: 60, experience: 1000 }), 1800000 / 91);
  close(rate({ chance: 1, successSeconds: 60, experience: 1000 }), 3600000 / 61);
  close(rate({ chance: 0, successSeconds: null, experience: 1000 }), 0);
  close(rate({ chance: 1, successSeconds: 120 + 1e-12, experience: 1000 }), 3600000 / 121);
  assert.equal(rate({ chance: 0.5, successSeconds: NaN, experience: 1000 }), null);
  assert.equal(rate({ chance: 2, successSeconds: 60, experience: 1000 }), null);

  const rates = [100, 200, 80, 300, 90, 200];
  const evaluate = (level) => ({ experiencePerHour: rates[level - 1] });
  const result = await scan({ maxLevel: 6, target: 150, evaluate });
  assert.equal(result.best.roomLevel, 6);
  assert.equal(result.peak.roomLevel, 4);
  assert.deepEqual(result.ranges, [
    [2, 2],
    [4, 4],
    [6, 6]
  ]);
  assert.equal(result.atSearchLimit, true);
  assert.deepEqual((await scan({ maxLevel: 6, target: 200, evaluate })).ranges, [[4, 4]]);
  const impossible = await scan({ maxLevel: 6, target: 300, evaluate });
  assert.equal(impossible.best, null);
  assert.equal(impossible.peak.experiencePerHour, 300);
  await assert.rejects(scan({ maxLevel: 6, target: -1, evaluate }), /无效/);
  await assert.rejects(scan({ maxLevel: 6, target: 0, evaluate: () => null }), /缺少/);

  // K/h conversions
  assert.equal(experienceInputToTarget("100"), 100000);
  assert.equal(experienceInputToTarget("91.7"), 91700);
  assert.equal(experienceInputToTarget("0"), 0);
  for (const value of ["", " ", null, undefined, -1, Infinity, "1e308", "abc"]) {
    assert.equal(experienceInputToTarget(value), null);
  }
  assert.equal(experienceTargetToInput(undefined), "");
  assert.equal(experienceTargetToInput(0), "0");

  // Persistence + next level time + character isolation
  const rawStore = createMemoryRawStorage();
  let actor = "1001";
  const skill = { level: 10, experience: 750000 };
  let state = { characterSkillMap: { "/skills/milking": skill } };
  const table = { 10: 500000, 11: 1000000 };
  const storage = createCharacterStorage(
    () => actor,
    () => rawStore
  );
  const store = createResultsStore({
    storage,
    getIdentity: () => actor,
    getGameState: () => state,
    getInitClientData: () => ({ levelExperienceTable: table })
  });

  store.saveExperienceTarget("milking", experienceInputToTarget("100"));
  close(store.getNextLevelTime("milking").hours, 2.5);
  assert.equal(store.getNextLevelTime("milking").remaining, 250000);
  assert.equal(formatNextLevelTime(2.5), "2.5 小时");
  assert.equal(formatNextLevelTime(0.5), "30 分钟");
  assert.equal(formatNextLevelTime(0.001), "<1 分钟");
  assert.equal(formatNextLevelTime(Infinity), "—");
  skill.experience = 900000;
  close(store.getNextLevelTime("/skills/milking").hours, 1);
  store.saveExperienceTarget("milking", 200000);
  close(store.getNextLevelTime("milking").hours, 0.5);
  state = { characterSkillMap: new Map([["/skills/milking", { level: 10, experience: 900000 }]]) };
  close(store.getNextLevelTime("milking").hours, 0.5);
  state = { characterSkillMap: { "/skills/milking": skill } };

  for (const target of [0, "", -1, Infinity]) {
    store.saveExperienceTarget("milking", target);
    assert.equal(store.getNextLevelTime("milking"), null);
  }
  store.saveExperienceTarget("milking", 100000);
  for (const xp of [undefined, NaN, -1, 499999, 1000000, 1000001]) {
    skill.experience = xp;
    assert.equal(store.getNextLevelTime("milking"), null);
  }
  skill.experience = 750000;
  delete table[11];
  assert.equal(store.getNextLevelTime("milking"), null);
  assert.equal(store.getNextLevelTime("enhancing"), null);
  assert.equal(store.getNextLevelTime("unknown"), null);

  for (const entry of LABYRINTH_AUTOMATION_SKILL_ROOM_TYPES) store.saveExperienceTarget(entry.key, 100000);
  assert.equal(Object.keys(store.getExperienceTargets()).length, 10);
  store.saveExperienceTarget("milking", "");
  store.saveExperienceTarget("enhancing", -2);
  assert.equal(store.getExperienceTargets().milking, undefined);
  assert.equal(store.getExperienceTargets().enhancing, undefined);
  store.saveExperienceTarget("milking", 0);
  assert.equal(store.getExperienceTargets().milking, 0);
  actor = "1002";
  assert.equal(Object.keys(store.getExperienceTargets()).length, 0);
  actor = "1001";
  assert.equal(store.getExperienceTargets().milking, 0);

  // Cancellation during scan
  let cancelled = false;
  let visited = 0;
  await assert.rejects(
    scan({
      maxLevel: 30,
      target: 0,
      evaluate: () => {
        visited += 1;
        return { experiencePerHour: 100 };
      },
      cancelled: () => cancelled,
      yieldControl: async () => {
        cancelled = true;
      }
    }),
    /已变化/
  );
  assert.equal(visited, 8);
  store.destroy();
});

test("胜率条样式及五档颜色与参考插件原版一致", () => {
  assert.deepEqual([1, 0.9, 0.7, 0.5, 0.1].map(getBadgeColor), ["#1fbf60", "#77b82a", "#d2ac19", "#d27a1f", "#d84b4b"]);
  const reference = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/reference-badge-style.json"), "utf8"));
  const normalizeCss = (css) =>
    css
      .replaceAll("${BADGE_CLASS}", "mwi-labyrinth-calc-clear-rate-badge")
      .replaceAll("#ffffff", "#fff")
      .replace(/\b0\.(\d)/g, ".$1")
      .replace(/\s*([{}:;,])\s*/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
  const start = THEME_CSS.indexOf(".mwi-labyrinth-calc-clear-rate-badge{");
  const end = THEME_CSS.indexOf("[data-room-x][data-room-y] [class*=", start);
  const actualBadgeCss = THEME_CSS.slice(start, end);
  assert.equal(normalizeCss(actualBadgeCss), normalizeCss(reference.badgeCss));
});

test("专业升级的下一档代币花费、预览快照及升级后经验效率与独立重算一致", () => {
  for (const [level, cost] of [
    [0, 40],
    [1, 80],
    [5, 240],
    [11, 480],
    [12, null],
    [13, null],
    [-1, null],
    [1.5, null],
    [undefined, null]
  ]) {
    assert.equal(getLabyrinthStatUpgradeTokenCost(level), cost);
  }

  for (const skill of ["milking", "enhancing"]) {
    const state = { characterSkillMap: { [`/skills/${skill}`]: { level: 100 } } };
    const room = { roomType: LABYRINTH_SKILLING_ROOM_TYPE, skillHrid: `/skills/${skill}`, recommendedLevel: 100 };
    const levels = {
      [LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS]: 5,
      [LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS]: 11
    };
    const preview = evaluateSkillingRoom(state, {}, room, new Map(), {
      labyrinthUpgradeLevels: levels
    }).skillingPreview;
    assert.equal(preview.nextSkillingSuccessCost, 240);
    assert.equal(preview.nextSkillingDoubleProgressCost, 480);

    const capped = evaluateSkillingRoom(state, {}, room, new Map(), {
      labyrinthUpgradeLevels: {
        [LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS]: 12,
        [LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS]: 12
      }
    }).skillingPreview;
    assert.equal(capped.nextSkillingSuccessCost, null);
    assert.equal(capped.nextSkillingDoubleProgressCost, null);
    assert.equal(capped.nextSkillingSuccessClearChance, null);
    assert.equal(capped.nextSkillingDoubleProgressClearChance, null);
  }

  // Upgrade XP/h preview matches independent recalculation after applying each upgrade
  for (const skill of ["milking", "enhancing"]) {
    const actionTypeHrid = `/action_types/${skill}`;
    const state = {
      characterSkillMap: { [`/skills/${skill}`]: { level: 100 } },
      houseActionTypeBuffsDict: { [actionTypeHrid]: [] }
    };
    const room = { roomType: LABYRINTH_SKILLING_ROOM_TYPE, skillHrid: `/skills/${skill}`, recommendedLevel: 120 };
    const levels = {
      [LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS]: 3,
      [LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS]: 1
    };
    const compute = (opts = { labyrinthUpgradeLevels: levels }) =>
      evaluateSkillingRoom(state, {}, room, new Map(), opts).skillingPreview;
    const base = compute();
    assert.equal(base.nextSkillingSuccessCost, 160);
    assert.equal(base.nextSkillingDoubleProgressCost, 80);

    state.characterSkillMap[`/skills/${skill}`].level += 1;
    close(base.nextLevelExperiencePerHour, compute().experiencePerHour);
    state.characterSkillMap[`/skills/${skill}`].level -= 1;

    for (const [key, field] of [
      [LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS, "nextSkillingSuccessExperiencePerHour"],
      [LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS, "nextSkillingDoubleProgressExperiencePerHour"]
    ]) {
      close(base[field], compute({ labyrinthUpgradeLevels: { ...levels, [key]: levels[key] + 1 } }).experiencePerHour);
    }

    state.houseActionTypeBuffsDict[actionTypeHrid] = [
      { typeHrid: "/buff_types/action_speed", flatBoost: base.speedDeltaForOneMoreAttempt + 1e-14 }
    ];
    close(base.speedTierExperiencePerHour, compute().experiencePerHour);
    state.houseActionTypeBuffsDict[actionTypeHrid] = [];

    if (skill === "milking") {
      state.houseActionTypeBuffsDict[actionTypeHrid] = [
        { typeHrid: "/buff_types/efficiency", flatBoost: base.efficiencyDeltaForOneLessProgressUnit + 1e-14 }
      ];
      close(base.efficiencyTierExperiencePerHour, compute().experiencePerHour);
      state.houseActionTypeBuffsDict[actionTypeHrid] = [];
    }
  }
});

test("终点奖励只用当前层数，未揭示也可预览，不累计上一层奖励", () => {
  const descendRoom = { roomType: LABYRINTH_DESCEND_ROOM_TYPE };
  for (const [floor, values] of [
    [1, ["5", "0", "0", "0"]],
    [4, ["20", "0.5", "0.5", "0"]],
    [5, ["25", "1", "1", "0"]],
    [6, ["35", "1.5", "1.5", "1"]],
    [8, ["70", "2.5", "2.5", "1.4", "2.00%"]],
    [10, ["125", "3.5", "3.5", "1.8", "6.00%"]],
    [15, ["350", "6", "6", "2.8", "16.00%"]]
  ]) {
    const preview = createRoomRewardPreview({ characterLabyrinth: { currentFloor: floor, roomData: [] } }, descendRoom);
    assert.equal(preview.floor, floor);
    assert.deepEqual(
      preview.rows.map((row) => row.value),
      values
    );
  }
});

test("推荐结果与房间结果持久化按角色隔离、恢复 Infinity，损坏或写入失败不丢本页结果", () => {
  const rawStore = createMemoryRawStorage();
  let identity = "a";
  const storage = createCharacterStorage(
    () => identity,
    () => rawStore
  );
  const store1 = createResultsStore({ storage, getIdentity: () => identity });
  store1.syncRecommendationOwner();
  store1.beginRecommendationSnapshot("winRate");
  store1.setRecommendationResult("milking", {
    status: "ready",
    basis: "winRate",
    stale: true,
    levelDelta: 72,
    roomLevel: 100,
    clearChance: 0.8
  });
  store1.flushRecommendations();
  assert.equal(rawStore.map.size, 1);

  const store2 = createResultsStore({ storage, getIdentity: () => identity });
  store2.syncRecommendationOwner();
  assert.equal(store2.getRecommendationResult("milking").levelDelta, 72);
  assert.equal(store2.isRecommendationVisible(), true);
  assert.equal(store2.getRecommendationResult("milking").stale, false);

  identity = "b";
  store2.syncRecommendationOwner();
  assert.equal(store2.getRecommendationMap().size, 0);
  identity = "";
  store2.syncRecommendationOwner();
  store2.flushRecommendations();
  assert.equal(rawStore.map.size, 1);
  identity = "a";
  store2.syncRecommendationOwner();
  assert.equal(store2.getRecommendationResult("milking").levelDelta, 72);

  // Room results round-trip Infinity safely
  const roomState = {
    character: { id: "a" },
    characterLabyrinth: {
      startedAt: "run-inf",
      currentFloor: 1,
      roomData: [[{ roomType: LABYRINTH_SKILLING_ROOM_TYPE, skillHrid: "/skills/milking" }]]
    }
  };
  const roomStore1 = createResultsStore({ storage, getIdentity: () => "a", getGameState: () => roomState });
  roomStore1.syncRoomResultScope(roomState);
  roomStore1.saveRoomResult(roomState, "0,0", { clearChance: 0, expectedSecondsPerClear: Infinity });
  roomStore1.flushRoomResults();
  const roomStore2 = createResultsStore({ storage, getIdentity: () => "a", getGameState: () => roomState });
  roomStore2.syncRoomResultScope(roomState);
  assert.equal(roomStore2.getSavedRoomResult(roomState, "0,0").result.expectedSecondsPerClear, Infinity);

  // Corrupt storage and silent write failure do not lose in-memory results
  const rawStore2 = createMemoryRawStorage();
  rawStore2.setItem("mwi-labyrinth:calculator:recommendation-results:v1:character:fixture", "{broken");
  const failingStorage = createCharacterStorage(
    () => "fixture",
    () => ({
      getItem: (k) => rawStore2.getItem(k),
      setItem: () => {},
      removeItem: (k) => rawStore2.removeItem(k)
    })
  );
  const store3 = createResultsStore({ storage: failingStorage, getIdentity: () => "fixture" });
  store3.syncRecommendationOwner();
  assert.equal(store3.getRecommendationMap().size, 0);
  store3.setRecommendationResult("milking", { status: "ready", levelDelta: 20, clearChance: 0.5 });
  assert.equal(store3.flushRecommendations(), false);
  assert.equal(store3.hasRecommendationStorageError(), true);
  assert.equal(store3.getRecommendationResult("milking").levelDelta, 20);

  store1.destroy();
  store2.destroy();
  store3.destroy();
  roomStore1.destroy();
  roomStore2.destroy();
});

test("推荐差异使用实际保存阈值，包含正负等级；相等、未参与和异常结果不高亮", () => {
  const ready = (setting) => ({ status: "ready", levelDelta: setting - 1 });
  assert.equal(getAutomationAdjustment(80, ready(73)).direction, "down");
  assert.equal(getAutomationAdjustment(-3, ready(-2)).difference, 1);
  assert.equal(getAutomationAdjustment(0, ready(0)), null);
  assert.equal(getAutomationAdjustment(72, ready(72)), null);
  assert.equal(getAutomationAdjustment(NaN, ready(73)), null);
  assert.equal(getAutomationAdjustment(80, { status: "excluded", levelDelta: 72 }), null);
  assert.equal(getAutomationAdjustment(80, { status: "error" }), null);
  assert.equal(getAutomationAdjustment(80, ready(1000)), null);
});

test("战斗经验目标按怪物保存，快照隔离实时变化，支持快速/完整扫描、回升与取消", async () => {
  const rawStore = createMemoryRawStorage();
  let owner = "A";
  let blockWrite = false;
  const storage = createCharacterStorage(
    () => owner,
    () => ({
      getItem: (k) => rawStore.getItem(k),
      setItem: (k, v) => {
        if (!blockWrite) rawStore.setItem(k, v);
      },
      removeItem: (k) => rawStore.removeItem(k)
    })
  );
  const store = createResultsStore({ storage, getIdentity: () => owner });
  store.saveExperienceTarget("shadow_archer", 123000);
  store.saveExperienceTarget("siren", 0);
  const restored = createResultsStore({ storage, getIdentity: () => "A" });
  assert.equal(restored.getExperienceTargets().shadow_archer, 123000);
  assert.equal(restored.getExperienceTargets().siren, 0);

  // Save failure preserves per-character drafts and retries cleanly
  blockWrite = true;
  store.saveExperienceTarget("milking", 0);
  store.saveExperienceScanMode("full");
  assert.equal(store.hasExperienceStorageError(), true);
  owner = "B";
  assert.equal(store.getExperienceTargets().milking, undefined);
  assert.equal(store.hasExperienceStorageError(), false);
  store.saveExperienceTarget("milking", 123000);
  owner = "A";
  assert.equal(store.getExperienceTargets().milking, 0);
  assert.equal(store.getExperienceScanMode(), "full");
  assert.equal(store.hasExperienceStorageError(), true);
  blockWrite = false;
  assert.equal(store.persistExperienceSettings(), true);
  const restoredA = createResultsStore({ storage, getIdentity: () => "A" });
  assert.equal(restoredA.getExperienceTargets().milking, 0);
  assert.equal(restoredA.getExperienceScanMode(), "full");

  // Snapshot isolates character skills, loadouts, and talismans
  const live = {
    characterSkillMap: new Map([["/skills/milking", { level: 10 }]]),
    characterLoadoutDict: { 1: { name: "old" } },
    characterTalismanMap: {
      101: {
        id: 101,
        slotIndex: 1,
        talismanTypeHrid: "/talisman_types/skilling",
        modifiers: [{ hrid: "/talisman_modifiers/epiphany", grade: 6 }]
      }
    },
    talismanModifierDetailDict: {
      "/talisman_modifiers/epiphany": { gradeValues: [0.01, 0.015, 0.02, 0.025, 0.03, 0.04] }
    },
    talismanInfo: { maxGrade: 6, maxModifierCount: 4, maxSlotCount: 3 },
    noncombatStats: { epiphany: 0.04 }
  };
  const snap = createCalculationRunSnapshot(live, {
    labyrinthUpgradeLevels: { "/labyrinth_upgrades/labyrinth_experience": 2 }
  });
  live.characterSkillMap.get("/skills/milking").level = 11;
  live.characterLoadoutDict[1].name = "new";
  live.characterTalismanMap[101].modifiers[0].grade = 1;
  live.talismanInfo.maxSlotCount = 1;
  live.noncombatStats.epiphany = 0;
  assert.equal(snap.state.characterSkillMap.get("/skills/milking").level, 10);
  assert.equal(snap.state.characterLoadoutDict[1].name, "old");
  assert.equal(snap.state.characterTalismanMap[101].modifiers[0].grade, 6);
  assert.equal(snap.state.talismanInfo.maxSlotCount, 3);
  assert.equal(snap.state.noncombatStats.epiphany, 0.04);

  // Quick vs full combat experience scan (finds rebound past 6 consecutive misses in full mode)
  const quick = await findExperienceRecommendation({
    state: {},
    initClientData: {},
    entry: { key: "shadow_archer", monsterHrid: "/monsters/shadow_archer", isCombat: true },
    effectiveLevel: 1,
    recommendCombatTrials: 77,
    targetExperience: 100,
    scanMode: "quick",
    evaluateCombatRoom: async ({ room, trials, seed }) => {
      assert.equal(trials, 77);
      assert.equal(seed, 88421001);
      return {
        clearChance: 0.8,
        experiencePerHour: room.recommendedLevel === 1 || room.recommendedLevel === 15 ? 200 : 0
      };
    }
  });
  assert.equal(quick.best.roomLevel, 1);
  assert.equal(quick.maxLevel, 7);

  const full = await findExperienceRecommendation({
    state: {},
    initClientData: {},
    entry: { key: "shadow_archer", monsterHrid: "/monsters/shadow_archer", isCombat: true },
    effectiveLevel: 1,
    recommendCombatTrials: 77,
    targetExperience: 100,
    scanMode: "full",
    evaluateCombatRoom: async ({ room }) => ({
      clearChance: 0.8,
      experiencePerHour: room.recommendedLevel === 1 || room.recommendedLevel === 15 ? 200 : 0
    })
  });
  assert.equal(full.best.roomLevel, 15);
  assert.equal(full.stoppedEarly, false);

  let stop = false;
  await assert.rejects(
    findExperienceRecommendation({
      state: {},
      initClientData: {},
      entry: { key: "shadow_archer", monsterHrid: "/monsters/shadow_archer", isCombat: true },
      effectiveLevel: 1,
      recommendCombatTrials: 77,
      targetExperience: 100,
      isCancelled: () => stop,
      evaluateCombatRoom: async () => {
        stop = true;
        return { experiencePerHour: 100 };
      }
    }),
    /输入已变化/
  );

  store.destroy();
  restored.destroy();
  restoredA.destroy();
});

test("并行扫描追加五级观察窗口、生活缓存与安全上限剪枝（含锯齿回升与强化全范围检查）", async () => {
  const { scan, rate } = experiencePolicy;
  const values = { 10: 200, 11: 0, 12: 0, 13: 220, 14: 0, 15: 0, 16: 0, 17: 0, 18: 0, 19: 0, 20: 999 };
  for (const concurrency of [1, 2, 4]) {
    const visits = [];
    const result = await scan({
      minLevel: 10,
      maxLevel: 30,
      target: 100,
      tailLevels: 5,
      concurrency,
      evaluate: async (level) => {
        visits.push(level);
        await new Promise((r) => {
          setTimeout(r, (4 - (level % 4)) * 2);
        });
        return { experiencePerHour: values[level] || 0 };
      }
    });
    assert.deepEqual(visits, [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    assert.equal(result.best.roomLevel, 13);
    assert.equal(result.maxLevel, 19);
    assert.equal(result.stoppedEarly, true);
  }

  // Parallel cancellation / failure waits for in-flight batch
  for (const failing of [false, true]) {
    const visited = [];
    const finished = [];
    let cancelled = false;
    await assert.rejects(
      scan({
        maxLevel: 50,
        target: 0,
        concurrency: 4,
        tailLevels: 5,
        cancelled: () => cancelled,
        evaluate: async (level) => {
          visited.push(level);
          await new Promise((r) => {
            setTimeout(r, level * 2);
          });
          finished.push(level);
          if (level === 1) {
            if (failing) throw new Error("sample failed");
            cancelled = true;
          }
          return { experiencePerHour: 100 };
        }
      }),
      failing ? /sample failed/ : /已变化/
    );
    assert.deepEqual(visited, [1, 2, 3, 4]);
    assert.deepEqual(finished, [1, 2, 3, 4]);
  }

  // Skilling cache reuses identical neededUnits without aliasing returned objects
  const cache = new Map();
  const base = { attempts: 27, successChance: 0.65, doubleChance: 0.3, progressPerSuccess: 136 };
  const a = computeNonEnhancingClearStats({ ...base, targetProgress: 670 }, cache);
  const b = computeNonEnhancingClearStats({ ...base, targetProgress: 680 }, cache);
  assert.deepEqual(a, b);
  assert.equal(cache.size, 1);
  a.clearChance = -1;
  assert.notEqual(computeNonEnhancingClearStats({ ...base, targetProgress: 680 }, cache).clearChance, -1);

  // Certified upper-bound early stop matches full scan on sawtooth skilling curves
  for (const effective of [25, 97, 106]) {
    const minLevel = Math.max(1, effective - 15);
    const maxLevel = effective + 300;
    const points = new Map();
    for (let level = minLevel; level <= maxLevel; level++) {
      const delta = effective - level;
      const stats = computeNonEnhancingClearStats({
        attempts: 27,
        successChance: Math.max(0.05, Math.min(1, 0.8 * (1 + (delta >= 0 ? delta * 0.005 : delta * 0.01) + 0.1))),
        doubleChance: 0.3,
        progressPerSuccess: Math.floor(effective * 1.4),
        targetProgress: level * 10
      });
      points.set(level, {
        clearChance: stats.clearChance,
        experiencePerHour: rate({
          chance: stats.clearChance,
          successSeconds: stats.expectedAttemptsOnClear === null ? null : stats.expectedAttemptsOnClear * 4.4,
          experience: level * 50 * 1.5
        })
      });
    }
    for (const target of [0, 1, 40000, 1000000, points.get(minLevel).experiencePerHour]) {
      const options = { minLevel, maxLevel, target, evaluate: (level) => points.get(level) };
      const full = await scan(options);
      for (const concurrency of [1, 4]) {
        const fast = await scan({
          ...options,
          concurrency,
          futureUpperBound: (sample, level, max) => (sample.experiencePerHour * max) / level
        });
        assert.deepEqual(fast.best, full.best);
        assert.deepEqual(fast.peak, full.peak);
        assert.deepEqual(fast.ranges, full.ranges);
      }
    }
  }

  // Skilling does not miss rebound after 6 misses; enhancing checks full range
  for (const skill of ["milking", "enhancing"]) {
    const result = await findExperienceRecommendation({
      state: { characterSkillMap: { [`/skills/${skill}`]: { level: 10 } } },
      initClientData: {},
      entry: { key: skill, skillHrid: `/skills/${skill}`, isCombat: false },
      effectiveLevel: 10,
      targetExperience: 100,
      evaluateSkillingRoom: ({ room }) => ({
        experiencePerHour: room.recommendedLevel <= 16 ? 90 : room.recommendedLevel <= 20 ? 120 : 0
      })
    });
    assert.equal(result.best.roomLevel, 20);
    assert.equal(result.minLevel, 10);
    assert.equal(result.maxLevel, skill === "milking" ? 21 : 310);
  }
});

test("胜率、耗时和估算均用冻结输入，并发执行保留全部结果，手动停止区分状态", async () => {
  for (const mode of ["estimate", "winRate", "seconds"]) {
    let active = 0;
    let peak = 0;
    const live = {
      character: { id: "char-frozen" },
      characterLabyrinth: { currentFloor: 1 },
      characterSkillMap: { "/skills/combat": { level: 50 } }
    };
    const entries = Array.from({ length: 7 }, (_, i) => ({
      key: `room${i}`,
      monsterHrid: `/monsters/m${i}`,
      isCombat: true
    }));
    const solver = createAutomationSolver({
      getGameState: () => live,
      getInitClientData: () => ({}),
      getIdentity: () => "char-frozen",
      getCombatParallelism: () => 4,
      getActiveWorkerCount: () => 4,
      yieldControl: async () => {},
      evaluateSkillingRoom: () => null,
      evaluateCombatRoom: async ({ state }) => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((r) => {
          setTimeout(r, 2);
        });
        live.characterSkillMap["/skills/combat"].level += 1;
        assert.equal(state.characterSkillMap["/skills/combat"].level, 50, "frozen snapshot must not mutate");
        active -= 1;
        return {
          clearChance: 0.8,
          expectedSecondsPerClear: 30,
          combatMeta: { successes: 800, trials: 1000, failureReason: "" }
        };
      }
    });

    const outcome =
      mode === "estimate"
        ? await solver.runEstimate({ entries, combatTrials: 17 })
        : await solver.runRecommend({
            basis: mode,
            entries,
            combatTrials: 17,
            targetWinRate: 50,
            targetSeconds: 300
          });

    assert.ok(peak > 1);
    assert.equal(outcome.results.size, 7);
    assert.ok([...outcome.results.values()].every((x) => x.status === "ready"));
    assert.match(outcome.message, /7\/7/);
    assert.equal(solver.getActiveSnapshot(), null);
  }
});

test("从当前游戏客户端读取移动耗时，缺失或冲突时返回 null", async () => {
  const source = "x={LabyrinthInitialTravelTimeSeconds:3,LabyrinthTravelTimeSeconds:1}";
  assert.equal(parseGameTravelTiming(source).restart, 3);
  assert.equal(parseGameTravelTiming(source).retry, 1);
  assert.equal(parseGameTravelTiming(source.replace(":3", ":4.5")).restart, 4.5);
  for (const text of ["", source + source, source.replace(":3", ":-1"), source.replace(":3", ":Infinity")]) {
    assert.equal(parseGameTravelTiming(text), null);
  }

  let reads = 0;
  const loader = createGameTimingLoader({
    doc: {
      querySelectorAll: () => [{ src: "https://www.milkywayidle.com/static/js/main.fixture.chunk.js" }]
    },
    win: {
      location: { href: "https://www.milkywayidle.com/game", origin: "https://www.milkywayidle.com" },
      setTimeout,
      clearTimeout,
      fetch: async (_url, options) => {
        reads += 1;
        assert.equal(options.credentials, "omit");
        return { ok: true, text: async () => source };
      }
    }
  });
  await Promise.all([loader.load(), loader.load()]);
  assert.equal(reads, 1);
  assert.equal(loader.get().restart, 3);
  assert.equal(loader.get().retry, 1);
  loader.destroy();
});

test("重开建议拒绝缺失/矛盾/过期数据，实时提醒覆盖最后等待、完成、两秒阈值与防闪烁", () => {
  let timing = { restart: 3, retry: 1 };
  const effective = getEffectiveRestartTiming(timing);
  assert.deepEqual(effective, { initialTravel: 3, operationDelay: 2, restart: 5, retry: 1 });

  let now = 1700000000000;
  const tracker = createProgressTracker({
    getGameTravelTiming: () => timing,
    isRestartAdviceEnabled: () => true,
    restartModel: createRestartAdapter(),
    skillingMath: { computeEnhancingClearStats, computeNonEnhancingClearStats }
  });

  const progress = {
    actionCounter: 1,
    actionTimeMs: 10000,
    successRate: 0.65,
    doubleProgressChance: 0.1,
    progressPerAction: 100,
    targetWorkValue: 1000,
    currentWorkValue: 0,
    timeoutAt: new Date(now + 110000).toISOString()
  };
  const estimate = (patch) => tracker.computeLiveSkillingEstimate({ ...progress, ...patch }, now);
  assert.equal(estimate({}).restart.decision, "restart");
  for (const patch of [
    { timeoutAt: undefined },
    { timeoutAt: "invalid" },
    { timeoutAt: new Date(now - 1).toISOString() },
    { timeoutAt: new Date(now + 100000).toISOString() },
    { timeoutAt: new Date(now + 111000).toISOString() },
    { actionCounter: undefined },
    { actionCounter: -1 },
    { actionCounter: 1.5 },
    { actionCounter: 13 },
    { currentWorkValue: undefined },
    { currentWorkValue: -100 },
    { currentWorkValue: 25 },
    { targetLevel: 5, currentEnhLevel: 1.5 }
  ]) {
    assert.equal(estimate(patch).restart, null, JSON.stringify(patch));
  }
  for (const successRate of [null, undefined, "", Infinity]) {
    assert.equal(estimate({ successRate }), null);
  }
  const nearAction = estimate({ timeoutAt: new Date(now + 100500).toISOString() });
  assert.equal(nearAction.restart.decision, "continue");

  timing = null;
  assert.match(estimate({}).restartUnavailable, /移动耗时/);
  timing = { restart: 3, retry: 1 };

  // Final tail wait, done state, and fast-skilling mid-action commitSaving threshold
  const tailProgress = {
    actionCounter: 10,
    actionTimeMs: 11000,
    successRate: 0.65,
    doubleProgressChance: 0.1,
    progressPerAction: 100,
    targetWorkValue: 500,
    currentWorkValue: 0,
    timeoutAt: new Date(now + 10000).toISOString()
  };
  const tailEst = tracker.computeLiveSkillingEstimate(tailProgress, now);
  assert.equal(tailEst.attemptsLeft, 0);
  assert.equal(tailEst.restart.saving, 6);
  assert.match(formatLiveEstimateText(tailEst), /重开省 6s/);
  assert.match(formatLiveEstimateTitle(tailEst, { effectiveTiming: effective }), /重开耗时 5 秒/);

  for (const remaining of [4000, 1000]) {
    const e = tracker.computeLiveSkillingEstimate(
      { ...tailProgress, timeoutAt: new Date(now + remaining).toISOString() },
      now
    );
    assert.equal(getRestartAdviceState(e), "continue");
    assert.ok(formatLiveEstimateText(e).includes("等待本场结束"));
  }
  const done = tracker.computeLiveSkillingEstimate({ ...tailProgress, currentWorkValue: 500 }, now);
  assert.equal(getRestartAdviceState(done), "done");
  assert.match(formatLiveEstimateText(done), /已达目标/);

  const fastHopeless = tracker.computeLiveSkillingEstimate(
    {
      actionCounter: 21,
      actionTimeMs: 4000,
      successRate: 0.55,
      doubleProgressChance: 0.1,
      progressPerAction: 118,
      targetWorkValue: 2170,
      currentWorkValue: 472,
      timeoutAt: new Date(now + 33000).toISOString()
    },
    now
  );
  assert.ok(fastHopeless.clearChance < 0.02);
  assert.equal(fastHopeless.restart.decision, "restart");
  assert.ok(fastHopeless.restart.commitSaving > 20);
  assert.equal(getRestartAdviceState(fastHopeless), "restart");

  // Anti-flicker: clock skew anchoring, mid-action latch, brief WS jitter grace, stale state guard
  const baseTimeoutIso = new Date(now + 90000 + 350).toISOString();
  const skillingPacket = {
    type: "labyrinth_room_progress",
    actionCounter: 10,
    actionTimeMs: 3000,
    successRate: 0.55,
    doubleProgressChance: 0.1,
    progressPerAction: 100,
    targetWorkValue: 2000,
    currentWorkValue: 200,
    timeoutAt: baseTimeoutIso
  };
  tracker.recordLiveSkillingPacket(skillingPacket, now);
  const atStart = tracker.computeLiveSkillingEstimate(skillingPacket, now);
  assert.equal(getRestartAdviceState(atStart), "restart");

  now += 2000;
  const midAction = tracker.computeLiveSkillingEstimate(skillingPacket, now);
  assert.equal(getRestartAdviceState(midAction), "restart");
  assert.equal(midAction.restart.latched, true);

  now += 1500;
  const jitter = tracker.computeLiveSkillingEstimate(skillingPacket, now);
  assert.equal(getRestartAdviceState(jitter), "restart");

  now += 1500;
  const overdue = tracker.computeLiveSkillingEstimate(skillingPacket, now);
  assert.equal(overdue.restart, null);
  assert.equal(getRestartAdviceState(overdue), "unavailable");

  // Stale React state (counter=10) after WS advanced to counter=11 does not roll back estimate
  const nextPacket = { ...skillingPacket, actionCounter: 11, currentWorkValue: 200 };
  tracker.recordLiveSkillingPacket(nextPacket, now);
  tracker.refresh(null, nextPacket, { nowMs: now });
  const staleRem = tracker.getAnchoredSkillingRemainingSeconds(skillingPacket, now);
  assert.ok(Math.abs(staleRem - 90) < 0.05);
  tracker.refresh({ labyrinthRoomProgress: skillingPacket }, null, { nowMs: now });
  assert.equal(tracker.getLatestEstimate().actionCounter, 11);

  tracker.destroy();
});

test("胜率分布分档规范化与柱状区间汇总正确", () => {
  assert.equal(normalizeDistributionStep(""), 25);
  assert.equal(normalizeDistributionStep("200"), 100);
  assert.equal(normalizeDistributionStep("2"), 5);
  assert.equal(normalizeDistributionStep("20"), 20);
  const bins = summarizeRoomDistribution([0, 0.24, 0.25, 0.75, 1], 25);
  assert.equal(bins.length, 4);
  assert.deepEqual(
    bins.map((b) => [b.min, b.max, b.count]),
    [
      [0, 25, 2],
      [25, 50, 1],
      [50, 75, 0],
      [75, 100, 2]
    ]
  );
});

test("战斗房切换通用配装或无配装使用正确穿戴与技能；缺件保留当前穿戴，补齐后同步更新", () => {
  const tracker = createFingerprintTracker();
  const combatRoom = {
    roomType: LABYRINTH_COMBAT_ROOM_TYPE,
    monsterHrid: "/monsters/shadow_archer",
    recommendedLevel: 120
  };
  const skillingRoom = {
    roomType: LABYRINTH_SKILLING_ROOM_TYPE,
    skillHrid: "/skills/milking",
    recommendedLevel: 120
  };
  const initClientData = {
    enhancementLevelTotalBonusMultiplierTable: { 0: 0, 5: 5, 6: 6, 8: 8, 10: 10, 12: 12 },
    itemDetailMap: {
      "/items/old_sword": { equipmentDetail: { type: "/equipment_types/main_hand", combatStats: {} } },
      "/items/generic_bow": { equipmentDetail: { type: "/equipment_types/two_hand", combatStats: {} } },
      "/items/current_staff": { equipmentDetail: { type: "/equipment_types/main_hand", combatStats: {} } },
      "/items/upgraded_staff": { equipmentDetail: { type: "/equipment_types/main_hand", combatStats: {} } },
      "/items/new_helm": {
        equipmentDetail: {
          type: "/equipment_types/head",
          combatStats: {},
          noncombatStats: { milkingSpeed: 0.25 },
          noncombatEnhancementBonuses: { milkingSpeed: 0.02 }
        }
      },
      "/items/old_helm": {
        equipmentDetail: {
          type: "/equipment_types/head",
          combatStats: {},
          noncombatStats: { milkingSpeed: 0.05 },
          noncombatEnhancementBonuses: { milkingSpeed: 0.01 }
        }
      },
      "/items/new_body": { equipmentDetail: { type: "/equipment_types/body", combatStats: {} } },
      "/items/old_body": { equipmentDetail: { type: "/equipment_types/body", combatStats: {} } },
      "/items/new_bow": { equipmentDetail: { type: "/equipment_types/two_hand", combatStats: {} } },
      "/items/cur_staff": { equipmentDetail: { type: "/equipment_types/main_hand", combatStats: {} } },
      "/items/cur_shield": { equipmentDetail: { type: "/equipment_types/off_hand", combatStats: {} } },
      "/items/new_sword": { equipmentDetail: { type: "/equipment_types/main_hand", combatStats: {} } },
      "/items/new_shield": { equipmentDetail: { type: "/equipment_types/off_hand", combatStats: {} } },
      "/items/cur_twohand": { equipmentDetail: { type: "/equipment_types/two_hand", combatStats: {} } },
      "/items/new_brush": {
        equipmentDetail: {
          type: "/equipment_types/milking_tool",
          noncombatStats: { milkingEfficiency: 0.3 },
          noncombatEnhancementBonuses: { milkingEfficiency: 0.03 }
        }
      },
      "/items/old_brush": {
        equipmentDetail: {
          type: "/equipment_types/milking_tool",
          noncombatStats: { milkingEfficiency: 0.1 },
          noncombatEnhancementBonuses: { milkingEfficiency: 0.01 }
        }
      }
    },
    abilityDetailMap: {
      "/abilities/fireball": { defaultCombatTriggers: [] },
      "/abilities/cleave": { defaultCombatTriggers: [] }
    },
    labyrinthCrateDetailMap: {}
  };

  // Part 1: Generic loadout ("") & no loadout (0) use current abilities/equipment
  const swapState = {
    character: { id: 1001 },
    characterSetting: { labyrinthLoadoutShadowArcher: 1 },
    characterSkillMap: new Map([
      ["/skills/stamina", { level: 90 }],
      ["/skills/intelligence", { level: 95 }],
      ["/skills/attack", { level: 90 }],
      ["/skills/melee", { level: 90 }],
      ["/skills/defense", { level: 90 }],
      ["/skills/ranged", { level: 90 }],
      ["/skills/magic", { level: 90 }]
    ]),
    characterItemMap: new Map([
      [
        "1001::/item_locations/inventory::/items/old_sword::5",
        { itemLocationHrid: "/item_locations/inventory", itemHrid: "/items/old_sword", enhancementLevel: 5, count: 1 }
      ],
      [
        "1001::/item_locations/inventory::/items/generic_bow::12",
        {
          itemLocationHrid: "/item_locations/inventory",
          itemHrid: "/items/generic_bow",
          enhancementLevel: 12,
          count: 1
        }
      ],
      [
        "1001::/item_locations/main_hand::/items/current_staff::9",
        {
          itemLocationHrid: "/item_locations/main_hand",
          itemHrid: "/items/current_staff",
          enhancementLevel: 9,
          count: 1
        }
      ]
    ]),
    characterItemByLocationMap: new Map([
      [
        "/item_locations/main_hand",
        {
          itemLocationHrid: "/item_locations/main_hand",
          itemHrid: "/items/current_staff",
          enhancementLevel: 9,
          count: 1
        }
      ]
    ]),
    characterAbilityMap: new Map([
      ["/abilities/cleave", { abilityHrid: "/abilities/cleave", level: 40, slotNumber: 0 }],
      ["/abilities/fireball", { abilityHrid: "/abilities/fireball", level: 55, slotNumber: 2 }]
    ]),
    abilityCombatTriggersDict: {
      "/abilities/fireball": [
        {
          dependencyHrid: "/combat_trigger_dependencies/self",
          conditionHrid: "/combat_trigger_conditions/current_mp",
          comparatorHrid: "/combat_trigger_comparators/greater_than_equal",
          value: 10
        }
      ]
    },
    characterLoadoutDict: {
      1: {
        id: 1,
        actionTypeHrid: "/action_types/combat",
        useExactEnhancement: true,
        wearableMap: { "/item_locations/main_hand": "1001::/item_locations/main_hand::/items/old_sword::5" },
        abilityMap: { 1: "/abilities/cleave" }
      },
      2: {
        id: 2,
        actionTypeHrid: "",
        useExactEnhancement: false,
        wearableMap: { "/item_locations/two_hand": "1001::/item_locations/two_hand::/items/generic_bow::4" },
        abilityMap: {}
      }
    }
  };
  swapState.characterSetting.labyrinthLoadoutShadowArcher = 2;
  let built = buildCombatPlayerDtoForRoom(swapState, initClientData, combatRoom, buildMaxEnhancementByItem(swapState));
  assert.equal(built.loadoutInfo.source, "room");
  assert.deepEqual(built.playerDto.equipment, {
    "/equipment_types/two_hand": { hrid: "/items/generic_bow", enhancementLevel: 12 }
  });
  assert.equal(built.playerDto.abilities[1].hrid, "/abilities/fireball");
  assert.equal(built.playerDto.abilities[1].triggers.length, 1);

  swapState.characterSetting.labyrinthLoadoutShadowArcher = 0;
  built = buildCombatPlayerDtoForRoom(swapState, initClientData, combatRoom, buildMaxEnhancementByItem(swapState));
  assert.equal(built.loadoutInfo.source, "current");
  assert.deepEqual(built.playerDto.equipment, {
    "/equipment_types/main_hand": { hrid: "/items/current_staff", enhancementLevel: 9 }
  });

  // Part 2: Missing inventory items retain current equipped slot (highest + exact modes, combat + skilling)
  const state = {
    character: { id: 1001 },
    characterSetting: { labyrinthLoadoutShadowArcher: 1, labyrinthLoadoutMilking: 3 },
    characterSkillMap: new Map([
      ["/skills/stamina", { level: 100 }],
      ["/skills/intelligence", { level: 100 }],
      ["/skills/attack", { level: 100 }],
      ["/skills/melee", { level: 100 }],
      ["/skills/defense", { level: 100 }],
      ["/skills/ranged", { level: 100 }],
      ["/skills/magic", { level: 100 }],
      ["/skills/milking", { level: 100 }]
    ]),
    characterItemMap: new Map([
      [
        "1001::/item_locations/head::/items/old_helm::6",
        { itemLocationHrid: "/item_locations/head", itemHrid: "/items/old_helm", enhancementLevel: 6, count: 1 }
      ],
      [
        "1001::/item_locations/main_hand::/items/cur_staff::8",
        { itemLocationHrid: "/item_locations/main_hand", itemHrid: "/items/cur_staff", enhancementLevel: 8, count: 1 }
      ],
      [
        "1001::/item_locations/off_hand::/items/cur_shield::8",
        { itemLocationHrid: "/item_locations/off_hand", itemHrid: "/items/cur_shield", enhancementLevel: 8, count: 1 }
      ],
      [
        "1001::/item_locations/inventory::/items/new_helm::10",
        { itemLocationHrid: "/item_locations/inventory", itemHrid: "/items/new_helm", enhancementLevel: 10, count: 0 }
      ],
      [
        "1001::/item_locations/market::/items/new_bow::10",
        { itemLocationHrid: "/item_locations/market", itemHrid: "/items/new_bow", enhancementLevel: 10, count: 1 }
      ],
      [
        "1001::/item_locations/milking_tool::/items/old_brush::5",
        {
          itemLocationHrid: "/item_locations/milking_tool",
          itemHrid: "/items/old_brush",
          enhancementLevel: 5,
          count: 1
        }
      ]
    ]),
    characterItemByLocationMap: new Map([
      [
        "/item_locations/head",
        { itemLocationHrid: "/item_locations/head", itemHrid: "/items/old_helm", enhancementLevel: 6, count: 1 }
      ],
      [
        "/item_locations/main_hand",
        { itemLocationHrid: "/item_locations/main_hand", itemHrid: "/items/cur_staff", enhancementLevel: 8, count: 1 }
      ],
      [
        "/item_locations/off_hand",
        { itemLocationHrid: "/item_locations/off_hand", itemHrid: "/items/cur_shield", enhancementLevel: 8, count: 1 }
      ],
      [
        "/item_locations/milking_tool",
        {
          itemLocationHrid: "/item_locations/milking_tool",
          itemHrid: "/items/old_brush",
          enhancementLevel: 5,
          count: 1
        }
      ]
    ]),
    characterLoadoutDict: {
      1: {
        id: 1,
        actionTypeHrid: "/action_types/combat",
        useExactEnhancement: false,
        wearableMap: {
          "/item_locations/head": "1001::/item_locations/head::/items/new_helm::10",
          "/item_locations/body": "1001::/item_locations/body::/items/new_body::10",
          "/item_locations/two_hand": "1001::/item_locations/two_hand::/items/new_bow::10"
        },
        abilityMap: {}
      },
      2: {
        id: 2,
        actionTypeHrid: "/action_types/combat",
        useExactEnhancement: true,
        wearableMap: {
          "/item_locations/body": "1001::/item_locations/body::/items/new_body::10",
          "/item_locations/main_hand": "1001::/item_locations/main_hand::/items/new_sword::8",
          "/item_locations/off_hand": "1001::/item_locations/off_hand::/items/new_shield::8"
        },
        abilityMap: {}
      },
      3: {
        id: 3,
        actionTypeHrid: "/action_types/milking",
        useExactEnhancement: false,
        wearableMap: {
          "/item_locations/head": "1001::/item_locations/head::/items/new_helm::10",
          "/item_locations/milking_tool": "1001::/item_locations/milking_tool::/items/new_brush::10"
        }
      }
    }
  };

  const profileMissing = tracker.extractCombatProfile(
    state,
    initClientData,
    combatRoom.monsterHrid,
    buildMaxEnhancementByItem(state)
  );
  assert.deepEqual(profileMissing.playerDto.equipment, {
    "/equipment_types/head": { hrid: "/items/old_helm", enhancementLevel: 6 },
    "/equipment_types/main_hand": { hrid: "/items/cur_staff", enhancementLevel: 8 },
    "/equipment_types/off_hand": { hrid: "/items/cur_shield", enhancementLevel: 8 }
  });
  const totalsBefore = buildLoadoutNoncombatStatTotals(
    state,
    initClientData,
    state.characterLoadoutDict[3],
    buildMaxEnhancementByItem(state),
    "/action_types/milking"
  );
  assert.ok(Math.abs(totalsBefore.milkingSpeed - (0.05 + 0.01 * 6)) < 1e-9);
  assert.ok(Math.abs(totalsBefore.milkingEfficiency - (0.1 + 0.01 * 5)) < 1e-9);
  const skillingBefore = evaluateSkillingRoom(state, initClientData, skillingRoom, buildMaxEnhancementByItem(state));

  // Add owned +10 items into inventory -> equipment & profileHash & skilling clearChance all update
  state.characterItemMap = new Map(state.characterItemMap);
  state.characterItemMap.set("1001::/item_locations/inventory::/items/new_helm::10", {
    itemLocationHrid: "/item_locations/inventory",
    itemHrid: "/items/new_helm",
    enhancementLevel: 10,
    count: 1
  });
  state.characterItemMap.set("1001::/item_locations/inventory::/items/new_bow::10", {
    itemLocationHrid: "/item_locations/inventory",
    itemHrid: "/items/new_bow",
    enhancementLevel: 10,
    count: 1
  });
  state.characterItemMap.set("1001::/item_locations/inventory::/items/new_brush::10", {
    itemLocationHrid: "/item_locations/inventory",
    itemHrid: "/items/new_brush",
    enhancementLevel: 10,
    count: 1
  });

  const profileOwned = tracker.extractCombatProfile(
    state,
    initClientData,
    combatRoom.monsterHrid,
    buildMaxEnhancementByItem(state)
  );
  assert.notEqual(profileOwned.profileHash, profileMissing.profileHash);
  assert.deepEqual(profileOwned.playerDto.equipment, {
    "/equipment_types/head": { hrid: "/items/new_helm", enhancementLevel: 10 },
    "/equipment_types/two_hand": { hrid: "/items/new_bow", enhancementLevel: 10 }
  });
  const skillingAfter = evaluateSkillingRoom(state, initClientData, skillingRoom, buildMaxEnhancementByItem(state));
  assert.ok(skillingAfter.clearChance > skillingBefore.clearChance);

  // Exact enhancement mode: +12 in inventory does not satisfy exact +10
  state.characterSetting.labyrinthLoadoutShadowArcher = 2;
  state.characterItemByLocationMap = new Map([
    [
      "/item_locations/body",
      { itemLocationHrid: "/item_locations/body", itemHrid: "/items/old_body", enhancementLevel: 5, count: 1 }
    ],
    [
      "/item_locations/two_hand",
      { itemLocationHrid: "/item_locations/two_hand", itemHrid: "/items/cur_twohand", enhancementLevel: 6, count: 1 }
    ]
  ]);
  state.characterItemMap = new Map([
    [
      "1001::/item_locations/body::/items/old_body::5",
      { itemLocationHrid: "/item_locations/body", itemHrid: "/items/old_body", enhancementLevel: 5, count: 1 }
    ],
    [
      "1001::/item_locations/two_hand::/items/cur_twohand::6",
      { itemLocationHrid: "/item_locations/two_hand", itemHrid: "/items/cur_twohand", enhancementLevel: 6, count: 1 }
    ],
    [
      "1001::/item_locations/inventory::/items/new_body::12",
      { itemLocationHrid: "/item_locations/inventory", itemHrid: "/items/new_body", enhancementLevel: 12, count: 1 }
    ]
  ]);
  let exactBuilt = buildCombatPlayerDtoForRoom(state, initClientData, combatRoom, buildMaxEnhancementByItem(state));
  assert.deepEqual(exactBuilt.playerDto.equipment, {
    "/equipment_types/body": { hrid: "/items/old_body", enhancementLevel: 5 },
    "/equipment_types/two_hand": { hrid: "/items/cur_twohand", enhancementLevel: 6 }
  });

  state.characterItemMap = new Map(state.characterItemMap);
  state.characterItemMap.set("1001::/item_locations/inventory::/items/new_body::10", {
    itemLocationHrid: "/item_locations/inventory",
    itemHrid: "/items/new_body",
    enhancementLevel: 10,
    count: 1
  });
  state.characterItemMap.set("1001::/item_locations/inventory::/items/new_shield::8", {
    itemLocationHrid: "/item_locations/inventory",
    itemHrid: "/items/new_shield",
    enhancementLevel: 8,
    count: 1
  });
  exactBuilt = buildCombatPlayerDtoForRoom(state, initClientData, combatRoom, buildMaxEnhancementByItem(state));
  assert.deepEqual(exactBuilt.playerDto.equipment, {
    "/equipment_types/body": { hrid: "/items/new_body", enhancementLevel: 10 },
    "/equipment_types/off_hand": { hrid: "/items/new_shield", enhancementLevel: 8 }
  });
});

test("战斗预计通关耗时计入每场入场时间，且有效战斗等级按官方口径向下取整", () => {
  const res = toWorkerResult(
    { trials: 100, successes: 50, failedByDeath: 50, failedByTimeout: 0, totalSpentSeconds: 5000 },
    { entrySeconds: 1 }
  );
  assert.equal(res.expectedSecondsPerClear, (5000 + 100) / 50);
  assert.equal(getAutomationCombatBaseLevel({ combatUnit: { combatDetails: { combatLevel: 120.7 } } }), 120);
  assert.equal(
    getAutomationCombatBaseLevel({
      characterSkillMap: {
        "/skills/stamina": { level: 100 },
        "/skills/intelligence": { level: 90 },
        "/skills/attack": { level: 100 },
        "/skills/defense": { level: 100 },
        "/skills/melee": { level: 110 },
        "/skills/ranged": { level: 50 },
        "/skills/magic": { level: 50 }
      }
    }),
    Math.floor(0.1 * (100 + 90 + 100 + 100 + 110) + 0.5 * 110)
  );
});

test("实时战斗基线请求 2500 场，WASM 续算解除死亡主导房/树精限制，并校验 WS 预过滤、停更与不一致护栏", async (t) => {
  let now = 1700005000000;
  t.mock.method(Date, "now", () => now);

  const requestedTargets = [];
  const resumeCalls = [];
  const fakeProfile = {
    profileHash: "prof-hash-1",
    monsterHrid: "/monsters/dryad",
    playerDto: { hrid: "player1", equipment: {}, abilities: [] },
    mazeCrateItemHrids: []
  };
  let curveStats = null;
  let stateReads = 0;

  const room = {
    roomType: LABYRINTH_COMBAT_ROOM_TYPE,
    monsterHrid: "/monsters/dryad",
    recommendedLevel: 88
  };
  const baseState = {
    character: { id: "wasm-resume-e2e" },
    characterLabyrinth: {
      startedAt: "2026-12-20T00:00:00Z",
      currentFloor: 12,
      pathData: JSON.stringify([{ x: 0, y: 0 }]),
      roomData: [[room]]
    },
    battleId: "b-resume-1",
    combatStartTime: new Date(now).toISOString(),
    labyrinthBattleMonsters: [{ combatMonsterHrid: "/monsters/dryad", currentHitpoints: 3200, maxHitpoints: 4400 }],
    combatUnitInBattle: {
      character: { id: "wasm-resume-e2e" },
      currentHitpoints: 200,
      maxHitpoints: 1000,
      currentManapoints: 150,
      maxManapoints: 600
    }
  };

  const tracker = createProgressTracker({
    getGameState: () => {
      stateReads += 1;
      return baseState;
    },
    getInitClientData: () => ({ abilityDetailMap: {}, combatMonsterDetailMap: {}, itemDetailMap: {} }),
    getIdentity: () => "wasm-resume-e2e",
    getGameTravelTiming: () => ({ restart: 3, retry: 1 }),
    isRestartAdviceEnabled: () => true,
    restartModel: createRestartAdapter(),
    fingerprintTracker: { extractCombatProfile: () => fakeProfile },
    curveLookup: {
      lookupCombatLevelSync: () => curveStats,
      ensureCombatLevelStats: (_profile, _level, opts) => {
        requestedTargets.push(opts.targetTrials);
        return new Promise(() => {});
      }
    },
    combatWorkerPool: {
      runResume: async (params) => {
        resumeCalls.push(params);
        return {
          trials: params.trials,
          completedTrials: params.trials,
          successes: Math.round(params.trials * 0.08),
          failedByDeath: Math.round(params.trials * 0.82),
          failedByTimeout: Math.round(params.trials * 0.1),
          clearChance: 0.08,
          deathRate: 0.82,
          timeoutRate: 0.1,
          elapsedSeconds: params.resumeState.elapsedSeconds,
          meanRemainingSpentSeconds: 26,
          meanWinRemainingSeconds: 38,
          remainingM2SecondsSquared: params.trials * 20
        };
      }
    }
  });

  // WS pre-filter outside labyrinth never reads state
  tracker.handleWsMessage({ type: "battle_updated", msg: { type: "battle_updated", battleId: "outside" } });
  assert.equal(stateReads, 0);

  // Missing baseline triggers 2500-trial curve ensure (no 250 cap)
  const loadingEst = tracker.computeLiveCombatEstimate(baseState, now);
  assert.equal(loadingEst.loading, true);
  assert.deepEqual(requestedTargets, [2500]);

  // Provide death-dominated Dryad baseline & observe new_battle via WS
  curveStats = {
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
  tracker.handleWsMessage({
    type: "new_battle",
    msg: {
      type: "new_battle",
      battleId: "b-resume-1",
      combatStartTime: new Date(now).toISOString(),
      players: [baseState.combatUnitInBattle],
      monsters: baseState.labyrinthBattleMonsters
    },
    getState: () => baseState
  });
  // Partial labyrinth_updated without labyrinth/characterLabyrinth field keeps live context active
  tracker.handleWsMessage({ type: "labyrinth_updated", msg: { type: "labyrinth_updated", torchCount: 5 } });
  assert.equal(tracker.isLiveContextActive(), true);

  // 30s into fight -> first frame uses analytic fallback while dispatching 4000-trial WASM resume
  now += 30000;
  tracker.handleWsMessage({ type: "battle_updated", msg: { type: "battle_updated", battleId: "b-resume-1" } });
  const firstFrame = tracker.computeLiveCombatEstimate(baseState, now);
  assert.equal(firstFrame.engineMode, "analytic-fallback");
  assert.equal(resumeCalls.length, 1);
  assert.equal(resumeCalls[0].trials, 4000);
  assert.equal(resumeCalls[0].resumeState.trackingCompleteness, "full");

  await new Promise((r) => {
    setTimeout(r, 10);
  });
  // 1st WASM eval enters confirming
  const w1 = tracker.computeLiveCombatEstimate(baseState, now);
  assert.equal(w1.engineMode, "wasm-resume");
  assert.equal(w1.trackingCompleteness, "full");
  assert.equal(w1.restart.confirming, true);
  assert.equal(getRestartAdviceState(w1), "continue");

  // 1s later -> 2nd WASM eval confirms restart on death-dominated Dryad room!
  now += 1000;
  tracker.handleWsMessage({ type: "battle_updated", msg: { type: "battle_updated", battleId: "b-resume-1" } });
  const w2 = tracker.computeLiveCombatEstimate(baseState, now);
  assert.equal(w2.engineMode, "wasm-resume");
  assert.equal(getRestartAdviceState(w2), "restart");
  assert.ok(w2.restart.saving > 5);

  const headerText = formatLiveEstimateText(w2);
  assert.ok(headerText.includes("实时 8%") && headerText.includes("重开省 "), headerText);
  const tooltipText = formatLiveEstimateTitle(w2, {
    effectiveTiming: getEffectiveRestartTiming({ restart: 3, retry: 1 })
  });
  assert.ok(tooltipText.includes("WASM 续算 4000 场"), tooltipText);
  assert.ok(tooltipText.includes("开局全程追踪"), tooltipText);
  assert.ok(tooltipText.includes("角色蓝量 25%"), tooltipText);
  assert.ok(tooltipText.includes("阵亡 82%"), tooltipText);
  assert.ok(tooltipText.includes("battle_updated"), tooltipText);

  // Stale (>3s) withdraws restart advice
  now += 3500;
  const stale = tracker.computeLiveCombatEstimate(baseState, now);
  assert.equal(stale.dataHealth, "stale");
  assert.equal(stale.restart, null);
  assert.equal(getRestartAdviceState(stale), "stale");

  // Monster mismatch withdraws restart advice cleanly
  now += 100;
  const mismatch = tracker.computeLiveCombatEstimate(
    {
      ...baseState,
      labyrinthBattleMonsters: [{ combatMonsterHrid: "/monsters/cyclops", currentHitpoints: 3000, maxHitpoints: 4400 }]
    },
    now
  );
  assert.equal(mismatch.dataHealth, "mismatch");
  assert.equal(mismatch.restart, null);

  // BattleId mismatch against latest WS battleId withdraws restart advice
  tracker.handleWsMessage({ type: "battle_updated", msg: { type: "battle_updated", battleId: "b-newer" } });
  const idMismatch = tracker.computeLiveCombatEstimate(baseState, now);
  assert.equal(idMismatch.dataHealth, "mismatch");
  assert.equal(idMismatch.restart, null);
  assert.match(idMismatch.restartUnavailable, /战斗编号/);

  tracker.destroy();
});
