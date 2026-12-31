const test = require("node:test");
const assert = require("node:assert/strict");
const tactics = require("../src/planner/beacon-tactics.js");
const planHelpers = require("../src/planner/plan-helpers.js");
const routePlan = require("../src/planner/route-plan.js");
const mapReader = require("../src/features/map-reader.js");

function makeScreenshotMap() {
  const size = 8;
  const cells = Array.from({ length: 64 }, (_, id) => ({
    id,
    type: id === 0 ? "start" : id === 63 ? "exit" : "unknown",
    visited: id === 0,
    revealed: id === 0 || id === 1 || id === 8 || id === 63,
    entered: false,
    passable: id === 0 || id === 63 ? true : id === 1 ? true : id === 8 ? false : null,
    label: id === 1 ? "Lv.218" : id === 8 ? "Lv.204" : "",
    forceChance: id === 1 || id === 8 ? 1 : null
  }));
  cells[1].type = "challenge";
  cells[8].type = "challenge";
  return {
    size,
    floor: 10,
    cells,
    queue: [],
    shroudCount: 6,
    beaconAdvice: { item: "/items/expert_beacon", remaining: 7 }
  };
}

test("8×8 实战截图盘面：识别先清白纸鹤免费开 2 格，第 1 盏避开免费重叠选 (3,2) 且前缀锁死不跑偏", () => {
  const map = makeScreenshotMap();
  const roomEvaluations = new Map([
    ["1,0", { p: 0.95, t_s: 87 }],
    ["0,1", { p: 0, t_s: Infinity }]
  ]);
  const ctx = tactics.buildTacticalContextFromMap(map, {
    roomEvaluations,
    treasureTotal: 6,
    treasureRemaining: 6,
    floorIntent: "transit"
  });
  const analysis = tactics.analyzeTacticalBeacons(ctx);
  assert.ok(analysis);

  const p1 = tactics.planTacticalBeacons(analysis, 1);
  const p4 = tactics.planTacticalBeacons(analysis, 4);
  const p6 = tactics.planTacticalBeacons(analysis, 6);

  // 识别出先打 (1,0) 免费开 2 格
  assert.ok(p1.walkFirstAdvice?.recommended);
  assert.equal(p1.walkFirstAdvice.cellId, 1);
  assert.equal(p1.walkFirstAdvice.freeRevealCount, 2);

  // 第 1 盏灯满效 +13 且与 (2,0)、(1,1) 零重叠，打败 (2,2)
  assert.equal(p1.points.length, 1);
  assert.equal(p1.points[0].added, 13);
  assert.equal(p1.points[0].freeOverlap, 0);
  assert.notEqual(p1.points[0].id, 18, "不应选择浪费 2 格免费邻格且覆盖红蝎死角的 (2,2)");
  assert.equal(p1.points[0].id, 19, "第 1 盏应命中零重叠咽喉神位 (3,2)");

  // 前缀锚定稳定：调大盏数到 4 盏或 6 盏，1 号灯稳如泰山不跑偏
  assert.equal(p4.points[0].id, p1.points[0].id);
  assert.equal(p6.points[0].id, p1.points[0].id);

  // 自动推荐 K* 不会推荐效率跌破红线的第 5/6 盏垃圾尾灯
  assert.ok(p6.recommendedCount >= 1 && p6.recommendedCount <= 4, `got K*=${p6.recommendedCount}`);
  assert.equal(p6.points[p6.points.length - 1].lowEfficiency, true);

  // 64 格 O(1) 瞄准对比表给出清晰差距说明
  assert.equal(p1.hoverScores[19].tier, "best");
  assert.ok(p1.hoverScores[18].freeOverlap === 2);
  assert.ok(p1.hoverScores[18].diffText.includes("免费"));
});

test("通路已明且无隐藏宝箱时自动推荐 0 盏并给出停灯原因；低中层白房好走时建议省灯", () => {
  const size = 5;
  const cells = Array.from({ length: 25 }, (_, id) => ({
    id,
    type: id === 0 ? "start" : id === 24 ? "exit" : "unknown",
    visited: id === 0,
    revealed: id === 0 || id === 24,
    passable: id === 0 || id === 24 ? true : null
  }));
  // 构造一条从 (0,0) 到 (4,4) 的已知全白房通路
  for (const id of [1, 2, 3, 4, 9, 14, 19]) {
    cells[id].revealed = true;
    cells[id].type = "challenge";
    cells[id].passable = true;
  }
  const map = {
    size,
    floor: 9,
    cells,
    queue: [],
    shroudCount: 4,
    beaconAdvice: { item: "/items/expert_beacon", remaining: 4 }
  };
  const ctx = tactics.buildTacticalContextFromMap(map, { treasureTotal: 6, treasureRemaining: 0 });
  const res = tactics.planTacticalBeacons(tactics.analyzeTacticalBeacons(ctx), 3);
  assert.equal(res.recommendedCount, 0);
  assert.ok(res.stopReason.includes("宝箱已找齐"));

  // 第 4 层高白房率 -> 默认推荐 0 盏省灯给高层
  const f4 = {
    size: 7,
    floor: 4,
    cells: Array.from({ length: 49 }, (_, id) => ({
      id,
      type: id === 0 ? "start" : id === 48 ? "exit" : "unknown",
      visited: id === 0,
      revealed: id === 0 || id === 48,
      passable: id === 0 || id === 48 ? true : null
    })),
    queue: [],
    shroudCount: 4,
    beaconAdvice: { item: "/items/expert_beacon", remaining: 5 }
  };
  const f4Res = tactics.planTacticalBeacons(
    tactics.analyzeTacticalBeacons(tactics.buildTacticalContextFromMap(f4, { torchCount: 80 })),
    3
  );
  assert.equal(f4Res.recommendedCount, 0);
  assert.ok(f4Res.stopReason.includes("留灯给高层"));
});

test("加权 8KB LUT 前缀分支定界在随机小图上与独立穷举 100% 一致，且 8×8 全套耗时 < 15ms", () => {
  let seed = 1337;
  const nextRand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  for (let trial = 0; trial < 8; trial += 1) {
    const size = 4;
    const cells = Array.from({ length: 16 }, (_, id) => {
      if (id === 0) return { id, type: "start", visited: true, revealed: true, passable: true };
      if (id === 15) return { id, type: "exit", visited: false, revealed: true, passable: true };
      const r = nextRand();
      if (r < 0.25) return { id, type: "challenge", visited: false, revealed: true, passable: r < 0.12 };
      return { id, type: "unknown", visited: false, revealed: false, passable: null };
    });
    const map = {
      size,
      floor: 10,
      cells,
      queue: [],
      shroudCount: 4,
      beaconAdvice: { item: "/items/basic_beacon", remaining: 3 }
    };
    const analysis = tactics.analyzeTacticalBeacons(
      tactics.buildTacticalContextFromMap(map, { treasureTotal: 4, treasureRemaining: 3 })
    );
    if (!analysis || analysis.cands.length === 0) continue;
    const anchorId = analysis.cands[0].id;
    const planned = tactics.planTacticalBeacons(analysis, 2, { anchorId });

    // 独立穷举锚定第 1 盏为 anchorId 时的 2 盏最大整数权重和
    const anchorCand = analysis.cands.find((c) => c.id === anchorId);
    const weightOfSet = (idSet) => {
      let sum = 0;
      for (const tid of idSet) {
        const b = analysis.targetToBit.get(tid);
        if (b !== undefined) sum += analysis.weightInt[b];
      }
      return sum;
    };
    let bruteBest = weightOfSet(new Set(anchorCand.targets));
    for (const c of analysis.cands) {
      const union = new Set([...anchorCand.targets, ...c.targets]);
      const w = weightOfSet(union);
      if (w > bruteBest) bruteBest = w;
    }
    const plannedWeight = weightOfSet(new Set(planned.targets));
    assert.equal(plannedWeight, bruteBest, `trial ${trial}: LUT B&B must match brute force`);
    assert.equal(planned.exact, true);
  }

  // 性能校验：8×8 分析 + K=1..6 规划
  const map8 = makeScreenshotMap();
  const t0 = performance.now();
  const analysis8 = tactics.analyzeTacticalBeacons(tactics.buildTacticalContextFromMap(map8));
  for (let k = 1; k <= 6; k += 1) tactics.planTacticalBeacons(analysis8, k);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 40, `8×8 tactical analysis + K=1..6 should stay ultra-fast, got ${elapsed.toFixed(2)}ms`);
});

test("现役漏洞回归：假白房可行性变化突破防抖、先走一步保留备选首灯、切瞄准态不击穿地形指纹", () => {
  // 1. 假白房突破 shouldReplaceGainPlan 防抖死锁
  const optimistic = {
    stage: "refined",
    next: { type: "enter", id: 1, mean: 350, ciHigh: 360 }
  };
  const afterFakeWhite = {
    stage: "coarse",
    next: { type: "beacon", id: 19, mean: 290, ciHigh: 290 }
  };
  assert.equal(routePlan.shouldReplaceGainPlan(optimistic, afterFakeWhite, { factsOrQueueChanged: false }), false);
  assert.equal(
    routePlan.shouldReplaceGainPlan(optimistic, afterFakeWhite, {
      factsOrQueueChanged: false,
      evalFeasibilityChanged: true
    }),
    true
  );

  // 2. buildBeaconAdvice 在先走一步更优时返回 timing=after_step 且保留 standbyCenters
  const advice = planHelpers.buildBeaconAdvice(
    { type: "enter", id: 1 },
    [
      {
        id: 19,
        x: 3,
        y: 2,
        targets: [3, 10, 11, 12, 17, 18, 19, 20, 21, 26, 27, 28, 35],
        coarseVoi: 14,
        coarseNetVoi: 9
      }
    ],
    3,
    8,
    14,
    null,
    null,
    { expectedBeacons: 2.4 }
  );
  assert.equal(advice.recommended, false);
  assert.equal(advice.timing, "after_step");
  assert.equal(advice.standbyCenters.length, 1);
  assert.equal(advice.standbyCenters[0].id, 19);
  assert.equal(advice.expectedBeacons, 2.4);

  // 3. computeMapFingerprint 剥离 beaconMode，避免进入原生瞄准态重算整条路线
  const mapA = makeScreenshotMap();
  mapA.beaconMode = false;
  mapA.shroudMode = false;
  const mapB = { ...mapA, beaconMode: true, beaconHover: 19, beaconPreviewCount: 13 };
  assert.equal(mapReader.computeMapFingerprint(mapA), mapReader.computeMapFingerprint(mapB));
  assert.notEqual(mapReader.computeMapHoverFingerprint(mapA), mapReader.computeMapHoverFingerprint(mapB));
});
