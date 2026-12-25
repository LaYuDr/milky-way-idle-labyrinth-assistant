// 战斗等级曲线紧致 16×Float64 布局、确定性分块、Chan 并行矩合并、Wilson 置信界与战斗经验汇总

export const SKILLS = Object.freeze(["stamina", "intelligence", "attack", "melee", "defense", "ranged", "magic"]);
export const COMBAT_SKILLS = SKILLS;
export const STRIDE = 16;
export const DEFAULT_MAX_LEVEL = 300;
export const DEFAULT_BASE_SEED = 88421001;
export const DEFAULT_BASE_TRIALS = 250;
export const DEFAULT_CHUNK_TRIALS = 250;
export const DEFAULT_REFINEMENT_BUFFER = 15;
export const DEFAULT_ANOMALY_BUFFER = 5;

export const IDX_TRIALS = 0;
export const IDX_SUCCESSES = 1;
export const IDX_FAILED_DEATH = 2;
export const IDX_FAILED_TIMEOUT = 3;
export const IDX_TOTAL_SPENT = 4;
export const IDX_MIN_ELAPSED = 5;
export const IDX_MAX_ELAPSED = 6;
export const IDX_DURATION_M2 = 7;
export const IDX_DURATION_COMOMENT = 8;
export const IDX_XP_BASE = 9;

function finite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function nonNegativeInt(value) {
  const n = Math.floor(finite(value, 0));
  return n > 0 ? n : 0;
}

function clamp01(value) {
  const n = finite(value, 0);
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

export function isArrayBuffer(value) {
  return Boolean(
    value && (value instanceof ArrayBuffer || Object.prototype.toString.call(value) === "[object ArrayBuffer]")
  );
}

// 确定性 32 位 SplitMix/Murmur 终结器，chunk 0 保持 baseSeed 与历史单块对齐。
export function chunkSeed(baseSeed, chunkIndex) {
  const base = Number(baseSeed) >>> 0 || 173;
  const index = Math.max(0, Math.floor(finite(chunkIndex, 0))) >>> 0;
  if (index === 0) return base;
  let h = (base ^ Math.imul(index, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

// 将增量场数切分为前缀对齐的确定性分块，覆盖 [existingTrials, targetTrials)。
export function buildChunkPlan(
  existingTrials,
  targetTrials,
  { baseSeed = DEFAULT_BASE_SEED, chunkSize = DEFAULT_CHUNK_TRIALS } = {}
) {
  const current = nonNegativeInt(existingTrials);
  const target = nonNegativeInt(targetTrials);
  if (target <= current) return [];
  const base = Number(baseSeed) >>> 0 || DEFAULT_BASE_SEED;
  const quantum = Math.max(1, Math.min(3000, nonNegativeInt(chunkSize) || DEFAULT_CHUNK_TRIALS));
  const plan = [];
  let covered = current;
  let chunkIndex = Math.floor(current / quantum);
  if (current > 0 && current % quantum !== 0) chunkIndex += 1;
  while (covered < target) {
    const remaining = target - covered;
    const trials = Math.min(quantum, remaining);
    plan.push({
      chunkIndex,
      startIndex: covered,
      trials,
      seed: base
    });
    covered += trials;
    chunkIndex += 1;
  }
  return plan;
}

function extractXpArray(raw) {
  const xp = new Float64Array(SKILLS.length);
  if (!raw) return xp;
  if (Array.isArray(raw) || ArrayBuffer.isView(raw)) {
    for (let i = 0; i < SKILLS.length; i += 1) xp[i] = Math.max(0, finite(raw[i], 0));
    return xp;
  }
  let source = raw;
  if (raw.experienceGained && typeof raw.experienceGained === "object") {
    const players = Object.values(raw.experienceGained);
    source = players[0] || null;
  }
  if (source && typeof source === "object") {
    for (let i = 0; i < SKILLS.length; i += 1) xp[i] = Math.max(0, finite(source[SKILLS[i]], 0));
  }
  return xp;
}

export function normalizeStats(raw) {
  if (!raw || typeof raw !== "object") return null;
  const trials = nonNegativeInt(raw.trials ?? raw.completedTrials);
  if (trials <= 0) return null;
  const successes = Math.min(trials, nonNegativeInt(raw.successes));
  let failedByDeath = nonNegativeInt(raw.failedByDeath);
  let failedByTimeout = nonNegativeInt(raw.failedByTimeout);
  const failures = trials - successes;
  if (failedByDeath + failedByTimeout !== failures) {
    failedByDeath = Math.min(failures, failedByDeath);
    failedByTimeout = failures - failedByDeath;
  }
  const totalSpentSeconds = Math.max(0, finite(raw.totalSpentSeconds, 0));
  const minElapsedSeconds = Math.max(0, finite(raw.minElapsedSeconds, 0));
  const maxElapsedSeconds = Math.max(minElapsedSeconds, finite(raw.maxElapsedSeconds, minElapsedSeconds));
  let durationM2SecondsSquared = finite(raw.durationM2SecondsSquared, NaN);
  let durationSuccessComomentSeconds = finite(raw.durationSuccessComomentSeconds, NaN);
  if (!Number.isFinite(durationM2SecondsSquared) && Number.isFinite(raw.durationSquaredSeconds)) {
    const mean = totalSpentSeconds / trials;
    durationM2SecondsSquared = Math.max(0, raw.durationSquaredSeconds - totalSpentSeconds * mean);
  }
  if (!Number.isFinite(durationSuccessComomentSeconds) && Number.isFinite(raw.successSpentSeconds)) {
    durationSuccessComomentSeconds = raw.successSpentSeconds - totalSpentSeconds * (successes / trials);
  }
  const xp = extractXpArray(raw.xp || raw);
  return {
    trials,
    successes,
    failedByDeath,
    failedByTimeout,
    totalSpentSeconds,
    minElapsedSeconds,
    maxElapsedSeconds,
    durationM2SecondsSquared: Number.isFinite(durationM2SecondsSquared) ? Math.max(0, durationM2SecondsSquared) : 0,
    durationSuccessComomentSeconds: Number.isFinite(durationSuccessComomentSeconds)
      ? durationSuccessComomentSeconds
      : 0,
    xp
  };
}

// 精确 Chan (1979) 并行中心矩与协矩合并。
export function mergeStats(leftRaw, rightRaw) {
  const a = normalizeStats(leftRaw);
  const b = normalizeStats(rightRaw);
  if (!a) return b;
  if (!b) return a;
  const nA = a.trials;
  const nB = b.trials;
  const n = nA + nB;
  const meanTA = a.totalSpentSeconds / nA;
  const meanTB = b.totalSpentSeconds / nB;
  const meanYA = a.successes / nA;
  const meanYB = b.successes / nB;
  const deltaT = meanTB - meanTA;
  const deltaY = meanYB - meanYA;
  const factor = (nA * nB) / n;
  const durationM2SecondsSquared = Math.max(
    0,
    a.durationM2SecondsSquared + b.durationM2SecondsSquared + deltaT * deltaT * factor
  );
  const durationSuccessComomentSeconds =
    a.durationSuccessComomentSeconds + b.durationSuccessComomentSeconds + deltaT * deltaY * factor;
  const xp = new Float64Array(SKILLS.length);
  for (let i = 0; i < SKILLS.length; i += 1) xp[i] = a.xp[i] + b.xp[i];
  return {
    trials: n,
    successes: a.successes + b.successes,
    failedByDeath: a.failedByDeath + b.failedByDeath,
    failedByTimeout: a.failedByTimeout + b.failedByTimeout,
    totalSpentSeconds: a.totalSpentSeconds + b.totalSpentSeconds,
    minElapsedSeconds: Math.min(a.minElapsedSeconds, b.minElapsedSeconds),
    maxElapsedSeconds: Math.max(a.maxElapsedSeconds, b.maxElapsedSeconds),
    durationM2SecondsSquared,
    durationSuccessComomentSeconds,
    xp
  };
}

export function createCurveBuffer(maxLevel = DEFAULT_MAX_LEVEL) {
  const levels = Math.max(1, nonNegativeInt(maxLevel) || DEFAULT_MAX_LEVEL);
  return new ArrayBuffer(levels * STRIDE * Float64Array.BYTES_PER_ELEMENT);
}

export function expandCurveBuffer(buffer, nextMaxLevel) {
  const currentView = ArrayBuffer.isView(buffer)
    ? new Float64Array(buffer.buffer, buffer.byteOffset, Math.floor(buffer.byteLength / 8))
    : new Float64Array(buffer);
  const currentLevels = Math.floor(currentView.length / STRIDE);
  const targetLevels = Math.max(currentLevels, nonNegativeInt(nextMaxLevel));
  if (targetLevels <= currentLevels) return currentView.buffer;
  const nextBuffer = createCurveBuffer(targetLevels);
  new Float64Array(nextBuffer).set(currentView);
  return nextBuffer;
}

export function writeLevel(view, level, rawStats) {
  const idx = Math.floor(Number(level)) - 1;
  const offset = idx * STRIDE;
  if (idx < 0 || offset + STRIDE > view.length) return false;
  const stats = normalizeStats(rawStats);
  if (!stats) {
    view.fill(0, offset, offset + STRIDE);
    return false;
  }
  view[offset + IDX_TRIALS] = stats.trials;
  view[offset + IDX_SUCCESSES] = stats.successes;
  view[offset + IDX_FAILED_DEATH] = stats.failedByDeath;
  view[offset + IDX_FAILED_TIMEOUT] = stats.failedByTimeout;
  view[offset + IDX_TOTAL_SPENT] = stats.totalSpentSeconds;
  view[offset + IDX_MIN_ELAPSED] = stats.minElapsedSeconds;
  view[offset + IDX_MAX_ELAPSED] = stats.maxElapsedSeconds;
  view[offset + IDX_DURATION_M2] = stats.durationM2SecondsSquared;
  view[offset + IDX_DURATION_COMOMENT] = stats.durationSuccessComomentSeconds;
  for (let i = 0; i < SKILLS.length; i += 1) view[offset + IDX_XP_BASE + i] = stats.xp[i];
  return true;
}

export function readLevel(view, level) {
  const idx = Math.floor(Number(level)) - 1;
  const offset = idx * STRIDE;
  if (idx < 0 || offset + STRIDE > view.length) return null;
  const trials = view[offset + IDX_TRIALS];
  if (!(trials > 0) || !Number.isFinite(trials)) return null;
  const xp = new Float64Array(SKILLS.length);
  for (let i = 0; i < SKILLS.length; i += 1) xp[i] = Math.max(0, view[offset + IDX_XP_BASE + i]);
  return {
    trials: Math.round(trials),
    successes: Math.round(view[offset + IDX_SUCCESSES]),
    failedByDeath: Math.round(view[offset + IDX_FAILED_DEATH]),
    failedByTimeout: Math.round(view[offset + IDX_FAILED_TIMEOUT]),
    totalSpentSeconds: view[offset + IDX_TOTAL_SPENT],
    minElapsedSeconds: view[offset + IDX_MIN_ELAPSED],
    maxElapsedSeconds: view[offset + IDX_MAX_ELAPSED],
    durationM2SecondsSquared: view[offset + IDX_DURATION_M2],
    durationSuccessComomentSeconds: view[offset + IDX_DURATION_COMOMENT],
    xp
  };
}

export function mergeIntoLevel(view, level, deltaStats) {
  const existing = readLevel(view, level);
  const merged = existing ? mergeStats(existing, deltaStats) : normalizeStats(deltaStats);
  if (!merged) return null;
  writeLevel(view, level, merged);
  return merged;
}

export function readTrialsAt(view, level) {
  const idx = Math.floor(Number(level)) - 1;
  const offset = idx * STRIDE;
  if (idx < 0 || offset + STRIDE > view.length) return 0;
  const t = view[offset + IDX_TRIALS];
  return Number.isFinite(t) && t > 0 ? Math.round(t) : 0;
}

export function toExperienceGained(xp) {
  const map = {};
  for (let i = 0; i < SKILLS.length; i += 1) map[SKILLS[i]] = Math.max(0, finite(xp?.[i], 0));
  return { player1: map };
}

export function toWorkerResult(rawStats, extra = {}) {
  const stats = normalizeStats(rawStats);
  if (!stats) return null;
  const { entrySeconds: rawEntrySeconds, ...restExtra } = extra && typeof extra === "object" ? extra : {};
  const entrySeconds =
    Number.isFinite(Number(rawEntrySeconds)) && Number(rawEntrySeconds) >= 0 ? Number(rawEntrySeconds) : 1;
  const clearChance = clamp01(stats.successes / stats.trials);
  const expectedSecondsPerClear =
    stats.successes > 0 ? (stats.totalSpentSeconds + stats.trials * entrySeconds) / stats.successes : Infinity;
  return {
    trials: stats.trials,
    completedTrials: stats.trials,
    statisticalTrials: stats.trials,
    successes: stats.successes,
    failures: stats.trials - stats.successes,
    failedByDeath: stats.failedByDeath,
    failedByTimeout: stats.failedByTimeout,
    clearChance,
    expectedSecondsPerClear,
    totalSpentSeconds: stats.totalSpentSeconds,
    minElapsedSeconds: stats.minElapsedSeconds,
    maxElapsedSeconds: stats.maxElapsedSeconds,
    durationM2SecondsSquared: stats.durationM2SecondsSquared,
    durationSuccessComomentSeconds: stats.durationSuccessComomentSeconds,
    experienceGained: toExperienceGained(stats.xp),
    ...restExtra
  };
}

export function wilsonLower(wins, trials, z = 1.96) {
  const n = Number(trials);
  const w = Number(wins);
  if (!(n > 0) || !Number.isFinite(n) || !Number.isFinite(w)) return 0;
  const p = clamp01(w / n);
  const z2 = z * z;
  return (p + z2 / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
}

export function wilsonUpper(wins, trials, z = 1.96) {
  const n = Number(trials);
  const w = Number(wins);
  if (!(n > 0) || !Number.isFinite(n) || !Number.isFinite(w)) return 0;
  const p = clamp01(w / n);
  const z2 = z * z;
  const half = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return clamp01((p + z2 / (2 * n) + half) / (1 + z2 / n));
}

// 选出需精化至 targetTrials 的等级：过渡带（±bufferRadius）、陡变异常点（±anomalyBuffer）或全区间。
export function selectRefinementLevels(
  view,
  maxLevel,
  targetTrials,
  {
    minLevel = 1,
    bufferRadius = DEFAULT_REFINEMENT_BUFFER,
    anomalyBuffer = DEFAULT_ANOMALY_BUFFER,
    forceFull = false
  } = {}
) {
  const lo = Math.max(1, Math.floor(finite(minLevel, 1)));
  const hi = Math.min(Math.floor(view.length / STRIDE), Math.max(lo, Math.floor(finite(maxLevel, DEFAULT_MAX_LEVEL))));
  const target = nonNegativeInt(targetTrials);
  if (target <= 0 || hi < lo) return [];

  if (forceFull) {
    const all = [];
    for (let lv = lo; lv <= hi; lv += 1) {
      if (readTrialsAt(view, lv) < target) all.push(lv);
    }
    return all;
  }

  const marked = new Uint8Array(hi + 1);
  const markRange = (center, radius) => {
    const start = Math.max(lo, center - radius);
    const end = Math.min(hi, center + radius);
    for (let k = start; k <= end; k += 1) marked[k] = 1;
  };

  let prevP = null;
  let prevDeath = null;
  let prevAvgT = null;
  let sawMixed = false;

  for (let lv = lo; lv <= hi; lv += 1) {
    const offset = (lv - 1) * STRIDE;
    const t = view[offset + IDX_TRIALS];
    if (!(t > 0)) continue;
    const s = view[offset + IDX_SUCCESSES];
    const d = view[offset + IDX_FAILED_DEATH];
    const spent = view[offset + IDX_TOTAL_SPENT];
    const p = s / t;
    const deathRatio = d / t;
    const avgT = spent / t;

    if (s > 0 && s < t) {
      sawMixed = true;
      markRange(lv, bufferRadius);
    }
    if (prevP !== null) {
      if (Math.abs(p - prevP) >= 0.05) {
        sawMixed = true;
        markRange(lv, bufferRadius);
        markRange(lv - 1, bufferRadius);
      } else if (Math.abs(deathRatio - prevDeath) >= 0.2 || (prevAvgT > 0 && Math.abs(avgT - prevAvgT) > 15)) {
        markRange(lv, anomalyBuffer);
      }
    }
    prevP = p;
    prevDeath = deathRatio;
    prevAvgT = avgT;
  }

  // 全程 100% 胜率时精化上尾区，确保搜索上限处的 Wilson 99% 下界准确。
  if (!sawMixed && prevP === 1) {
    markRange(hi, bufferRadius);
  }

  const levels = [];
  for (let lv = lo; lv <= hi; lv += 1) {
    if (marked[lv] && readTrialsAt(view, lv) < target) levels.push(lv);
  }
  return levels;
}

// 战斗经验统计汇总（原 combat-experience.js 合并）
export function summarizeCombatExperience(result, entrySeconds = 1) {
  const { trials, successes, totalSpentSeconds, experienceGained } = result || {};
  if (
    !Number.isSafeInteger(trials) ||
    trials < 1 ||
    !Number.isSafeInteger(successes) ||
    successes < 0 ||
    successes > trials ||
    !Number.isFinite(totalSpentSeconds) ||
    totalSpentSeconds < 0 ||
    !Number.isFinite(entrySeconds) ||
    entrySeconds < 0
  ) {
    throw new Error("战斗经验统计无效");
  }
  if (!experienceGained || typeof experienceGained !== "object") {
    throw new Error("缺少战斗经验数据，请重新计算");
  }
  const players = Object.values(experienceGained);
  if (players.length > 1 || (successes > 0 && players.length !== 1)) {
    throw new Error("战斗经验角色数据不一致");
  }
  const values = players[0] || Object.fromEntries(SKILLS.map((key) => [key, 0]));
  if (!SKILLS.every((key) => Number.isFinite(values[key]) && values[key] >= 0)) {
    throw new Error("战斗技能经验无效");
  }
  const totalExperience = SKILLS.reduce((sum, key) => sum + values[key], 0);
  const elapsed = totalSpentSeconds + trials * entrySeconds;
  if (!Number.isFinite(totalExperience) || elapsed <= 0 || (!successes && totalExperience > 0)) {
    throw new Error("战斗经验与对局统计不一致");
  }
  return {
    version: 1,
    totalExperience,
    experiencePerRoom: successes ? totalExperience / successes : null,
    experiencePerAttempt: totalExperience / trials,
    experiencePerHour: (totalExperience / elapsed) * 3600,
    elapsedSeconds: elapsed,
    bySkill: Object.fromEntries(
      SKILLS.map((key) => [
        key,
        {
          experiencePerRoom: successes ? values[key] / successes : null,
          experiencePerHour: (values[key] / elapsed) * 3600
        }
      ])
    )
  };
}
