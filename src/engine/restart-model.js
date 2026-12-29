// 生活/强化实时最优重开 DP + 战斗 WASM 续算更新理论重开模型（无旧 60×50 二维布朗 DP 表）

import { wilsonUpper } from "./combat-stats.js";

export { wilsonUpper };

export const DEFAULT_DURATION = 120;
export const DEFAULT_WARMUP_SECONDS = 8;
export const MIN_PRIOR_TRIALS = 200;
export const RESTART_ENTER_SAVING_SECONDS = 5;
export const RESTART_EXIT_SAVING_SECONDS = 2;
export const RESTART_CONFIRM_COUNT = 2;
export const RESTART_CONFIRM_SPAN_MS = 1000;
export const WILSON_MIN_FRESH_UPPER = 0.01;
export const DRYAD_TIMEOUT_CERTAIN_CHANCE = 0.01;
export const PESSIMISTIC_Z80 = 0.84162123;
export const DRYAD_MONSTER_HRID = "/monsters/dryad";

const SQRT2 = Math.SQRT2;
const SQRT_PI = Math.sqrt(Math.PI);
const SKILLING_RESTART_CACHE_MAX = 16;
const skillingRestartCache = new Map();

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return value < min ? min : value > max ? max : value;
}

function clamp01(value) {
  return clamp(value, 0, 1);
}

// ---------- 生活 / 强化精确最优停止模型（原 restart.js 100% 精度） ----------

export function solveSkillingRestart({
  kind,
  goal,
  success,
  double,
  interval,
  duration = 120,
  restart = 5,
  retry = 1
}) {
  if (
    ![goal, success, double, interval, duration, restart, retry].every(Number.isFinite) ||
    !["skilling", "enhancing"].includes(kind) ||
    goal <= 0 ||
    !Number.isInteger(goal) ||
    interval <= 0 ||
    duration <= 0 ||
    restart <= 0 ||
    retry < 0 ||
    success < 0 ||
    success > 1 ||
    double < 0 ||
    double > 1
  ) {
    return null;
  }
  const count = Math.floor(duration / interval + 1e-9);
  const tail = Math.max(0, duration - count * interval);
  if (count < 1 || count > 1200 || goal > count * 2 || goal * count > 50000 || success === 0) return null;

  const key = `${kind}|${goal}|${success.toFixed(6)}|${double.toFixed(6)}|${interval.toFixed(6)}|${duration.toFixed(6)}|${restart.toFixed(6)}|${retry.toFixed(6)}`;
  const cached = skillingRestartCache.get(key);
  if (cached) {
    skillingRestartCache.delete(key);
    skillingRestartCache.set(key, cached);
    return cached;
  }

  const failure = 1 - success;
  const single = success * (1 - double);
  const doubled = success * double;
  const down = Int32Array.from({ length: goal }, (_, x) => (kind === "enhancing" ? Math.max(0, x - 1) : x));
  const up = Int32Array.from({ length: goal }, (_, x) => Math.min(goal, x + 1));
  const upDouble = Int32Array.from({ length: goal }, (_, x) => Math.min(goal, x + 2));
  const sums = (row, x) => failure * row[down[x]] + single * row[up[x]] + doubled * row[upDouble[x]];

  const probability = [new Float64Array(goal + 1)];
  probability[0][goal] = 1;
  let elapsed = new Float64Array(goal + 1).fill(tail);
  let nextElapsed = new Float64Array(goal + 1);
  elapsed[goal] = 0;

  for (let n = 1; n <= count; n += 1) {
    const row = new Float64Array(goal + 1);
    row[goal] = 1;
    for (let x = 0; x < goal; x += 1) {
      row[x] = sums(probability[n - 1], x);
      nextElapsed[x] = interval + sums(elapsed, x);
    }
    probability.push(row);
    [elapsed, nextElapsed] = [nextElapsed, elapsed];
  }

  const p0 = probability[count][0];
  if (p0 < 1e-12) return null;
  const baseline = (elapsed[0] + (1 - p0) * retry) / p0;

  // 二分求不动点仅需双缓冲，避免 65 次迭代反复分配整表。
  const buffers = [new Float64Array(goal + 1), new Float64Array(goal + 1)];
  function table(freshGuess, retain = false) {
    const reset = restart + freshGuess;
    let previous = buffers[0];
    let next = buffers[1];
    previous.fill(Math.min(reset, tail + retry + freshGuess));
    previous[goal] = next[goal] = 0;
    const rows = retain ? [previous.slice()] : null;
    for (let n = 1; n <= count; n += 1) {
      for (let x = 0; x < goal; x += 1) next[x] = Math.min(reset, interval + sums(previous, x));
      if (retain) rows.push(next.slice());
      [previous, next] = [next, previous];
    }
    return retain ? rows : previous[0];
  }

  let low = 0;
  let high = baseline;
  for (let i = 0; i < 65; i += 1) {
    if (high - low < 1e-9) break;
    const mid = (low + high) / 2;
    if (table(mid) > mid) low = mid;
    else high = mid;
  }
  const fresh = (low + high) / 2;
  const values = table(fresh, true);

  const commit = [new Float64Array(goal + 1).fill(tail + retry + fresh)];
  commit[0][goal] = 0;
  for (let n = 1; n <= count; n += 1) {
    const row = new Float64Array(goal + 1);
    for (let x = 0; x < goal; x += 1) row[x] = interval + sums(commit[n - 1], x);
    commit.push(row);
  }

  const result = {
    fresh,
    baseline,
    count,
    tail,
    goal,
    probability,
    evaluate(n, x, wait = n === 0 ? tail : interval) {
      if (
        !Number.isInteger(n) ||
        !Number.isInteger(x) ||
        n < 0 ||
        n > count ||
        x < 0 ||
        x > goal ||
        !Number.isFinite(wait) ||
        wait < 0 ||
        wait > (n === 0 ? tail : interval)
      ) {
        return null;
      }
      if (x === goal) {
        return {
          decision: "done",
          saving: 0,
          commitSaving: 0,
          continueSeconds: 0,
          commitSeconds: 0,
          restartSeconds: restart + fresh,
          chance: 1
        };
      }
      const keep = n === 0 ? wait + retry + fresh : wait + sums(values[n - 1], x);
      const commitSeconds = n === 0 ? wait + retry + fresh : wait + sums(commit[n - 1], x);
      const reset = restart + fresh;
      return {
        decision: keep > reset + 1e-7 ? "restart" : "continue",
        saving: keep - reset,
        commitSaving: commitSeconds - reset,
        continueSeconds: keep,
        commitSeconds,
        restartSeconds: reset,
        chance: probability[n][x]
      };
    },
    previewNext(n, x) {
      if (!Number.isInteger(n) || !Number.isInteger(x) || n < 1 || n > count || x < 0 || x >= goal) return null;
      const nextN = n - 1;
      const specs = [
        { key: "fail", label: "失败", probability: failure, nextX: down[x] },
        { key: "single", label: "成功", probability: single, nextX: up[x] },
        { key: "double", label: "双倍", probability: doubled, nextX: upDouble[x] }
      ];
      const outcomes = [];
      for (const spec of specs) {
        const evaluated = this.evaluate(nextN, spec.nextX);
        if (!evaluated) continue;
        outcomes.push({
          key: spec.key,
          label: spec.label,
          probability: spec.probability,
          nextAttemptsLeft: nextN,
          nextX: spec.nextX,
          ...evaluated
        });
      }
      return outcomes;
    }
  };

  skillingRestartCache.delete(key);
  skillingRestartCache.set(key, result);
  if (skillingRestartCache.size > SKILLING_RESTART_CACHE_MAX) {
    skillingRestartCache.delete(skillingRestartCache.keys().next().value);
  }
  return result;
}

export function clearRestartCache() {
  skillingRestartCache.clear();
}

// ---------- 战斗实时续算更新理论与轻量解析基准 ----------

export function isDryadMonsterHrid(monsterHrid) {
  const raw = String(monsterHrid || "").trim();
  return raw === DRYAD_MONSTER_HRID || raw.split("/").pop() === "dryad";
}

function erfcxNonNegative(x) {
  if (x > 26) {
    const inv = 1 / x;
    const inv2 = inv * inv;
    return (inv / SQRT_PI) * (1 - 0.5 * inv2 + 0.75 * inv2 * inv2);
  }
  const t = 1 / (1 + 0.3275911 * x);
  return t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
}

export function normalCdf(z) {
  if (!Number.isFinite(z)) return z > 0 ? 1 : 0;
  if (z <= -38) return 0;
  if (z >= 38) return 1;
  const x = Math.abs(z) / SQRT2;
  const tail = 0.5 * Math.exp(-x * x) * erfcxNonNegative(x);
  return z >= 0 ? 1 - tail : tail;
}

// 严格校验先验战斗模拟统计，绝不伪造场次或耗时。
export function extractBaselineCombatStats(raw) {
  if (!raw || typeof raw !== "object") return null;
  const rawTrials = Number(raw.trials ?? raw.completedTrials);
  if (!Number.isFinite(rawTrials) || rawTrials < 1) return null;
  const n = Math.floor(rawTrials);
  const rawSuccesses = Number(raw.successes);
  if (!Number.isFinite(rawSuccesses) || rawSuccesses < 0 || rawSuccesses > n + 1e-6) return null;
  const successes = clamp(Math.round(rawSuccesses), 0, n);
  const totalSpentSeconds = Number(raw.totalSpentSeconds);
  if (!Number.isFinite(totalSpentSeconds) || totalSpentSeconds <= 0) return null;

  const failures = Math.max(0, n - successes);
  let failedByDeath = Number.isFinite(Number(raw.failedByDeath))
    ? Math.max(0, Math.round(Number(raw.failedByDeath)))
    : 0;
  let failedByTimeout = Number.isFinite(Number(raw.failedByTimeout))
    ? Math.max(0, Math.round(Number(raw.failedByTimeout)))
    : Math.max(0, failures - failedByDeath);
  if (failedByDeath + failedByTimeout !== failures) {
    failedByDeath = Math.min(failures, failedByDeath);
    failedByTimeout = failures - failedByDeath;
  }
  const clearChance = clamp01(successes / n);
  const meanSpentSeconds = clamp(totalSpentSeconds / n, 0.5, DEFAULT_DURATION);
  const minElapsedSeconds = Number.isFinite(Number(raw.minElapsedSeconds))
    ? Math.max(0, Number(raw.minElapsedSeconds))
    : 0;
  const maxElapsedSeconds = Number.isFinite(Number(raw.maxElapsedSeconds))
    ? Math.max(minElapsedSeconds, Number(raw.maxElapsedSeconds))
    : DEFAULT_DURATION;
  const durationM2SecondsSquared = Number.isFinite(Number(raw.durationM2SecondsSquared))
    ? Math.max(0, Number(raw.durationM2SecondsSquared))
    : NaN;
  const durationSuccessComomentSeconds = Number.isFinite(Number(raw.durationSuccessComomentSeconds))
    ? Number(raw.durationSuccessComomentSeconds)
    : NaN;
  const dominantFailure = successes >= n ? "none" : failedByDeath > failedByTimeout ? "death" : "timeout";

  return {
    trials: n,
    successes,
    failures,
    failedByDeath,
    failedByTimeout,
    clearChance,
    totalSpentSeconds,
    meanSpentSeconds,
    minElapsedSeconds,
    maxElapsedSeconds,
    durationM2SecondsSquared,
    durationSuccessComomentSeconds,
    dominantFailure
  };
}

// 轻量更新理论新局期望耗时：fresh = (meanSpent + (1 - p) * retry) / max(p, eps)
// 与 commitSeconds = meanRemSpent + (1 - p) * (retry + fresh) 在 t=0 严格满足不动点。
export function computeFreshExpectedSeconds(extracted, retry = 1, eps = 1e-9) {
  if (!extracted || !(extracted.successes > 0) || extracted.clearChance < 1e-6) return Infinity;
  const retrySec = Number.isFinite(Number(retry)) && Number(retry) >= 0 ? Number(retry) : 0;
  const p = Math.max(extracted.clearChance, eps);
  return (extracted.meanSpentSeconds + (1 - extracted.clearChance) * retrySec) / p;
}

function estimateMeanWinSeconds(extracted, duration) {
  const {
    successes,
    failedByDeath,
    failedByTimeout,
    totalSpentSeconds,
    meanSpentSeconds,
    minElapsedSeconds,
    durationSuccessComomentSeconds
  } = extracted;
  if (!(successes > 0)) return duration;
  const comomentZeroOnTimeoutOnly =
    durationSuccessComomentSeconds === 0 &&
    failedByDeath === 0 &&
    failedByTimeout > 0 &&
    meanSpentSeconds < duration - 1e-6;
  if (Number.isFinite(durationSuccessComomentSeconds) && !comomentZeroOnTimeoutOnly) {
    const candidate = (durationSuccessComomentSeconds + successes * meanSpentSeconds) / successes;
    if (Number.isFinite(candidate) && candidate > 0.5 && candidate <= duration + 1e-6) {
      return clamp(candidate, Math.max(0.5, minElapsedSeconds || 0.5), duration);
    }
  }
  if (failedByDeath === 0 && failedByTimeout > 0) {
    const winSum = totalSpentSeconds - failedByTimeout * duration;
    if (winSum > successes * 0.5) {
      return clamp(winSum / successes, Math.max(0.5, minElapsedSeconds || 0.5), duration);
    }
  }
  return clamp(meanSpentSeconds, Math.max(0.5, minElapsedSeconds || 0.5), duration);
}

function resolveCombatTerminalOutcome(
  baseOut,
  { remainingHpRatio, playerHpRatio, remainingSeconds, fresh, retry, restartSeconds }
) {
  if (remainingHpRatio <= 0) {
    return {
      ...baseOut,
      decision: "done",
      liveChance: 1,
      deathRate: 0,
      timeoutRate: 0,
      meanRemainingSpentSeconds: 0,
      expectedRemainingSeconds: 0,
      continueSeconds: 0,
      commitSeconds: 0,
      restartSeconds,
      saving: 0,
      pessimisticSaving: 0,
      qualifiesRestart: false,
      staysRestart: false,
      suppressedReason: "",
      isTimeoutCertain: false,
      confidenceLevel: "exact"
    };
  }
  if (playerHpRatio <= 0 || remainingSeconds <= 0) {
    const endedByDeath = playerHpRatio <= 0;
    return {
      ...baseOut,
      decision: "ended",
      liveChance: 0,
      deathRate: endedByDeath ? 1 : 0,
      timeoutRate: endedByDeath ? 0 : 1,
      meanRemainingSpentSeconds: 0,
      expectedRemainingSeconds: 0,
      continueSeconds: Number.isFinite(fresh) ? retry + fresh : Infinity,
      commitSeconds: Number.isFinite(fresh) ? retry + fresh : Infinity,
      restartSeconds,
      saving: 0,
      pessimisticSaving: 0,
      qualifiesRestart: false,
      staysRestart: false,
      suppressedReason: "",
      isTimeoutCertain: !endedByDeath,
      confidenceLevel: "exact"
    };
  }
  return null;
}

// WASM 局中续算精确更新理论决策（含 8s 宽限期、低先验样本抑制、Wilson <1%、保守置信界与迟滞）
export function evaluateResumedCombatState(rawBaselineStats, resumeResult, options = {}) {
  if (!resumeResult || typeof resumeResult !== "object") return null;
  const duration =
    Number.isFinite(Number(options.duration)) && Number(options.duration) > 0
      ? Number(options.duration)
      : DEFAULT_DURATION;
  const restart = Number(options.restart);
  const retry = Number(options.retry);
  const minTrials =
    Number.isFinite(Number(options.minTrials)) && Number(options.minTrials) >= 1
      ? Math.floor(Number(options.minTrials))
      : MIN_PRIOR_TRIALS;
  const warmupSeconds =
    Number.isFinite(Number(options.warmupSeconds)) && Number(options.warmupSeconds) >= 0
      ? Number(options.warmupSeconds)
      : DEFAULT_WARMUP_SECONDS;
  const remainingHpRatio = clamp01(Number(options.remainingHpRatio));
  const playerHpRatio = Number.isFinite(Number(options.playerHpRatio)) ? clamp01(Number(options.playerHpRatio)) : 1;
  const elapsedSeconds = clamp(Number(options.elapsedSeconds ?? resumeResult.elapsedSeconds ?? 0), 0, duration);
  const remainingSeconds = Number.isFinite(Number(options.remainingSeconds))
    ? clamp(Number(options.remainingSeconds), 0, duration)
    : Math.max(0, duration - elapsedSeconds);
  const isDryad = Boolean(options.isDryad || isDryadMonsterHrid(options.monsterHrid));
  const trackingCompleteness = options.trackingCompleteness === "full" ? "full" : "partial";

  const resumeTrials = Math.max(1, Math.floor(Number(resumeResult.trials ?? resumeResult.completedTrials) || 0));
  const liveChance = clamp01(Number(resumeResult.clearChance ?? (resumeResult.successes || 0) / resumeTrials));
  const deathRate = clamp01(Number(resumeResult.deathRate ?? (resumeResult.failedByDeath || 0) / resumeTrials));
  const timeoutRate = clamp01(Number(resumeResult.timeoutRate ?? (resumeResult.failedByTimeout || 0) / resumeTrials));
  const meanRemSpent = clamp(
    Number(
      resumeResult.meanRemainingSpentSeconds ??
        (Number.isFinite(Number(resumeResult.totalRemainingSpentSeconds))
          ? Number(resumeResult.totalRemainingSpentSeconds) / resumeTrials
          : remainingSeconds)
    ),
    0,
    remainingSeconds
  );
  const meanWinRem = Number.isFinite(Number(resumeResult.meanWinRemainingSeconds))
    ? clamp(Number(resumeResult.meanWinRemainingSeconds), 0, remainingSeconds)
    : remainingSeconds;

  const extracted = extractBaselineCombatStats(rawBaselineStats);
  const freshChance = extracted ? extracted.clearChance : NaN;
  const freshWilsonUpper = extracted ? wilsonUpper(extracted.successes, extracted.trials) : 0;
  const baselineTrials = extracted ? extracted.trials : 0;
  const lowConfidence = baselineTrials < minTrials;
  const dominantFailure = extracted ? extracted.dominantFailure : "";
  const confidenceLevel = lowConfidence ? "low" : trackingCompleteness === "full" ? "exact" : "partial";

  const hasTiming = Number.isFinite(restart) && restart > 0 && Number.isFinite(retry) && retry >= 0;
  const fresh = extracted && hasTiming ? computeFreshExpectedSeconds(extracted, retry) : Infinity;
  const restartSeconds = hasTiming && Number.isFinite(fresh) ? restart + fresh : Infinity;

  const baseOut = {
    engineMode: "wasm-resume",
    resumeTrials,
    trackingCompleteness,
    deathRate,
    timeoutRate,
    meanRemainingSpentSeconds: meanRemSpent,
    expectedRemainingSeconds: meanWinRem,
    freshChance,
    remainingHpRatio,
    remainingSeconds,
    elapsedSeconds,
    playerHpRatio,
    dominantFailure,
    trials: baselineTrials,
    lowConfidence,
    isDryad,
    isTimeoutCertain: liveChance < DRYAD_TIMEOUT_CERTAIN_CHANCE && remainingHpRatio > 0,
    confidenceLevel
  };

  const terminal = resolveCombatTerminalOutcome(baseOut, {
    remainingHpRatio,
    playerHpRatio,
    remainingSeconds,
    fresh,
    retry,
    restartSeconds
  });
  if (terminal) return terminal;

  if (
    !extracted ||
    !hasTiming ||
    !Number.isFinite(fresh) ||
    freshChance < 1e-6 ||
    freshWilsonUpper < WILSON_MIN_FRESH_UPPER
  ) {
    return {
      ...baseOut,
      decision: "unavailable",
      liveChance,
      continueSeconds: Infinity,
      commitSeconds: Infinity,
      restartSeconds: Infinity,
      saving: 0,
      pessimisticSaving: 0,
      qualifiesRestart: false,
      staysRestart: false,
      suppressedReason: !extracted ? "no_baseline" : !hasTiming ? "no_timing" : "fresh_too_low"
    };
  }

  // 精确更新理论：坚持打完本场的期望耗时 = E[T_rem] + (1 - P_win) * (retry + fresh)
  const commitSeconds = meanRemSpent + (1 - liveChance) * (retry + fresh);
  const saving = commitSeconds - restartSeconds;

  // 有限蒙特卡洛标准误保守界（半途接入追踪使用更严 90% 单侧 z 值）
  const z = trackingCompleteness === "full" ? PESSIMISTIC_Z80 : 1.28155157;
  const seP = Math.sqrt((liveChance * (1 - liveChance)) / resumeTrials);
  const pUpper = clamp01(liveChance + z * seP);
  const remVar =
    Number.isFinite(Number(resumeResult.remainingM2SecondsSquared)) && resumeTrials > 1
      ? Math.max(0, Number(resumeResult.remainingM2SecondsSquared)) / (resumeTrials - 1)
      : 0;
  const seT = Math.sqrt(remVar / resumeTrials);
  const meanRemLower = Math.max(0, meanRemSpent - z * seT);
  const pessimisticCommitSeconds = meanRemLower + (1 - pUpper) * (retry + fresh);
  const pessimisticSaving = pessimisticCommitSeconds - restartSeconds;

  const suppressedReason = lowConfidence ? "low_confidence" : "";
  const canEvaluateRestart =
    !suppressedReason &&
    elapsedSeconds >= warmupSeconds &&
    remainingSeconds > 0 &&
    (liveChance < freshChance - 0.005 || pessimisticSaving > RESTART_ENTER_SAVING_SECONDS);
  const qualifiesRestart = canEvaluateRestart && pessimisticSaving > RESTART_ENTER_SAVING_SECONDS;
  const staysRestart = canEvaluateRestart && saving >= RESTART_EXIT_SAVING_SECONDS;

  let decision = "continue";
  if (remainingSeconds <= 1e-6) {
    decision = "continue";
  } else if (!suppressedReason && elapsedSeconds < warmupSeconds) {
    decision = "warmup";
  } else if (qualifiesRestart) {
    decision = "restart";
  }

  return {
    ...baseOut,
    decision,
    liveChance,
    continueSeconds: commitSeconds,
    commitSeconds,
    restartSeconds,
    oneStepSaving: saving,
    pessimisticOneStepSaving: pessimisticSaving,
    saving,
    pessimisticSaving,
    qualifiesRestart,
    staysRestart,
    suppressedReason
  };
}

// 首帧尚未取得 WASM 续算结果时的轻量零分配解析基准（不建二维 DP 表，仅提供单调估算与护栏状态）
export function evaluateCombatBaselineState(rawBaselineStats, state, options = {}) {
  const extracted = extractBaselineCombatStats(rawBaselineStats);
  if (!extracted || !state || typeof state !== "object") return null;
  const duration =
    Number.isFinite(Number(options.duration)) && Number(options.duration) > 0
      ? Number(options.duration)
      : DEFAULT_DURATION;
  const restart = Number(options.restart);
  const retry = Number(options.retry);
  const minTrials =
    Number.isFinite(Number(options.minTrials)) && Number(options.minTrials) >= 1
      ? Math.floor(Number(options.minTrials))
      : MIN_PRIOR_TRIALS;
  const warmupSeconds =
    Number.isFinite(Number(state.warmupSeconds ?? options.warmupSeconds)) &&
    Number(state.warmupSeconds ?? options.warmupSeconds) >= 0
      ? Number(state.warmupSeconds ?? options.warmupSeconds)
      : DEFAULT_WARMUP_SECONDS;

  const remainingHpRatio = clamp01(Number(state.remainingHpRatio));
  const remainingSeconds = clamp(Number(state.remainingSeconds), 0, duration);
  const elapsedSeconds = Number.isFinite(Number(state.elapsedSeconds))
    ? clamp(Number(state.elapsedSeconds), 0, duration)
    : Math.max(0, duration - remainingSeconds);
  const playerHpRatio = Number.isFinite(Number(state.playerHpRatio)) ? clamp01(Number(state.playerHpRatio)) : 1;
  const isDryad = Boolean(state.isDryad || isDryadMonsterHrid(state.monsterHrid));
  const lowConfidence = extracted.trials < minTrials;
  const freshWilsonUpper = wilsonUpper(extracted.successes, extracted.trials);
  const hasTiming = Number.isFinite(restart) && restart > 0 && Number.isFinite(retry) && retry >= 0;
  const fresh = hasTiming ? computeFreshExpectedSeconds(extracted, retry) : Infinity;
  const restartSeconds = hasTiming && Number.isFinite(fresh) ? restart + fresh : Infinity;
  const meanWinSeconds = estimateMeanWinSeconds(extracted, duration);
  const expectedRemainingSeconds = remainingHpRatio > 0 ? remainingHpRatio * meanWinSeconds : 0;

  let liveChance = 0;
  if (remainingHpRatio <= 0) {
    liveChance = 1;
  } else if (playerHpRatio <= 0 || remainingSeconds <= 0 || extracted.clearChance <= 0) {
    liveChance = 0;
  } else if (elapsedSeconds <= 1e-6 && remainingHpRatio >= 1 - 1e-6) {
    liveChance = extracted.clearChance;
  } else {
    let sampleStd =
      Number.isFinite(extracted.durationM2SecondsSquared) &&
      extracted.trials > 1 &&
      extracted.durationM2SecondsSquared > 0
        ? Math.sqrt(extracted.durationM2SecondsSquared / (extracted.trials - 1))
        : extracted.maxElapsedSeconds > extracted.minElapsedSeconds
          ? (extracted.maxElapsedSeconds - extracted.minElapsedSeconds) / 4
          : meanWinSeconds * 0.12;
    sampleStd = Math.max(1, sampleStd);
    const stdRem = Math.max(1, sampleStd * Math.sqrt(Math.max(remainingHpRatio, 0.01)));
    const timeProb = normalCdf((remainingSeconds - expectedRemainingSeconds) / stdRem);
    const deathHazard =
      extracted.failedByDeath > 0 ? extracted.failedByDeath / Math.max(1, extracted.totalSpentSeconds) : 0;
    const surviveProb = Math.exp(-deathHazard * Math.min(remainingSeconds, expectedRemainingSeconds));
    liveChance = clamp01(timeProb * surviveProb);
  }

  const baseOut = {
    engineMode: "baseline-analytic",
    freshChance: extracted.clearChance,
    expectedRemainingSeconds,
    remainingHpRatio,
    remainingSeconds,
    elapsedSeconds,
    playerHpRatio,
    dominantFailure: extracted.dominantFailure,
    trials: extracted.trials,
    lowConfidence,
    isDryad,
    isTimeoutCertain: liveChance < DRYAD_TIMEOUT_CERTAIN_CHANCE && remainingHpRatio > 0,
    confidenceLevel: "low"
  };

  const terminal = resolveCombatTerminalOutcome(baseOut, {
    remainingHpRatio,
    playerHpRatio,
    remainingSeconds,
    fresh,
    retry,
    restartSeconds
  });
  if (terminal) return terminal;
  if (
    !hasTiming ||
    !Number.isFinite(fresh) ||
    extracted.clearChance < 1e-6 ||
    freshWilsonUpper < WILSON_MIN_FRESH_UPPER
  ) {
    return {
      ...baseOut,
      decision: "unavailable",
      liveChance,
      continueSeconds: Infinity,
      commitSeconds: Infinity,
      restartSeconds: Infinity,
      saving: 0,
      pessimisticSaving: 0,
      qualifiesRestart: false,
      staysRestart: false,
      suppressedReason: !hasTiming ? "no_timing" : "fresh_too_low"
    };
  }

  const estRemSpent = Math.min(
    remainingSeconds,
    liveChance * Math.min(remainingSeconds, expectedRemainingSeconds) + (1 - liveChance) * remainingSeconds
  );
  const commitSeconds = estRemSpent + (1 - liveChance) * (retry + fresh);
  const saving = commitSeconds - restartSeconds;
  const suppressedReason = lowConfidence
    ? "low_confidence"
    : extracted.dominantFailure === "death"
      ? "death_dominated"
      : isDryad && !(liveChance < DRYAD_TIMEOUT_CERTAIN_CHANCE)
        ? "dryad_heal"
        : "";

  return {
    ...baseOut,
    decision: !suppressedReason && elapsedSeconds < warmupSeconds ? "warmup" : "continue",
    liveChance,
    continueSeconds: commitSeconds,
    commitSeconds,
    restartSeconds,
    saving,
    pessimisticSaving: saving,
    qualifiesRestart: false,
    staysRestart: false,
    suppressedReason
  };
}

// ---------- 迟滞 + 连续 2 次（≥1s）确认护栏 ----------

export function createRestartGate() {
  return {
    key: "",
    active: false,
    pendingSinceMs: null,
    confirmCount: 0
  };
}

export function resetRestartGate(gate, key = "") {
  if (!gate) return;
  gate.key = String(key || "");
  gate.active = false;
  gate.pendingSinceMs = null;
  gate.confirmCount = 0;
}

export function applyRestartGate(gate, evaluation, nowMs, key = "") {
  if (!evaluation) return null;
  if (!gate) return evaluation;
  const normalizedKey = String(key || "");
  if (gate.key !== normalizedKey) {
    resetRestartGate(gate, normalizedKey);
  }

  if (
    evaluation.decision === "done" ||
    evaluation.decision === "ended" ||
    evaluation.decision === "unavailable" ||
    evaluation.decision === "warmup" ||
    evaluation.suppressedReason ||
    evaluation.remainingSeconds <= 1e-6
  ) {
    resetRestartGate(gate, normalizedKey);
    return { ...evaluation, confirming: false };
  }

  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  if (gate.active) {
    if (evaluation.staysRestart) {
      return { ...evaluation, decision: "restart", confirming: false };
    }
    resetRestartGate(gate, normalizedKey);
    return { ...evaluation, decision: "continue", confirming: false };
  }

  if (evaluation.qualifiesRestart) {
    if (gate.confirmCount <= 0 || gate.pendingSinceMs === null) {
      gate.confirmCount = 1;
      gate.pendingSinceMs = now;
      return { ...evaluation, decision: "continue", confirming: true };
    }
    if (now - gate.pendingSinceMs >= RESTART_CONFIRM_SPAN_MS) {
      gate.confirmCount += 1;
      if (gate.confirmCount >= RESTART_CONFIRM_COUNT) {
        gate.active = true;
        return { ...evaluation, decision: "restart", confirming: false };
      }
    }
    return { ...evaluation, decision: "continue", confirming: true };
  }

  resetRestartGate(gate, normalizedKey);
  return { ...evaluation, decision: "continue", confirming: false };
}
