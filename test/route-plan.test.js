const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../src/planner/path-solver.js");
const rules = require("../src/planner/rules.js");
const steiner = require("../src/planner/steiner.js");
const beliefMod = require("../src/planner/belief.js");
const rollout = require("../src/planner/rollout.js");
const planHelpers = require("../src/planner/plan-helpers.js");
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

test("表驱动：route-display:v2 存储解析与容错", () => {
  const cases = [
    {
      name: "valid v2 JSON string with gain override",
      raw: JSON.stringify({ automatic: true, override: { key: "f3", value: "gain" } }),
      expected: { automatic: true, override: { key: "f3", value: "gain" } }
    },
    {
      name: "valid v2 object with automatic=false and speed override",
      raw: { automatic: false, override: { key: "f1", value: "speed" } },
      expected: { automatic: false, override: { key: "f1", value: "speed" } }
    },
    {
      name: "invalid override value dropped",
      raw: JSON.stringify({ automatic: true, override: { key: "f4", value: "invalid" } }),
      expected: { automatic: true, override: null }
    },
    {
      name: "corrupt JSON falls back to defaults",
      raw: "{broken",
      expected: { automatic: true, override: null }
    },
    {
      name: "null or array falls back to defaults",
      raw: null,
      expected: { automatic: true, override: null }
    }
  ];
  for (const c of cases) {
    assert.deepEqual(routePlan.parseRouteDisplayState(c.raw), c.expected, c.name);
  }
});

test("统一 RoutePlan 适配器：速通与收益输出统一结构", () => {
  const map = buildCoreMapFromFixture(queuedWhiteOrigin, []);
  const coreRes = core.plan(map);
  const adaptedSpeed = routePlan.adaptSpeedResult(map, coreRes, {
    points: [{ id: 10, added: 5 }],
    targets: [2, 9, 10, 11, 18],
    total: 5
  });
  assert.equal(adaptedSpeed.strategy, routePlan.STRATEGIES.SPEED);
  assert.equal(adaptedSpeed.stage, "instant");
  assert.ok(adaptedSpeed.steps.length > 0);
  assert.equal(adaptedSpeed.steps[0].order, 1);
  assert.equal(adaptedSpeed.beacon.recommended, true);
  assert.equal(adaptedSpeed.beacon.centers[0].id, 10);

  const adaptedGain = routePlan.adaptGainResult({
    size: 4,
    stage: "refined",
    rootIds: [0],
    orderedSteps: [
      { id: 1, order: 1, action: "clear", certainty: "known", known: true, phase: "exit" },
      { id: 2, order: 2, action: "shroud", certainty: "known", known: true, phase: "shroud" }
    ],
    segments: [{ start: 1, end: 2 }],
    firstBatchEnd: 1,
    queueCap: 7,
    nextAction: { type: "enter", id: 1 },
    nextActionLabel: "进入 (1,0)",
    bestMean: 120,
    bestSe: 1.2,
    bestCiLow: 117.6,
    bestCiHigh: 122.4,
    overlay: { clearCells: [1], shroudCells: [2], branchCells: [], treasureCells: [] },
    comparisonRows: [{ id: "recommended", label: "收益推荐", expectedValue: 120 }]
  });
  assert.equal(adaptedGain.strategy, routePlan.STRATEGIES.GAIN);
  assert.equal(adaptedGain.stage, "refined");
  assert.equal(adaptedGain.steps.length, 2);
  assert.equal(adaptedGain.steps[1].action, "shroud");
  assert.equal(adaptedGain.next.mean, 120);
  assert.equal(adaptedGain.segments.firstBatchEnd, 1);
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

  const evaluateBestOnParticles = (inputObs, params) => {
    const ctx = rollout.prepareDecisionContext(inputObs, params);
    const actions = [
      ...ctx.baseCandidates.map((c) => c.action),
      ...ctx.screenedBeacons.map((b) => ({ type: "beacon", id: b.id, x: b.x, y: b.y }))
    ];
    let bestAction = { type: "stop" };
    let bestMean = -Infinity;
    for (const action of actions) {
      let acc = { n: 0, mean: 0, m2: 0 };
      for (const pt of exactParticles) {
        const out = rollout.simulateRollout(ctx.effectiveObs, action, pt, params, ctx.mixture);
        if (out.ok) acc = planHelpers.mergeChanMoments(acc, { n: 1, mean: out.value, m2: 0 });
      }
      const st = planHelpers.finalizeChanMoments(acc);
      if (st.mean > bestMean) {
        bestMean = st.mean;
        bestAction = action;
      }
    }
    return { ctx, bestAction };
  };

  // maxBeacons = 0 -> must never recommend a beacon even with beaconCount = 3
  const resZero = evaluateBestOnParticles(obs, { ...baseParams, maxBeacons: 0 });
  assert.equal(resZero.ctx.beaconBudget, 0);
  assert.equal(resZero.ctx.screenedBeacons.length, 0);
  assert.notEqual(resZero.bestAction.type, "beacon");

  // Unlocked overstock: beaconCount = 0, maxBeacons = 1 -> recommends beacon hypothetically!
  const resOverstock = evaluateBestOnParticles({ ...obs, beaconCount: 0 }, { ...baseParams, maxBeacons: 1 });
  assert.equal(resOverstock.ctx.beaconBudget, 1);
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

  // G6 single marker style check across src/ui & src/main.js
  for (const rel of ["../src/ui/planner-panel.js", "../src/ui/deep-planner-view.js", "../src/main.js"]) {
    const content = fs.readFileSync(path.join(__dirname, rel), "utf8");
    assert.equal(content.includes("mwi-lab-deep-marker"), false, `${rel} must not contain mwi-lab-deep-marker`);
  }
  const plannerPanelSrc = fs.readFileSync(path.join(__dirname, "../src/ui/planner-panel.js"), "utf8");
  assert.ok(plannerPanelSrc.includes("`${step.order}篷`"), "shroud marker must use unified compact 篷");
  assert.equal(plannerPanelSrc.includes("·道"), false, "legacy 道 marker must be removed");
});
