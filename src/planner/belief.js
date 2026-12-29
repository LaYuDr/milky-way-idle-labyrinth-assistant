// 纯 ESM 粒子信念模型：隐藏宝箱计数约束、红房先验混合分布、未知格机会估值与热循环快路径

import { gridNeighbors, binomialCdf } from "../core/utils.js";
import {
  ROOM_TYPE,
  SKILL_ROOMS,
  COMBAT_ROOMS,
  ROOM_META_BY_KEY,
  ROOM_DURATION_SECONDS,
  TRAVEL_SECONDS,
  getGridSize,
  floorLevelRange,
  treasureCountForFloor,
  getShroudSuccessRate,
  getBeaconRevealRooms,
  getTorchPreserveRate,
  getRoomTypeKey,
  wouldRoomBeSkipped,
  isRoomVisible,
  normalizeVariants,
  createCounterRng
} from "./rules.js";

function readSkipPair(room, key, skipContext) {
  if (!skipContext || !key) return null;
  let threshold;
  if (typeof skipContext.getSkipThreshold === "function") threshold = skipContext.getSkipThreshold(key, room);
  else if (skipContext.skipThresholds && Object.hasOwn(skipContext.skipThresholds, key)) {
    threshold = skipContext.skipThresholds[key];
  } else if (skipContext.profile?.rooms?.[key] && Object.hasOwn(skipContext.profile.rooms[key], "skipThreshold")) {
    threshold = skipContext.profile.rooms[key].skipThreshold;
  }

  let effectiveLevel;
  if (typeof skipContext.getEffectiveLevel === "function") effectiveLevel = skipContext.getEffectiveLevel(room, key);
  else if (skipContext.effectiveLevels && Object.hasOwn(skipContext.effectiveLevels, key)) {
    effectiveLevel = skipContext.effectiveLevels[key];
  } else if (skipContext.profile?.rooms?.[key] && Object.hasOwn(skipContext.profile.rooms[key], "effectiveLevel")) {
    effectiveLevel = skipContext.profile.rooms[key].effectiveLevel;
  }

  const eff = Number(effectiveLevel);
  const thr = Number(threshold);
  if (!Number.isFinite(eff) || eff <= 0 || !Number.isFinite(thr)) return null;
  return { effectiveLevel: eff, skipThreshold: thr };
}

function hasExplicitSkipInfo(room, key, skipContext) {
  return readSkipPair(room, key, skipContext) !== null;
}

// 基于可见 DOM 红白房标注交叉校准跳过阈值，防止临时增益或补给箱偏差导致红房先验漂移
export function calibrateSkipContextFromVisibleRooms(obs, skipContext = null) {
  if (!obs?.roomData || !Array.isArray(obs.roomData)) {
    return { skipContext, adjustments: [] };
  }
  const size = Number(obs.size) || obs.roomData.length;
  const maxWhiteByKey = new Map();
  const minRedByKey = new Map();

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (!isRoomVisible(obs, x, y)) continue;
      const room = obs.roomData[y]?.[x];
      if (!room || room.isCleared) continue;
      if (room.roomType !== ROOM_TYPE.SKILLING && room.roomType !== ROOM_TYPE.COMBAT) continue;
      if (typeof room.passable !== "boolean") continue;
      const lv = Number(room.recommendedLevel);
      if (!Number.isFinite(lv) || lv <= 0) continue;
      const key = getRoomTypeKey(room);
      if (!key) continue;
      if (room.passable === true) {
        const prev = maxWhiteByKey.get(key);
        if (prev === undefined || lv > prev) maxWhiteByKey.set(key, lv);
      } else {
        const prev = minRedByKey.get(key);
        if (prev === undefined || lv < prev) minRedByKey.set(key, lv);
      }
    }
  }

  if (maxWhiteByKey.size === 0 && minRedByKey.size === 0) {
    return { skipContext, adjustments: [] };
  }

  const nextEffective = { ...(skipContext?.effectiveLevels || {}) };
  const nextThresholds = { ...(skipContext?.skipThresholds || {}) };
  const adjustments = [];
  const observedKeys = new Set([...maxWhiteByKey.keys(), ...minRedByKey.keys()]);

  for (const key of observedKeys) {
    const meta = ROOM_META_BY_KEY?.[key] || null;
    const sampleRoom = meta?.isCombat
      ? { roomType: ROOM_TYPE.COMBAT, monsterHrid: meta.monsterHrid, recommendedLevel: 1 }
      : { roomType: ROOM_TYPE.SKILLING, skillHrid: meta?.skillHrid || `/skills/${key}`, recommendedLevel: 1 };
    const pair = readSkipPair(sampleRoom, key, skipContext);
    const maxWhite = maxWhiteByKey.get(key);
    const minRed = minRedByKey.get(key);
    if (maxWhite !== undefined && minRed !== undefined && maxWhite >= minRed) continue;

    if (pair) {
      const oldCutoff = pair.effectiveLevel + pair.skipThreshold;
      let newCutoff = oldCutoff;
      let reason = null;
      if (maxWhite !== undefined && oldCutoff <= maxWhite) {
        newCutoff = maxWhite + 1;
        reason = "white_override";
      } else if (minRed !== undefined && oldCutoff > minRed) {
        newCutoff = minRed;
        reason = "red_override";
      }
      if (reason) {
        nextEffective[key] = Math.max(1, pair.effectiveLevel + (newCutoff - oldCutoff));
        nextThresholds[key] = pair.skipThreshold;
        adjustments.push({ key, zh: meta?.zh || key, reason, oldCutoff, newCutoff });
      }
    } else if (maxWhite !== undefined || minRed !== undefined) {
      const inferredCutoff =
        maxWhite !== undefined && minRed !== undefined
          ? Math.ceil((maxWhite + 1 + minRed) / 2)
          : maxWhite !== undefined
            ? maxWhite + 1
            : minRed;
      nextEffective[key] = Math.max(1, inferredCutoff);
      nextThresholds[key] = 0;
      adjustments.push({
        key,
        zh: meta?.zh || key,
        reason: "inferred_from_visible",
        oldCutoff: null,
        newCutoff: inferredCutoff
      });
    }
  }

  if (adjustments.length === 0) {
    return { skipContext, adjustments: [] };
  }

  const calibratedContext = {
    ...(skipContext || {}),
    effectiveLevels: nextEffective,
    skipThresholds: nextThresholds,
    getEffectiveLevel(room, key) {
      if (Object.hasOwn(nextEffective, key)) return nextEffective[key];
      if (typeof skipContext?.getEffectiveLevel === "function") return skipContext.getEffectiveLevel(room, key);
      return skipContext?.profile?.rooms?.[key]?.effectiveLevel ?? 0;
    },
    getSkipThreshold(key, room) {
      if (Object.hasOwn(nextThresholds, key)) return nextThresholds[key];
      if (typeof skipContext?.getSkipThreshold === "function") return skipContext.getSkipThreshold(key, room);
      return skipContext?.profile?.rooms?.[key]?.skipThreshold;
    }
  };

  return { skipContext: calibratedContext, adjustments };
}

// 精确停时火把预算安全度评估：P(Binomial(m - 1, q) <= T - 1)
export function evaluateTorchSafety(obs, clearCells = [], shroudCells = [], options = {}) {
  const size = Number(obs?.size) || 8;
  const exitId = size * size - 1;
  const variants = normalizeVariants(options.variants || obs?.variants);
  const shroudSet = new Set(shroudCells || []);
  const torchCount = Math.max(0, Math.floor(Number(obs?.torchCount ?? 0)));
  const preserveRate = getTorchPreserveRate(obs?.torchItemHrid || "/items/expert_torch");
  const consumeProb = Math.min(1, Math.max(0, 1 - preserveRate));

  const billedIds = new Set();
  for (const id of clearCells || []) {
    if (!Number.isInteger(id) || id <= 0 || id >= size * size || shroudSet.has(id)) continue;
    const x = id % size;
    const y = (id / size) | 0;
    const room = obs?.roomData?.[y]?.[x];
    if (room?.isCleared || (room?.entryCount || 0) > 0) continue;
    if (id === exitId && !variants.exitConsumesTorch) continue;
    if (room?.roomType === ROOM_TYPE.TREASURE && !variants.treasureConsumesTorch) continue;
    billedIds.add(id);
  }
  if (variants.shroudConsumesTorch) {
    for (const id of shroudSet) {
      if (!Number.isInteger(id) || id <= 0 || id >= size * size) continue;
      const room = obs?.roomData?.[(id / size) | 0]?.[id % size];
      if (room?.isCleared || (room?.entryCount || 0) > 0) continue;
      billedIds.add(id);
    }
  }

  const billedRooms = billedIds.size;
  const expectedTorches = billedRooms * consumeProb;

  let safeProb = 1;
  if (billedRooms > 0) {
    if (torchCount <= 0) safeProb = 0;
    else if (billedRooms > torchCount) safeProb = binomialCdf(billedRooms - 1, consumeProb, torchCount - 1);
  }
  const surviveWithSpareProb =
    torchCount <= 0 ? 0 : billedRooms <= 0 ? 1 : binomialCdf(billedRooms, consumeProb, torchCount - 1);
  const expectedRemaining = Math.max(0, torchCount - expectedTorches);
  const status = safeProb >= 0.95 ? "safe" : safeProb >= 0.7 ? "warn" : "danger";

  return {
    billedRooms,
    torchCount,
    preserveRate,
    expectedTorches,
    expectedRemaining,
    safeProb,
    surviveWithSpareProb,
    status,
    insufficient: safeProb < 0.95
  };
}

export function classifyRoom(summary, params = {}) {
  const p = Number(summary.winRate) || 0;
  const sigma = Number(summary.shroudRate) || 0;
  const expectedSeconds = Number.isFinite(summary.expectedTotalSeconds) ? summary.expectedTotalSeconds : Infinity;
  const queueable = summary.queueable !== false;
  const strictRedRule = params.strictRedRule === true;
  const lambdaTime = Math.max(0, Number(params.lambdaTime) || 0);
  const shroudEffectiveCost = sigma > 0 ? (Number(params.shroudUnitCost) || 0) / sigma : Infinity;
  const torchCost = Number(params.torchUnitCost) || 0;
  const rewardValue = Number(summary.rewardValue) || 0;
  const grindCost =
    p > 0 && Number.isFinite(expectedSeconds) ? torchCost + lambdaTime * expectedSeconds - rewardValue : Infinity;
  const shroudNetCost = shroudEffectiveCost + (params.shroudConsumesTorch ? torchCost : 0);

  const wouldBeSteadyOrGrindable = p >= 0.9 || (p > 0.05 && grindCost < shroudNetCost);
  const grindableIfManualIgnoreSkip = !strictRedRule && !queueable && wouldBeSteadyOrGrindable;

  if (queueable && p >= 0.9) {
    return {
      category: "steady",
      fightCost: Math.max(0, grindCost),
      fightNetValue: -grindCost,
      shroudCost: shroudNetCost,
      grindableIfManualIgnoreSkip: false
    };
  }
  if (queueable && p > 0.05 && grindCost < shroudNetCost) {
    return {
      category: "grindable",
      fightCost: Math.max(0, grindCost),
      fightNetValue: -grindCost,
      shroudCost: shroudNetCost,
      grindableIfManualIgnoreSkip: false
    };
  }
  if (sigma > 0) {
    return {
      category: "shroud",
      fightCost: queueable && p > 0.05 ? Math.max(0, grindCost) : Infinity,
      fightNetValue: queueable && p > 0.05 ? -grindCost : -Infinity,
      shroudCost: shroudNetCost,
      grindableIfManualIgnoreSkip
    };
  }
  if (queueable && p > 1e-4) {
    return {
      category: "grindable",
      fightCost: Math.max(0, grindCost),
      fightNetValue: -grindCost,
      shroudCost: Infinity,
      grindableIfManualIgnoreSkip: false
    };
  }
  return {
    category: "unsolvable",
    fightCost: Infinity,
    fightNetValue: -Infinity,
    shroudCost: Infinity,
    grindableIfManualIgnoreSkip
  };
}

// 构建单层 20 房型离散先验混合分布（覆盖等级区间 L ~ U[20F, 20F+20]）
export function buildFloorMixture(options = {}) {
  const floor = Math.max(1, Math.floor(Number(options.floor) || 1));
  const range = floorLevelRange(floor);
  const variants = normalizeVariants(options.variants);
  const shroudItemHrid = options.shroudItemHrid || "/items/expert_shroud";
  const evaluateRoom = options.evaluateRoom;
  const skipContext = options.skipContext || null;
  const challengeRewardValue = Number(options.challengeRewardValue) || 0;
  const torchUnitCost = Number(options.torchUnitCost) || 0;
  const shroudUnitCost = Number(options.shroudUnitCost) || 0;
  const lambdaTime = Math.max(0, Number(options.lambdaTime) || 0);

  const allMeta = [
    ...SKILL_ROOMS.map((s) => ({ ...s, isCombat: false, roomType: ROOM_TYPE.SKILLING })),
    ...COMBAT_ROOMS.map((c) => ({ ...c, isCombat: true, roomType: ROOM_TYPE.COMBAT }))
  ];

  const skillRatio = variants.skillingCombatRatio;
  const rawSkillW = SKILL_ROOMS.map((s) => Math.max(0, Number(variants.roomTypeWeights?.[s.key] ?? 1)));
  const rawCombatW = COMBAT_ROOMS.map((c) => Math.max(0, Number(variants.roomTypeWeights?.[c.key] ?? 1)));
  const sumSkillW = rawSkillW.reduce((a, b) => a + b, 0) || 1;
  const sumCombatW = rawCombatW.reduce((a, b) => a + b, 0) || 1;

  const entries = [];
  const levelCount = range.max - range.min + 1;
  let knownRoomTypeCount = 0;

  for (let i = 0; i < allMeta.length; i += 1) {
    const meta = allMeta[i];
    const weight = meta.isCombat
      ? (1 - skillRatio) * (rawCombatW[i - SKILL_ROOMS.length] / sumCombatW)
      : skillRatio * (rawSkillW[i] / sumSkillW);

    const sampleRoom = meta.isCombat
      ? { roomType: ROOM_TYPE.COMBAT, monsterHrid: meta.monsterHrid, recommendedLevel: range.min }
      : { roomType: ROOM_TYPE.SKILLING, skillHrid: meta.skillHrid, recommendedLevel: range.min };
    const typeHasSkipInfo = hasExplicitSkipInfo(sampleRoom, meta.key, skipContext);
    let typeHasEvalSkip = false;

    let pSum = 0;
    let tsSum = 0;
    let tfSum = 0;
    let etSum = 0;
    let sigmaSum = 0;
    let redSigmaSum = 0;
    let redCount = 0;
    let queueableSum = 0;
    let bestCostSum = 0;
    let fightCostSum = 0;
    let shroudCostSum = 0;
    let passableSum = 0;
    let shroudNeedSum = 0;

    for (let lv = range.min; lv <= range.max; lv += 1) {
      const room = meta.isCombat
        ? { roomType: ROOM_TYPE.COMBAT, monsterHrid: meta.monsterHrid, recommendedLevel: lv }
        : { roomType: ROOM_TYPE.SKILLING, skillHrid: meta.skillHrid, recommendedLevel: lv };

      const ev = typeof evaluateRoom === "function" ? evaluateRoom(room) : null;

      let isRed;
      if (typeHasSkipInfo) {
        isRed = wouldRoomBeSkipped(room, skipContext);
      } else if (typeof ev?.wouldSkip === "boolean") {
        isRed = ev.wouldSkip;
        typeHasEvalSkip = true;
      } else {
        const fallbackP = Number(ev?.winRate);
        isRed = Number.isFinite(fallbackP) ? fallbackP < 0.5 : true;
      }

      const isPassable = !isRed;
      const rawP = Number(ev?.winRate);
      const p = Number.isFinite(rawP) ? Math.min(1, Math.max(0, rawP)) : isPassable ? 0.85 : 0;
      const ts = Number.isFinite(ev?.avgClearSeconds) ? ev.avgClearSeconds : 55;
      const tf = Number.isFinite(ev?.avgFailSeconds) ? ev.avgFailSeconds : ROOM_DURATION_SECONDS;
      const et = p > 0 ? (p * ts + (1 - p) * tf + TRAVEL_SECONDS) / p : Infinity;
      const sigma = getShroudSuccessRate(shroudItemHrid, lv, { strict: true }) || 0;
      const shroudCost =
        sigma > 0 ? shroudUnitCost / sigma + (variants.shroudConsumesTorch ? torchUnitCost : 0) : Infinity;
      const whiteFightCost = Math.max(
        0,
        torchUnitCost + (Number.isFinite(et) ? lambdaTime * et : 0) - challengeRewardValue
      );
      const effectiveFight = isPassable ? whiteFightCost : Infinity;
      const effectiveShroud = shroudCost;
      const bestCost = isPassable ? effectiveFight : effectiveShroud;
      const needsShroud = isRed && sigma > 0;

      pSum += p;
      tsSum += ts;
      tfSum += tf;
      etSum += Number.isFinite(et) ? Math.min(et, 3600) : 3600;
      sigmaSum += sigma;
      if (isRed) {
        redCount += 1;
        redSigmaSum += sigma;
      }
      queueableSum += isPassable ? 1 : 0;
      fightCostSum += Number.isFinite(effectiveFight) ? Math.min(effectiveFight, 1e6) : 1e6;
      shroudCostSum += Number.isFinite(effectiveShroud) ? Math.min(effectiveShroud, 1e6) : 1e6;
      bestCostSum += Number.isFinite(bestCost) ? Math.min(bestCost, 1e6) : 1e6;
      passableSum += isPassable ? 1 : 0;
      shroudNeedSum += needsShroud ? 1 / sigma : 0;
    }

    if (typeHasSkipInfo || typeHasEvalSkip) knownRoomTypeCount += 1;

    const avgP = pSum / levelCount;
    const avgSigma = sigmaSum / levelCount;
    const avgBestCost = bestCostSum / levelCount;
    const avgPassable = passableSum / levelCount;
    entries.push({
      key: meta.key,
      zh: meta.zh || meta.key,
      roomType: meta.roomType,
      skillHrid: meta.skillHrid || null,
      monsterHrid: meta.monsterHrid || null,
      weight,
      avgWinRate: avgP,
      avgClearSeconds: tsSum / levelCount,
      avgFailSeconds: tfSum / levelCount,
      avgExpectedSeconds: etSum / levelCount,
      avgShroudRate: avgSigma,
      avgRedShroudRate: redCount > 0 ? redSigmaSum / redCount : avgSigma,
      queueableRate: queueableSum / levelCount,
      avgFightCost: fightCostSum / levelCount,
      avgShroudCost: shroudCostSum / levelCount,
      avgBestCost,
      passableRate: avgPassable,
      redRate: 1 - avgPassable,
      expectedShrouds: shroudNeedSum / levelCount
    });
  }

  let meanCost = 0;
  let meanPassable = 0;
  let meanShrouds = 0;
  let weightedRedProb = 0;
  let weightedRedSigma = 0;
  for (const e of entries) {
    meanCost += e.weight * e.avgBestCost;
    meanPassable += e.weight * e.passableRate;
    meanShrouds += e.weight * e.expectedShrouds;
    weightedRedProb += e.weight * e.redRate;
    weightedRedSigma += e.weight * e.redRate * e.avgRedShroudRate;
  }
  let varCost = 0;
  for (const e of entries) {
    const diff = e.avgBestCost - meanCost;
    varCost += e.weight * diff * diff;
  }
  const avgRedShroudRate =
    weightedRedProb > 1e-12
      ? weightedRedSigma / weightedRedProb
      : entries.reduce((acc, e) => acc + e.weight * e.avgShroudRate, 0);

  return {
    floor,
    levelRange: range,
    entries,
    challengePrior: {
      meanCost,
      varCost,
      passableProb: meanPassable,
      redProb: Math.max(0, 1 - meanPassable),
      expectedShrouds: meanShrouds,
      avgRedShroudRate,
      skipContextKnown: knownRoomTypeCount === allMeta.length,
      knownRoomTypeCount
    }
  };
}

function placementWeight(id, size, placement) {
  const x = id % size;
  const y = (id / size) | 0;
  if (placement === "far_from_start") return x + y + 1;
  if (placement === "near_exit") return 1 / (size - 1 - x + (size - 1 - y) + 1);
  return 1;
}

// 由可见观测构建信念状态；rollout / VOI 内循环传 { skipUiStats: true, skipCalibration: true } 走热路径
export function createBeliefState(obs, options = {}) {
  const floor = Math.max(1, Math.floor(Number(obs?.currentFloor) || 1));
  const size = Number(obs?.size) || getGridSize(floor);
  const n = size * size;
  const exitId = n - 1;
  const variants = normalizeVariants(options.variants || obs?.variants);
  const skipUiStats = options.skipUiStats === true;
  const skipCalibration = options.skipCalibration === true;

  const unknownIds = [];
  let visibleUnclaimedTreasures = 0;
  let visibleClaimedTreasures = 0;

  for (let y = 0; y < size; y += 1) {
    const row = obs?.roomData?.[y];
    const rowOff = y * size;
    for (let x = 0; x < size; x += 1) {
      const id = rowOff + x;
      if (id === 0 || id === exitId) continue;
      if (!isRoomVisible(obs, x, y)) {
        unknownIds.push(id);
      } else {
        const room = row[x];
        if (room?.roomType === ROOM_TYPE.TREASURE) {
          if (room.isCleared) visibleClaimedTreasures += 1;
          else visibleUnclaimedTreasures += 1;
        }
      }
    }
  }

  const expectedTotal = treasureCountForFloor(floor);
  const totalTreasures = Number.isInteger(obs?.treasureTotal) ? obs.treasureTotal : expectedTotal;
  const remainingTreasures = Number.isInteger(obs?.treasureRemaining)
    ? obs.treasureRemaining
    : Math.max(0, totalTreasures - visibleClaimedTreasures);
  const hiddenTreasures = Math.min(unknownIds.length, Math.max(0, remainingTreasures - visibleUnclaimedTreasures));

  const calibrated =
    !skipCalibration && options.skipContext
      ? calibrateSkipContextFromVisibleRooms(obs, options.skipContext)
      : {
          skipContext: options.skipContext || null,
          adjustments: Array.isArray(options.calibrations) ? options.calibrations : []
        };
  const effectiveSkipContext = calibrated.skipContext;
  const mixture =
    options.mixture && (skipCalibration || calibrated.adjustments.length === 0)
      ? options.mixture
      : buildFloorMixture({ ...options, floor, variants, skipContext: effectiveSkipContext });

  const treasureProbByCell = new Float64Array(n);
  const expectedCellCost = new Float64Array(n);
  const cellCostVariance = new Float64Array(n);
  const passableProbByCell = new Float64Array(n);
  const redProbByCell = new Float64Array(n);

  const torchUnitCost = Number(options.torchUnitCost) || 0;
  const treasureCost = variants.treasureConsumesTorch ? torchUnitCost : 0;
  const treasureValue = Number(options.treasureValue) || 0;
  const netTreasureCost = Math.max(0, treasureCost - treasureValue);
  const ch = mixture.challengePrior;
  const unknownCount = unknownIds.length;

  let passableSum = 0;
  if (unknownCount > 0) {
    if (variants.treasurePlacement === "uniform") {
      // 均匀分布下各未知格后验完全相同，外提计算避免重复数组与循环开销
      const tau = Math.min(1, hiddenTreasures * (1 / unknownCount));
      const mean = tau * netTreasureCost + (1 - tau) * ch.meanCost;
      const dT = netTreasureCost - mean;
      const dC = ch.meanCost - mean;
      const variance = tau * dT * dT + (1 - tau) * (ch.varCost + dC * dC);
      const passP = Math.min(1, Math.max(0, tau + (1 - tau) * ch.passableProb));
      const redP = Math.max(0, 1 - passP);
      for (let i = 0; i < unknownCount; i += 1) {
        const id = unknownIds[i];
        treasureProbByCell[id] = tau;
        expectedCellCost[id] = mean;
        cellCostVariance[id] = variance;
        passableProbByCell[id] = passP;
        redProbByCell[id] = redP;
      }
      passableSum = passP * unknownCount;
    } else {
      const weights = new Float64Array(unknownCount);
      let weightSum = 0;
      for (let i = 0; i < unknownCount; i += 1) {
        const w = placementWeight(unknownIds[i], size, variants.treasurePlacement);
        weights[i] = w;
        weightSum += w;
      }
      if (weightSum <= 0) weightSum = 1;
      for (let i = 0; i < unknownCount; i += 1) {
        const id = unknownIds[i];
        const tau = Math.min(1, hiddenTreasures * (weights[i] / weightSum));
        const mean = tau * netTreasureCost + (1 - tau) * ch.meanCost;
        const dT = netTreasureCost - mean;
        const dC = ch.meanCost - mean;
        const variance = tau * dT * dT + (1 - tau) * (ch.varCost + dC * dC);
        const passP = Math.min(1, Math.max(0, tau + (1 - tau) * ch.passableProb));
        treasureProbByCell[id] = tau;
        expectedCellCost[id] = mean;
        cellCostVariance[id] = variance;
        passableProbByCell[id] = passP;
        redProbByCell[id] = Math.max(0, 1 - passP);
        passableSum += passP;
      }
    }
  }

  let unknownStats = null;
  if (!skipUiStats) {
    const avgTreasureProb = unknownCount > 0 ? hiddenTreasures / unknownCount : 0;
    const avgPassableProb = unknownCount > 0 ? passableSum / unknownCount : 1;

    const passableRoomTypes = mixture.entries
      .filter((e) => e.passableRate > 1e-6)
      .map((e) => ({
        key: e.key,
        zh: e.zh || ROOM_META_BY_KEY?.[e.key]?.zh || e.key,
        passableRate: e.passableRate,
        roomType: e.roomType
      }))
      .sort((a, b) => b.passableRate - a.passableRate || a.key.localeCompare(b.key));
    const redOnlyRoomTypeCount = mixture.entries.length - passableRoomTypes.length;

    let bestSingleBeaconReveal = 0;
    if (unknownCount > 0 && obs?.beaconItemHrid) {
      for (let cy = 0; cy < size; cy += 1) {
        for (let cx = 0; cx < size; cx += 1) {
          const rev = getBeaconRevealRooms(obs, cx, cy, { size, strict: true }).length;
          if (rev > bestSingleBeaconReveal) bestSingleBeaconReveal = rev;
        }
      }
    }
    const singleBeaconExpectedTreasures =
      unknownCount > 0 ? Math.min(hiddenTreasures, bestSingleBeaconReveal * avgTreasureProb) : 0;
    const singleBeaconExpectedWhites =
      unknownCount > 0 ? Math.max(0, bestSingleBeaconReveal - singleBeaconExpectedTreasures) * ch.passableProb : 0;

    unknownStats = {
      floor,
      levelRange: mixture.levelRange,
      unknownCount,
      totalTreasures,
      remainingTreasures,
      visibleUnclaimedTreasures,
      hiddenTreasures,
      treasureProb: avgTreasureProb,
      challengePassableProb: ch.passableProb,
      challengeRedProb: ch.redProb,
      passableProb: avgPassableProb,
      redProb: unknownCount > 0 ? Math.max(0, 1 - avgPassableProb) : 0,
      expectedRedShroudRate: ch.avgRedShroudRate,
      skipContextKnown: Boolean(ch.skipContextKnown),
      knownRoomTypeCount: ch.knownRoomTypeCount || 0,
      passableRoomTypes,
      redOnlyRoomTypeCount,
      calibrations: calibrated.adjustments,
      singleBeaconExpected: {
        maxRevealCount: bestSingleBeaconReveal,
        expectedTreasures: singleBeaconExpectedTreasures,
        expectedWhiteRooms: singleBeaconExpectedWhites,
        expectedPassableRooms: singleBeaconExpectedTreasures + singleBeaconExpectedWhites
      }
    };
  }

  return {
    floor,
    size,
    variants,
    unknownIds,
    totalTreasures,
    remainingTreasures,
    visibleUnclaimedTreasures,
    hiddenTreasures,
    mixture,
    calibratedSkipContext: effectiveSkipContext,
    calibrations: calibrated.adjustments,
    treasureProbByCell,
    expectedCellCost,
    cellCostVariance,
    passableProbByCell,
    redProbByCell,
    unknownStats
  };
}

// 评估路线沿途揭示未知邻格的一阶与二阶链式机会收益
export function evaluateRouteOpportunity(obs, belief, routeCellIds, options = {}) {
  const empty = {
    revealUnknownCount: 0,
    revealUnknownIds: [],
    secondOrderUnknownCount: 0,
    expectedFirstOrderTreasures: 0,
    expectedSecondOrderTreasures: 0,
    expectedFoundTreasures: 0,
    expectedPassableReveals: 0,
    firstOrderValue: 0,
    secondOrderValue: 0,
    totalOpportunityValue: 0
  };
  if (!obs || !belief || !belief.unknownIds || belief.unknownIds.length === 0) return empty;
  const size = belief.size;
  const exitId = size * size - 1;
  const unknownSet = new Set(belief.unknownIds);
  const firstOrderSet = new Set();

  for (const id of routeCellIds || []) {
    if (!Number.isInteger(id) || id < 0 || id >= size * size) continue;
    for (const nb of gridNeighbors(id, size)) {
      if (nb !== 0 && nb !== exitId && unknownSet.has(nb)) {
        firstOrderSet.add(nb);
      }
    }
  }

  if (firstOrderSet.size === 0) return empty;

  const revealUnknownIds = [...firstOrderSet].sort((a, b) => a - b);
  const H = belief.hiddenTreasures;
  const U = belief.unknownIds.length;
  const treasureValue = Math.max(0, Number(options.treasureValue) || 0);
  const torchUnitCost = Math.max(0, Number(options.torchUnitCost) || 0);
  const treasureConsumesTorch = belief.variants?.treasureConsumesTorch !== false;
  const netTreasureGain = Math.max(0, treasureValue - (treasureConsumesTorch ? torchUnitCost : 0));

  let rawExpT1 = 0;
  let expPassable1 = 0;
  for (const u of revealUnknownIds) {
    rawExpT1 += belief.treasureProbByCell[u];
    expPassable1 += belief.passableProbByCell[u];
  }
  const expectedFirstOrderTreasures = Math.min(H, rawExpT1);
  const firstOrderValue = expectedFirstOrderTreasures * netTreasureGain;

  const secondOrderSet = new Set();
  let expectedSecondOrderTreasures = 0;
  if (H >= 2 && U > 1 && netTreasureGain > 0) {
    for (const u of revealUnknownIds) {
      for (const nb of gridNeighbors(u, size)) {
        if (nb !== 0 && nb !== exitId && unknownSet.has(nb) && !firstOrderSet.has(nb)) {
          secondOrderSet.add(nb);
        }
      }
    }
    if (secondOrderSet.size > 0) {
      const condDensity = Math.max(0, H - 1) / Math.max(1, U - 1);
      let rawExpT2 = 0;
      for (const w of secondOrderSet) {
        let probNotTriggered = 1;
        for (const nb of gridNeighbors(w, size)) {
          if (firstOrderSet.has(nb)) {
            probNotTriggered *= 1 - Math.min(1, Math.max(0, belief.treasureProbByCell[nb]));
          }
        }
        rawExpT2 += (1 - probNotTriggered) * condDensity;
      }
      const remainingCap = Math.max(0, H - expectedFirstOrderTreasures);
      expectedSecondOrderTreasures = Math.min(remainingCap, rawExpT2);
    }
  }

  const secondOrderDiscount = Number.isFinite(options.secondOrderDiscount) ? options.secondOrderDiscount : 0.85;
  const secondOrderValue = expectedSecondOrderTreasures * netTreasureGain * secondOrderDiscount;

  return {
    revealUnknownCount: revealUnknownIds.length,
    revealUnknownIds,
    secondOrderUnknownCount: secondOrderSet.size,
    expectedFirstOrderTreasures,
    expectedSecondOrderTreasures,
    expectedFoundTreasures: expectedFirstOrderTreasures + expectedSecondOrderTreasures,
    expectedPassableReveals: expPassable1,
    firstOrderValue,
    secondOrderValue,
    totalOpportunityValue: firstOrderValue + secondOrderValue
  };
}

// 按粒子序号 pIdx 确定性采样单个真值粒子（支持多核零跳号并行分片）
export function sampleParticleAt(obs, belief, pIdx, seed = 202612, options = {}) {
  const size = belief.size;
  const unknownIds = belief.unknownIds;
  const H = belief.hiddenTreasures;
  const entries = belief.mixture.entries;
  const entryWeights = options.entryWeights || entries.map((e) => e.weight);
  const range = belief.mixture.levelRange;

  const rng = createCounterRng(seed, "belief", belief.floor, 0, 0, pIdx);
  const pool = unknownIds.slice();
  const treasureSet = new Set();
  for (let h = 0; h < H && pool.length > 0; h += 1) {
    if (belief.variants.treasurePlacement === "uniform") {
      const idx = Math.floor(rng.next() * pool.length);
      treasureSet.add(pool[idx]);
      pool.splice(idx, 1);
    } else {
      const w = pool.map((id) => placementWeight(id, size, belief.variants.treasurePlacement));
      const chosen = rng.weightedPick(pool, w);
      treasureSet.add(chosen);
      pool.splice(pool.indexOf(chosen), 1);
    }
  }

  const hiddenRooms = new Map();
  for (let i = 0; i < unknownIds.length; i += 1) {
    const id = unknownIds[i];
    const x = id % size;
    const y = (id / size) | 0;
    if (typeof options.customCellSampler === "function") {
      hiddenRooms.set(id, options.customCellSampler({ id, x, y, isTreasure: treasureSet.has(id), rng, belief }));
      continue;
    }
    if (treasureSet.has(id)) {
      hiddenRooms.set(id, {
        x,
        y,
        id,
        roomType: ROOM_TYPE.TREASURE,
        isCleared: false,
        revealed: false,
        entryCount: 0,
        failCount: 0
      });
    } else {
      const chosen = rng.weightedPick(entries, entryWeights);
      const lv = rng.int(range.min, range.max);
      hiddenRooms.set(id, {
        x,
        y,
        id,
        roomType: chosen.roomType,
        ...(chosen.skillHrid ? { skillHrid: chosen.skillHrid } : {}),
        ...(chosen.monsterHrid ? { monsterHrid: chosen.monsterHrid } : {}),
        recommendedLevel: lv,
        isCleared: false,
        revealed: false,
        entryCount: 0,
        failCount: 0
      });
    }
  }

  return {
    index: pIdx,
    seed: (seed + pIdx * 2654435761) >>> 0,
    hiddenRooms
  };
}
