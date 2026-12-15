const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const deepWorker = require("../src/runtime/deep-planner-worker.js");
const S = require("../tools/harness/sandbox/engine.js");
const rules = require("../src/planner/rules.js");

test("Deep Planner Blob Worker 源码语法完整且可在隔离上下文中运行", () => {
  const src = deepWorker.buildWorkerBlobSource();
  assert.ok(src.includes("self.onmessage"));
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
      type: "plan",
      generation: 1,
      obs,
      coarseOnly: true,
      manualPathIgnoreSkip: false
    }
  });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].ok, true);
  assert.equal(posted[0].result.stage, "coarse");
  assert.ok(posted[0].result.nextAction);
  assert.ok(posted[0].result.comparisonRows.length >= 3);
});

test("首个粗估结果在 8x8 第 11 层满足 p95 <= 150ms，且可磨红房在未开设置时单列提示不入主推荐", () => {
  const profile = S.createDefaultProfile("floor11-rush");
  const run = S.createRun({ startFloor: 11, seed: 202611, profile, shroudCount: 6, beaconCount: 4 });
  const obs = S.toClientView(run);

  // Place a visible grindable red room (p=0.45, wouldSkip=true) at (1,0) while manualPathIgnoreSkip=false.
  obs.roomData[0][1] = {
    x: 1,
    y: 0,
    id: 1,
    roomType: rules.ROOM_TYPE.SKILLING,
    skillHrid: "/skills/milking",
    recommendedLevel: 230,
    isCleared: false,
    revealed: true,
    entryCount: 0,
    failCount: 0
  };
  const roomEvalById = {
    1: { winRate: 0.45, avgClearSeconds: 60, avgFailSeconds: 120, wouldSkip: true }
  };

  const src = deepWorker.buildWorkerBlobSource();
  const sandbox = vm.createContext({ self: { postMessage() {} } });
  vm.runInContext(src, sandbox);

  let latest = null;
  sandbox.self.postMessage = (msg) => {
    latest = msg.result;
  };

  // Warmup + measure 20 runs for p95.
  const times = [];
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    sandbox.self.onmessage({
      data: {
        type: "plan",
        generation: i + 1,
        obs,
        roomEvalById,
        manualPathIgnoreSkip: false,
        coarseOnly: true
      }
    });
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const p95 = times[Math.min(times.length - 1, Math.floor(times.length * 0.95))];
  assert.ok(p95 <= 150, `First result p95=${p95.toFixed(2)}ms exceeded 150ms`);

  // Verify the conditional "需在游戏中开启手动路径忽略跳过阈值" row is shown separately, not as main recommendation.
  assert.ok(latest);
  const hintRow = latest.comparisonRows.find((r) => r.id === "manual_ignore_skip_hint");
  assert.ok(hintRow, "should add separate informational row for grindable red room");
  assert.equal(hintRow.requiresSetting, true);
  assert.notEqual(latest.nextAction?.type === "enter" && latest.nextAction?.id === 1, true);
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
  let concState = { limit: 1, ceiling: 4, active: 0, queued: 0, backoffs: 1 };
  const host = deepWorker.createHost({
    window: fakeWindow,
    forceInline: true,
    getConcurrencyState: () => concState
  });

  const profile = S.createDefaultProfile("floor11-rush");
  const run = S.createRun({ startFloor: 11, seed: 1001, profile, shroudCount: 4, beaconCount: 2 });
  const obs = S.toClientView(run);

  const received = [];
  // Fire gen 1 then immediately supersede with gen 2 -> gen 1 MUST be discarded!
  const gen1 = host.plan({ obs, coarseOnly: true }, { onResult: (r) => received.push(r) });
  const gen2 = host.plan({ obs, coarseOnly: true }, { onResult: (r) => received.push(r) });
  assert.equal(gen2, gen1 + 1);

  await new Promise((resolve) => {
    setTimeout(resolve, 60);
  });
  assert.equal(received.length, 1);
  assert.equal(received[0].generation, gen2);
  assert.equal(wsSendCount, 0, "Deep planner must send 0 WebSocket messages");

  host.destroy();
});

test("G2：全核池大小策略（全核/留一核、内存档位、卡顿单步降 1 路）、空闲释放与统一调度器", async () => {
  // Pool sizing rules (§5.8)
  assert.equal(deepWorker.resolvePoolSize({ hardwareConcurrency: 16, deviceMemory: 16, mode: "all" }), 16);
  assert.equal(deepWorker.resolvePoolSize({ hardwareConcurrency: 16, deviceMemory: 16, mode: "leave_one" }), 15);
  assert.equal(deepWorker.resolvePoolSize({ hardwareConcurrency: 8, deviceMemory: 2, mode: "all" }), 2);
  assert.equal(deepWorker.resolvePoolSize({ hardwareConcurrency: 8, deviceMemory: 4, mode: "all" }), 4);
  assert.equal(deepWorker.resolvePoolSize({ hardwareConcurrency: 8, deviceMemory: 8, mode: "all", backoffs: 1 }), 7);
  assert.equal(deepWorker.resolvePoolSize({ hardwareConcurrency: 8, deviceMemory: 8, mode: "all", backoffs: 2 }), 6);

  // Single-step backoff on >120ms stall (not halving!) + shared scheduler + idle release
  let terminated = 0;
  let resumed = 0;
  const unsub = deepWorker.scheduler.onResume(() => {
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

  const host = deepWorker.createHost({
    window: { navigator: { hardwareConcurrency: 8, deviceMemory: 16 } },
    Worker: FakeWorker,
    idleReleaseMs: 30
  });
  assert.equal(host.getPoolSize(), 8);
  assert.equal(host.observeResponsiveness(150, false), 7);
  assert.equal(host.observeResponsiveness(150, false), 6);
  assert.equal(host.observeResponsiveness(150, true), 6); // hidden tab ignored

  const profile = S.createDefaultProfile("floor11-rush");
  const run = S.createRun({ startFloor: 11, seed: 202611, profile, shroudCount: 6, beaconCount: 3 });
  const obs = S.toClientView(run);

  let activeDuringRun = false;
  await new Promise((resolve, reject) => {
    host.plan(
      { obs, coarseOnly: true },
      {
        onResult() {
          if (deepWorker.scheduler.isGainPlannerActive()) activeDuringRun = true;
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
  assert.equal(deepWorker.scheduler.isGainPlannerActive(), false, "shared scheduler must release after completion");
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

  const profile = S.createDefaultProfile("floor11-rush");
  const run = S.createRun({ startFloor: 11, seed: 202611, profile, shroudCount: 6, beaconCount: 3 });
  const obs = S.toClientView(run);
  const allCores = Math.min(8, Math.max(1, os.availableParallelism()));

  async function runWithWorkers(count) {
    const host = deepWorker.createHost({
      Worker: ThreadBlobWorker,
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
