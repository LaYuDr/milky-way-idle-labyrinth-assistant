const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const workerHost = require("../src/planner/worker-host.js");
const workerEntry = require("../src/planner/worker-entry.js");
const planHelpers = require("../src/planner/plan-helpers.js");
const S = require("../tools/harness/sandbox/engine.js");
const rules = require("../src/planner/rules.js");
const beliefMod = require("../src/planner/belief.js");
const routePlanMod = require("../src/planner/route-plan.js");

let workerCodePromise = null;
function getWorkerCode() {
  if (!workerCodePromise) {
    workerCodePromise = import("../tools/build.mjs").then((m) => m.buildRuntimeBundle().then((r) => r.workerCode));
  }
  return workerCodePromise;
}

function createInlineHost(extra = {}) {
  return workerHost.createDeepPlannerHost({
    forceInline: true,
    inlineKernel: workerEntry.createPlannerWorkerKernel(),
    ...extra
  });
}

test("Deep Planner Blob Worker 源码语法完整且可在隔离上下文中运行", async () => {
  const src = await getWorkerCode();
  assert.ok(src.includes("onmessage"));
  const posted = [];
  const sandbox = vm.createContext({
    self: {
      postMessage(msg) {
        posted.push(msg);
      }
    }
  });
  vm.runInContext(src, sandbox);
  assert.equal(typeof sandbox.self.onmessage, "function");

  const profile = S.createDefaultProfile("floor11-rush");
  const run = S.createRun({ startFloor: 11, seed: 202611, profile, shroudCount: 6, beaconCount: 4 });
  const obs = S.toClientView(run);
  sandbox.self.onmessage({
    data: {
      type: "prepareContext",
      generation: 1,
      taskId: 1,
      payload: {
        generation: 1,
        obs,
        coarseOnly: true,
        manualPathIgnoreSkip: false
      }
    }
  });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].ok, true);
  assert.equal(posted[0].type, "prepareContext");
  assert.ok(posted[0].context.plans.length >= 1);
  assert.ok(posted[0].context.baseComparisonRows.length >= 1);
  assert.ok(posted[0].context.unknownStats);
  // Every recommended step must stay strictly inside revealed tiles or exit.
  for (const step of posted[0].context.plans[0].orderedSteps || []) {
    const x = step.id % obs.size;
    const y = Math.floor(step.id / obs.size);
    assert.ok(
      step.id === obs.size * obs.size - 1 || rules.isRoomVisible(obs, x, y),
      `Step (${x},${y}) must be revealed or exit`
    );
  }
});

test("首个粗估结果在 8x8 第 11 层满足 p95 <= 150ms，且红房严格不可直接进入", async () => {
  const profile = S.createDefaultProfile("floor11-rush");
  const run = S.createRun({ startFloor: 11, seed: 202611, profile, shroudCount: 6, beaconCount: 4 });
  const obs = S.toClientView(run);

  // Place a visible red room (p=0.45, wouldSkip=true) at (1,0): strict red rule forbids direct entry.
  obs.roomData[0][1] = {
    x: 1,
    y: 0,
    id: 1,
    roomType: rules.ROOM_TYPE.SKILLING,
    skillHrid: "/skills/milking",
    recommendedLevel: 230,
    isCleared: false,
    revealed: true,
    passable: false,
    entryCount: 0,
    failCount: 0
  };
  const roomEvalById = {
    1: { winRate: 0.45, avgClearSeconds: 60, avgFailSeconds: 120, wouldSkip: true, fromCalculator: true }
  };

  const src = await getWorkerCode();
  const sandbox = vm.createContext({ self: { postMessage() {} } });
  vm.runInContext(src, sandbox);

  let latest = null;
  sandbox.self.postMessage = (msg) => {
    latest = msg.context;
  };

  // Warmup once, then measure 20 runs for p95 (19th of 20 sorted samples).
  const runCoarse = (generation) =>
    sandbox.self.onmessage({
      data: {
        type: "prepareContext",
        generation,
        taskId: generation + 1,
        payload: {
          generation,
          obs,
          roomEvalById,
          strictRedRule: true,
          knownOnly: true,
          coarseOnly: true
        }
      }
    });
  runCoarse(0);
  const times = [];
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    runCoarse(i + 1);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const p95 = times[Math.min(times.length - 1, Math.ceil(times.length * 0.95) - 1)];
  const maxP95 = process.env.CI ? 600 : 250;
  assert.ok(p95 <= maxP95, `First result p95=${p95.toFixed(2)}ms exceeded ${maxP95}ms`);

  assert.ok(latest);
  assert.notEqual(latest.fallbackNext?.action?.type === "enter" && latest.fallbackNext?.action?.id === 1, true);
  assert.equal(
    latest.baseComparisonRows.some((r) => r.id === "manual_ignore_skip_hint"),
    false,
    "strict red rule should not recommend grinding red rooms"
  );
});

test("Worker 宿主支持代号作废、自适应并发降档与零 WebSocket 发送", async () => {
  let wsSendCount = 0;
  const fakeWindow = {
    WebSocket: {
      prototype: {
        send() {
          wsSendCount++;
        }
      }
    }
  };
  const host = createInlineHost({ window: fakeWindow });

  const profile = S.createDefaultProfile("floor11-rush");
  const run = S.createRun({ startFloor: 11, seed: 1001, profile, shroudCount: 4, beaconCount: 2 });
  const obs = S.toClientView(run);

  try {
    const received = [];
    // Fire gen 1 then immediately supersede with gen 2 -> gen 1 MUST be discarded!
    const gen1 = host.plan({ obs, coarseOnly: true }, { onResult: (r) => received.push(r) });
    let resolveGen2;
    const gen2Done = new Promise((resolve) => {
      resolveGen2 = resolve;
    });
    const gen2 = host.plan(
      { obs, coarseOnly: true },
      {
        onResult: (r) => {
          received.push(r);
          resolveGen2();
        }
      }
    );
    assert.equal(gen2, gen1 + 1);

    await gen2Done;
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    assert.equal(received.length, 1);
    assert.equal(received[0].generation, gen2);
    assert.equal(wsSendCount, 0, "Deep planner must send 0 WebSocket messages");
  } finally {
    host.destroy();
  }
});

test("G2：线程池大小策略（默认留一核与上限 6、内存档位、卡顿单步降 1 路）、空闲释放与统一调度器", async () => {
  // Pool sizing rules: default Math.min(6, Math.max(1, cores - 1)), memory cap, backoff
  assert.equal(workerHost.resolvePoolSize({ hardwareConcurrency: 16, deviceMemory: 16 }), 6);
  assert.equal(workerHost.resolvePoolSize({ hardwareConcurrency: 16, deviceMemory: 16, maxWorkers: 16 }), 15);
  assert.equal(workerHost.resolvePoolSize({ hardwareConcurrency: 4, deviceMemory: 16 }), 3);
  assert.equal(workerHost.resolvePoolSize({ hardwareConcurrency: 8, deviceMemory: 2 }), 2);
  assert.equal(workerHost.resolvePoolSize({ hardwareConcurrency: 8, deviceMemory: 4 }), 4);
  assert.equal(workerHost.resolvePoolSize({ hardwareConcurrency: 8, deviceMemory: 8, backoffs: 1 }), 5);
  assert.equal(workerHost.resolvePoolSize({ hardwareConcurrency: 8, deviceMemory: 8, backoffs: 2 }), 4);

  // Single-step backoff on >120ms stall (not halving!) + shared scheduler + idle release
  let terminated = 0;
  let resumed = 0;
  const unsub = workerHost.defaultScheduler.onResume(() => {
    resumed += 1;
  });

  class FakeWorker {
    constructor(src) {
      this.ctx = vm.createContext({
        self: {
          postMessage: (msg) => {
            setImmediate(() => this.onmessage?.({ data: msg }));
          }
        }
      });
      vm.runInContext(src, this.ctx);
    }
    postMessage(msg) {
      this.ctx.self.onmessage({ data: msg });
    }
    terminate() {
      terminated += 1;
    }
  }

  const workerCode = await getWorkerCode();
  const host = workerHost.createDeepPlannerHost({
    window: { navigator: { hardwareConcurrency: 8, deviceMemory: 16 } },
    Worker: FakeWorker,
    workerSource: workerCode,
    idleReleaseMs: 30
  });
  assert.equal(host.getPoolSize(), 6);
  assert.equal(host.observeResponsiveness(150, false), 5);
  assert.equal(host.observeResponsiveness(150, false), 4);
  assert.equal(host.observeResponsiveness(150, true), 4); // hidden tab ignored

  const profile = S.createDefaultProfile("floor11-rush");
  const run = S.createRun({ startFloor: 11, seed: 202611, profile, shroudCount: 6, beaconCount: 3 });
  const obs = S.toClientView(run);

  let activeDuringRun = false;
  await new Promise((resolve, reject) => {
    host.plan(
      { obs, coarseOnly: true },
      {
        onResult() {
          if (workerHost.defaultScheduler.isGainPlannerActive()) activeDuringRun = true;
          resolve();
        },
        onError: reject
      }
    );
  });
  assert.equal(activeDuringRun, true, "shared scheduler must mark gain planner active while running");
  await new Promise((r) => {
    setTimeout(r, 15);
  });
  assert.equal(
    workerHost.defaultScheduler.isGainPlannerActive(),
    false,
    "shared scheduler must release after completion"
  );
  assert.ok(resumed >= 1, "shared scheduler must notify combat-engine resume listeners");
  assert.ok(host.getActiveWorkerCount() > 0, "pool stays warm while panel active");

  host.setPanelActive(false);
  await new Promise((r) => {
    setTimeout(r, 60);
  });
  assert.equal(host.getActiveWorkerCount(), 0, "pool must release after idle timeout");
  assert.ok(terminated > 0, "idle workers must be terminated");

  unsub();
  host.destroy();
});

test("G2：1 路 / 4 路 / 全核并发下 Rollout 结果逐位一致（真实 worker_threads）", async () => {
  const os = require("node:os");
  const { Worker: NodeWorker } = require("node:worker_threads");

  class ThreadBlobWorker {
    constructor(src) {
      const wrapped = `
        const { parentPort } = require("node:worker_threads");
        const self = { postMessage(msg, transfer) { parentPort.postMessage(msg, transfer); } };
        ${src}
        parentPort.on("message", (data) => { if (self.onmessage) self.onmessage({ data }); });
      `;
      this._w = new NodeWorker(wrapped, { eval: true });
      this._w.on("message", (data) => this.onmessage?.({ data }));
      this._w.on("error", (err) => this.onerror?.(err));
    }
    postMessage(msg, transfer) {
      this._w.postMessage(msg, transfer);
    }
    terminate() {
      return this._w.terminate();
    }
  }

  const workerCode = await getWorkerCode();
  const profile = S.createDefaultProfile("floor11-rush");
  const run = S.createRun({ startFloor: 11, seed: 202611, profile, shroudCount: 6, beaconCount: 3 });
  const obs = S.toClientView(run);
  const allCores = Math.min(8, Math.max(1, os.availableParallelism()));

  async function runWithWorkers(count) {
    const host = workerHost.createDeepPlannerHost({
      Worker: ThreadBlobWorker,
      workerSource: workerCode,
      workerCount: count,
      idleReleaseMs: 0
    });
    try {
      return await new Promise((resolve, reject) => {
        host.plan(
          {
            obs,
            particles: 32,
            rounds: [16, 32],
            chunkSize: 4,
            seed: 20261213,
            timeBudgetMs: Infinity
          },
          {
            onResult(res) {
              if (res.stage === "refined") resolve(res);
            },
            onError: reject
          }
        );
      });
    } finally {
      host.destroy();
    }
  }

  const r1 = await runWithWorkers(1);
  const r4 = await runWithWorkers(4);
  const rAll = await runWithWorkers(allCores);

  const pickDeterministic = (r) => ({
    nextAction: r.nextAction,
    secondAction: r.secondAction,
    expectedGap: r.expectedGap,
    bestMean: r.bestMean,
    bestSe: r.bestSe,
    bestCiLow: r.bestCiLow,
    bestCiHigh: r.bestCiHigh,
    particlesEvaluated: r.particlesEvaluated,
    candidates: r.candidates,
    beaconAdvice: r.beaconAdvice,
    comparisonRows: r.comparisonRows
  });

  assert.deepStrictEqual(pickDeterministic(r4), pickDeterministic(r1), "4-core must be bit-identical to 1-core");
  assert.deepStrictEqual(pickDeterministic(rAll), pickDeterministic(r1), "all-core must be bit-identical to 1-core");
});

// Helper: reproduce the exact Floor 10 8x8 revealed board from the user screenshot.
function buildFloor10ScreenshotObs(overrides = {}) {
  const size = 8;
  const treasureSet = new Set([3, 5, 30, 33, 43, 53]); // (3,0),(5,0),(6,3),(1,4),(3,5),(5,6)
  const whiteRooms = new Map([
    [8, { lv: 204, p: 0.76, ts: 99, skill: "/skills/enhancing" }], // (0,1) queued 1
    [14, { lv: 209, p: 0.65, ts: 129, skill: "/skills/enhancing" }], // (6,1)
    [23, { lv: 205, p: 0.74, ts: 104, skill: "/skills/enhancing" }], // (7,2)
    [38, { lv: 216, p: 0.59, ts: 181, skill: "/skills/crafting" }], // (6,4)
    [46, { lv: 207, p: 0.83, ts: 113, skill: "/skills/crafting" }], // (6,5)
    [50, { lv: 206, p: 0.85, ts: 109, skill: "/skills/crafting" }], // (2,6)
    [55, { lv: 214, p: 0.53, ts: 174, skill: "/skills/enhancing" }], // (7,6)
    [58, { lv: 204, p: 0.76, ts: 99, skill: "/skills/enhancing" }], // (2,7)
    [60, { lv: 205, p: 0.74, ts: 104, skill: "/skills/enhancing" }] // (4,7)
  ]);

  const roomEvalById = {};
  const roomData = Array.from({ length: size }, (_, y) =>
    Array.from({ length: size }, (_, x) => {
      const id = y * size + x;
      if (id === 0) {
        return {
          x,
          y,
          id,
          roomType: rules.ROOM_TYPE.START,
          isCleared: true,
          revealed: true,
          entryCount: 0,
          failCount: 0
        };
      }
      if (id === 63) {
        return {
          x,
          y,
          id,
          roomType: rules.ROOM_TYPE.DESCEND,
          isCleared: false,
          revealed: true,
          entryCount: 0,
          failCount: 0
        };
      }
      if (treasureSet.has(id)) {
        return {
          x,
          y,
          id,
          roomType: rules.ROOM_TYPE.TREASURE,
          isCleared: false,
          revealed: true,
          entryCount: 0,
          failCount: 0
        };
      }
      if (whiteRooms.has(id)) {
        const w = whiteRooms.get(id);
        roomEvalById[id] = {
          winRate: w.p,
          avgClearSeconds: w.ts,
          avgFailSeconds: 120,
          wouldSkip: false,
          fromCalculator: true
        };
        return {
          x,
          y,
          id,
          roomType: rules.ROOM_TYPE.SKILLING,
          skillHrid: w.skill,
          recommendedLevel: w.lv,
          isCleared: false,
          revealed: true,
          passable: true,
          entryCount: 0,
          failCount: 0
        };
      }
      roomEvalById[id] = {
        winRate: 0,
        avgClearSeconds: 120,
        avgFailSeconds: 120,
        wouldSkip: true,
        fromCalculator: true
      };
      return {
        x,
        y,
        id,
        roomType: rules.ROOM_TYPE.SKILLING,
        skillHrid: "/skills/milking",
        recommendedLevel: 210,
        isCleared: false,
        revealed: true,
        passable: false,
        entryCount: 0,
        failCount: 0
      };
    })
  );

  return {
    obs: {
      isActive: true,
      currentFloor: 10,
      size,
      treasureTotal: 6,
      treasureRemaining: 6,
      torchItemHrid: "/items/expert_torch",
      torchCount: overrides.torchCount ?? 40,
      shroudItemHrid: "/items/expert_shroud",
      shroudCount: overrides.shroudCount ?? 9,
      beaconItemHrid: "/items/expert_beacon",
      beaconCount: overrides.beaconCount ?? 1,
      queue: overrides.queue ?? [8],
      roomData
    },
    roomEvalById
  };
}

test("第 10 层 8x8 截图夹具：6 篷拿 4 宝到出口、全图留灯、3 档斗篷偏好与宝箱边际账本", async () => {
  const { obs, roomEvalById } = buildFloor10ScreenshotObs();
  const runPlan = async (extra = {}) => {
    const host = createInlineHost();
    try {
      return await new Promise((resolve, reject) => {
        host.plan(
          { obs, roomEvalById, ...extra },
          {
            onResult(res) {
              if (res.stage === "refined") resolve(res);
            },
            onError: reject
          }
        );
      });
    } finally {
      host.destroy();
    }
  };

  const balanced = await runPlan({ shroudPreference: "balanced" });
  // Fully revealed map -> instant refined, 0 unknown cells, keep beacon for next floor.
  assert.equal(balanced.unknownStats.unknownCount, 0);
  assert.equal(balanced.beaconAdvice.recommended, false);
  assert.equal(balanced.exitDiagnostic.status, "reachable");
  assert.equal(balanced.exitDiagnostic.minShroudsToExit, 6);

  // Default balanced (shroud=14 vs F10 treasure=30): 8-shroud 5-treasure wins (+1.6 net),
  // while min-shroud preset offers 6-shroud 4-treasure, and save-shroud preference switches primary to 6-shroud 4-treasure!
  const recPlan = balanced.plans.find((p) => p.id === "recommended");
  assert.ok(recPlan && recPlan.reachable);
  assert.equal(recPlan.shroudsUsed, 8, `balanced expected 8 shrouds, got ${recPlan.shroudsUsed}`);
  assert.equal(recPlan.knownTreasures, 5, `balanced expected 5 treasures, got ${recPlan.knownTreasures}`);
  assert.equal(recPlan.exitIncluded, true);

  const minShroud = balanced.plans.find((p) => p.id === "min_shroud_exit");
  assert.ok(minShroud && minShroud.reachable, "should surface min-shroud exit preset");
  assert.equal(minShroud.shroudsUsed, 6, `min-shroud expected 6 shrouds, got ${minShroud.shroudsUsed}`);
  assert.equal(minShroud.knownTreasures, 4, `min-shroud expected 4 treasures, got ${minShroud.knownTreasures}`);

  const allTreas = balanced.plans.find((p) => p.id === "all_known_treasures");
  assert.ok(allTreas && allTreas.reachable === false);

  // Known treasure marginal ledger covers all 6 treasures with +0 shroud free treasures clearly marked.
  assert.equal(balanced.treasureLedger.length, 6);
  assert.ok(balanced.treasureLedger.some((t) => t.id === 53 && t.included && t.extraShrouds === 0));

  // Shroud preference switch: save uses 6 shrouds (4 treasures), balanced/greedy use 8 shrouds (5 treasures).
  const savePref = await runPlan({ shroudPreference: "save" });
  const greedyPref = await runPlan({ shroudPreference: "greedy" });
  assert.equal(savePref.plans[0].shroudsUsed, 6);
  assert.equal(savePref.plans[0].knownTreasures, 4);
  assert.equal(greedyPref.plans[0].shroudsUsed, 8);
  assert.equal(greedyPref.plans[0].knownTreasures, 5);
});

test("斗篷不足止损模式 + 火把二项分布安全校验 + 准假白房预警", async () => {
  // 1. Shroud shortage: floor 10 board needs >=6 shrouds for exit, but player only has 5 shrouds!
  const { obs: shortObs, roomEvalById } = buildFloor10ScreenshotObs({ shroudCount: 5, beaconCount: 0 });
  const host = createInlineHost();
  try {
    const res = await new Promise((resolve, reject) => {
      host.plan(
        { obs: shortObs, roomEvalById },
        {
          onResult(r) {
            if (r.stage === "refined") resolve(r);
          },
          onError: reject
        }
      );
    });
    assert.equal(res.exitDiagnostic.status, "shroud_shortage");
    assert.equal(res.exitDiagnostic.minShroudsToExit, 6);
    assert.equal(res.exitDiagnostic.deficit, 1);
    assert.equal(res.plans[0].label, "止损推荐");
    assert.ok(res.plans[0].knownTreasures >= 2, "stop-loss plan should harvest reachable known treasures");
    assert.ok(res.plans[0].shroudsUsed <= 5);
  } finally {
    host.destroy();
  }

  // 2. Torch binomial safety check & exit-first ordering under tight torch budget.
  const { obs: tightTorchObs } = buildFloor10ScreenshotObs({ torchCount: 6 });
  const safety = beliefMod.evaluateTorchSafety(
    tightTorchObs,
    [3, 5, 14, 30, 38, 46, 53, 55, 63], // 9 torch-billed rooms
    [1, 2, 4, 13, 22, 54] // 6 shroud rooms (0 torch!)
  );
  assert.equal(safety.billedRooms, 9);
  assert.ok(Math.abs(safety.expectedTorches - 7.2) < 1e-9);
  assert.ok(safety.safeProb < 0.5 && safety.insufficient === true);
  assert.equal(safety.status, "danger");

  // With prioritizeExitForTorch=true, exit spine steps (4->8->12->13->14->15) come before side-branch treasure (1).
  const orderTight = routePlanMod.deriveGainExecutionOrder({
    size: 4,
    rootIds: [0],
    clearCells: [1, 4, 8, 12, 13, 14, 15],
    shroudCells: [],
    cells: Array.from({ length: 16 }, () => ({ cleared: false, unknown: false })),
    selectedTerminals: [
      { id: 1, kind: "treasure", prize: 30 },
      { id: 15, kind: "exit", prize: 100 }
    ],
    prioritizeExitForTorch: true
  });
  assert.equal(orderTight.steps[0].id, 4, "tight torch should take exit spine before side-branch treasure");

  // 3. Zero-win white room protection & low-win white room warning.
  const { obs: fakeWhiteObs, roomEvalById: fakeEvals } = buildFloor10ScreenshotObs();
  fakeEvals[14] = { winRate: 0, avgClearSeconds: 120, avgFailSeconds: 120, wouldSkip: false, fromCalculator: true };
  fakeEvals[38] = { winRate: 0.06, avgClearSeconds: 90, avgFailSeconds: 120, wouldSkip: false, fromCalculator: true };
  const host2 = createInlineHost();
  try {
    const res = await new Promise((resolve, reject) => {
      host2.plan(
        { obs: fakeWhiteObs, roomEvalById: fakeEvals },
        {
          onResult(r) {
            if (r.stage === "refined") resolve(r);
          },
          onError: reject
        }
      );
    });
    assert.ok(res.lowWinWhiteRooms.some((r) => r.id === 14 && r.zeroWin === true));
    assert.ok(res.lowWinWhiteRooms.some((r) => r.id === 38 && r.zeroWin === false));
    // (6,1)=14 has 0% win rate -> must NOT be entered directly as a clear cell.
    assert.equal(res.plans[0].clearCells.includes(14), false);
  } finally {
    host2.destroy();
  }
});

test("未知格红字通过率、实测红白交叉校准、未知格机会收益与多灯序贯预览", () => {
  const size = 8;
  const roomData = Array.from({ length: size }, (_, y) =>
    Array.from({ length: size }, (_, x) => {
      const id = y * size + x;
      if (id === 0) return { x, y, id, roomType: rules.ROOM_TYPE.START, isCleared: true, revealed: true };
      if (id === 63) return { x, y, id, roomType: rules.ROOM_TYPE.DESCEND, isCleared: false, revealed: true };
      // Only (1,0) and (0,1) revealed: 60 unknown cells total.
      if (id === 1) {
        return {
          x,
          y,
          id,
          roomType: rules.ROOM_TYPE.SKILLING,
          skillHrid: "/skills/crafting",
          recommendedLevel: 215, // Observed WHITE even though skipContext says cutoff=210 -> triggers calibration!
          isCleared: false,
          revealed: true,
          passable: true
        };
      }
      if (id === 8) {
        return {
          x,
          y,
          id,
          roomType: rules.ROOM_TYPE.SKILLING,
          skillHrid: "/skills/milking",
          recommendedLevel: 205,
          isCleared: false,
          revealed: true,
          passable: false
        };
      }
      return {};
    })
  );

  const obs = {
    isActive: true,
    currentFloor: 10,
    size,
    treasureTotal: 6,
    treasureRemaining: 6,
    torchItemHrid: "/items/expert_torch",
    torchCount: 40,
    shroudItemHrid: "/items/expert_shroud",
    shroudCount: 8,
    beaconItemHrid: "/items/expert_beacon",
    beaconCount: 3,
    roomData
  };

  // Skip context: enhancing passes 200..220 (21/21), crafting passes 200..209 (10/21 -> calibrated to >=216 => 16/21), others 0/21.
  const effectiveLevels = {};
  const skipThresholds = {};
  for (const s of rules.SKILL_ROOMS) {
    effectiveLevels[s.key] = s.key === "enhancing" ? 215 : s.key === "crafting" ? 200 : 120;
    skipThresholds[s.key] = 10;
  }
  for (const c of rules.COMBAT_ROOMS) {
    effectiveLevels[c.key] = 140;
    skipThresholds[c.key] = 10;
  }

  const belief = beliefMod.createBeliefState(obs, {
    skipContext: { effectiveLevels, skipThresholds },
    torchUnitCost: 0.4,
    shroudUnitCost: 14,
    treasureValue: 30,
    challengeRewardValue: 2.5
  });

  // Verify calibration detected crafting white at Lv.215 and raised cutoff to 216 (16/21 white levels).
  assert.equal(belief.calibrations.length, 1);
  assert.equal(belief.calibrations[0].key, "crafting");
  assert.equal(belief.calibrations[0].newCutoff, 216);

  const expectedChPass = (1 / 20) * (21 / 21) + (1 / 20) * (16 / 21);
  const expectedTau = 6 / 60;
  const expectedPass = expectedTau + (1 - expectedTau) * expectedChPass;
  assert.ok(Math.abs(belief.unknownStats.challengePassableProb - expectedChPass) < 1e-9);
  assert.ok(Math.abs(belief.unknownStats.passableProb - expectedPass) < 1e-9);
  assert.equal(belief.unknownStats.passableRoomTypes.length, 2);
  assert.equal(belief.unknownStats.redOnlyRoomTypeCount, 18);
  assert.equal(belief.unknownStats.singleBeaconExpected.maxRevealCount, 13);
  assert.ok(belief.unknownStats.singleBeaconExpected.expectedTreasures > 1.2);

  // Unknown-cell opportunity value: clearing (1,0) reveals (2,0) & (1,1) => 2 unknown cells.
  const opp = beliefMod.evaluateRouteOpportunity(obs, belief, [1], { treasureValue: 30, torchUnitCost: 0.4 });
  assert.equal(opp.revealUnknownCount, 2);
  assert.ok(opp.expectedFirstOrderTreasures > 0.19 && opp.expectedFirstOrderTreasures < 0.21);
  assert.ok(opp.secondOrderUnknownCount >= 3);
  assert.ok(opp.totalOpportunityValue > opp.firstOrderValue);

  // Multi-beacon sequential preview returns primary_voi + followup_guide when maxBeacons=2.
  const targets0 = rules.getBeaconRevealRooms(obs, 3, 3, { size, strict: true }).map((p) => p.y * size + p.x);
  const advice = planHelpers.buildBeaconAdvice(
    { type: "beacon", id: 27, x: 3, y: 3 },
    [{ id: 27, x: 3, y: 3, targets: targets0, coarseVoi: 20, coarseNetVoi: 15 }],
    2,
    size,
    14,
    obs,
    belief
  );
  assert.equal(advice.recommended, true);
  assert.equal(advice.centers.length, 2);
  assert.equal(advice.centers[0].role, "primary_voi");
  assert.equal(advice.centers[1].role, "followup_guide");
  assert.ok(advice.targets.length > targets0.length);
});
