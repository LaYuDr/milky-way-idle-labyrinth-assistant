const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const sandbox = vm.createContext({});
vm.runInContext(fs.readFileSync(require.resolve("../src/calculator/live-combat.js"), "utf8"), sandbox);
const {
  MIN_PRIOR_TRIALS,
  normalCdf,
  clearMoments,
  clearProbability,
  wilsonUpper,
  calibrateFromStats,
  solveCombatRestart,
  evaluateResumedCombatState,
  createRestartGate,
  applyRestartGate,
  clearCache
} = sandbox.MwiLabyrinthLiveCombat;

test("正态分布与带死亡风险首次击中概率在极端参数下数值稳定", () => {
  assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-7);
  assert.ok(Math.abs(normalCdf(1.9599639845) - 0.975) < 1e-5);
  assert.ok(Math.abs(normalCdf(-1.9599639845) - 0.025) < 1e-5);
  assert.equal(normalCdf(-40), 0);
  assert.equal(normalCdf(40), 1);

  assert.equal(clearProbability(0, 60, 0.01, 0.02, 0.001), 1);
  assert.equal(clearProbability(0.5, 0, 0.01, 0.02, 0.001), 0);
  // Extreme drift / small sigma must never produce NaN or Infinity.
  const extreme = clearProbability(0.95, 120, 0.5, 0.001, 0.05);
  assert.ok(Number.isFinite(extreme) && extreme >= 0 && extreme <= 1);
  const hostile = clearProbability(0.99, 10, -0.05, 0.002, 0.2);
  assert.ok(Number.isFinite(hostile) && hostile >= 0 && hostile <= 1);
});

test("超时房、死亡房与混合房在开局状态下精确还原 WASM 胜率", () => {
  clearCache();
  const scenarios = [
    {
      name: "timeout-50",
      stats: {
        trials: 2500,
        successes: 1250,
        failedByDeath: 0,
        failedByTimeout: 1250,
        totalSpentSeconds: 1250 * 102 + 1250 * 120,
        minElapsedSeconds: 74,
        maxElapsedSeconds: 120,
        durationM2SecondsSquared: 2500 * 120,
        durationSuccessComomentSeconds: 1250 * (102 - 111)
      }
    },
    {
      name: "timeout-25",
      stats: {
        trials: 2000,
        successes: 500,
        failedByDeath: 0,
        failedByTimeout: 1500,
        totalSpentSeconds: 500 * 108 + 1500 * 120,
        minElapsedSeconds: 88,
        maxElapsedSeconds: 120
      }
    },
    {
      name: "death-only-60",
      stats: {
        trials: 1000,
        successes: 600,
        failedByDeath: 400,
        failedByTimeout: 0,
        totalSpentSeconds: 600 * 48 + 400 * 32,
        minElapsedSeconds: 18,
        maxElapsedSeconds: 78,
        durationM2SecondsSquared: 1000 * 90,
        durationSuccessComomentSeconds: 600 * (48 - 41.6)
      }
    },
    {
      name: "mixed-45",
      stats: {
        trials: 2000,
        successes: 900,
        failedByDeath: 350,
        failedByTimeout: 750,
        totalSpentSeconds: 900 * 96 + 350 * 65 + 750 * 120,
        minElapsedSeconds: 40,
        maxElapsedSeconds: 120,
        durationM2SecondsSquared: 2000 * 320,
        durationSuccessComomentSeconds: 900 * (96 - 99.575)
      }
    }
  ];

  for (const { name, stats } of scenarios) {
    const calibrated = calibrateFromStats(stats, 120);
    assert.ok(calibrated, name);
    const expectedP0 = stats.successes / stats.trials;
    const reconstructed = clearProbability(1, 120, calibrated.drift, calibrated.sigma, calibrated.deathHazard);
    assert.ok(
      Math.abs(reconstructed - expectedP0) < 1e-4,
      `${name}: reconstructed ${reconstructed} != expected ${expectedP0}`
    );
  }
});

test("实时战斗概率对怪物剩余血量与剩余时间严格单调，且重开策略不劣于不重开基线", () => {
  clearCache();
  const stats = {
    trials: 2500,
    successes: 1125,
    failedByDeath: 0,
    failedByTimeout: 1375,
    totalSpentSeconds: 1125 * 103 + 1375 * 120,
    minElapsedSeconds: 76,
    maxElapsedSeconds: 120,
    durationM2SecondsSquared: 2500 * 110,
    durationSuccessComomentSeconds: 1125 * (103 - 112.35)
  };
  const model = solveCombatRestart(stats, { duration: 120, restart: 3, retry: 1 });
  assert.ok(model);
  assert.ok(model.fresh <= model.baseline + 1e-6, `fresh ${model.fresh} > baseline ${model.baseline}`);

  // Monotonic in monster HP at fixed remaining time.
  const lowHp = model.evaluate({ remainingHpRatio: 0.4, remainingSeconds: 70, elapsedSeconds: 50 });
  const midHp = model.evaluate({ remainingHpRatio: 0.65, remainingSeconds: 70, elapsedSeconds: 50 });
  const highHp = model.evaluate({ remainingHpRatio: 0.88, remainingSeconds: 70, elapsedSeconds: 50 });
  assert.ok(lowHp.liveChance > midHp.liveChance && midHp.liveChance > highHp.liveChance);

  // Ahead of pace continues; far behind pace recommends restart with positive saving.
  assert.equal(lowHp.decision, "continue");
  assert.equal(highHp.decision, "restart");
  assert.ok(highHp.liveChance < highHp.freshChance);
  assert.ok(highHp.saving > 2);

  // Monotonic in remaining time at fixed HP.
  const shortTime = model.evaluate({ remainingHpRatio: 0.5, remainingSeconds: 30, elapsedSeconds: 90 });
  const longTime = model.evaluate({ remainingHpRatio: 0.5, remainingSeconds: 80, elapsedSeconds: 40 });
  assert.ok(longTime.liveChance > shortTime.liveChance);
});

test("开局 8 秒宽限期、击杀完成、角色阵亡与全胜/零胜边界正确处理", () => {
  clearCache();
  const stats = {
    trials: 1000,
    successes: 400,
    failedByDeath: 0,
    failedByTimeout: 600,
    totalSpentSeconds: 400 * 105 + 600 * 120,
    minElapsedSeconds: 80,
    maxElapsedSeconds: 120
  };
  const model = solveCombatRestart(stats, { duration: 120, restart: 3, retry: 1 });

  // Warmup guard: even at 100% HP after 5 seconds, do not recommend restart yet.
  const warmup = model.evaluate({ remainingHpRatio: 1, remainingSeconds: 115, elapsedSeconds: 5 });
  assert.equal(warmup.decision, "warmup");

  // Monster dead -> done.
  const done = model.evaluate({ remainingHpRatio: 0, remainingSeconds: 40, elapsedSeconds: 80 });
  assert.equal(done.decision, "done");
  assert.equal(done.liveChance, 1);

  // Player dead -> ended.
  const dead = model.evaluate({ remainingHpRatio: 0.3, remainingSeconds: 40, elapsedSeconds: 80, playerHpRatio: 0 });
  assert.equal(dead.decision, "ended");
  assert.equal(dead.liveChance, 0);

  // Zero-win room -> unavailable, no bogus restart savings.
  const zeroModel = solveCombatRestart(
    { trials: 500, successes: 0, failedByDeath: 0, failedByTimeout: 500, totalSpentSeconds: 60000 },
    { duration: 120, restart: 3, retry: 1 }
  );
  const zeroEval = zeroModel.evaluate({ remainingHpRatio: 0.8, remainingSeconds: 60, elapsedSeconds: 60 });
  assert.equal(zeroEval.decision, "unavailable");
  assert.equal(zeroEval.liveChance, 0);

  // 100%-win room: normal fight continues; severely stalled fight drops chance and recommends restart.
  const fullWinModel = solveCombatRestart(
    {
      trials: 500,
      successes: 500,
      failedByDeath: 0,
      failedByTimeout: 0,
      totalSpentSeconds: 500 * 55,
      minElapsedSeconds: 42,
      maxElapsedSeconds: 72
    },
    { duration: 120, restart: 3, retry: 1 }
  );
  const normal = fullWinModel.evaluate({ remainingHpRatio: 0.5, remainingSeconds: 90, elapsedSeconds: 30 });
  assert.equal(normal.decision, "continue");
  assert.ok(normal.liveChance > 0.99);
  const stalled = fullWinModel.evaluate({ remainingHpRatio: 0.92, remainingSeconds: 20, elapsedSeconds: 100 });
  assert.ok(stalled.liveChance < 0.05);
  assert.equal(stalled.decision, "restart");
});

test("两方程校准联立 P(1,L)=p0 与 E[T|胜]=胜场均值，并从合成布朗运动样本恢复 (drift, sigma)", () => {
  clearCache();
  // 1) Exact moment recovery including reviewer case (p=0.55, meanWin=81.5s, mixed hazard).
  const reviewerStats = {
    trials: 400,
    successes: 220,
    failedByDeath: 20,
    failedByTimeout: 160,
    totalSpentSeconds: 220 * 81.5 + 20 * 60 + 160 * 120,
    minElapsedSeconds: 40,
    maxElapsedSeconds: 120,
    durationM2SecondsSquared: 400 * 625,
    durationSuccessComomentSeconds: 220 * (81.5 - (220 * 81.5 + 20 * 60 + 160 * 120) / 400)
  };
  const reviewerCal = calibrateFromStats(reviewerStats, 120);
  const reviewerCheck = clearMoments(1, 120, reviewerCal.drift, reviewerCal.sigma, reviewerCal.deathHazard);
  assert.ok(Math.abs(reviewerCheck.probability - 0.55) < 1e-6);
  assert.ok(Math.abs(reviewerCheck.meanWinSeconds - 81.5) < 1e-3);

  // 2) Synthetic Brownian motion Monte Carlo (exact Inverse Gaussian first-passage sampling) recovery.
  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function sampleStandardNormal(rng) {
    const u1 = Math.max(1e-12, rng());
    const u2 = rng();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }
  // Michael-Schucany-Haas exact Inverse Gaussian sampler for IG(mean = 1/mu, shape = 1/sigma^2).
  function sampleInverseGaussian(mu, sigma, rng) {
    const mean = 1 / mu;
    const shape = 1 / (sigma * sigma);
    const z = sampleStandardNormal(rng);
    const y = z * z;
    const x =
      mean +
      (mean * mean * y) / (2 * shape) -
      (mean / (2 * shape)) * Math.sqrt(4 * mean * shape * y + mean * mean * y * y);
    const u = rng();
    return u <= mean / (mean + x) ? x : (mean * mean) / x;
  }

  for (const { seed, trueDrift, trueSigma, trueHazard } of [
    { seed: 20261213, trueDrift: 0.0085, trueSigma: 0.035, trueHazard: 0 },
    { seed: 20261214, trueDrift: 0.011, trueSigma: 0.04, trueHazard: 0.0025 }
  ]) {
    const rng = mulberry32(seed);
    const trials = 16000;
    let successes = 0;
    let failedByDeath = 0;
    let failedByTimeout = 0;
    let totalSpentSeconds = 0;
    let winSpentSeconds = 0;
    let minElapsedSeconds = 120;
    let maxElapsedSeconds = 0;
    const durations = new Float64Array(trials);
    for (let i = 0; i < trials; i++) {
      const hitTime = sampleInverseGaussian(trueDrift, trueSigma, rng);
      const deathTime = trueHazard > 0 ? -Math.log(Math.max(1e-12, rng())) / trueHazard : Infinity;
      let t;
      if (hitTime <= 120 && hitTime < deathTime) {
        t = hitTime;
        successes += 1;
        winSpentSeconds += t;
      } else if (deathTime <= 120) {
        t = deathTime;
        failedByDeath += 1;
      } else {
        t = 120;
        failedByTimeout += 1;
      }
      durations[i] = t;
      totalSpentSeconds += t;
      if (t < minElapsedSeconds) minElapsedSeconds = t;
      if (t > maxElapsedSeconds) maxElapsedSeconds = t;
    }
    const meanSpent = totalSpentSeconds / trials;
    let m2 = 0;
    for (let i = 0; i < trials; i++) {
      const d = durations[i] - meanSpent;
      m2 += d * d;
    }
    const comoment = winSpentSeconds - successes * meanSpent;
    const cal = calibrateFromStats(
      {
        trials,
        successes,
        failedByDeath,
        failedByTimeout,
        totalSpentSeconds,
        minElapsedSeconds,
        maxElapsedSeconds,
        durationM2SecondsSquared: m2,
        durationSuccessComomentSeconds: comoment
      },
      120
    );
    assert.ok(cal);
    assert.ok(Math.abs(cal.drift - trueDrift) / trueDrift < 0.04, `drift ${cal.drift} vs true ${trueDrift}`);
    assert.ok(Math.abs(cal.sigma - trueSigma) / trueSigma < 0.05, `sigma ${cal.sigma} vs true ${trueSigma}`);
    const check = clearMoments(1, 120, cal.drift, cal.sigma, cal.deathHazard);
    assert.ok(Math.abs(check.probability - successes / trials) < 1e-5);
    assert.ok(Math.abs(check.meanWinSeconds - winSpentSeconds / successes) < 1e-2);
  }
});

test("先验门槛拒绝伪造统计量与低场数抑制、Wilson上限<1%抑制、死亡主导房与树精降级、C=5s", () => {
  clearCache();
  // Fabricated summary without real trials/totalSpentSeconds must be rejected.
  assert.equal(calibrateFromStats({ clearChance: 0.5, expectedSecondsPerClear: 200 }, 120), null);
  assert.equal(calibrateFromStats({ trials: 0, successes: 0, totalSpentSeconds: 0 }, 120), null);
  assert.equal(calibrateFromStats({ trials: 250, successes: 100 }, 120), null);

  // Low trials (< 200): computes win rate, flags lowConfidence, never recommends restart.
  const lowStats = {
    trials: 80,
    successes: 40,
    failedByDeath: 0,
    failedByTimeout: 40,
    totalSpentSeconds: 40 * 100 + 40 * 120,
    minElapsedSeconds: 75,
    maxElapsedSeconds: 120,
    durationSuccessComomentSeconds: 40 * (100 - 110)
  };
  assert.equal(MIN_PRIOR_TRIALS, 200);
  const lowModel = solveCombatRestart(lowStats, { duration: 120, restart: 5, retry: 1 });
  const lowEval = lowModel.evaluate({ remainingHpRatio: 0.92, remainingSeconds: 60, elapsedSeconds: 60 });
  assert.equal(lowEval.lowConfidence, true);
  assert.equal(lowEval.suppressedReason, "low_confidence");
  assert.equal(lowEval.decision, "continue");
  assert.ok(Number.isFinite(lowEval.liveChance));

  // Wilson upper bound < 1%: fresh room too hopeless to restart.
  assert.ok(wilsonUpper(1, 1000) < 0.01);
  const hopelessModel = solveCombatRestart(
    { trials: 1000, successes: 1, failedByDeath: 0, failedByTimeout: 999, totalSpentSeconds: 119980 },
    { duration: 120, restart: 5, retry: 1 }
  );
  const hopelessEval = hopelessModel.evaluate({ remainingHpRatio: 0.95, remainingSeconds: 60, elapsedSeconds: 60 });
  assert.equal(hopelessEval.decision, "unavailable");

  // Death-dominated room (failedByDeath > failedByTimeout): shows live win rate, suppresses restart.
  const deathStats = {
    trials: 400,
    successes: 200,
    failedByDeath: 160,
    failedByTimeout: 40,
    totalSpentSeconds: 200 * 60 + 160 * 40 + 40 * 120,
    minElapsedSeconds: 25,
    maxElapsedSeconds: 120,
    durationSuccessComomentSeconds: 200 * (60 - 58)
  };
  const deathModel = solveCombatRestart(deathStats, { duration: 120, restart: 5, retry: 1 });
  const deathEval = deathModel.evaluate({ remainingHpRatio: 0.95, remainingSeconds: 40, elapsedSeconds: 80 });
  assert.equal(deathEval.dominantFailure, "death");
  assert.equal(deathEval.suppressedReason, "death_dominated");
  assert.equal(deathEval.decision, "continue");
  assert.ok(Number.isFinite(deathEval.liveChance));

  // Dryad room: suppresses normal restart, allows timeout-certain (liveChance < 1% AND pessimisticSaving > 5s).
  const timeoutStats = {
    trials: 2500,
    successes: 1125,
    failedByDeath: 0,
    failedByTimeout: 1375,
    totalSpentSeconds: 1125 * 103 + 1375 * 120,
    minElapsedSeconds: 76,
    maxElapsedSeconds: 120,
    durationM2SecondsSquared: 2500 * 110,
    durationSuccessComomentSeconds: 1125 * (103 - 112.35)
  };
  const modelC5 = solveCombatRestart(timeoutStats, { duration: 120, restart: 5, retry: 1 });
  const modelC3 = solveCombatRestart(timeoutStats, { duration: 120, restart: 3, retry: 1 });
  // C=5s reduces saving vs C=3s on hopeless late-fight states by 2s (10+1-5=6s vs 10+1-3=8s).
  const lateC5 = modelC5.evaluate({ remainingHpRatio: 0.98, remainingSeconds: 10, elapsedSeconds: 110 });
  const lateC3 = modelC3.evaluate({ remainingHpRatio: 0.98, remainingSeconds: 10, elapsedSeconds: 110 });
  assert.ok(Math.abs(lateC5.saving - 6) < 0.2, `expected ~6s saving with C=5s, got ${lateC5.saving}`);
  assert.ok(Math.abs(lateC3.saving - 8) < 0.2, `expected ~8s saving with C=3s, got ${lateC3.saving}`);
  // Unified one-step continuation is distinct from commitSeconds.
  assert.ok(lateC5.commitSeconds > lateC5.continueSeconds);
  assert.ok(lateC5.pessimisticSaving <= lateC5.saving + 1e-6);

  const dryadNormal = modelC5.evaluate({
    remainingHpRatio: 0.84,
    remainingSeconds: 70,
    elapsedSeconds: 50,
    monsterHrid: "/monsters/dryad"
  });
  assert.equal(dryadNormal.isDryad, true);
  assert.ok(dryadNormal.liveChance >= 0.01);
  assert.equal(dryadNormal.suppressedReason, "dryad_heal");
  assert.equal(dryadNormal.decision, "continue");

  const dryadCertain = modelC5.evaluate({
    remainingHpRatio: 0.96,
    remainingSeconds: 20,
    elapsedSeconds: 100,
    monsterHrid: "/monsters/dryad"
  });
  assert.equal(dryadCertain.isDryad, true);
  assert.equal(dryadCertain.isTimeoutCertain, true);
  assert.equal(dryadCertain.suppressedReason, "");
  assert.equal(dryadCertain.decision, "restart");

  // Dryad timeout-certain near end (pessimisticSaving = 3s <= 5s) must NOT trigger restart.
  const dryadTooLate = modelC5.evaluate({
    remainingHpRatio: 0.98,
    remainingSeconds: 7,
    elapsedSeconds: 113,
    monsterHrid: "/monsters/dryad"
  });
  assert.equal(dryadTooLate.isTimeoutCertain, true);
  assert.ok(dryadTooLate.pessimisticSaving <= 5);
  assert.equal(dryadTooLate.decision, "continue");
});

test("迟滞（进 >5s / 出 <2s）与连续 2 次（≥1s）确认状态机", () => {
  clearCache();
  const stats = {
    trials: 2500,
    successes: 1125,
    failedByDeath: 0,
    failedByTimeout: 1375,
    totalSpentSeconds: 1125 * 103 + 1375 * 120,
    minElapsedSeconds: 76,
    maxElapsedSeconds: 120,
    durationM2SecondsSquared: 2500 * 110,
    durationSuccessComomentSeconds: 1125 * (103 - 112.35)
  };
  const model = solveCombatRestart(stats, { duration: 120, restart: 5, retry: 1 });
  const gate = createRestartGate();
  const key = "b1|0,0|/monsters/shadow_archer";

  // 1) Qualifying state (rem=10s, saving~6s > 5s): first eval enters confirming only.
  const strong = model.evaluate({ remainingHpRatio: 0.98, remainingSeconds: 10, elapsedSeconds: 110 });
  assert.equal(strong.qualifiesRestart, true);
  const step1 = applyRestartGate(gate, strong, 10000, key);
  assert.equal(step1.decision, "continue");
  assert.equal(step1.confirming, true);

  // 2) Second eval only 500ms later (< 1s): still must not trigger.
  const step2 = applyRestartGate(gate, strong, 10500, key);
  assert.equal(step2.decision, "continue");
  assert.equal(step2.confirming, true);

  // 3) Eval at >= 1000ms after first: confirms restart!
  const step3 = applyRestartGate(gate, strong, 11000, key);
  assert.equal(step3.decision, "restart");
  assert.equal(step3.confirming, false);

  // 4) Hysteresis band (rem=7s -> saving~3s, between 2s and 5s): stays active while already active.
  const band = model.evaluate({ remainingHpRatio: 0.98, remainingSeconds: 7, elapsedSeconds: 113 });
  assert.equal(band.qualifiesRestart, false);
  assert.equal(band.staysRestart, true);
  const step4 = applyRestartGate(gate, band, 12000, key);
  assert.equal(step4.decision, "restart");

  // 5) Drop below 2s (rem=5.5s -> saving~1.5s < 2s): withdraws!
  const exit = model.evaluate({ remainingHpRatio: 0.98, remainingSeconds: 5.5, elapsedSeconds: 114.5 });
  assert.equal(exit.staysRestart, false);
  const step5 = applyRestartGate(gate, exit, 13000, key);
  assert.equal(step5.decision, "continue");

  // 6) Once withdrawn, hysteresis band (3s) cannot re-enter; must re-qualify > 5s for >= 1s.
  const step6 = applyRestartGate(gate, band, 14000, key);
  assert.equal(step6.decision, "continue");
  const step7 = applyRestartGate(gate, strong, 15000, key);
  assert.equal(step7.decision, "continue");
  assert.equal(step7.confirming, true);
  const step8 = applyRestartGate(gate, strong, 16000, key);
  assert.equal(step8.decision, "restart");

  // 7) One-step boundary hysteresis: while already active and full-room saving is still high (>= 2s),
  // a brief crit dipping oneStepSaving slightly below 0 (within -0.75s tolerance) must not flicker off.
  let boundary = null;
  for (let hp = 0.5; hp <= 0.95; hp += 0.005) {
    const ev = model.evaluate({ remainingHpRatio: hp, remainingSeconds: 70, elapsedSeconds: 50 });
    if (ev.oneStepSaving < 0 && ev.oneStepSaving >= -0.75 && ev.saving >= 2 && ev.liveChance < ev.freshChance - 0.005) {
      boundary = ev;
      break;
    }
  }
  assert.ok(boundary, "expected a high-saving state near the one-step boundary");
  assert.equal(boundary.qualifiesRestart, false);
  assert.equal(boundary.staysRestart, true);
  const step9 = applyRestartGate(gate, boundary, 17000, key);
  assert.equal(step9.decision, "restart");
});

test("原解析兜底 4 项数学缺陷修复：全胜房无 t=0 断崖、纯死亡房无偏校准、近边界利用二阶矩", () => {
  clearCache();
  // 1) All-win room (400/400 wins, meanWin=112s, std=6s): previously dropped to 90.58% at t=0.
  const allWinLate = {
    trials: 400,
    successes: 400,
    failedByDeath: 0,
    failedByTimeout: 0,
    totalSpentSeconds: 400 * 112,
    minElapsedSeconds: 95,
    maxElapsedSeconds: 119.5,
    durationM2SecondsSquared: 400 * 36,
    durationSuccessComomentSeconds: 0
  };
  const calAllWin = calibrateFromStats(allWinLate, 120);
  assert.ok(calAllWin);
  const p0AllWin = clearProbability(1, 120, calAllWin.drift, calAllWin.sigma, calAllWin.deathHazard);
  assert.ok(p0AllWin >= 0.995, `all-win t=0 cliff drop not fixed: got ${p0AllWin}`);

  // 2) Pure death-only room (16,000 ideal Brownian samples): recovers unbiased drift, deathHazard & P(1,120).
  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function sampleNormal(rng) {
    return Math.sqrt(-2 * Math.log(Math.max(1e-12, rng()))) * Math.cos(2 * Math.PI * rng());
  }
  function sampleIG(mu, sigma, rng) {
    const mean = 1 / mu;
    const shape = 1 / (sigma * sigma);
    const y = sampleNormal(rng) ** 2;
    const x =
      mean +
      (mean * mean * y) / (2 * shape) -
      (mean / (2 * shape)) * Math.sqrt(4 * mean * shape * y + mean * mean * y * y);
    return rng() <= mean / (mean + x) ? x : (mean * mean) / x;
  }

  const rng = mulberry32(20261220);
  const trueDrift = 0.025;
  const trueSigma = 0.06;
  const trueHazard = 0.014;
  const N = 16000;
  let successes = 0;
  let failedByDeath = 0;
  let failedByTimeout = 0;
  let totalSpent = 0;
  let winSpent = 0;
  let minT = 120;
  let maxT = 0;
  const durs = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const hit = sampleIG(trueDrift, trueSigma, rng);
    const death = -Math.log(Math.max(1e-12, rng())) / trueHazard;
    let t;
    if (hit <= 120 && hit < death) {
      t = hit;
      successes += 1;
      winSpent += t;
    } else if (death <= 120) {
      t = death;
      failedByDeath += 1;
    } else {
      t = 120;
      failedByTimeout += 1;
    }
    durs[i] = t;
    totalSpent += t;
    if (t < minT) minT = t;
    if (t > maxT) maxT = t;
  }
  const meanSpent = totalSpent / N;
  let m2 = 0;
  for (let i = 0; i < N; i++) m2 += (durs[i] - meanSpent) ** 2;
  const deathOnlyCal = calibrateFromStats(
    {
      trials: N,
      successes,
      failedByDeath,
      failedByTimeout,
      totalSpentSeconds: totalSpent,
      minElapsedSeconds: minT,
      maxElapsedSeconds: maxT,
      durationM2SecondsSquared: m2,
      durationSuccessComomentSeconds: winSpent - successes * meanSpent
    },
    120
  );
  assert.ok(deathOnlyCal);
  const p0Death = clearProbability(1, 120, deathOnlyCal.drift, deathOnlyCal.sigma, deathOnlyCal.deathHazard);
  assert.ok(Math.abs(p0Death - successes / N) < 0.005, `p0=${p0Death} vs emp=${successes / N}`);
  assert.ok(Math.abs(deathOnlyCal.drift - trueDrift) / trueDrift < 0.08, `drift=${deathOnlyCal.drift} vs ${trueDrift}`);
  assert.ok(
    Math.abs(deathOnlyCal.deathHazard - trueHazard) / trueHazard < 0.08,
    `hazard=${deathOnlyCal.deathHazard} vs ${trueHazard}`
  );

  // 3) Near-boundary high-win timeout room utilizes durationM2SecondsSquared without volatility distortion.
  const highWinStats = {
    trials: 2000,
    successes: 1960,
    failedByDeath: 0,
    failedByTimeout: 40,
    totalSpentSeconds: 1960 * 92 + 40 * 120,
    minElapsedSeconds: 65,
    maxElapsedSeconds: 120,
    durationM2SecondsSquared: 2000 * 144,
    durationSuccessComomentSeconds: 1960 * (92 - (1960 * 92 + 40 * 120) / 2000)
  };
  const highWinCal = calibrateFromStats(highWinStats, 120);
  assert.ok(highWinCal);
  const highCheck = clearMoments(1, 120, highWinCal.drift, highWinCal.sigma, highWinCal.deathHazard);
  assert.ok(Math.abs(highCheck.probability - 0.98) < 1e-4, `p=${highCheck.probability}`);
  assert.ok(Math.abs(highCheck.meanWinSeconds - 92) < 0.2, `meanWin=${highCheck.meanWinSeconds}`);
});

test("WASM 续算更新理论决策：精确公式、解除死亡主导房/树精房限制、保留安全护栏与追踪完整度置信界", () => {
  clearCache();
  // Death-dominated room baseline (previously suppressed under 1D Brownian fallback).
  const deathBaseline = {
    trials: 400,
    successes: 240,
    failedByDeath: 160,
    failedByTimeout: 0,
    totalSpentSeconds: 240 * 50 + 160 * 35,
    minElapsedSeconds: 20,
    maxElapsedSeconds: 85,
    durationM2SecondsSquared: 400 * 140,
    durationSuccessComomentSeconds: 240 * (50 - (240 * 50 + 160 * 35) / 400)
  };
  const resumePoor = {
    trials: 4000,
    completedTrials: 4000,
    successes: 200,
    failedByDeath: 3800,
    failedByTimeout: 0,
    clearChance: 0.05,
    deathRate: 0.95,
    timeoutRate: 0,
    elapsedSeconds: 25,
    meanRemainingSpentSeconds: 22,
    meanWinRemainingSeconds: 30,
    remainingM2SecondsSquared: 4000 * 16
  };
  const resDeath = evaluateResumedCombatState(deathBaseline, resumePoor, {
    duration: 120,
    restart: 5,
    retry: 1,
    remainingHpRatio: 0.65,
    playerHpRatio: 0.15,
    elapsedSeconds: 25,
    remainingSeconds: 95,
    monsterHrid: "/monsters/shadow_archer",
    trackingCompleteness: "full"
  });
  assert.equal(resDeath.engineMode, "wasm-resume");
  assert.equal(resDeath.dominantFailure, "death");
  assert.equal(resDeath.suppressedReason, "");
  assert.equal(resDeath.decision, "restart");
  // Verify exact renewal formula: commitSeconds = meanRemSpent + (1 - liveChance) * (retry + fresh).
  const fresh = resDeath.restartSeconds - 5;
  const expectedCommit = 22 + (1 - 0.05) * (1 + fresh);
  assert.ok(Math.abs(resDeath.commitSeconds - expectedCommit) < 1e-9);
  assert.ok(Math.abs(resDeath.saving - (expectedCommit - resDeath.restartSeconds)) < 1e-9);

  // Dryad room is also unlocked under WASM resume (even when liveChance >= 1%).
  const resumeDryad = {
    ...resumePoor,
    successes: 600,
    failedByDeath: 0,
    failedByTimeout: 3400,
    clearChance: 0.15,
    deathRate: 0,
    timeoutRate: 0.85,
    meanRemainingSpentSeconds: 70
  };
  const resDryad = evaluateResumedCombatState(deathBaseline, resumeDryad, {
    duration: 120,
    restart: 5,
    retry: 1,
    remainingHpRatio: 0.72,
    playerHpRatio: 0.9,
    elapsedSeconds: 30,
    remainingSeconds: 90,
    monsterHrid: "/monsters/dryad",
    trackingCompleteness: "full"
  });
  assert.equal(resDryad.isDryad, true);
  assert.equal(resDryad.suppressedReason, "");
  assert.equal(resDryad.decision, "restart");

  // Partial tracking uses a stricter conservative z-bound than full tracking.
  const resPartial = evaluateResumedCombatState(deathBaseline, resumeDryad, {
    duration: 120,
    restart: 5,
    retry: 1,
    remainingHpRatio: 0.72,
    playerHpRatio: 0.9,
    elapsedSeconds: 30,
    remainingSeconds: 90,
    monsterHrid: "/monsters/dryad",
    trackingCompleteness: "partial"
  });
  assert.equal(resPartial.confidenceLevel, "partial");
  assert.ok(resPartial.pessimisticSaving < resDryad.pessimisticSaving);

  // Guardrails still hold: 8s warmup, low baseline trials (<200), Wilson < 1%.
  const warmup = evaluateResumedCombatState(deathBaseline, resumePoor, {
    duration: 120,
    restart: 5,
    retry: 1,
    remainingHpRatio: 0.9,
    playerHpRatio: 0.2,
    elapsedSeconds: 5,
    remainingSeconds: 115,
    trackingCompleteness: "full"
  });
  assert.equal(warmup.decision, "warmup");

  const lowTrials = evaluateResumedCombatState(
    { ...deathBaseline, trials: 100, successes: 60, failedByDeath: 40, totalSpentSeconds: 4400 },
    resumePoor,
    {
      duration: 120,
      restart: 5,
      retry: 1,
      remainingHpRatio: 0.65,
      playerHpRatio: 0.15,
      elapsedSeconds: 25,
      remainingSeconds: 95,
      trackingCompleteness: "full"
    }
  );
  assert.equal(lowTrials.lowConfidence, true);
  assert.equal(lowTrials.suppressedReason, "low_confidence");
  assert.equal(lowTrials.decision, "continue");

  const hopeless = evaluateResumedCombatState(
    { trials: 1000, successes: 1, failedByDeath: 999, failedByTimeout: 0, totalSpentSeconds: 50000 },
    resumePoor,
    {
      duration: 120,
      restart: 5,
      retry: 1,
      remainingHpRatio: 0.9,
      playerHpRatio: 0.2,
      elapsedSeconds: 25,
      remainingSeconds: 95
    }
  );
  assert.equal(hopeless.decision, "unavailable");

  // Confirm gate works seamlessly with resumed evaluation.
  const gate = createRestartGate();
  const g1 = applyRestartGate(gate, resDeath, 10000, "b1|0,0");
  assert.equal(g1.decision, "continue");
  assert.equal(g1.confirming, true);
  const g2 = applyRestartGate(gate, resDeath, 11000, "b1|0,0");
  assert.equal(g2.decision, "restart");
});
