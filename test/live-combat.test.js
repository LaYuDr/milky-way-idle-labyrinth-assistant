const test = require("node:test");
const assert = require("node:assert/strict");
const {
  MIN_PRIOR_TRIALS,
  normalCdf,
  wilsonUpper,
  isDryadMonsterHrid,
  extractBaselineCombatStats,
  computeFreshExpectedSeconds,
  evaluateCombatBaselineState,
  evaluateResumedCombatState,
  createRestartGate,
  resetRestartGate,
  applyRestartGate,
  clearRestartCache
} = require("../src/engine/restart-model.js");

test("正态分布 CDF 与树精识别在极端参数下数值稳定", () => {
  assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-7);
  assert.ok(Math.abs(normalCdf(1.9599639845) - 0.975) < 1e-5);
  assert.ok(Math.abs(normalCdf(-1.9599639845) - 0.025) < 1e-5);
  assert.equal(normalCdf(-40), 0);
  assert.equal(normalCdf(40), 1);
  assert.equal(normalCdf(Infinity), 1);
  assert.equal(normalCdf(-Infinity), 0);
  assert.equal(normalCdf(NaN), 0);

  assert.equal(isDryadMonsterHrid("/monsters/dryad"), true);
  assert.equal(isDryadMonsterHrid("dryad"), true);
  assert.equal(isDryadMonsterHrid("/monsters/shadow_archer"), false);
  assert.equal(isDryadMonsterHrid(""), false);
});

test("先验统计提取拒绝伪造摘要并精确计算更新理论新局不动点", () => {
  clearRestartCache();
  // Fabricated summaries without real trials/totalSpentSeconds must be rejected.
  assert.equal(extractBaselineCombatStats({ clearChance: 0.5, expectedSecondsPerClear: 200 }), null);
  assert.equal(extractBaselineCombatStats({ trials: 0, successes: 0, totalSpentSeconds: 0 }), null);
  assert.equal(extractBaselineCombatStats({ trials: 250, successes: 100 }), null);
  assert.equal(extractBaselineCombatStats({ trials: 100, successes: 120, totalSpentSeconds: 5000 }), null);
  assert.equal(extractBaselineCombatStats(null), null);

  const timeoutStats = extractBaselineCombatStats({
    trials: 2500,
    successes: 1250,
    failedByDeath: 0,
    failedByTimeout: 1250,
    totalSpentSeconds: 1250 * 102 + 1250 * 120,
    minElapsedSeconds: 74,
    maxElapsedSeconds: 120,
    durationM2SecondsSquared: 2500 * 120,
    durationSuccessComomentSeconds: 1250 * (102 - 111)
  });
  assert.equal(timeoutStats.clearChance, 0.5);
  assert.equal(timeoutStats.dominantFailure, "timeout");
  assert.ok(Math.abs(timeoutStats.meanSpentSeconds - 111) < 1e-9);
  // Renewal fixed point: fresh = (meanSpent + (1 - p) * retry) / p = (111 + 0.5 * 1) / 0.5 = 223.
  const fresh = computeFreshExpectedSeconds(timeoutStats, 1);
  assert.ok(Math.abs(fresh - 223) < 1e-9);
  // At t=0: commitSeconds = meanSpent + (1 - p) * (retry + fresh) === fresh.
  const t0Commit = timeoutStats.meanSpentSeconds + (1 - timeoutStats.clearChance) * (1 + fresh);
  assert.ok(Math.abs(t0Commit - fresh) < 1e-9);

  const deathStats = extractBaselineCombatStats({
    trials: 400,
    successes: 200,
    failedByDeath: 160,
    failedByTimeout: 40,
    totalSpentSeconds: 200 * 60 + 160 * 40 + 40 * 120
  });
  assert.equal(deathStats.dominantFailure, "death");

  const zeroWin = extractBaselineCombatStats({
    trials: 500,
    successes: 0,
    failedByDeath: 0,
    failedByTimeout: 500,
    totalSpentSeconds: 60000
  });
  assert.equal(computeFreshExpectedSeconds(zeroWin, 1), Infinity);
});

test("轻量解析基线单调、开局零断崖并完整保留宽限期/低样本/Wilson/死亡/树精护栏", () => {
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
  const opts = { duration: 120, restart: 5, retry: 1 };

  // t=0, HP=100% preserves exact freshChance without cliff drop (including 100%-win late-clearing room).
  const t0 = evaluateCombatBaselineState(
    timeoutStats,
    { remainingHpRatio: 1, remainingSeconds: 120, elapsedSeconds: 0 },
    opts
  );
  assert.equal(t0.engineMode, "baseline-analytic");
  assert.equal(t0.liveChance, 1125 / 2500);
  assert.equal(t0.decision, "warmup");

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
  const allWinT0 = evaluateCombatBaselineState(
    allWinLate,
    { remainingHpRatio: 1, remainingSeconds: 120, elapsedSeconds: 0 },
    opts
  );
  assert.equal(allWinT0.liveChance, 1);

  // Monotonic in monster HP at fixed remaining time.
  const lowHp = evaluateCombatBaselineState(
    timeoutStats,
    { remainingHpRatio: 0.4, remainingSeconds: 70, elapsedSeconds: 50 },
    opts
  );
  const midHp = evaluateCombatBaselineState(
    timeoutStats,
    { remainingHpRatio: 0.65, remainingSeconds: 70, elapsedSeconds: 50 },
    opts
  );
  const highHp = evaluateCombatBaselineState(
    timeoutStats,
    { remainingHpRatio: 0.88, remainingSeconds: 70, elapsedSeconds: 50 },
    opts
  );
  assert.ok(lowHp.liveChance > midHp.liveChance && midHp.liveChance > highHp.liveChance);
  // First-frame analytic baseline never prematurely triggers restart before WASM resume takes over.
  assert.equal(highHp.qualifiesRestart, false);
  assert.equal(highHp.decision, "continue");

  // Monotonic in remaining time at fixed HP.
  const shortTime = evaluateCombatBaselineState(
    timeoutStats,
    { remainingHpRatio: 0.5, remainingSeconds: 30, elapsedSeconds: 90 },
    opts
  );
  const longTime = evaluateCombatBaselineState(
    timeoutStats,
    { remainingHpRatio: 0.5, remainingSeconds: 80, elapsedSeconds: 40 },
    opts
  );
  assert.ok(longTime.liveChance > shortTime.liveChance);

  // Boundary states: warmup (<8s), monster dead (done), player dead (ended), zero-win / Wilson <1% (unavailable).
  const warmup = evaluateCombatBaselineState(
    timeoutStats,
    { remainingHpRatio: 1, remainingSeconds: 115, elapsedSeconds: 5 },
    opts
  );
  assert.equal(warmup.decision, "warmup");

  const done = evaluateCombatBaselineState(
    timeoutStats,
    { remainingHpRatio: 0, remainingSeconds: 40, elapsedSeconds: 80 },
    opts
  );
  assert.equal(done.decision, "done");
  assert.equal(done.liveChance, 1);

  const dead = evaluateCombatBaselineState(
    timeoutStats,
    { remainingHpRatio: 0.3, remainingSeconds: 40, elapsedSeconds: 80, playerHpRatio: 0 },
    opts
  );
  assert.equal(dead.decision, "ended");
  assert.equal(dead.liveChance, 0);

  assert.ok(wilsonUpper(1, 1000) < 0.01);
  const hopeless = evaluateCombatBaselineState(
    { trials: 1000, successes: 1, failedByDeath: 0, failedByTimeout: 999, totalSpentSeconds: 119980 },
    { remainingHpRatio: 0.95, remainingSeconds: 60, elapsedSeconds: 60 },
    opts
  );
  assert.equal(hopeless.decision, "unavailable");
  assert.equal(hopeless.suppressedReason, "fresh_too_low");

  const noTiming = evaluateCombatBaselineState(
    timeoutStats,
    { remainingHpRatio: 0.8, remainingSeconds: 60, elapsedSeconds: 60 },
    { duration: 120 }
  );
  assert.equal(noTiming.decision, "unavailable");
  assert.equal(noTiming.suppressedReason, "no_timing");

  // Guardrails: low trials (<200), death-dominated room, Dryad heal vs timeout-certain.
  assert.equal(MIN_PRIOR_TRIALS, 200);
  const lowTrials = evaluateCombatBaselineState(
    { trials: 80, successes: 40, failedByDeath: 0, failedByTimeout: 40, totalSpentSeconds: 40 * 100 + 40 * 120 },
    { remainingHpRatio: 0.92, remainingSeconds: 60, elapsedSeconds: 60 },
    opts
  );
  assert.equal(lowTrials.lowConfidence, true);
  assert.equal(lowTrials.suppressedReason, "low_confidence");
  assert.equal(lowTrials.decision, "continue");

  const deathEval = evaluateCombatBaselineState(
    {
      trials: 400,
      successes: 200,
      failedByDeath: 160,
      failedByTimeout: 40,
      totalSpentSeconds: 200 * 60 + 160 * 40 + 40 * 120
    },
    { remainingHpRatio: 0.95, remainingSeconds: 40, elapsedSeconds: 80 },
    opts
  );
  assert.equal(deathEval.dominantFailure, "death");
  assert.equal(deathEval.suppressedReason, "death_dominated");

  const dryadNormal = evaluateCombatBaselineState(
    timeoutStats,
    { remainingHpRatio: 0.65, remainingSeconds: 70, elapsedSeconds: 50, monsterHrid: "/monsters/dryad" },
    opts
  );
  assert.equal(dryadNormal.isDryad, true);
  assert.ok(dryadNormal.liveChance >= 0.01);
  assert.equal(dryadNormal.suppressedReason, "dryad_heal");

  const dryadCertain = evaluateCombatBaselineState(
    timeoutStats,
    { remainingHpRatio: 0.96, remainingSeconds: 20, elapsedSeconds: 100, monsterHrid: "/monsters/dryad" },
    opts
  );
  assert.equal(dryadCertain.isDryad, true);
  assert.equal(dryadCertain.isTimeoutCertain, true);
  assert.equal(dryadCertain.suppressedReason, "");
});

test("WASM 续算更新理论决策：精确公式、C=5s 差值、解除死亡主导房/树精限制、保留安全护栏与追踪完整度置信界", () => {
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
  const resDeathC5 = evaluateResumedCombatState(deathBaseline, resumePoor, {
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
  const resDeathC3 = evaluateResumedCombatState(deathBaseline, resumePoor, {
    duration: 120,
    restart: 3,
    retry: 1,
    remainingHpRatio: 0.65,
    playerHpRatio: 0.15,
    elapsedSeconds: 25,
    remainingSeconds: 95,
    monsterHrid: "/monsters/shadow_archer",
    trackingCompleteness: "full"
  });
  assert.equal(resDeathC5.engineMode, "wasm-resume");
  assert.equal(resDeathC5.dominantFailure, "death");
  assert.equal(resDeathC5.suppressedReason, "");
  assert.equal(resDeathC5.decision, "restart");
  // Verify exact renewal formula: commitSeconds = meanRemSpent + (1 - liveChance) * (retry + fresh).
  const fresh = resDeathC5.restartSeconds - 5;
  const expectedCommit = 22 + (1 - 0.05) * (1 + fresh);
  assert.ok(Math.abs(resDeathC5.commitSeconds - expectedCommit) < 1e-9);
  assert.ok(Math.abs(resDeathC5.saving - (expectedCommit - resDeathC5.restartSeconds)) < 1e-9);
  assert.ok(Math.abs(resDeathC3.saving - resDeathC5.saving - 2) < 1e-9);
  assert.ok(resDeathC5.pessimisticSaving < resDeathC5.saving);

  // Dryad room is unlocked under WASM resume even when liveChance >= 1%.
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

  // Guardrails still hold: 8s warmup, low baseline trials (<200), Wilson < 1%, done, ended.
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
  assert.equal(hopeless.suppressedReason, "fresh_too_low");

  const done = evaluateResumedCombatState(deathBaseline, resumePoor, {
    duration: 120,
    restart: 5,
    retry: 1,
    remainingHpRatio: 0,
    playerHpRatio: 0.5,
    elapsedSeconds: 25,
    remainingSeconds: 95
  });
  assert.equal(done.decision, "done");
  assert.equal(done.liveChance, 1);

  const ended = evaluateResumedCombatState(deathBaseline, resumePoor, {
    duration: 120,
    restart: 5,
    retry: 1,
    remainingHpRatio: 0.5,
    playerHpRatio: 0,
    elapsedSeconds: 25,
    remainingSeconds: 95
  });
  assert.equal(ended.decision, "ended");
  assert.equal(ended.liveChance, 0);
});

test("迟滞（进 >5s / 出 <2s）与连续 2 次（≥1s）确认状态机", () => {
  const baseline = {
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
  const makeResumed = (remSec) =>
    evaluateResumedCombatState(
      baseline,
      {
        trials: 4000,
        completedTrials: 4000,
        successes: 0,
        failedByDeath: 0,
        failedByTimeout: 4000,
        clearChance: 0,
        deathRate: 0,
        timeoutRate: 1,
        elapsedSeconds: 120 - remSec,
        meanRemainingSpentSeconds: remSec,
        meanWinRemainingSeconds: remSec,
        remainingM2SecondsSquared: 0
      },
      {
        duration: 120,
        restart: 5,
        retry: 1,
        remainingHpRatio: 0.98,
        playerHpRatio: 1,
        elapsedSeconds: 120 - remSec,
        remainingSeconds: remSec,
        trackingCompleteness: "full"
      }
    );

  const gate = createRestartGate();
  const key = "b1|0,0|/monsters/shadow_archer";

  // 1) Qualifying state (rem=10s -> saving = 10 + 1 - 5 = 6s > 5s): first eval enters confirming only.
  const strong = makeResumed(10);
  assert.ok(Math.abs(strong.saving - 6) < 1e-9);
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

  // 4) Hysteresis band (rem=7s -> saving = 3s, between 2s and 5s): stays active while already active.
  const band = makeResumed(7);
  assert.ok(Math.abs(band.saving - 3) < 1e-9);
  assert.equal(band.qualifiesRestart, false);
  assert.equal(band.staysRestart, true);
  const step4 = applyRestartGate(gate, band, 12000, key);
  assert.equal(step4.decision, "restart");

  // 5) Drop below 2s (rem=5.5s -> saving = 1.5s < 2s): withdraws!
  const exit = makeResumed(5.5);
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

  // 7) Switching key resets active gate cleanly.
  const switched = applyRestartGate(gate, band, 17000, "b2|1,0|/monsters/shadow_archer");
  assert.equal(switched.decision, "continue");
  resetRestartGate(gate, "");
  assert.equal(gate.active, false);
  assert.equal(gate.confirmCount, 0);
});
