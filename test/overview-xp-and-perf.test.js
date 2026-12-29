const assert = require("node:assert/strict");
const test = require("node:test");
const { createDomScheduler } = require("../src/core/dom-scheduler.js");
const { normalizeChance } = require("../src/core/utils.js");
const { createWsBus } = require("../src/core/ws-bus.js");
const { evaluateResumedCombatState } = require("../src/engine/restart-model.js");
const { computeActionSpeedDeltaForOneMoreAttempt } = require("../src/engine/skilling-solver.js");
const { createExperienceStatsController } = require("../src/features/experience-stats.js");
const { createResultsStore } = require("../src/features/results-store.js");
const { readLiveCombatHpSnapshot } = require("../src/live/combat-tracker.js");
const { readRowRecommendationForPrefill } = require("../src/ui/automation-view.js");

test("normalizeChance 直接截断比例值，不再误将 >1 的原始比率除以 100", () => {
  assert.equal(normalizeChance(1.05), 1);
  assert.equal(normalizeChance(0.75), 0.75);
  assert.equal(normalizeChance(-0.2), 0);
  assert.equal(normalizeChance(NaN), 0);
});

test("computeActionSpeedDeltaForOneMoreAttempt 按毫秒取整口径计算提速阈值", () => {
  const delta = computeActionSpeedDeltaForOneMoreAttempt(10, 0, 12);
  assert.ok(Number.isFinite(delta) && delta > 0);
  // 13 次需 interval <= floor(120000/13) = 9230ms，即 speed > 10000/9231 - 1 ≈ 0.083306
  assert.equal(delta, 0.0834);
});

test("readLiveCombatHpSnapshot 拒绝缺失或非法血量，防止误判怪物已死", () => {
  assert.equal(
    readLiveCombatHpSnapshot({
      labyrinthBattleMonsters: [{ combatMonsterHrid: "/monsters/cyclops", maxHitpoints: 500 }]
    }),
    null
  );
  const ok = readLiveCombatHpSnapshot({
    labyrinthBattleMonsters: [{ combatMonsterHrid: "/monsters/cyclops", currentHitpoints: 250, maxHitpoints: 500 }]
  });
  assert.equal(ok.remainingHpRatio, 0.5);
});

test("evaluateResumedCombatState 统一处理超时终态并清零残留胜负概率", () => {
  const baseline = { trials: 1000, successes: 600, totalSpentSeconds: 90000 };
  const resume = {
    trials: 4000,
    successes: 2000,
    failedByDeath: 1000,
    failedByTimeout: 1000,
    totalRemainingSpentSeconds: 80000
  };
  const timeoutRes = evaluateResumedCombatState(baseline, resume, {
    remainingHpRatio: 0.2,
    playerHpRatio: 0.8,
    remainingSeconds: 0,
    elapsedSeconds: 120,
    restart: 3,
    retry: 1
  });
  assert.equal(timeoutRes.decision, "ended");
  assert.equal(timeoutRes.liveChance, 0);
  assert.equal(timeoutRes.deathRate, 0);
  assert.equal(timeoutRes.timeoutRate, 1);
  assert.equal(timeoutRes.meanRemainingSpentSeconds, 0);
  assert.equal(timeoutRes.confidenceLevel, "exact");
});

test("resultsStore.getRoomEvaluations 利用协矩精确拆算战斗房胜/负耗时", () => {
  const mem = new Map();
  const state = {
    character: { id: "c1" },
    characterLabyrinth: {
      startedAt: "2026-12-29T00:00:00Z",
      currentFloor: 3,
      roomData: [
        [{ roomType: "/labyrinth_room_types/combat", monsterHrid: "/monsters/cyclops", recommendedLevel: 120 }]
      ]
    }
  };
  const store = createResultsStore({
    storage: {
      getItem: (k) => mem.get(k) ?? null,
      setItem: (k, v) => {
        mem.set(k, v);
        return true;
      },
      removeItem: (k) => mem.delete(k)
    },
    getIdentity: () => "c1",
    getGameState: () => state
  });
  store.syncRoomResultScope(state);
  // 100 场：50 场胜（均 40s），50 场败（均 60s） => mean=50, sum(win)=2000, comoment = 2000 - 50*50 = -500
  store.saveRoomResult(
    state,
    "0,0",
    { clearChance: 0.5, expectedSecondsPerClear: 102 },
    {
      combatPreview: {
        type: "combat",
        monsterHrid: "/monsters/cyclops",
        liveCombatBaseline: {
          trials: 100,
          successes: 50,
          failedByDeath: 50,
          totalSpentSeconds: 5000,
          durationSuccessComomentSeconds: -500
        }
      }
    }
  );
  const evals = store.getRoomEvaluations();
  assert.equal(evals["0,0"].t_s, 40);
  assert.equal(evals["0,0"].t_f, 60);
  store.destroy();
});

test("readRowRecommendationForPrefill 在推荐列被同屏隐藏时拒绝预填", () => {
  const hiddenCell = {
    textContent: "+60",
    getAttribute: (name) =>
      name === "data-mwi-labyrinth-recommend-setting"
        ? "60"
        : name === "data-mwi-labyrinth-recommend-token"
          ? "ready:60"
          : "combat:cyclops",
    querySelector: () => null,
    getClientRects: () => []
  };
  const row = { querySelectorAll: () => [hiddenCell] };
  assert.equal(readRowRecommendationForPrefill(row), null);
});

test("wsBus 出站快筛直接跳过非迷宫 new_character_action，不触发监听与状态读取", () => {
  let stateReads = 0;
  let received = 0;
  class FakeWS {
    send() {
      return "ok";
    }
  }
  const win = { WebSocket: FakeWS };
  const bus = createWsBus({
    targetWindow: win,
    getGameState: () => {
      stateReads += 1;
      return {};
    }
  });
  bus.onSend(() => {
    received += 1;
  });
  const ws = new FakeWS();
  ws.send(JSON.stringify({ type: "new_character_action", actionHrid: "/actions/milking/cow" }));
  assert.equal(received, 0);
  assert.equal(stateReads, 0);
  ws.send(JSON.stringify({ type: "new_character_action", actionHrid: "/actions/labyrinth/explore" }));
  assert.equal(received, 1);
  bus.destroy();
});

test("domScheduler 排除 LabyrinthPanel_roomTab 子树内的动画变更", () => {
  let observerCb = null;
  let domHits = 0;
  class FakeObserver {
    constructor(cb) {
      observerCb = cb;
    }
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  const win = {
    MutationObserver: FakeObserver,
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: (fn) => {
      fn();
      return 1;
    },
    clearTimeout() {},
    addEventListener() {}
  };
  const doc = {
    hidden: false,
    body: { isConnected: true },
    addEventListener() {}
  };
  const scheduler = createDomScheduler({ doc, win });
  scheduler.onDomChange(() => {
    domHits += 1;
  });
  scheduler.start();
  scheduler.setActive(true);
  const roomTabTarget = {
    nodeType: 1,
    closest: (sel) => sel.includes("LabyrinthPanel_roomTab") || sel.includes("LabyrinthPanel_labyrinthPanel")
  };
  observerCb([{ type: "attributes", target: roomTabTarget }]);
  assert.equal(domHits, 0);
  scheduler.destroy();
});

test("experienceStats 正确记录本次楼层经验并在销毁时安全清理", () => {
  const mem = new Map();
  const state = {
    character: { id: "c1" },
    characterActions: [{ id: 1, actionHrid: "/actions/labyrinth/explore", isDone: false, isPaused: false }],
    characterLabyrinth: { startedAt: 1700000000000, currentFloor: 2, isActive: true },
    characterSkillMap: new Map([["/skills/milking", { experience: 1000 }]])
  };
  const xp = createExperienceStatsController({
    storage: {
      getItem: (k, who) => mem.get(`${who}:${k}`) ?? null,
      setItem: (k, v, who) => {
        mem.set(`${who}:${k}`, v);
        return true;
      }
    },
    getGameState: () => state,
    indexedDB: null,
    doc: null,
    win: { setTimeout, clearTimeout }
  });
  xp.start();
  assert.equal(xp.needsPoll(), true);
  state.characterSkillMap.set("/skills/milking", { experience: 1500 });
  xp.observeState(state);
  xp.destroy();
  const saved = JSON.parse(mem.get("c1:mwi-labyrinth:xp-current:v1"));
  assert.equal(saved.run.floors[2].xp[0], 500);
});
