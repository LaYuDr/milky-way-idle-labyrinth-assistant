// Real-time combat room win-rate estimation and optimal restart DP calibrated to WASM room stats.
(function (root) {
  "use strict";

  const SQRT2 = Math.SQRT2;
  const SQRT_PI = Math.sqrt(Math.PI);
  const SQRT_2PI = Math.sqrt(2 * Math.PI);
  const DEFAULT_DURATION = 120;
  const DEFAULT_WARMUP_SECONDS = 8;
  const MIN_PRIOR_TRIALS = 200;
  const RESTART_ENTER_SAVING_SECONDS = 5;
  const RESTART_EXIT_SAVING_SECONDS = 2;
  const RESTART_STAY_ONE_STEP_TOLERANCE_SECONDS = 0.75;
  const RESTART_CONFIRM_COUNT = 2;
  const RESTART_CONFIRM_SPAN_MS = 1000;
  const WILSON_MIN_FRESH_UPPER = 0.01;
  const DRYAD_TIMEOUT_CERTAIN_CHANCE = 0.01;
  const PESSIMISTIC_Z80 = 0.84162123;
  const DRYAD_MONSTER_HRID = "/monsters/dryad";
  const TIME_STEPS = 60;
  const HP_BINS = 50;
  const CALIBRATION_CACHE_LIMIT = 64;
  const calibrationCache = new Map();
  const cache = new Map();

  function buildStatsCacheKey(stats, duration, minTrials) {
    return [
      stats.trials,
      stats.successes,
      stats.failedByDeath,
      stats.failedByTimeout,
      Math.round(stats.totalSpentSeconds * 1e4),
      Math.round(stats.minElapsedSeconds * 1e4),
      Math.round(stats.maxElapsedSeconds * 1e4),
      Number.isFinite(stats.durationM2SecondsSquared) ? Math.round(stats.durationM2SecondsSquared * 1e4) : "n",
      Number.isFinite(stats.durationSuccessComomentSeconds)
        ? Math.round(stats.durationSuccessComomentSeconds * 1e4)
        : "n",
      duration,
      minTrials
    ].join("|");
  }

  function rememberCalibration(key, value) {
    calibrationCache.delete(key);
    calibrationCache.set(key, value);
    if (calibrationCache.size > CALIBRATION_CACHE_LIMIT) {
      calibrationCache.delete(calibrationCache.keys().next().value);
    }
    return value;
  }

  function clamp(value, min, max) {
    if (!Number.isFinite(value)) return min;
    return value < min ? min : value > max ? max : value;
  }

  function clamp01(value) {
    return clamp(value, 0, 1);
  }

  function isDryadMonsterHrid(monsterHrid) {
    const raw = String(monsterHrid || "").trim();
    return raw === DRYAD_MONSTER_HRID || raw.split("/").pop() === "dryad";
  }

  function wilsonUpper(wins, trials, z = 1.96) {
    const n = Number(trials);
    const w = Number(wins);
    if (!(n > 0) || !Number.isFinite(n) || !Number.isFinite(w)) return 0;
    const p = clamp01(w / n);
    const z2 = z * z;
    const denom = 1 + z2 / n;
    const center = p + z2 / (2 * n);
    const half = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
    return clamp01((center + half) / denom);
  }

  // Abramowitz & Stegun 7.1.26 rational approximation for erfc(x), x >= 0 (max abs error < 1.5e-7).
  // Returns erfcx(x) = exp(x^2) * erfc(x) without overflow for any x >= 0.
  function erfcxNonNegative(x) {
    if (x > 26) {
      const inv = 1 / x;
      const inv2 = inv * inv;
      return (inv / SQRT_PI) * (1 - 0.5 * inv2 + 0.75 * inv2 * inv2);
    }
    const t = 1 / (1 + 0.3275911 * x);
    return t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  }

  function normalCdf(z) {
    if (!Number.isFinite(z)) return z > 0 ? 1 : 0;
    if (z <= -38) return 0;
    if (z >= 38) return 1;
    const x = Math.abs(z) / SQRT2;
    const tail = 0.5 * Math.exp(-x * x) * erfcxNonNegative(x);
    return z >= 0 ? 1 - tail : tail;
  }

  // Computes exp(logScale) * Phi(z) stably when logScale may be large positive and z < 0.
  // For z < 0: exp(logScale) * Phi(z) = 0.5 * exp(logScale - z^2 / 2) * erfcx(-z / sqrt(2)).
  function scaledNormalCdf(logScale, z) {
    if (!Number.isFinite(logScale) || !Number.isFinite(z)) return 0;
    if (z <= 0) {
      const exponent = logScale - 0.5 * z * z;
      if (exponent < -745) return 0;
      const value = 0.5 * Math.exp(Math.min(0, exponent)) * erfcxNonNegative(-z / SQRT2);
      return exponent > 0 ? value * Math.exp(exponent) : value;
    }
    if (logScale < -745) return 0;
    return Math.exp(logScale) * normalCdf(z);
  }

  // Exact probability P(tau <= T, survive) and conditional mean E[tau | tau <= T, survive]
  // for Brownian motion X_t = drift * t + sigma * W_t hitting r under constant death hazard.
  function clearMoments(remainingHpRatio, remainingSeconds, drift, sigma, deathHazard = 0) {
    const r = Number(remainingHpRatio);
    const T = Number(remainingSeconds);
    if (!Number.isFinite(r) || !Number.isFinite(T)) return { probability: 0, meanWinSeconds: 0 };
    if (r <= 0) return { probability: 1, meanWinSeconds: 0 };
    if (T <= 0) return { probability: 0, meanWinSeconds: 0 };
    const hazard = Math.max(0, Number(deathHazard) || 0);
    const s = Math.max(1e-6, Number(sigma) || 0);
    const s2 = s * s;
    const gamma = Math.sqrt(drift * drift + 2 * hazard * s2);
    const sqrtT = Math.sqrt(T);
    const denom = s * sqrtT;
    const z1 = (gamma * T - r) / denom;
    const z2 = (-gamma * T - r) / denom;
    const log1 = (r * (drift - gamma)) / s2;
    const log2 = (r * (drift + gamma)) / s2;
    const term1 = scaledNormalCdf(log1, z1);
    const term2 = scaledNormalCdf(log2, z2);
    const probability = clamp01(term1 + term2);
    let m1 = 0;
    if (probability > 1e-15) {
      if (gamma * T < 1e-5 || (gamma * sqrtT) / s < 1e-4) {
        // Near-zero gamma limit avoids catastrophic cancellation in (term1 - term2) / gamma.
        const a = r / denom;
        const logPrefix = (r * drift) / s2;
        const expFactor = logPrefix < -745 ? 0 : Math.exp(Math.min(700, logPrefix));
        const phi = Math.exp(-0.5 * a * a) / SQRT_2PI;
        m1 = Math.max(0, expFactor * ((2 * r * sqrtT) / s) * (phi - a * normalCdf(-a)));
      } else {
        m1 = (r / gamma) * Math.max(0, term1 - term2);
      }
    }
    const meanWinSeconds = probability > 1e-15 ? clamp(m1 / probability, 0, T) : T;
    return { probability, meanWinSeconds };
  }

  function clearProbability(remainingHpRatio, remainingSeconds, drift, sigma, deathHazard = 0) {
    return clearMoments(remainingHpRatio, remainingSeconds, drift, sigma, deathHazard).probability;
  }

  // Require real simulation counts and spent time; never fabricate trials, spent time, or variance.
  function extractStats(raw) {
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
    const minElapsed = Number.isFinite(Number(raw.minElapsedSeconds)) ? Math.max(0, Number(raw.minElapsedSeconds)) : 0;
    const maxElapsed = Number.isFinite(Number(raw.maxElapsedSeconds))
      ? Math.max(minElapsed, Number(raw.maxElapsedSeconds))
      : DEFAULT_DURATION;
    const durationM2 = Number.isFinite(Number(raw.durationM2SecondsSquared))
      ? Math.max(0, Number(raw.durationM2SecondsSquared))
      : NaN;
    const durationSuccessComoment = Number.isFinite(Number(raw.durationSuccessComomentSeconds))
      ? Number(raw.durationSuccessComomentSeconds)
      : NaN;
    return {
      trials: n,
      successes,
      failures,
      failedByDeath,
      failedByTimeout,
      clearChance,
      totalSpentSeconds,
      minElapsedSeconds: minElapsed,
      maxElapsedSeconds: maxElapsed,
      durationM2SecondsSquared: durationM2,
      durationSuccessComomentSeconds: durationSuccessComoment
    };
  }

  function solveDriftForChance(clearChance, duration, sigma, deathHazard) {
    let lo = Math.min(-0.1, -2 * sigma * sigma - 0.1);
    let hi = 0.5;
    while (clearProbability(1, duration, lo, sigma, deathHazard) > clearChance && lo > -100) lo *= 2;
    while (clearProbability(1, duration, hi, sigma, deathHazard) < clearChance && hi < 50) hi *= 2;
    for (let i = 0; i < 55; i++) {
      const mid = (lo + hi) / 2;
      if (clearProbability(1, duration, mid, sigma, deathHazard) < clearChance) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  }

  function calibrateFromStats(rawStats, duration = DEFAULT_DURATION, options = {}) {
    const stats = extractStats(rawStats);
    if (!stats || !(duration > 0) || !Number.isFinite(duration)) return null;
    const minTrials =
      Number.isFinite(Number(options.minTrials)) && Number(options.minTrials) >= 1
        ? Math.floor(Number(options.minTrials))
        : MIN_PRIOR_TRIALS;
    const calKey = buildStatsCacheKey(stats, duration, minTrials);
    if (calibrationCache.has(calKey)) {
      const hit = calibrationCache.get(calKey);
      calibrationCache.delete(calKey);
      calibrationCache.set(calKey, hit);
      return hit;
    }
    const {
      trials,
      successes,
      failedByDeath,
      failedByTimeout,
      clearChance,
      totalSpentSeconds,
      minElapsedSeconds,
      maxElapsedSeconds,
      durationM2SecondsSquared,
      durationSuccessComomentSeconds
    } = stats;
    const meanSpent = clamp(totalSpentSeconds / trials, 0.5, duration);
    const lowConfidence = trials < minTrials;
    const freshWilsonUpper = wilsonUpper(successes, trials);
    const dominantFailure = successes >= trials ? "none" : failedByDeath > failedByTimeout ? "death" : "timeout";

    // Derive exact conditional mean win time from durationSuccessComomentSeconds (or exact timeout subtraction).
    let meanWinSeconds = meanSpent;
    let hasReliableMeanWin = successes >= trials;
    if (successes > 0) {
      const comomentZeroOnTimeoutOnly =
        durationSuccessComomentSeconds === 0 &&
        failedByDeath === 0 &&
        failedByTimeout > 0 &&
        meanSpent < duration - 1e-6;
      if (Number.isFinite(durationSuccessComomentSeconds) && !comomentZeroOnTimeoutOnly) {
        const winSum = durationSuccessComomentSeconds + successes * meanSpent;
        const candidate = winSum / successes;
        if (Number.isFinite(candidate) && candidate > 0.5 && candidate <= duration + 1e-6) {
          meanWinSeconds = clamp(candidate, Math.max(0.5, minElapsedSeconds || 0.5), duration);
          hasReliableMeanWin = true;
        }
      } else if (failedByDeath === 0 && failedByTimeout > 0) {
        const winSum = totalSpentSeconds - failedByTimeout * duration;
        if (winSum > successes * 0.5) {
          meanWinSeconds = clamp(winSum / successes, Math.max(0.5, minElapsedSeconds || 0.5), duration);
          hasReliableMeanWin = true;
        }
      } else if (failedByTimeout > 0 || failedByDeath > 0) {
        const approxDeathTime = failedByDeath > 0 ? Math.min(duration * 0.75, meanSpent) : 0;
        const winSum = totalSpentSeconds - failedByTimeout * duration - failedByDeath * approxDeathTime;
        if (winSum > successes * 0.5) {
          meanWinSeconds = clamp(winSum / successes, Math.max(0.5, minElapsedSeconds || 0.5), duration);
        }
      }
    }

    let sampleStd = NaN;
    if (Number.isFinite(durationM2SecondsSquared) && trials > 1 && durationM2SecondsSquared > 0) {
      sampleStd = Math.sqrt(durationM2SecondsSquared / (trials - 1));
    } else if (maxElapsedSeconds > minElapsedSeconds) {
      sampleStd = (maxElapsedSeconds - minElapsedSeconds) / 4;
    }

    if (clearChance <= 0) {
      return rememberCalibration(calKey, {
        freshChance: 0,
        freshWilsonUpper,
        drift: 0,
        sigma: 0.015,
        deathHazard: failedByDeath > 0 ? failedByDeath / Math.max(1, totalSpentSeconds) : 0,
        meanWinSeconds: duration,
        meanSpentSeconds: meanSpent,
        duration,
        dominantFailure,
        lowConfidence,
        stats
      });
    }

    const baseMu = 1 / Math.max(1, meanWinSeconds);
    const empiricalSigma =
      Number.isFinite(sampleStd) && meanWinSeconds > 0
        ? clamp((sampleStd / meanWinSeconds) * Math.sqrt(baseMu), 0.002, 0.25)
        : NaN;

    // 100% win rate: keep exact pace and eliminate t=0 cliff drop when IG right-tail exceeds duration.
    if (clearChance >= 1) {
      let sigma = Number.isFinite(empiricalSigma) ? empiricalSigma : clamp(0.1 * Math.sqrt(baseMu), 0.002, 0.25);
      let drift = baseMu;
      const targetP0 = Math.max(0.995, 1 - 0.5 / (trials + 1));
      if (clearProbability(1, duration, drift, sigma, 0) < targetP0) {
        if (clearProbability(1, duration, drift, 0.002, 0) >= targetP0) {
          let lo = 0.002;
          let hi = sigma;
          for (let i = 0; i < 40; i++) {
            const mid = (lo + hi) / 2;
            if (clearProbability(1, duration, drift, mid, 0) >= targetP0) lo = mid;
            else hi = mid;
          }
          sigma = lo;
        } else {
          sigma = Math.min(sigma, 0.006);
          drift = Math.max(baseMu, solveDriftForChance(targetP0, duration, sigma, 0));
        }
      }
      return rememberCalibration(calKey, {
        freshChance: 1,
        freshWilsonUpper,
        drift,
        sigma,
        deathHazard: 0,
        meanWinSeconds,
        meanSpentSeconds: meanSpent,
        duration,
        dominantFailure: "none",
        lowConfidence,
        stats
      });
    }

    // Pure death-only room (zero timeouts): unbiased joint recovery of (drift, sigma, deathHazard)
    // accounting for death-truncation shift gamma = sqrt(drift^2 + 2*hazard*sigma^2).
    if (failedByTimeout === 0 && failedByDeath > 0) {
      const targetMeanWin = clamp(meanWinSeconds, 0.5, duration - 1e-4);
      const mleHazard = failedByDeath / Math.max(1, totalSpentSeconds);
      const maxFeasibleHazard = (-Math.log(Math.max(1e-12, clearChance)) / Math.max(0.5, targetMeanWin)) * 0.998;
      let deathHazard = clamp(mleHazard, 1e-9, Math.max(1e-9, maxFeasibleHazard));
      const evalMeanWinDeath = (sig) => {
        const d = solveDriftForChance(clearChance, duration, sig, deathHazard);
        return clearMoments(1, duration, d, sig, deathHazard).meanWinSeconds;
      };
      let sigma;
      if (hasReliableMeanWin && successes >= 5) {
        let logLo = Math.log(1e-4);
        let logHi = Math.log(0.5);
        while (evalMeanWinDeath(Math.exp(logHi)) > targetMeanWin && logHi < Math.log(4)) {
          logHi += Math.log(2);
        }
        if (evalMeanWinDeath(Math.exp(logLo)) < targetMeanWin) {
          // Finite-sample hazard exceeded exact zero-sigma bound; relax hazard minimally and use empirical sigma.
          sigma = Number.isFinite(empiricalSigma) ? empiricalSigma : clamp(0.12 * Math.sqrt(baseMu), 0.004, 0.25);
          deathHazard = maxFeasibleHazard * 0.95;
        } else {
          for (let i = 0; i < 46; i++) {
            const logMid = (logLo + logHi) / 2;
            if (evalMeanWinDeath(Math.exp(logMid)) > targetMeanWin) logLo = logMid;
            else logHi = logMid;
          }
          sigma = clamp(Math.exp((logLo + logHi) / 2), 1e-4, 4);
        }
      } else {
        sigma = Number.isFinite(empiricalSigma) ? empiricalSigma : clamp(0.12 * Math.sqrt(baseMu), 0.004, 0.25);
      }
      const drift = solveDriftForChance(clearChance, duration, sigma, deathHazard);
      return rememberCalibration(calKey, {
        freshChance: clearChance,
        freshWilsonUpper,
        drift,
        sigma,
        deathHazard,
        meanWinSeconds,
        meanSpentSeconds: meanSpent,
        duration,
        dominantFailure,
        lowConfidence,
        stats
      });
    }

    // Timeout-dominated or mixed room: two-equation calibration solving P(1, L) = p0 and E[T | win] = meanWinSeconds,
    // constrained by durationM2SecondsSquared when clearChance is near 0 or near 1.
    let deathHazard = failedByDeath > 0 ? failedByDeath / Math.max(1, totalSpentSeconds) : 0;
    if (deathHazard > 0) {
      // Ensure exponential survival at meanWinSeconds leaves room to satisfy both P(1, L) = p0 and E[T|win].
      const maxFeasibleHazard =
        -Math.log(Math.min(0.999999, clearChance + (1 - clearChance) * 0.05)) / Math.max(1, meanWinSeconds);
      if (deathHazard > maxFeasibleHazard) {
        deathHazard = Math.max(0, maxFeasibleHazard);
      }
    }

    const targetMeanWin = clamp(meanWinSeconds, 0.5, duration - 1e-4);
    let logLo = Math.log(1e-4);
    let logHi = Math.log(0.5);
    const evalMeanWin = (sig) => {
      const d = solveDriftForChance(clearChance, duration, sig, deathHazard);
      return clearMoments(1, duration, d, sig, deathHazard).meanWinSeconds;
    };

    const nearBoundaryWithM2 =
      Number.isFinite(empiricalSigma) && (clearChance >= 0.95 || (clearChance <= 0.05 && successes < 10));
    if (nearBoundaryWithM2) {
      // Near p0->1 or tiny win count, E[T|win] is insensitive/noisy; use durationM2 directly while matching P(1, L) = p0.
      logLo = logHi = Math.log(empiricalSigma);
    } else if (hasReliableMeanWin) {
      while (evalMeanWin(Math.exp(logHi)) > targetMeanWin && logHi < Math.log(4)) {
        logHi += Math.log(2);
      }
      for (let i = 0; i < 46; i++) {
        const logMid = (logLo + logHi) / 2;
        if (evalMeanWin(Math.exp(logMid)) > targetMeanWin) logLo = logMid;
        else logHi = logMid;
      }
      if (Number.isFinite(empiricalSigma) && (clearChance > 0.92 || clearChance < 0.08)) {
        const solvedSigma = Math.exp((logLo + logHi) / 2);
        const bounded = clamp(solvedSigma, empiricalSigma * 0.4, empiricalSigma * 2.5);
        logLo = logHi = Math.log(bounded);
      }
    } else {
      // Fallback only when mixed room lacks comoment; still matches P(1, L) = p0 exactly.
      const estSigma = Number.isFinite(empiricalSigma) ? empiricalSigma : clamp(0.18 * Math.sqrt(baseMu), 0.004, 0.25);
      logLo = logHi = Math.log(estSigma);
    }

    const sigma = clamp(Math.exp((logLo + logHi) / 2), 1e-4, 4);
    const drift = solveDriftForChance(clearChance, duration, sigma, deathHazard);
    return rememberCalibration(calKey, {
      freshChance: clearChance,
      freshWilsonUpper,
      drift,
      sigma,
      deathHazard,
      meanWinSeconds,
      meanSpentSeconds: meanSpent,
      duration,
      dominantFailure,
      lowConfidence,
      stats
    });
  }

  function buildStepKernel(drift, sigma, dt, dx) {
    const meanBins = (drift * dt) / dx;
    const varBins = (sigma * sigma * dt) / (dx * dx);
    const span = Math.max(1, Math.ceil(Math.sqrt(varBins + 0.25)));
    const k0 = Math.round(meanBins);
    const rem = meanBins - k0;
    const secondMoment = varBins + rem * rem;
    const denomSpan = span * span;
    let pPlus = (secondMoment + span * rem) / (2 * denomSpan);
    let pMinus = (secondMoment - span * rem) / (2 * denomSpan);
    let pZero = 1 - pPlus - pMinus;
    if (pZero < 0) {
      const total = pPlus + pMinus;
      pPlus = total > 0 ? pPlus / total : 0.5;
      pMinus = 1 - pPlus;
      pZero = 0;
    }
    const shifts = [
      { delta: k0 + span, weight: clamp01(pPlus) },
      { delta: k0, weight: clamp01(pZero) },
      { delta: k0 - span, weight: clamp01(pMinus) }
    ].filter((item) => item.weight > 1e-12);
    const weightSum = shifts.reduce((acc, item) => acc + item.weight, 0) || 1;
    for (const item of shifts) item.weight /= weightSum;
    return shifts;
  }

  // Solve optimal stopping DP on a compact (TIME_STEPS x HP_BINS) grid for expected remaining clear time.
  // State: step t in 0..TIME_STEPS (remaining time = t * dt), bin b in 0..HP_BINS (remaining HP = b / HP_BINS).
  // Terminal: b === 0 -> 0s (cleared); t === 0, b > 0 -> retry + fresh.
  function solveCombatRestart(rawStats, options = {}) {
    const duration =
      Number.isFinite(Number(options.duration)) && Number(options.duration) > 0
        ? Number(options.duration)
        : DEFAULT_DURATION;
    const restart = Number(options.restart);
    const retry = Number(options.retry);
    if (!Number.isFinite(restart) || restart <= 0 || !Number.isFinite(retry) || retry < 0) return null;

    const extracted = extractStats(rawStats);
    if (!extracted) return null;
    const minTrials =
      Number.isFinite(Number(options.minTrials)) && Number(options.minTrials) >= 1
        ? Math.floor(Number(options.minTrials))
        : MIN_PRIOR_TRIALS;
    const key = `${buildStatsCacheKey(extracted, duration, minTrials)}|${restart}|${retry}`;
    if (cache.has(key)) {
      const hit = cache.get(key);
      cache.delete(key);
      cache.set(key, hit);
      return hit;
    }

    const calibrated = calibrateFromStats(extracted, duration, options);
    if (!calibrated) return null;

    // Zero clear chance or fresh Wilson upper bound < 1%: restarting is pointless.
    if (calibrated.freshChance < 1e-6 || calibrated.freshWilsonUpper < WILSON_MIN_FRESH_UPPER) {
      const zeroModel = Object.freeze({
        calibrated,
        fresh: Infinity,
        baseline: Infinity,
        pessimisticDrift: calibrated.drift,
        restart,
        retry,
        duration,
        evaluate(state) {
          return evaluateCombatState(zeroModel, null, state);
        }
      });
      return zeroModel;
    }

    const dt = duration / TIME_STEPS;
    const dx = 1 / HP_BINS;
    const surviveStep = Math.exp(-calibrated.deathHazard * dt);
    const deathStep = 1 - surviveStep;
    const deathElapsed =
      calibrated.deathHazard > 1e-9
        ? (1 - surviveStep * (1 + calibrated.deathHazard * dt)) / (calibrated.deathHazard * Math.max(1e-12, deathStep))
        : 0.5 * dt;

    const shifts = buildStepKernel(calibrated.drift, calibrated.sigma, dt, dx);

    // Pessimistic drift for restart gating: 80th-percentile optimistic continuation speed makes saving conservative.
    const statSe = calibrated.sigma / Math.sqrt(Math.max(1, calibrated.stats.totalSpentSeconds));
    const modelUncertainty = 0.08 * Math.max(Math.abs(calibrated.drift), 1 / duration);
    const driftSpread = Math.hypot(statSe, modelUncertainty);
    const pessimisticDrift = calibrated.drift + PESSIMISTIC_Z80 * driftSpread;
    const pessimisticShifts = buildStepKernel(pessimisticDrift, calibrated.sigma, dt, dx);

    const baseline =
      (calibrated.stats.totalSpentSeconds + calibrated.stats.trials * retry) /
      Math.max(1e-9, calibrated.stats.successes);

    const bufA = new Float64Array(HP_BINS + 1);
    const bufB = new Float64Array(HP_BINS + 1);

    function evaluateTable(freshGuess, retain = false, stepShifts = shifts) {
      const resetCost = restart + freshGuess;
      const timeoutCost = retry + freshGuess;
      const deathCost = deathElapsed + retry + freshGuess;
      let prev = bufA;
      let next = bufB;
      prev.fill(Math.min(resetCost, timeoutCost));
      prev[0] = 0;
      next[0] = 0;
      const rows = retain ? [prev.slice()] : null;
      const keepRows = retain ? [new Float64Array(HP_BINS + 1).fill(timeoutCost)] : null;
      if (keepRows) keepRows[0][0] = 0;

      for (let t = 1; t <= TIME_STEPS; t++) {
        const keepRow = retain ? new Float64Array(HP_BINS + 1) : null;
        for (let b = 1; b <= HP_BINS; b++) {
          let expectedFuture = 0;
          let clearProbInStep = 0;
          for (let i = 0; i < stepShifts.length; i++) {
            const target = b - stepShifts[i].delta;
            if (target <= 0) {
              clearProbInStep += stepShifts[i].weight;
            } else {
              const clamped = target > HP_BINS ? HP_BINS : target;
              expectedFuture += stepShifts[i].weight * prev[clamped];
            }
          }
          const stepTime = dt * (1 - 0.5 * clearProbInStep);
          const keep = surviveStep * (stepTime + expectedFuture) + deathStep * deathCost;
          if (keepRow) keepRow[b] = keep;
          next[b] = keep < resetCost ? keep : resetCost;
        }
        if (retain) {
          rows.push(next.slice());
          keepRows.push(keepRow);
        }
        [prev, next] = [next, prev];
      }
      return retain ? { values: rows, keep: keepRows } : prev[HP_BINS];
    }

    function buildCommitTable(freshValue, stepShifts = shifts) {
      const timeoutCost = retry + freshValue;
      const deathCost = deathElapsed + retry + freshValue;
      let prev = new Float64Array(HP_BINS + 1).fill(timeoutCost);
      prev[0] = 0;
      const rows = [prev.slice()];
      for (let t = 1; t <= TIME_STEPS; t++) {
        const next = new Float64Array(HP_BINS + 1);
        for (let b = 1; b <= HP_BINS; b++) {
          let expectedFuture = 0;
          let clearProbInStep = 0;
          for (let i = 0; i < stepShifts.length; i++) {
            const target = b - stepShifts[i].delta;
            if (target <= 0) {
              clearProbInStep += stepShifts[i].weight;
            } else {
              const clamped = target > HP_BINS ? HP_BINS : target;
              expectedFuture += stepShifts[i].weight * prev[clamped];
            }
          }
          const stepTime = dt * (1 - 0.5 * clearProbInStep);
          next[b] = surviveStep * (stepTime + expectedFuture) + deathStep * deathCost;
        }
        rows.push(next);
        prev = next;
      }
      return rows;
    }

    let low = 0;
    let high = Number.isFinite(baseline) && baseline > 0 ? baseline : duration * 100;
    for (let i = 0; i < 60; i++) {
      const mid = (low + high) / 2;
      if (evaluateTable(mid, false) > mid) low = mid;
      else high = mid;
    }
    const fresh = (low + high) / 2;
    const nominal = evaluateTable(fresh, true, shifts);
    const pessimistic = evaluateTable(fresh, true, pessimisticShifts);
    const grids = {
      values: nominal.values,
      keep: nominal.keep,
      pessimisticKeep: pessimistic.keep,
      commit: buildCommitTable(fresh, shifts),
      pessimisticCommit: buildCommitTable(fresh, pessimisticShifts)
    };

    const model = Object.freeze({
      calibrated,
      fresh,
      baseline,
      pessimisticDrift,
      restart,
      retry,
      duration,
      dt,
      hpBins: HP_BINS,
      timeSteps: TIME_STEPS,
      evaluate(state) {
        return evaluateCombatState(model, grids, state);
      }
    });

    if (cache.size >= 64) cache.delete(cache.keys().next().value);
    cache.set(key, model);
    return model;
  }

  function bilinearLookup(grid, tFloat, bFloat) {
    const tLo = clamp(Math.floor(tFloat), 0, TIME_STEPS);
    const tHi = clamp(tLo + 1, 0, TIME_STEPS);
    const bLo = clamp(Math.floor(bFloat), 0, HP_BINS);
    const bHi = clamp(bLo + 1, 0, HP_BINS);
    const ft = clamp01(tFloat - tLo);
    const fb = clamp01(bFloat - bLo);
    const v00 = grid[tLo][bLo];
    const v01 = grid[tLo][bHi];
    const v10 = grid[tHi][bLo];
    const v11 = grid[tHi][bHi];
    const v0 = v00 + (v01 - v00) * fb;
    const v1 = v10 + (v11 - v10) * fb;
    return v0 + (v1 - v0) * ft;
  }

  function evaluateCombatState(model, grids, state) {
    if (!model || !state || typeof state !== "object") return null;
    const { calibrated, duration, restart, retry, fresh } = model;
    const remainingHpRatio = clamp01(Number(state.remainingHpRatio));
    const remainingSeconds = clamp(Number(state.remainingSeconds), 0, duration);
    const elapsedSeconds = Number.isFinite(Number(state.elapsedSeconds))
      ? clamp(Number(state.elapsedSeconds), 0, duration)
      : Math.max(0, duration - remainingSeconds);
    const warmupSeconds =
      Number.isFinite(Number(state.warmupSeconds)) && Number(state.warmupSeconds) >= 0
        ? Number(state.warmupSeconds)
        : DEFAULT_WARMUP_SECONDS;
    const playerHpRatio = Number.isFinite(Number(state.playerHpRatio)) ? clamp01(Number(state.playerHpRatio)) : 1;
    const isDryad = Boolean(state.isDryad || isDryadMonsterHrid(state.monsterHrid));
    const isDeathDominated = calibrated.dominantFailure === "death";
    const confidenceLevel = calibrated.lowConfidence || isDeathDominated || isDryad ? "low" : "normal";
    const expectedRemainingSeconds =
      calibrated.drift > 1e-6 ? remainingHpRatio / calibrated.drift : remainingHpRatio > 0 ? Infinity : 0;

    if (remainingHpRatio <= 0) {
      return {
        decision: "done",
        liveChance: 1,
        freshChance: calibrated.freshChance,
        continueSeconds: 0,
        commitSeconds: 0,
        restartSeconds: restart + fresh,
        saving: 0,
        pessimisticSaving: 0,
        expectedRemainingSeconds: 0,
        qualifiesRestart: false,
        staysRestart: false,
        remainingHpRatio: 0,
        remainingSeconds,
        elapsedSeconds,
        playerHpRatio,
        dominantFailure: calibrated.dominantFailure,
        trials: calibrated.stats.trials,
        lowConfidence: calibrated.lowConfidence,
        isDryad,
        isTimeoutCertain: false,
        suppressedReason: "",
        confidenceLevel
      };
    }

    if (playerHpRatio <= 0) {
      return {
        decision: "ended",
        liveChance: 0,
        freshChance: calibrated.freshChance,
        continueSeconds: retry + fresh,
        commitSeconds: retry + fresh,
        restartSeconds: restart + fresh,
        saving: 0,
        pessimisticSaving: 0,
        expectedRemainingSeconds,
        qualifiesRestart: false,
        staysRestart: false,
        remainingHpRatio,
        remainingSeconds,
        elapsedSeconds,
        playerHpRatio: 0,
        dominantFailure: calibrated.dominantFailure,
        trials: calibrated.stats.trials,
        lowConfidence: calibrated.lowConfidence,
        isDryad,
        isTimeoutCertain: false,
        suppressedReason: "",
        confidenceLevel
      };
    }

    const liveChance =
      calibrated.freshChance <= 0
        ? 0
        : clearProbability(
            remainingHpRatio,
            remainingSeconds,
            calibrated.drift,
            calibrated.sigma,
            calibrated.deathHazard
          );

    if (!grids || !Number.isFinite(fresh)) {
      return {
        decision: "unavailable",
        liveChance,
        freshChance: calibrated.freshChance,
        continueSeconds: Infinity,
        commitSeconds: Infinity,
        restartSeconds: Infinity,
        saving: 0,
        pessimisticSaving: 0,
        expectedRemainingSeconds,
        qualifiesRestart: false,
        staysRestart: false,
        remainingHpRatio,
        remainingSeconds,
        elapsedSeconds,
        playerHpRatio,
        dominantFailure: calibrated.dominantFailure,
        trials: calibrated.stats.trials,
        lowConfidence: calibrated.lowConfidence,
        isDryad,
        isTimeoutCertain: false,
        suppressedReason: "fresh_too_low",
        confidenceLevel
      };
    }

    const restartSeconds = restart + fresh;
    const tFloat = clamp(remainingSeconds / model.dt, 0, TIME_STEPS);
    const bFloat = clamp(remainingHpRatio * HP_BINS, 0, HP_BINS);
    // Keep one-step optimal continuation ("继续一步再决策") distinct from commit-to-end ("打完本场").
    // Note: in a 2s-step DP, oneStepKeep - restartSeconds is bounded by dt = 2s inside the restart region,
    // so optimal-stopping entry uses pessimisticOneStepKeep > restartSeconds while saving magnitude
    // (for > 5s entry / < 2s hysteresis exit) uses commitSeconds - restartSeconds.
    const oneStepKeep = remainingSeconds <= 1e-6 ? retry + fresh : bilinearLookup(grids.keep, tFloat, bFloat);
    const pessimisticOneStepKeep =
      remainingSeconds <= 1e-6 ? retry + fresh : bilinearLookup(grids.pessimisticKeep, tFloat, bFloat);
    const commitSeconds = remainingSeconds <= 1e-6 ? retry + fresh : bilinearLookup(grids.commit, tFloat, bFloat);
    const pessimisticCommitSeconds =
      remainingSeconds <= 1e-6 ? retry + fresh : bilinearLookup(grids.pessimisticCommit, tFloat, bFloat);
    const continueSeconds = oneStepKeep;
    const oneStepSaving = oneStepKeep - restartSeconds;
    const pessimisticOneStepSaving = pessimisticOneStepKeep - restartSeconds;
    const saving = commitSeconds - restartSeconds;
    const pessimisticSaving = pessimisticCommitSeconds - restartSeconds;
    const inRestartRegion = oneStepKeep > restartSeconds + 1e-6;
    const inPessimisticRestartRegion = pessimisticOneStepKeep > restartSeconds + 1e-6;
    const isTimeoutCertain = liveChance < DRYAD_TIMEOUT_CERTAIN_CHANCE && remainingHpRatio > 0;

    let suppressedReason = "";
    if (calibrated.lowConfidence) {
      suppressedReason = "low_confidence";
    } else if (isDeathDominated) {
      suppressedReason = "death_dominated";
    } else if (isDryad && !isTimeoutCertain) {
      suppressedReason = "dryad_heal";
    }

    const canEvaluateRestart =
      !suppressedReason &&
      elapsedSeconds >= warmupSeconds &&
      remainingSeconds > 0 &&
      liveChance < calibrated.freshChance - 0.005;
    const canRestartNow = canEvaluateRestart && inRestartRegion;
    const qualifiesRestart =
      canRestartNow && inPessimisticRestartRegion && pessimisticSaving > RESTART_ENTER_SAVING_SECONDS;
    // Apply hysteresis to the one-step boundary too so a single crit does not cancel a high-saving
    // restart advice while full-room saving remains >= 2s and waiting 2s barely beats restarting.
    const staysRestart =
      canEvaluateRestart &&
      oneStepSaving >= -RESTART_STAY_ONE_STEP_TOLERANCE_SECONDS &&
      saving >= RESTART_EXIT_SAVING_SECONDS;

    let decision = "continue";
    if (remainingSeconds <= 1e-6) {
      decision = "continue";
    } else if (!suppressedReason && elapsedSeconds < warmupSeconds) {
      decision = "warmup";
    } else if (qualifiesRestart) {
      decision = "restart";
    }

    return {
      decision,
      liveChance,
      freshChance: calibrated.freshChance,
      continueSeconds,
      commitSeconds,
      restartSeconds,
      oneStepSaving,
      pessimisticOneStepSaving,
      saving,
      pessimisticSaving,
      pessimisticDrift: model.pessimisticDrift,
      expectedRemainingSeconds,
      qualifiesRestart,
      staysRestart,
      remainingHpRatio,
      remainingSeconds,
      elapsedSeconds,
      playerHpRatio,
      dominantFailure: calibrated.dominantFailure,
      trials: calibrated.stats.trials,
      lowConfidence: calibrated.lowConfidence,
      isDryad,
      isTimeoutCertain,
      suppressedReason,
      confidenceLevel,
      engineMode: "analytic-fallback"
    };
  }

  // Exact renewal-theory restart evaluation driven by WASM mid-fight continuation Monte Carlo.
  // Models both player HP/MP/cooldowns/CCs and non-stationary monster mechanics (Dryad heal, death rooms).
  function evaluateResumedCombatState(rawBaselineStats, resumeResult, options = {}) {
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

    const extracted = extractStats(rawBaselineStats);
    const freshChance = extracted ? extracted.clearChance : NaN;
    const freshWilsonUpper = extracted ? wilsonUpper(extracted.successes, extracted.trials) : 0;
    const baselineTrials = extracted ? extracted.trials : 0;
    const lowConfidence = baselineTrials < minTrials;
    const dominantFailure = !extracted
      ? ""
      : extracted.successes >= extracted.trials
        ? "none"
        : extracted.failedByDeath > extracted.failedByTimeout
          ? "death"
          : "timeout";
    const confidenceLevel = lowConfidence ? "low" : trackingCompleteness === "full" ? "exact" : "partial";

    const hasTiming = Number.isFinite(restart) && restart > 0 && Number.isFinite(retry) && retry >= 0;
    const baselineModel =
      extracted && hasTiming ? solveCombatRestart(extracted, { duration, restart, retry, minTrials }) : null;
    const fresh =
      baselineModel && Number.isFinite(baselineModel.fresh)
        ? baselineModel.fresh
        : extracted && extracted.successes > 0 && hasTiming
          ? (extracted.totalSpentSeconds + extracted.trials * retry) / extracted.successes
          : Infinity;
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

    if (remainingHpRatio <= 0) {
      return {
        ...baseOut,
        decision: "done",
        liveChance: 1,
        continueSeconds: 0,
        commitSeconds: 0,
        restartSeconds,
        saving: 0,
        pessimisticSaving: 0,
        qualifiesRestart: false,
        staysRestart: false,
        suppressedReason: ""
      };
    }

    if (playerHpRatio <= 0) {
      return {
        ...baseOut,
        decision: "ended",
        liveChance: 0,
        continueSeconds: Number.isFinite(fresh) ? retry + fresh : Infinity,
        commitSeconds: Number.isFinite(fresh) ? retry + fresh : Infinity,
        restartSeconds,
        saving: 0,
        pessimisticSaving: 0,
        qualifiesRestart: false,
        staysRestart: false,
        suppressedReason: ""
      };
    }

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

    // Exact renewal-theory expected time to clear if committing to this attempt:
    // E[T_rem] + (1 - P_win) * (retry + fresh).
    const commitSeconds = meanRemSpent + (1 - liveChance) * (retry + fresh);
    const saving = commitSeconds - restartSeconds;

    // Conservative bound accounting for finite Monte Carlo SE (higher z when mid-battle partial tracking).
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

  function createRestartGate() {
    return {
      key: "",
      active: false,
      pendingSinceMs: null,
      confirmCount: 0
    };
  }

  function resetRestartGate(gate, key = "") {
    if (!gate) return;
    gate.key = String(key || "");
    gate.active = false;
    gate.pendingSinceMs = null;
    gate.confirmCount = 0;
  }

  // Hysteresis + consecutive confirmation (>= 2 evaluations spanning >= 1s) to prevent threshold chatter.
  function applyRestartGate(gate, evaluation, nowMs, key = "") {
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

  root.MwiLabyrinthLiveCombat = Object.freeze({
    DEFAULT_DURATION,
    DEFAULT_WARMUP_SECONDS,
    MIN_PRIOR_TRIALS,
    RESTART_ENTER_SAVING_SECONDS,
    RESTART_EXIT_SAVING_SECONDS,
    RESTART_CONFIRM_COUNT,
    RESTART_CONFIRM_SPAN_MS,
    WILSON_MIN_FRESH_UPPER,
    DRYAD_TIMEOUT_CERTAIN_CHANCE,
    DRYAD_MONSTER_HRID,
    isDryadMonsterHrid,
    wilsonUpper,
    normalCdf,
    clearMoments,
    clearProbability,
    calibrateFromStats,
    solveCombatRestart,
    evaluateResumedCombatState,
    createRestartGate,
    resetRestartGate,
    applyRestartGate,
    clearCache: () => cache.clear()
  });
})(globalThis);
