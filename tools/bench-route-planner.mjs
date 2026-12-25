// Benchmark for unified route planner (§5.8 & acceptance #6):
// - Speed strategy 8x8 p95 <= 16ms
// - Gain strategy first result (coarse) p95 <= 100ms
// - Multi-core Rollout speedup: 4-core >= 3x, 8-core >= 6x
// - Bit-identical results across 1 / 4 / 8 / all cores
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { Worker as NodeWorker } from "node:worker_threads";
import { ROOT } from "./project.mjs";
import { buildRuntimeBundle } from "./build.mjs";
import * as core from "../src/planner/path-solver.js";
import * as rules from "../src/planner/rules.js";
import { createDeepPlannerHost } from "../src/planner/worker-host.js";

const require = createRequire(import.meta.url);
const S = require("./harness/sandbox/engine.js");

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

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

function makeSpeedBoard8x8() {
  const cells = Array.from({ length: 64 }, () => ({
    type: "unknown",
    revealed: false,
    visited: false,
    entered: false,
    passable: null
  }));
  cells[0] = { type: "start", revealed: true, visited: true, entered: true, passable: true };
  for (const id of core.neighbors(0, 8)) {
    cells[id] = { type: "challenge", revealed: true, visited: false, entered: false, passable: true };
  }
  cells[63] = { type: "exit", revealed: true, visited: false, entered: false, passable: true };
  return { size: 8, cells, queue: [] };
}

function pickDeterministic(r) {
  return {
    nextAction: r.nextAction,
    secondAction: r.secondAction,
    expectedGap: r.expectedGap,
    bestMean: r.bestMean,
    bestSe: r.bestSe,
    bestCiLow: r.bestCiLow,
    bestCiHigh: r.bestCiHigh,
    particlesEvaluated: r.particlesEvaluated,
    candidates: r.candidates,
    beaconAdvice: r.beaconAdvice
  };
}

async function runHostJob(host, payload, waitStage) {
  const t0 = performance.now();
  let coarseAt = null;
  return new Promise((resolve, reject) => {
    host.plan(payload, {
      onResult(res) {
        const now = performance.now();
        if (res.stage === "coarse" && coarseAt === null) coarseAt = now;
        if (res.stage === waitStage) {
          resolve({
            res,
            elapsedMs: now - t0,
            coarseMs: coarseAt !== null ? coarseAt - t0 : now - t0,
            rolloutMs: coarseAt !== null ? now - coarseAt : now - t0
          });
        }
      },
      onError: reject
    });
  });
}

async function main() {
  const cpus = os.availableParallelism();
  const profile = S.createDefaultProfile("floor11-rush");
  const run = S.createRun({ startFloor: 11, seed: 202611, profile, shroudCount: 6, beaconCount: 4 });
  const obs = S.toClientView(run);
  const roomTypePriors = {};
  for (const s of rules.SKILL_ROOMS) {
    roomTypePriors[s.key] = S.evaluateRoom(
      { roomType: rules.ROOM_TYPE.SKILLING, skillHrid: s.skillHrid, recommendedLevel: 230 },
      profile
    );
  }
  for (const c of rules.COMBAT_ROOMS) {
    roomTypePriors[c.key] = S.evaluateRoom(
      { roomType: rules.ROOM_TYPE.COMBAT, monsterHrid: c.monsterHrid, recommendedLevel: 230 },
      profile
    );
  }

  // 1. Speed strategy 8x8 p95 <= 16ms
  const speedBoard = makeSpeedBoard8x8();
  for (let i = 0; i < 5; i++) core.plan(speedBoard); // JIT warmup
  const speedTimes = [];
  for (let i = 0; i < 30; i++) {
    const t0 = performance.now();
    const out = core.plan(speedBoard);
    speedTimes.push(performance.now() - t0);
    assert.equal(out.main.cost, 13);
  }
  const speedP95 = percentile(speedTimes, 0.95);

  // 2. First result (coarse stage) p95 <= 100ms on warm multi-core pool
  const { workerCode } = await buildRuntimeBundle();
  const coarseWorkers = Math.min(8, cpus);
  const coarseHost = createDeepPlannerHost({
    Worker: ThreadBlobWorker,
    workerSource: workerCode,
    workerCount: coarseWorkers,
    idleReleaseMs: 60000
  });
  const coarseTimes = [];
  try {
    // Warm up pool workers & V8 JIT
    for (let i = 0; i < 3; i++) {
      await runHostJob(coarseHost, { obs, roomTypePriors, coarseOnly: true, seed: 20261213 }, "coarse");
    }
    for (let i = 0; i < 20; i++) {
      const { elapsedMs } = await runHostJob(
        coarseHost,
        { obs, roomTypePriors, coarseOnly: true, seed: 20261213 + i },
        "coarse"
      );
      coarseTimes.push(elapsedMs);
    }
  } finally {
    coarseHost.destroy();
  }
  const firstResultP95 = percentile(coarseTimes, 0.95);

  // 3. Multi-core Rollout throughput speedup & bit-exact determinism (1 vs 4 vs 8 cores)
  const benchParticles = 256;
  const benchRounds = [128, 256];
  const counts = [1, 4, ...(cpus >= 8 ? [8] : [])];
  const rolloutResults = {};
  for (const wc of counts) {
    const host = createDeepPlannerHost({
      Worker: ThreadBlobWorker,
      workerSource: workerCode,
      workerCount: wc,
      idleReleaseMs: 60000
    });
    try {
      // Warmup 1 small run so thread creation & JIT are excluded from steady-state throughput (workers stay resident per §5.8)
      await runHostJob(
        host,
        { obs, roomTypePriors, particles: 16, rounds: [16], chunkSize: 4, seed: 111, timeBudgetMs: Infinity },
        "refined"
      );
      const { res, elapsedMs, rolloutMs } = await runHostJob(
        host,
        {
          obs,
          roomTypePriors,
          particles: benchParticles,
          rounds: benchRounds,
          chunkSize: 2,
          seed: 20261213,
          timeBudgetMs: Infinity
        },
        "refined"
      );
      rolloutResults[wc] = {
        elapsedMs,
        rolloutMs,
        deterministic: pickDeterministic(res),
        particles: res.particlesEvaluated
      };
    } finally {
      host.destroy();
    }
  }

  const baseMs = rolloutResults[1].rolloutMs;
  const speedup4 = baseMs / rolloutResults[4].rolloutMs;
  const speedup8 = rolloutResults[8] ? baseMs / rolloutResults[8].rolloutMs : null;
  const totalSpeedup4 = rolloutResults[1].elapsedMs / rolloutResults[4].elapsedMs;
  const totalSpeedup8 = rolloutResults[8] ? rolloutResults[1].elapsedMs / rolloutResults[8].elapsedMs : null;

  assert.deepStrictEqual(
    rolloutResults[4].deterministic,
    rolloutResults[1].deterministic,
    "4-core bit-identical check"
  );
  if (rolloutResults[8]) {
    assert.deepStrictEqual(
      rolloutResults[8].deterministic,
      rolloutResults[1].deterministic,
      "8-core bit-identical check"
    );
  }

  const report = {
    cpus,
    cpuModel: os.cpus()[0]?.model || "unknown",
    speed8x8P95Ms: Number(speedP95.toFixed(2)),
    firstResultP95Ms: Number(firstResultP95.toFixed(2)),
    rolloutParticles: benchParticles,
    rollout1CoreMs: Number(baseMs.toFixed(2)),
    rollout4CoreMs: Number(rolloutResults[4].rolloutMs.toFixed(2)),
    rollout8CoreMs: rolloutResults[8] ? Number(rolloutResults[8].rolloutMs.toFixed(2)) : null,
    speedup4x: Number(speedup4.toFixed(2)),
    speedup8x: speedup8 !== null ? Number(speedup8.toFixed(2)) : null,
    totalSpeedup4x: Number(totalSpeedup4.toFixed(2)),
    totalSpeedup8x: totalSpeedup8 !== null ? Number(totalSpeedup8.toFixed(2)) : null,
    bitIdentical: true
  };

  fs.mkdirSync(path.join(ROOT, ".workbench"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, ".workbench/bench-route-planner.json"), JSON.stringify(report, null, 2));
  console.log("基准结果:", JSON.stringify(report, null, 2));

  assert.ok(speedP95 <= 16, `Speed 8x8 p95 ${speedP95.toFixed(2)}ms > 16ms`);
  assert.ok(firstResultP95 <= 100, `First result p95 ${firstResultP95.toFixed(2)}ms > 100ms`);
  assert.ok(speedup4 >= 3.0, `4-core speedup ${speedup4.toFixed(2)}x < 3.0x`);
  if (speedup8 !== null) {
    assert.ok(speedup8 >= 6.0, `8-core speedup ${speedup8.toFixed(2)}x < 6.0x`);
  }
}

await main();
