// 经验效率计算与非单调区间扫描策略（纯函数，无状态）

export function rate({ chance, successSeconds, experience, duration = 120, entry = 1 }) {
  if (
    ![chance, experience, duration, entry].every(Number.isFinite) ||
    chance < 0 ||
    chance > 1 ||
    experience < 0 ||
    duration <= 0 ||
    entry < 0
  ) {
    return null;
  }
  if (chance === 0) return 0;
  if (!Number.isFinite(successSeconds) || successSeconds < 0 || successSeconds > duration + 1e-8) return null;
  const seconds = chance * Math.min(successSeconds, duration) + (1 - chance) * duration + entry;
  return seconds > 0 ? (3600 * chance * experience) / seconds : null;
}

const DEFAULT_YIELD_BUDGET_MS = 8;

function nowMs() {
  return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
}

function defaultMacrotaskYield() {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

// 在有界并发批次内求值，再按等级升序合并，确保调度顺序不影响平局或区间边界。
export async function scan({
  minLevel = 1,
  maxLevel,
  target,
  evaluate,
  concurrency = 1,
  tailLevels = null,
  futureUpperBound = null,
  onProgress = () => {},
  cancelled = () => false,
  yieldControl = null,
  yieldBudgetMs = null
}) {
  if (
    !Number.isInteger(minLevel) ||
    !Number.isInteger(maxLevel) ||
    minLevel < 1 ||
    maxLevel < minLevel ||
    !Number.isFinite(target) ||
    target < 0 ||
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 16 ||
    (tailLevels !== null && (!Number.isInteger(tailLevels) || tailLevels < 0))
  ) {
    throw new Error("经验目标或等级范围无效");
  }

  const hasCustomYield = typeof yieldControl === "function";
  const hasExplicitBudget = Number.isFinite(yieldBudgetMs) && yieldBudgetMs >= 0;
  const sliceBudgetMs = hasExplicitBudget ? yieldBudgetMs : DEFAULT_YIELD_BUDGET_MS;
  const doYield = hasCustomYield ? yieldControl : defaultMacrotaskYield;

  const ranges = [];
  let best = null;
  let peak = null;
  let firstMiss = null;
  let stopReason = null;
  let scannedTo = minLevel - 1;
  let sliceStart = nowMs();
  let didInitialCustomYield = false;

  for (let next = minLevel; next <= maxLevel;) {
    if (cancelled()) throw new Error("计算输入已变化");
    const end = Math.min(
      maxLevel,
      next + Math.min(concurrency, tailLevels === null ? concurrency : tailLevels + 1) - 1,
      firstMiss !== null && tailLevels !== null ? firstMiss + tailLevels : Infinity
    );

    let lastSample = null;
    if (end === next) {
      const level = next;
      const raw = evaluate(level);
      const sample = raw && typeof raw.then === "function" ? await raw : raw;
      if (cancelled()) throw new Error("计算输入已变化");
      const hourly = sample?.experiencePerHour;
      if (!Number.isFinite(hourly) || hourly < 0) throw new Error("缺少有效的经验效率数据");
      const current = { ...sample, roomLevel: level };
      scannedTo = level;
      lastSample = sample;
      if (!peak || hourly > peak.experiencePerHour) peak = current;
      if (hourly > target) {
        firstMiss = null;
        best = current;
        const last = ranges.at(-1);
        if (last && last[1] === level - 1) last[1] = level;
        else ranges.push([level, level]);
      } else if (firstMiss === null) {
        firstMiss = level;
      }
    } else {
      const levels = Array.from({ length: end - next + 1 }, (_, i) => next + i);
      // 等待当前并发批次全部落定后再传播取消或失败，避免悬空任务泄漏到下一房间。
      const batch = await Promise.allSettled(levels.map((level) => Promise.resolve().then(() => evaluate(level))));
      if (cancelled()) throw new Error("计算输入已变化");
      const failure = batch.find((item) => item.status === "rejected");
      if (failure) throw failure.reason;

      for (let i = 0; i < levels.length; i += 1) {
        const level = levels[i];
        const sample = batch[i].value;
        const hourly = sample?.experiencePerHour;
        if (!Number.isFinite(hourly) || hourly < 0) throw new Error("缺少有效的经验效率数据");
        const current = { ...sample, roomLevel: level };
        scannedTo = level;
        lastSample = sample;
        if (!peak || hourly > peak.experiencePerHour) peak = current;
        if (hourly > target) {
          firstMiss = null;
          best = current;
          const last = ranges.at(-1);
          if (last && last[1] === level - 1) last[1] = level;
          else ranges.push([level, level]);
        } else if (firstMiss === null) {
          firstMiss = level;
        }
      }
    }

    onProgress({ completed: scannedTo - minLevel + 1, level: scannedTo });
    if (cancelled()) throw new Error("计算输入已变化");
    if (futureUpperBound && scannedTo < maxLevel) {
      const bound = futureUpperBound(lastSample, scannedTo, maxLevel);
      // 同时保住全区间真实峰值（包括无达标等级的场景）。
      const ceiling = Math.min(target, peak.experiencePerHour);
      if (Number.isFinite(bound) && bound >= 0 && (bound === 0 || bound + Math.max(1, bound) * 1e-10 < ceiling)) {
        stopReason = "certified-upper-bound";
        break;
      }
    }
    if (tailLevels !== null && firstMiss !== null && scannedTo >= firstMiss + tailLevels) {
      stopReason = "miss-window";
      break;
    }
    next = end + 1;
    if (next <= maxLevel) {
      const completed = scannedTo - minLevel + 1;
      const shouldInitialCustomYield =
        hasCustomYield && !hasExplicitBudget && !didInitialCustomYield && (concurrency > 1 || completed >= 8);
      if (shouldInitialCustomYield || nowMs() - sliceStart >= sliceBudgetMs) {
        if (shouldInitialCustomYield) didInitialCustomYield = true;
        await doYield();
        sliceStart = nowMs();
        if (cancelled()) throw new Error("计算输入已变化");
      }
    }
  }

  if (cancelled()) throw new Error("计算输入已变化");
  return {
    best,
    peak,
    ranges,
    minLevel,
    maxLevel: scannedTo,
    searchMaxLevel: maxLevel,
    stoppedEarly: scannedTo < maxLevel,
    stopReason,
    tailLevels,
    target,
    atSearchLimit: best?.roomLevel === maxLevel
  };
}

export const computeExperienceRate = rate;
export const scanExperienceRanges = scan;
