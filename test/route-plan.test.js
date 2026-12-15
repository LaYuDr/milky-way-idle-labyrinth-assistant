const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../src/core.js");
const rules = require("../src/planner/rules.js");
const steiner = require("../src/planner/steiner.js");
const beliefMod = require("../src/planner/belief.js");
const rollout = require("../src/planner/rollout.js");
const routePlan = require("../src/planner/route-plan.js");
const queueContinuation = require("./fixtures/queue-continuation.json");
const queuedWhiteOrigin = require("./fixtures/queued-white-origin.json");

function buildCoreMapFromFixture(fixture, queue = []) {
  const cells = Array.from({ length: fixture.size * fixture.size }, () => ({
    type: "unknown",
    revealed: false,
    visited: false,
    entered: false,
    passable: null
  }));
  for (const id of fixture.cleared)
    Object.assign(cells[id], { revealed: true, visited: true, entered: true, passable: true });
  for (const [kind, passable] of [
    ["white", true],
    ["red", false]
  ]) {
    for (const [id, level] of Object.entries(fixture[kind] || {})) {
      Object.assign(cells[id], { type: "challenge", revealed: true, passable, label: `Lv.${level}` });
    }
  }
  for (const id of fixture.treasures || []) {
    Object.assign(cells[id], { type: "treasure", revealed: true, passable: true });
  }
  cells[0].type = "start";
  Object.assign(cells.at(-1), { type: "exit", passable: true });
  return { size: fixture.size, cells, queue };
}

function buildGainObsFromFixture(fixture, queue = []) {
  const size = fixture.size;
  const roomData = Array.from({ length: size }, () => Array.from({ length: size }, () => ({})));
  const setCell = (id, obj) => {
    const x = id % size;
    const y = Math.floor(id / size);
    roomData[y][x] = { x, y, id, ...obj };
  };
  for (const id of fixture.cleared) {
    setCell(id, {
      roomType: id === 0 ? rules.ROOM_TYPE.START : rules.ROOM_TYPE.SKILLING,
      skillHrid: "/skills/milking",
      isCleared: true,
      revealed: true,
      passable: true,
      entryCount: 1,
      failCount: 0
    });
  }
  for (const [idStr, lv] of Object.entries(fixture.white || {})) {
    const id = Number(idStr);
    setCell(id, {
      roomType: rules.ROOM_TYPE.SKILLING,
      skillHrid: "/skills/milking",
      recommendedLevel: lv,
      isCleared: false,
      revealed: true,
      passable: true,
      entryCount: 0,
      failCount: 0
    });
  }
  for (const [idStr, lv] of Object.entries(fixture.red || {})) {
    const id = Number(idStr);
    setCell(id, {
      roomType: rules.ROOM_TYPE.COMBAT,
      monsterHrid: "/monsters/mimic",
      recommendedLevel: lv,
      isCleared: false,
      revealed: true,
      passable: false,
      entryCount: 0,
      failCount: 0
    });
  }
  for (const id of fixture.treasures || []) {
    setCell(id, {
      roomType: rules.ROOM_TYPE.TREASURE,
      isCleared: false,
      revealed: true,
      passable: true,
      entryCount: 0,
      failCount: 0
    });
  }
  setCell(size * size - 1, {
    roomType: rules.ROOM_TYPE.DESCEND,
    isCleared: false,
    revealed: true,
    passable: true,
    entryCount: 0,
    failCount: 0
  });
  return {
    isActive: true,
    currentFloor: 5,
    size,
    treasureTotal: (fixture.treasures || []).length,
    treasureRemaining: (fixture.treasures || []).length,
    torchItemHrid: "/items/expert_torch",
    torchCount: 40,
    shroudItemHrid: "/items/expert_shroud",
    shroudCount: 4,
    beaconItemHrid: "/items/expert_beacon",
    beaconCount: 2,
    queue: [...queue],
    roomData
  };
}

test("表驱动：本层默认策略四条规则（设计 §4.1）", () => {
  const cases = [
    // Rule 1: manual floor override wins over automatic & stopBeforeFloor
    { input: { automatic: false, stopBeforeFloor: 1, floor: 11, override: "gain" }, expected: "gain" },
    { input: { automatic: true, stopBeforeFloor: 6, floor: 2, override: "off" }, expected: "off" },
    { input: { automatic: false, stopBeforeFloor: 6, floor: 9, override: "speed" }, expected: "speed" },
    // Rule 2: automatic disabled -> off
    { input: { automatic: false, stopBeforeFloor: null, floor: 1, override: null }, expected: "off" },
    { input: { automatic: false, stopBeforeFloor: 10, floor: 3, override: null }, expected: "off" },
    // Rule 3: automatic enabled & (stopBeforeFloor null OR floor < stopBeforeFloor) -> speed
    { input: { automatic: true, stopBeforeFloor: null, floor: 11, override: null }, expected: "speed" },
    { input: { automatic: true, stopBeforeFloor: null, floor: null, override: null }, expected: "speed" },
    { input: { automatic: true, stopBeforeFloor: 6, floor: 1, override: null }, expected: "speed" },
    { input: { automatic: true, stopBeforeFloor: 6, floor: 5, override: null }, expected: "speed" },
    // Rule 4: floor >= stopBeforeFloor or unknown floor when stopBeforeFloor set -> off
    { input: { automatic: true, stopBeforeFloor: 6, floor: 6, override: null }, expected: "off" },
    { input: { automatic: true, stopBeforeFloor: 6, floor: 11, override: null }, expected: "off" },
    { input: { automatic: true, stopBeforeFloor: 1, floor: 1, override: null }, expected: "off" },
    { input: { automatic: true, stopBeforeFloor: 6, floor: null, override: null }, expected: "off" }
  ];
  for (const c of cases) {
    assert.equal(routePlan.resolveFloorStrategy(c.input), c.expected, JSON.stringify(c.input));
  }
});

test("表驱动：route-display:v1 -> v2 存储迁移", () => {
  const cases = [
    {
      name: "v1 true -> speed",
      v2: null,
      v1: JSON.stringify({ automatic: false, override: { key: "f1", value: true } }),
      expected: { automatic: false, override: { key: "f1", value: "speed" }, migratedFromV1: true }
    },
    {
      name: "v1 false -> off",
      v2: null,
      v1: JSON.stringify({ automatic: true, override: { key: "f2", value: false } }),
      expected: { automatic: true, override: { key: "f2", value: "off" }, migratedFromV1: true }
    },
    {
      name: "v2 takes precedence over v1",
      v2: JSON.stringify({ automatic: true, override: { key: "f3", value: "gain" } }),
      v1: JSON.stringify({ automatic: false, override: { key: "f3", value: false } }),
      expected: { automatic: true, override: { key: "f3", value: "gain" }, migratedFromV1: false }
    },
    {
      name: "corrupt v2 falls back to v1",
      v2: "{broken",
      v1: JSON.stringify({ automatic: false, override: null }),
      expected: { automatic: false, override: null, migratedFromV1: true }
    },
    {
      name: "invalid override value dropped in v2",
      v2: JSON.stringify({ automatic: true, override: { key: "f4", value: "invalid" } }),
      v1: null,
      expected: { automatic: true, override: null, migratedFromV1: false }
    },
    {
      name: "both missing or broken -> defaults",
      v2: null,
      v1: "broken",
      expected: { automatic: true, override: null, migratedFromV1: false }
    }
  ];
  for (const c of cases) {
    assert.deepEqual(routePlan.migrateRouteDisplayStorage(c.v2, c.v1), c.expected, c.name);
  }
});

test("表驱动：建议收益规划提示判定（设计 §4.1 三条件）", () => {
  const makeSimpleMap = () => {
    const cells = Array.from({ length: 9 }, () => ({
      type: "unknown",
      revealed: false,
      visited: false,
      entered: false,
      passable: null
    }));
    cells[0] = { type: "start", revealed: true, visited: true, entered: true, passable: true };
    cells[1] = { type: "challenge", revealed: true, visited: false, entered: false, passable: true };
    cells[3] = { type: "challenge", revealed: true, visited: false, entered: false, passable: true };
    cells[8] = { type: "exit", revealed: true, visited: false, entered: false, passable: true };
    return { size: 3, cells, queue: [] };
  };

  // Already in gain mode -> never suggest
  assert.deepEqual(
    routePlan.shouldSuggestGainStrategy({
      strategy: "gain",
      speedResult: { forceStatus: "ready" },
      map: makeSimpleMap()
    }),
    { suggest: false, reasons: [] }
  );

  // Condition 1: speed forceStatus non-empty
  const c1 = routePlan.shouldSuggestGainStrategy({
    strategy: "speed",
    speedResult: { forceStatus: "ready", main: null, treasures: [] },
    map: makeSimpleMap()
  });
  assert.equal(c1.suggest, true);
  assert.ok(c1.reasons.includes("force_required"));

  // Condition 2: known unclaimed treasure surrounded by red rooms
  const mapT = makeSimpleMap();
  mapT.cells[2] = { type: "treasure", revealed: true, visited: false, entered: false, passable: true };
  mapT.cells[1].passable = false;
  mapT.cells[5] = { type: "challenge", revealed: true, visited: false, entered: false, passable: false };
  const c2 = routePlan.shouldSuggestGainStrategy({
    strategy: "off",
    speedResult: { forceStatus: "", main: { path: [0, 3, 6, 7, 8], forceCount: 0 }, treasures: [] },
    map: mapT,
    treasureRemaining: 1
  });
  assert.equal(c2.suggest, true);
  assert.ok(c2.reasons.includes("treasure_needs_shroud"));

  // Condition 2 negative when treasureRemaining === 0
  const c2Zero = routePlan.shouldSuggestGainStrategy({
    strategy: "off",
    speedResult: { forceStatus: "", main: { path: [0, 3, 6, 7, 8], forceCount: 0 }, treasures: [] },
    map: mapT,
    treasureRemaining: 0
  });
  assert.equal(c2Zero.suggest, false);

  // Condition 3: >50% evaluated challenge rooms are grindable/shroud
  const mapHard = makeSimpleMap();
  mapHard.cells[2] = { type: "challenge", revealed: true, visited: false, entered: false, passable: true };
  const c3Hit = routePlan.shouldSuggestGainStrategy({
    strategy: "speed",
    speedResult: { forceStatus: "", main: { path: [0, 1, 2, 5, 8], forceCount: 0 }, treasures: [] },
    map: mapHard,
    roomEvaluations: {
      1: { p: 0.95, queueable: true },
      2: { p: 0.45, queueable: true },
      3: { p: 0.2, queueable: false }
    }
  });
  assert.equal(c3Hit.suggest, true);
  assert.ok(c3Hit.reasons.includes("mostly_hard_rooms"));

  // Exactly 50% (1 of 2) does NOT exceed half
  const c3Half = routePlan.shouldSuggestGainStrategy({
    strategy: "speed",
    speedResult: { forceStatus: "", main: { path: [0, 1, 2, 5, 8], forceCount: 0 }, treasures: [] },
    map: makeSimpleMap(),
    roomEvaluations: {
      1: { p: 0.95, queueable: true },
      3: { p: 0.4, queueable: true }
    }
  });
  assert.equal(c3Half.suggest, false);
});

test("G1 修复：queue-continuation.json 夹具下收益策略起点与 core.planningOrigins 完全一致", () => {
  for (const queue of queueContinuation.queues) {
    const coreMap = buildCoreMapFromFixture(queueContinuation, queue);
    const expected = core.planningOrigins(core.normalize(coreMap), queue);

    const obs = buildGainObsFromFixture(queueContinuation, queue);
    const vp = rollout.resolveValueParams(obs, {});
    const belief = beliefMod.createBeliefState(obs, {
      torchUnitCost: vp.torchUnitCost,
      shroudUnitCost: vp.shroudUnitCost,
      treasureValue: vp.treasureValue
    });
    const built = rollout.buildSteinerProblem(obs, belief, {});

    assert.deepEqual(built.originSources, expected.sources, `queue=${JSON.stringify(queue)} sources mismatch`);
    assert.deepEqual(built.plannedQueue, [...expected.planned], `queue=${JSON.stringify(queue)} planned mismatch`);
    // Every valid pending queue cell is contracted into rootIds and recorded in mandatoryQueueIds.
    for (const qid of expected.planned) {
      assert.ok(built.rootIds.includes(qid), `queued cell ${qid} must be contracted into Steiner root`);
      assert.ok(built.mandatoryQueueIds.includes(qid), `pending queued cell ${qid} must be mandatory`);
    }

    const stRes = steiner.solveSteinerTree(built.problem);
    // Continuation cells must NOT duplicate already-queued cells.
    for (const qid of expected.planned) {
      assert.ok(!stRes.clearCells.includes(qid), `continuation must not re-list queued cell ${qid}`);
    }
  }
});

test("G1 修复：queued-white-origin.json 夹具下选中 Lv.90(39) 后不把未入队 Lv.80(33) 当作免费根", () => {
  const queue = [39];
  const coreMap = buildCoreMapFromFixture(queuedWhiteOrigin, queue);
  const expected = core.planningOrigins(core.normalize(coreMap), queue);

  const obs = buildGainObsFromFixture(queuedWhiteOrigin, queue);
  const vp = rollout.resolveValueParams(obs, {});
  const belief = beliefMod.createBeliefState(obs, {
    torchUnitCost: vp.torchUnitCost,
    shroudUnitCost: vp.shroudUnitCost,
    treasureValue: vp.treasureValue
  });
  const built = rollout.buildSteinerProblem(obs, belief, {});

  assert.deepEqual(built.originSources, expected.sources);
  assert.ok(built.rootIds.includes(39), "queued white room 39 must be in root");
  assert.ok(!built.rootIds.includes(33), "unqueued white room 33 must NOT be a free root");
  assert.deepEqual(built.mandatoryQueueIds, [39]);
  assert.ok(built.problem.cells[33].fightCost >= 0 && !built.problem.cells[33].cleared);

  // Also check explicit branch [39, 33] attaches 33 cleanly just like core.planningOrigins.
  const obsBranch = buildGainObsFromFixture(queuedWhiteOrigin, [39, 33]);
  const builtBranch = rollout.buildSteinerProblem(obsBranch, belief, {});
  const expectedBranch = core.planningOrigins(
    core.normalize(buildCoreMapFromFixture(queuedWhiteOrigin, [39, 33])),
    [39, 33]
  );
  assert.deepEqual(builtBranch.originSources, expectedBranch.sources);
  assert.ok(builtBranch.rootIds.includes(33));
});

test("Steiner 支持根节点外的必选节点 requiredIds", () => {
  const size = 3;
  const cells = Array.from({ length: 9 }, (_, id) => ({
    cleared: id === 0,
    fightCost: id === 0 ? 0 : 2,
    shroudCost: Infinity,
    canShroud: false
  }));
  // Exit at 8 (prize 20); cell 6 (0,2) has prize 0 -> optional DP would skip 6, but requiredIds=[6] forces it in.
  const withoutReq = steiner.solveSteinerTree({
    size,
    rootIds: [0],
    cells,
    terminals: [{ id: 8, prize: 20, kind: "exit" }],
    maxShrouds: 0
  });
  assert.ok(!withoutReq.treeCells.includes(6) || withoutReq.totalCost === 8);

  const withReq = steiner.solveSteinerTree({
    size,
    rootIds: [0],
    requiredIds: [6],
    cells,
    terminals: [{ id: 8, prize: 20, kind: "exit" }],
    maxShrouds: 0
  });
  assert.ok(withReq.treeCells.includes(6), "required node 6 must be included in Steiner tree");
  assert.ok(withReq.treeCells.includes(8), "exit 8 should still be included");
});

test("收益策略执行顺序推导遵守 §5.3 四级优先级并按队列上限分段", () => {
  // 4x4 grid: root={0}.
  // Adjacent treasure at 4 (0,1) -> dominance (1)
  // Exit path: 1 -> 2 -> 6(shroud) -> 10 -> 14 -> 15(exit)
  // Treasure branch: 8 (0,2) -> 12 (0,3, treasure)
  const size = 4;
  const cells = Array.from({ length: 16 }, (_, id) => ({
    cleared: id === 0,
    unknown: id === 10 || id === 14
  }));
  const ordered = routePlan.deriveGainExecutionOrder({
    size,
    rootIds: [0],
    clearCells: [4, 1, 2, 10, 14, 15, 8, 12],
    shroudCells: [6],
    cells,
    selectedTerminals: [
      { id: 4, kind: "treasure", prize: 15 },
      { id: 12, kind: "treasure", prize: 15 },
      { id: 15, kind: "exit", prize: 50 }
    ],
    queueCap: 3
  });

  const ids = ordered.steps.map((s) => s.id);
  // 1. Adjacent positive treasure (4) first
  assert.equal(ids[0], 4);
  // 2. Non-shroud exit path (1, 2) before shroud (6)
  assert.ok(ids.indexOf(1) < ids.indexOf(6));
  assert.ok(ids.indexOf(2) < ids.indexOf(6));
  // 3. Shroud (6) before cells behind it (10, 14, 15) and before treasure branch (8, 12)
  assert.ok(ids.indexOf(6) < ids.indexOf(10));
  assert.ok(ids.indexOf(6) < ids.indexOf(8));
  // Check queueCap segmentation (firstBatchEnd stops at min(leadClear=3, cap=3) = 3, before shroud at index 3)
  assert.equal(ordered.firstBatchEnd, 3);
  assert.equal(ordered.steps[0].order, 1);
  assert.equal(ordered.steps[3].action, "shroud");
  assert.equal(ordered.steps.find((s) => s.id === 10).certainty, "branch");
});

test("G3 + G5：收益引擎遵守 maxBeacons 上限（含 0 盏与解锁超库存），且不再解析 DOM 胜率角标", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const deepViewSrc = fs.readFileSync(path.join(__dirname, "../src/ui/deep-planner-view.js"), "utf8");
  assert.equal(deepViewSrc.includes("parseBadgeWinRate"), false, "DOM win-rate badge parsing must be removed");
  assert.ok(deepViewSrc.includes("getRoomEvaluations"), "must read calculator.getRoomEvaluations");

  const rRed = (x, y) => ({
    x,
    y,
    id: y * 3 + x,
    roomType: rules.ROOM_TYPE.COMBAT,
    monsterHrid: "/monsters/mimic",
    recommendedLevel: 100,
    isCleared: false,
    revealed: true,
    entryCount: 0,
    failCount: 0
  });
  const rWhite = (x, y) => ({
    x,
    y,
    id: y * 3 + x,
    roomType: rules.ROOM_TYPE.SKILLING,
    skillHrid: "/skills/milking",
    recommendedLevel: 100,
    isCleared: false,
    revealed: true,
    entryCount: 0,
    failCount: 0
  });
  const rWall = (x, y) => ({
    x,
    y,
    id: y * 3 + x,
    roomType: rules.ROOM_TYPE.COMBAT,
    monsterHrid: "/monsters/cyclops",
    recommendedLevel: 200,
    isCleared: false,
    revealed: true,
    entryCount: 0,
    failCount: 0
  });
  const obs = {
    isActive: true,
    currentFloor: 5,
    size: 3,
    treasureTotal: 0,
    treasureRemaining: 0,
    torchItemHrid: "/items/basic_torch",
    torchCount: 20,
    shroudItemHrid: "/items/advanced_shroud",
    shroudCount: 4,
    beaconItemHrid: "/items/advanced_beacon",
    beaconCount: 3,
    roomData: [
      [{ roomType: rules.ROOM_TYPE.START, isCleared: true, revealed: true, x: 0, y: 0, id: 0 }, rRed(1, 0), {}],
      [rRed(0, 1), rWall(1, 1), rWhite(2, 1)],
      [{}, rWhite(1, 2), { roomType: rules.ROOM_TYPE.DESCEND, isCleared: false, revealed: true, x: 2, y: 2, id: 8 }]
    ]
  };
  const evalFn = (room) =>
    room?.skillHrid === "/skills/milking"
      ? { winRate: 1, avgClearSeconds: 20, avgFailSeconds: 120, wouldSkip: false }
      : { winRate: 0, avgClearSeconds: 120, avgFailSeconds: 120, wouldSkip: true };
  const exactParticles = [];
  for (let i = 0; i < 20; i++) {
    const hiddenRooms = new Map();
    hiddenRooms.set(2, i < 6 ? { ...rWhite(2, 0), revealed: false } : { ...rRed(2, 0), revealed: false });
    hiddenRooms.set(6, i % 3 === 0 ? { ...rWhite(0, 2), revealed: false } : { ...rRed(0, 2), revealed: false });
    exactParticles.push({ index: i, seed: 100 + i, hiddenRooms });
  }
  const baseParams = {
    evaluateRoom: evalFn,
    customParticles: exactParticles,
    torchShadowPrice: 0,
    shroudShadowPrice: 20,
    beaconShadowPrice: 3,
    challengeValue: 0,
    treasureValue: 0,
    exitValue: 100,
    lambdaTime: 0,
    continuationValue: (s, b) => s * 20 + b * 3,
    rounds: [20]
  };

  // maxBeacons = 0 -> must never recommend a beacon even with beaconCount = 3
  const resZero = rollout.decideAction(obs, { ...baseParams, maxBeacons: 0 });
  assert.notEqual(resZero.bestAction.type, "beacon");
  assert.equal(resZero.beaconVoi.length, 0);

  // Unlocked overstock: beaconCount = 0, maxBeacons = 1 -> recommends beacon hypothetically!
  const resOverstock = rollout.decideAction({ ...obs, beaconCount: 0 }, { ...baseParams, maxBeacons: 1 });
  assert.equal(resOverstock.bestAction.type, "beacon");
  assert.equal(resOverstock.bestAction.id, 4);
});

test("G6 + G7：防抖动仅在新期望超过置信上界或地图/队列变化时替换，且源码仅保留单一路径标记", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const current = {
    strategy: "gain",
    stage: "refined",
    next: { type: "enter", id: 1, mean: 100, se: 2.5, ciLow: 95.1, ciHigh: 104.9 }
  };
  // Different action within current CI upper bound -> hold current recommendation (anti-flicker)
  const noisyAlt = {
    strategy: "gain",
    stage: "refined",
    next: { type: "enter", id: 8, mean: 103.5, se: 2.0, ciLow: 99.58, ciHigh: 107.42 }
  };
  assert.equal(routePlan.shouldReplaceGainPlan(current, noisyAlt, { factsOrQueueChanged: false }), false);

  // Different action strictly exceeding current CI upper bound -> replace
  const clearlyBetter = {
    strategy: "gain",
    stage: "refined",
    next: { type: "beacon", id: 18, mean: 106.0, se: 1.5, ciLow: 103.06, ciHigh: 108.94 }
  };
  assert.equal(routePlan.shouldReplaceGainPlan(current, clearlyBetter, { factsOrQueueChanged: false }), true);

  // Map facts or queue changed -> replace immediately even if mean is lower
  const afterChange = {
    strategy: "gain",
    stage: "coarse",
    next: { type: "enter", id: 8, mean: 80, se: 0, ciLow: 80, ciHigh: 80 }
  };
  assert.equal(routePlan.shouldReplaceGainPlan(current, afterChange, { factsOrQueueChanged: true }), true);

  // Same action refining stats -> always accept
  assert.equal(routePlan.shouldReplaceGainPlan(current, { ...current, next: { ...current.next, mean: 99 } }), true);

  // G6 single marker style check across src/ui & src/userscript.js
  for (const rel of ["../src/ui/planner-view.js", "../src/ui/deep-planner-view.js", "../src/userscript.js"]) {
    const content = fs.readFileSync(path.join(__dirname, rel), "utf8");
    assert.equal(content.includes("mwi-lab-deep-marker"), false, `${rel} must not contain mwi-lab-deep-marker`);
  }
  const plannerViewSrc = fs.readFileSync(path.join(__dirname, "../src/ui/planner-view.js"), "utf8");
  assert.ok(plannerViewSrc.includes("`${step.order}篷`"), "shroud marker must use unified compact 篷");
  assert.equal(plannerViewSrc.includes("·道"), false, "legacy 道 marker must be removed");
});
