const test = require("node:test");
const assert = require("node:assert/strict");
const { COMBAT_MODEL_SIGNATURE, STORAGE_KEYS } = require("../src/core/config.js");
const { createResultsStore } = require("../src/features/results-store.js");
const { createProgressTracker, getLabyrinthDisplaySignature } = require("../src/live/progress-tracker.js");

function createFixture(store = new Map(), overrides = {}) {
  let identity = "a";
  let state = {
    character: { id: "a" },
    characterLabyrinth: {
      startedAt: "run1",
      currentFloor: 1,
      roomData: [[{ roomType: "skilling" }, { roomType: "new" }]]
    },
    characterSkillMap: {
      "/skills/milking": { level: 100, experience: 100000 }
    }
  };
  let nextTimerId = 1;
  const timers = new Map();
  let writes = 0;

  const storage = {
    getItem: (key, owner = identity) => store.get(`${owner}:${key}`) ?? null,
    setItem: (key, value, owner = identity) => {
      writes += 1;
      store.set(`${owner}:${key}`, value);
    },
    removeItem: (key, owner = identity) => store.delete(`${owner}:${key}`),
    rawGet: (key) => store.get(`raw:${key}`) ?? null,
    rawSet: (key, value) => {
      writes += 1;
      store.set(`raw:${key}`, value);
    }
  };

  const resultsStore = createResultsStore({
    storage,
    getIdentity: () => identity,
    getGameState: () => state,
    getInitClientData: () => ({
      levelExperienceTable: Array.from({ length: 200 }, (_, lv) => lv * 1000)
    }),
    isCalculableRoom: (room) =>
      ["skilling", "new", "/labyrinth_room_types/skilling", "/labyrinth_room_types/combat"].includes(room?.roomType),
    timers: {
      setTimeout(fn, ms) {
        const id = nextTimerId++;
        timers.set(id, { fn, ms });
        return id;
      },
      clearTimeout(id) {
        timers.delete(id);
      }
    },
    ...overrides
  });

  return {
    resultsStore,
    storage,
    store,
    timers,
    getWrites: () => writes,
    resetWrites: () => {
      writes = 0;
    },
    get state() {
      return state;
    },
    changeIdentity(id) {
      identity = id;
      if (state) state.character = { id };
    },
    changeState(v) {
      state = v;
    },
    fireTimers() {
      for (const [id, entry] of [...timers.entries()]) {
        timers.delete(id);
        entry.fn();
      }
    }
  };
}

function saveSkilling(f, seconds = 25) {
  f.resultsStore.syncRoomResultScope(f.state);
  f.resultsStore.saveRoomResult(
    f.state,
    "0,0",
    { clearChance: 0.8, expectedSecondsPerClear: seconds, debug: "result" },
    {
      skillingPreview: {
        type: "skilling",
        upgradePreviewVersion: 1,
        workPower: 123,
        speedTierClearChance: 0.9
      }
    }
  );
  f.resultsStore.flushRoomResults();
}

test("新房间保留楼层签名与结果，刷新恢复完整预览和无穷耗时（含旧版 Infinity 标记兼容）", () => {
  const f = createFixture();
  saveSkilling(f, Infinity);
  const sig = getLabyrinthDisplaySignature(f.state, "a");
  f.state.characterLabyrinth.roomData[0][1] = { roomType: "new" };
  assert.equal(getLabyrinthDisplaySignature(f.state, "a"), sig);

  const refreshed = createFixture(f.store);
  refreshed.resultsStore.syncRoomResultScope(refreshed.state);
  const loaded = refreshed.resultsStore.getSavedRoomResult(refreshed.state, "0,0");
  assert.equal(loaded.result.expectedSecondsPerClear, Infinity);
  assert.equal(loaded.skillingPreview.workPower, 123);
  assert.equal(loaded.skillingPreview.speedTierClearChance, 0.9);

  // Legacy Infinity marker object compatibility
  const legacyKey = `a:${STORAGE_KEYS.ROOM_RESULTS}`;
  f.store.set(
    legacyKey,
    JSON.stringify({
      schema: 1,
      scope: JSON.stringify(["a", "run1", 1]),
      rooms: [
        {
          key: "0,0",
          savedAt: Date.now(),
          result: { clearChance: 0.4, expectedSecondsPerClear: { mwiLabNumber: "Infinity" }, debug: "old" },
          skillingPreview: null,
          combatPreview: null
        }
      ]
    })
  );
  const fromLegacy = createFixture(f.store);
  fromLegacy.resultsStore.syncRoomResultScope(fromLegacy.state);
  assert.equal(
    fromLegacy.resultsStore.getSavedRoomResult(fromLegacy.state, "0,0").result.expectedSecondsPerClear,
    Infinity
  );
});

test("切换角色隔离结果，临时缺数据不删除，下层或新挑战删除旧层", () => {
  const f = createFixture();
  saveSkilling(f);
  const previous = f.state;
  f.changeState(null);
  assert.equal(f.resultsStore.syncRoomResultScope(null), "");
  assert.equal(f.store.size, 1);

  f.changeState(previous);
  f.changeIdentity("b");
  f.resultsStore.syncRoomResultScope(f.state);
  assert.equal(f.resultsStore.getSavedRoomResult(f.state, "0,0"), null);

  f.changeIdentity("a");
  f.resultsStore.syncRoomResultScope(f.state);
  assert.equal(f.resultsStore.getSavedRoomResult(f.state, "0,0").result.expectedSecondsPerClear, 25);

  f.state.characterLabyrinth.currentFloor += 1;
  f.resultsStore.syncRoomResultScope(f.state);
  assert.equal(f.resultsStore.getSavedRoomResult(f.state, "0,0"), null);
  assert.equal(f.store.size, 0);

  saveSkilling(f);
  f.state.characterLabyrinth.startedAt = "run2";
  f.resultsStore.syncRoomResultScope(f.state);
  assert.equal(f.resultsStore.getSavedRoomResult(f.state, "0,0"), null);
  assert.equal(f.store.size, 0);
});

test("重置清除旧存档且刷新不会复活；未知角色、损坏存档与存储失败不影响内存态", () => {
  const f = createFixture();
  saveSkilling(f);
  f.resultsStore.resetSavedRoomResults(f.state);
  assert.equal(f.store.size, 0);
  const refreshed = createFixture(f.store);
  refreshed.resultsStore.syncRoomResultScope(refreshed.state);
  assert.equal(refreshed.resultsStore.getSavedRoomResult(refreshed.state, "0,0"), null);

  f.changeIdentity("");
  saveSkilling(f);
  assert.equal(f.store.size, 0);

  f.changeIdentity("a");
  f.store.set(`a:${STORAGE_KEYS.ROOM_RESULTS}`, "broken");
  f.state.characterLabyrinth.currentFloor = 9;
  f.resultsStore.syncRoomResultScope(f.state);
  assert.equal(f.store.size, 0);

  f.storage.setItem = () => {};
  saveSkilling(f);
  assert.equal(f.resultsStore.hasRoomResultsStorageError(), true);
  assert.equal(f.resultsStore.getSavedRoomResult(f.state, "0,0").result.expectedSecondsPerClear, 25);
});

test("通关、空房和已通关 DOM 不再可显示，底层记录仍保持不变", () => {
  for (const kind of ["cleared", "empty", "dom"]) {
    const f = createFixture();
    saveSkilling(f);
    const raw = [...f.store.values()][0];
    const cell = { className: "" };
    if (kind === "cleared") f.state.characterLabyrinth.roomData[0][0].isCleared = true;
    if (kind === "empty") f.state.characterLabyrinth.roomData[0][0] = {};
    if (kind === "dom") cell.className = "LabyrinthPanel_clearedRoom_fixture";
    assert.equal(f.resultsStore.isRoomResultDisplayable(f.state, "0,0", cell), false);
    assert.equal([...f.store.values()][0], raw);
  }
});

test("旧版生活预览、战斗内核签名、不完整升级收益及属性指纹变化均标记缓存失效", () => {
  let combatHash = "hash-lv0";
  let skillKey = "milking|v1";
  const f = createFixture(new Map(), {
    getLatestCombatProfileHash: (hrid) => (hrid === "/monsters/cyclops" ? combatHash : ""),
    getLatestSkillProfileKey: (hrid) => (hrid === "/skills/milking" ? skillKey : "")
  });

  // 1. Skilling preview version + skill profile key
  f.state.characterLabyrinth.roomData[0][0] = {
    roomType: "skilling",
    skillHrid: "/skills/milking",
    recommendedLevel: 120
  };
  f.resultsStore.syncRoomResultScope(f.state);
  f.resultsStore.saveRoomResult(
    f.state,
    "0,0",
    { clearChance: 0.8, expectedSecondsPerClear: 25 },
    { skillingPreview: { type: "skilling", skillId: "milking", workPower: 123 } }
  );
  assert.equal(f.resultsStore.hasSavedRoomResult(f.state, "0,0"), false);

  f.resultsStore.saveRoomResult(
    f.state,
    "0,0",
    { clearChance: 0.8, expectedSecondsPerClear: 25 },
    {
      skillingPreview: {
        type: "skilling",
        skillId: "milking",
        upgradePreviewVersion: 1,
        profileKey: "milking|v1"
      }
    }
  );
  assert.equal(f.resultsStore.hasSavedRoomResult(f.state, "0,0"), true);

  skillKey = "milking|v2";
  assert.equal(f.resultsStore.hasSavedRoomResult(f.state, "0,0"), false);

  // 2. Combat model signature, upgradeImpact completeness & combat profile hash
  f.state.characterLabyrinth.roomData[0][0] = {
    roomType: "/labyrinth_room_types/combat",
    monsterHrid: "/monsters/cyclops",
    recommendedLevel: 154
  };
  f.resultsStore.saveRoomResult(
    f.state,
    "0,0",
    { clearChance: 0.6, expectedSecondsPerClear: 30 },
    { combatPreview: { type: "combat", monsterHrid: "/monsters/cyclops", combatModelSignature: "old-engine" } }
  );
  assert.equal(f.resultsStore.hasSavedRoomResult(f.state, "0,0"), false);

  f.resultsStore.saveRoomResult(
    f.state,
    "0,0",
    { clearChance: 0.75, expectedSecondsPerClear: 22 },
    {
      combatPreview: {
        type: "combat",
        monsterHrid: "/monsters/cyclops",
        combatModelSignature: COMBAT_MODEL_SIGNATURE,
        profileHash: "hash-lv0",
        upgradeImpact: { "/labyrinth_upgrades/critical_rate": { level: 1, cost: 80, clearChance: 0.82 } }
      }
    }
  );
  assert.equal(f.resultsStore.hasSavedRoomResult(f.state, "0,0"), false);

  f.resultsStore.saveRoomResult(
    f.state,
    "0,0",
    { clearChance: 0.75, expectedSecondsPerClear: 22 },
    {
      combatPreview: {
        type: "combat",
        monsterHrid: "/monsters/cyclops",
        combatModelSignature: COMBAT_MODEL_SIGNATURE,
        profileHash: "hash-lv0",
        upgradeImpact: {
          "/labyrinth_upgrades/critical_rate": { level: 1, cost: 80, clearChance: 0.82, experiencePerHour: 0 }
        }
      }
    }
  );
  assert.equal(f.resultsStore.hasSavedRoomResult(f.state, "0,0"), true);

  combatHash = "hash-lv1";
  assert.equal(f.resultsStore.hasSavedRoomResult(f.state, "0,0"), false);
});

test("整批房间结果防抖合并落盘，切角色前刷写原角色，失败可重试", () => {
  const f = createFixture();
  f.resultsStore.syncRoomResultScope(f.state);
  for (let i = 0; i < 50; i += 1) {
    f.resultsStore.saveRoomResult(f.state, `${i},0`, { clearChance: 0.5, expectedSecondsPerClear: 20 });
  }
  assert.equal(f.getWrites(), 0);
  assert.equal(f.resultsStore.hasSavedRoomResult(f.state, "0,0"), true);

  f.changeIdentity("b");
  f.resultsStore.syncRoomResultScope(f.state);
  assert.equal(f.getWrites(), 1);
  assert.equal(f.store.size, 1);
  assert.ok(f.store.has(`a:${STORAGE_KEYS.ROOM_RESULTS}`));
  assert.equal(JSON.parse([...f.store.values()][0]).rooms.length, 50);

  const originalSetItem = f.storage.setItem;
  f.storage.setItem = () => {};
  f.resultsStore.saveRoomResult(f.state, "0,0", { clearChance: 0.7, expectedSecondsPerClear: 10 });
  assert.equal(f.resultsStore.flushRoomResults(), false);
  assert.equal(f.resultsStore.hasRoomResultsStorageError(), true);
  f.storage.setItem = originalSetItem;
  assert.equal(f.resultsStore.flushRoomResults(), true);
  assert.equal(f.resultsStore.hasRoomResultsStorageError(), false);
  assert.equal(f.store.size, 2);
});

test("P0 修复：推荐结果 250ms 防抖合批落盘，且持久化时剥离 detailPreview 与冗余样本结果", () => {
  const f = createFixture();
  f.resultsStore.beginRecommendationSnapshot("experience");

  // Burst 20 recommendation updates with bulky detailPreview & experienceAnalysis samples
  for (let i = 0; i < 20; i += 1) {
    f.resultsStore.setRecommendationResult(`room_${i}`, {
      status: "ready",
      basis: "experience",
      levelDelta: 50 + i,
      clearChance: 0.85,
      roomLevel: 150 + i,
      detailPreview: { type: "combat", hugeBlob: "x".repeat(5000) },
      experienceAnalysis: {
        target: 50000,
        best: { level: 150 + i, experiencePerHour: 60000, result: { hugeMatrix: [1, 2, 3] } },
        peak: { level: 150 + i, experiencePerHour: 65000, result: { hugeMatrix: [4, 5, 6] } }
      }
    });
  }

  // Zero synchronous localStorage writes during burst; exactly one 250ms timer armed
  assert.equal(f.getWrites(), 0);
  assert.equal(f.timers.size, 1);
  assert.equal([...f.timers.values()][0].ms, 250);

  // In-memory record retains full detailPreview for live hover tooltip
  assert.ok(f.resultsStore.getRecommendationResult("room_0").detailPreview);

  // Firing 250ms debounce performs ONE single storage write with stripped payloads
  f.fireTimers();
  assert.equal(f.getWrites(), 1);

  const rawStored = f.store.get(`a:${STORAGE_KEYS.RECOMMENDATION_RESULTS}`);
  assert.ok(rawStored);
  assert.equal(rawStored.includes("detailPreview"), false, "detailPreview must be stripped before storage");
  assert.equal(rawStored.includes("hugeBlob"), false);
  assert.equal(rawStored.includes("hugeMatrix"), false, "nested experienceAnalysis.best/peak.result must be stripped");

  const parsed = JSON.parse(rawStored);
  assert.equal(parsed.entries.length, 20);
  assert.equal(parsed.basis, "experience");

  // Reloading in a fresh store restores all 20 recommendations per character
  const reloaded = createFixture(f.store);
  assert.equal(reloaded.resultsStore.syncRecommendationOwner(), true);
  assert.equal(reloaded.resultsStore.getRecommendationMap().size, 20);
  assert.equal(reloaded.resultsStore.getRecommendationResult("room_5").levelDelta, 55);
  assert.equal(reloaded.resultsStore.getRecommendationResult("room_5").detailPreview, undefined);

  // Prefill flag & experience targets round-trip cleanly
  assert.equal(reloaded.resultsStore.getPrefillEnabled(), true);
  assert.equal(reloaded.resultsStore.setPrefillEnabled(false), true);
  assert.equal(reloaded.resultsStore.getPrefillEnabled(), false);
  assert.equal(reloaded.resultsStore.saveExperienceTarget("milking", 50000), true);
  assert.equal(reloaded.resultsStore.getExperienceTargets().milking, 50000);
});

test("getRoomEvaluations 只读返回本层每格 {p, t_s, t_f, σ, queueable}，楼层不匹配返回空", () => {
  const f = createFixture();
  f.state.characterLabyrinth.shroudItemHrid = "/items/advanced_shroud";
  f.state.characterLabyrinth.roomData[0][0] = {
    roomType: "skilling",
    skillHrid: "/skills/milking",
    recommendedLevel: 110
  };
  f.resultsStore.syncRoomResultScope(f.state);
  f.resultsStore.saveRoomResult(f.state, "0,0", { clearChance: 0.5, expectedSecondsPerClear: 180, debug: "ok" });
  const floorKey = JSON.stringify(["a", "run1", 1]);
  const evals = f.resultsStore.getRoomEvaluations(floorKey);
  assert.ok(evals["0,0"]);
  assert.equal(evals["0,0"].p, 0.5);
  assert.equal(evals["0,0"].t_f, 120);
  assert.ok(Math.abs(evals["0,0"].t_s - 58) < 1e-6);
  assert.equal(evals["0,0"].queueable, true);
  assert.equal("σ" in evals["0,0"], true);

  assert.equal(Object.keys(f.resultsStore.getRoomEvaluations(JSON.stringify(["a", "run1", 2]))).length, 0);
  assert.ok(f.resultsStore.getRoomEvaluations(floorKey)["0,0"]);
});

test("progress-tracker 自动安排缺失房间等待客户端数据并防止并发重复", () => {
  const f = createFixture();
  f.state.characterLabyrinth.roomData = [
    [
      { roomType: "/labyrinth_room_types/skilling", skillHrid: "/skills/milking", recommendedLevel: 100 },
      { roomType: "/labyrinth_room_types/combat", monsterHrid: "/monsters/cyclops", recommendedLevel: 120 }
    ]
  ];
  let ready = false;
  let manualRunning = false;
  const triggered = [];
  const scheduledTimers = [];
  const pt = createProgressTracker({
    getGameState: () => f.state,
    getInitClientData: () => (ready ? {} : null),
    getIdentity: () => "a",
    isManualUpdateRunning: () => manualRunning,
    resultsStore: f.resultsStore,
    onAutoRecalcRooms: (keys) => triggered.push(keys),
    timers: {
      setTimeout(fn) {
        scheduledTimers.push(fn);
        return scheduledTimers.length;
      },
      clearTimeout() {}
    }
  });

  // Before initClientData is ready, nothing is scheduled
  pt.scheduleAutoRecalcIfNeeded(f.state);
  assert.equal(scheduledTimers.length, 0);

  // Once ready, schedules missing rooms
  ready = true;
  pt.scheduleAutoRecalcIfNeeded(f.state);
  assert.equal(scheduledTimers.length, 1);

  // While manual update is running, does not double-schedule
  manualRunning = true;
  pt.scheduleAutoRecalcIfNeeded(f.state);
  assert.equal(scheduledTimers.length, 1);

  manualRunning = false;
  scheduledTimers.shift()();
  assert.deepEqual(triggered, [["0,0", "1,0"]]);
  pt.destroy();
});
