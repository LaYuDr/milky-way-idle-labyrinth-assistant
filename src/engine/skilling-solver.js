// 生活与强化房间精确 DP 求解器（零分配双缓冲精确 DP + 强化 +5 标量展开求解器 + 1..maxLevel 曲线查表）

import {
  ETA_INFINITE_TEXT,
  LABYRINTH_COMBAT_ROOM_TYPE,
  LABYRINTH_DESCEND_ROOM_TYPE,
  LABYRINTH_SKILLING_ROOM_TYPE,
  LABYRINTH_STAT_UPGRADE_MAX_LEVEL,
  LABYRINTH_TREASURE_ROOM_TYPE,
  LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS,
  LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS,
  LABYRINTH_UPGRADE_SKILLING_SUCCESS_STEP_RATIO,
  LABYRINTH_UPGRADE_STEP_RATIO,
  ROOM_DURATION_SECONDS,
  ROOM_ENTRY_SECONDS,
  t
} from "../core/config.js";
import { clamp01, finiteNumber, skillHridToSkillId, skillIdToActionTypeHrid } from "../core/utils.js";
import {
  addSkillingMetrics,
  buildLabyrinthUpgradeSkillingMetrics,
  computeProgressPerSuccessForOneLessProgressUnit,
  computeSkillingExperienceBonusForRoom,
  computeSkillingRoomTiming,
  createEmptySkillingMetrics,
  getCrateBuffs,
  getEffectiveSkillingProgressPerSuccess,
  getLabyrinthCrateSelection,
  getLabyrinthSkillingBaseSuccessRate,
  getLabyrinthStatUpgradeTokenCost,
  getLabyrinthUpgradeExperienceBonus,
  getLabyrinthUpgradeLevel,
  getSkillLevel,
  getSkillingBuffMetrics,
  getSkillingGlobalMetrics,
  getSkillingRoomLoadoutMetrics,
  resolveUpgradeLevelsWithStorage
} from "../game/character-snapshot.js";
import { rate as computeExperienceRate } from "./experience-policy.js";

// 模块级复用双缓冲（同步纯计算零堆分配）
let dpBufA = new Float64Array(512);
let dpBufB = new Float64Array(512);
let enhBufA = new Float64Array(16);
let enhBufB = new Float64Array(16);

const defaultSharedStats = new Map();
const defaultEnhancingStats = new Map();
const defaultSkillingCurves = new Map();

function ensureDpBuffers(size) {
  if (size > dpBufA.length) {
    const nextSize = Math.max(size + 64, dpBufA.length * 2);
    dpBufA = new Float64Array(nextSize);
    dpBufB = new Float64Array(nextSize);
  }
}

function ensureEnhBuffers(size) {
  if (size > enhBufA.length) {
    const nextSize = Math.max(size + 8, enhBufA.length * 2);
    enhBufA = new Float64Array(nextSize);
    enhBufB = new Float64Array(nextSize);
  }
}

function rememberStats(cache, key, result) {
  cache.delete(key);
  cache.set(key, result);
  if (cache.size > 2048) cache.delete(cache.keys().next().value);
  return { ...result };
}

function readCachedStats(cache, key) {
  const hit = cache.get(key);
  if (hit === undefined) return null;
  cache.delete(key);
  cache.set(key, hit);
  return { ...hit };
}

export function skillingSuccessChance(value) {
  return Math.max(0.05, Math.min(1, Number(value) || 0));
}

export function getEnhancingTargetLevelByRoomLevel(_roomLevel) {
  return 5;
}

export function getBadgeColor(probability) {
  if (probability >= 0.95) return "#1fbf60";
  if (probability >= 0.8) return "#77b82a";
  if (probability >= 0.6) return "#d2ac19";
  if (probability >= 0.4) return "#d27a1f";
  return "#d84b4b";
}

export function formatEtaText(expectedSeconds) {
  if (expectedSeconds === Infinity) return ETA_INFINITE_TEXT;
  if (!Number.isFinite(expectedSeconds)) return "--";
  const roundedSeconds = Math.max(0, Math.ceil(expectedSeconds));
  return roundedSeconds > 999 ? "999+" : `${roundedSeconds}s`;
}

export function computeEfficiencyDeltaForOneLessProgressUnit(
  targetProgress,
  effectiveSkillLevel,
  currentEfficiencyBonus,
  neededUnits
) {
  const target = finiteNumber(targetProgress, 0);
  const skillLevel = finiteNumber(effectiveSkillLevel, 0);
  const efficiency = finiteNumber(currentEfficiencyBonus, 0);
  const units = Math.floor(finiteNumber(neededUnits, 0));
  if (!(target > 0) || !(skillLevel > 0) || units <= 1) return null;
  const requiredProgressPerSuccess = Math.ceil(target / (units - 1) - 1e-9);
  const requiredEfficiency = requiredProgressPerSuccess / skillLevel - 1;
  if (!Number.isFinite(requiredEfficiency)) return null;
  return Math.max(0, requiredEfficiency - efficiency);
}

export function computeActionSpeedDeltaForOneMoreAttempt(baseActionSeconds, currentActionSpeedBonus, attempts) {
  const baseSeconds = finiteNumber(baseActionSeconds, 0);
  const speed = finiteNumber(currentActionSpeedBonus, 0);
  const currentAttempts = Math.max(0, Math.floor(finiteNumber(attempts, 0)));
  if (!(baseSeconds > 0)) return null;
  const maxIntervalMs = Math.floor((ROOM_DURATION_SECONDS * 1000) / (currentAttempts + 1));
  if (!(maxIntervalMs > 0)) return null;
  const requiredSpeed = (baseSeconds * 1000) / (maxIntervalMs + 1) - 1;
  if (!Number.isFinite(requiredSpeed)) return null;
  const delta = Math.max(0, requiredSpeed - speed);
  return Math.ceil(delta * 10000 - 1e-9) / 10000;
}

function formatExpectedRewardCount(value) {
  const n = Math.max(0, finiteNumber(value, 0));
  if (Math.abs(n - Math.round(n)) < 1e-9) return `${Math.round(n)}`;
  return n.toFixed(2).replace(/\.?0+$/, "");
}

export function createRoomRewardPreview(state, room) {
  if (!room || !room.roomType) return null;
  const roomType = String(room.roomType || "");
  const floor = Math.max(1, Math.floor(finiteNumber(state?.characterLabyrinth?.currentFloor, 1)));
  const rows = [];

  if (roomType === LABYRINTH_COMBAT_ROOM_TYPE || roomType === LABYRINTH_SKILLING_ROOM_TYPE) {
    const tokenChance = Math.min(floor * 0.05, 0.5);
    const boxChance = Math.min(floor * 0.01, 0.1);
    const boxLabel = roomType === LABYRINTH_SKILLING_ROOM_TYPE ? t("skillingBoxExpected") : t("combatBoxExpected");
    rows.push({ label: t("tokenExpected"), value: formatExpectedRewardCount(tokenChance) });
    rows.push({ label: boxLabel, value: formatExpectedRewardCount(boxChance) });
  } else if (roomType === LABYRINTH_TREASURE_ROOM_TYPE) {
    const tokenCount = Math.min(floor, 10);
    const boxChance = Math.min(floor * 0.05, 0.5);
    rows.push({ label: t("tokenExpected"), value: formatExpectedRewardCount(tokenCount) });
    rows.push({ label: t("skillingBoxExpected"), value: formatExpectedRewardCount(boxChance) });
    rows.push({ label: t("combatBoxExpected"), value: formatExpectedRewardCount(boxChance) });
  } else if (roomType === LABYRINTH_DESCEND_ROOM_TYPE) {
    const tokenCount = 5 * floor + (floor >= 6 ? (5 * (floor - 5) * (floor - 4)) / 2 : 0);
    const boxAverage = floor >= 4 ? (floor - 3) / 2 : 0;
    const refineAverage = floor >= 6 ? 1 + (floor - 6) / 5 : 0;
    const purityRuneChance = floor >= 8 ? Math.min(1, (floor - 7) * 0.02) : 0;
    rows.push({ label: t("tokenExpected"), value: formatExpectedRewardCount(tokenCount) });
    rows.push({ label: t("skillingBoxExpected"), value: formatExpectedRewardCount(boxAverage) });
    rows.push({ label: t("combatBoxExpected"), value: formatExpectedRewardCount(boxAverage) });
    rows.push({ label: t("refiningChestExpected"), value: formatExpectedRewardCount(refineAverage) });
    if (purityRuneChance > 0) {
      rows.push({ label: "纯净符文概率", value: `${(clamp01(purityRuneChance) * 100).toFixed(2)}%` });
    }
  } else {
    return null;
  }
  return { floor, rows };
}

// 零分配双缓冲精确 DP（普通生活房间）
export function solveNonEnhancingClearStats(attempts, successChance, doubleChance, neededUnits) {
  if (!Number.isFinite(neededUnits) || neededUnits <= 0) {
    return { clearChance: 1, expectedAttemptsOnClear: 0 };
  }
  if (!Number.isFinite(attempts) || attempts <= 0) {
    return { clearChance: 0, expectedAttemptsOnClear: null };
  }
  const p = clamp01(successChance);
  const d = clamp01(doubleChance);
  if (p <= 0 || neededUnits > attempts * 2) {
    return { clearChance: 0, expectedAttemptsOnClear: null };
  }
  if (p >= 1 && d <= 0) {
    return neededUnits <= attempts
      ? { clearChance: 1, expectedAttemptsOnClear: neededUnits }
      : { clearChance: 0, expectedAttemptsOnClear: null };
  }

  ensureDpBuffers(neededUnits);
  const q0 = 1 - p;
  const q1 = p * (1 - d);
  const q2 = p * d;
  const q12 = q1 + q2;
  const uMinus1 = neededUnits - 1;
  const uMinus2 = neededUnits - 2;

  let cur = dpBufA;
  let nxt = dpBufB;
  cur[0] = 1;
  let cleared = 0;
  let expectedAttemptsNumerator = 0;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const prevMax = Math.min(uMinus1, (attempt - 1) * 2);
    const nextMax = Math.min(uMinus1, attempt * 2);
    nxt.fill(0, 0, nextMax + 1);
    let reachedNow = 0;

    for (let units = 0; units <= prevMax; units += 1) {
      const prob = cur[units];
      if (prob <= 0) continue;
      if (q0 > 0) nxt[units] += prob * q0;
      if (units < uMinus2) {
        nxt[units + 1] += prob * q1;
        nxt[units + 2] += prob * q2;
      } else if (units === uMinus2) {
        nxt[uMinus1] += prob * q1;
        reachedNow += prob * q2;
      } else {
        reachedNow += prob * q12;
      }
    }

    if (reachedNow > 0) {
      cleared += reachedNow;
      expectedAttemptsNumerator += attempt * reachedNow;
    }
    const tmp = cur;
    cur = nxt;
    nxt = tmp;
  }

  const clearChance = clamp01(cleared);
  return {
    clearChance,
    expectedAttemptsOnClear: clearChance > 0 ? expectedAttemptsNumerator / clearChance : null
  };
}

// 强化房间精确 DP：标准 +5 目标采用零分配标量展开，其他目标/起点回退双缓冲精确 DP。
export function solveEnhancingClearStats(attempts, successChance, doubleChance, targetLevel, startLevel = 0) {
  const target = Math.max(0, Math.floor(finiteNumber(targetLevel, 0)));
  const start = Math.max(0, Math.floor(finiteNumber(startLevel, 0)));
  if (target <= 0 || start >= target) {
    return { clearChance: 1, expectedAttemptsOnClear: 0 };
  }
  if (!Number.isFinite(attempts) || attempts <= 0) {
    return { clearChance: 0, expectedAttemptsOnClear: null };
  }

  const p = clamp01(successChance);
  const d = clamp01(doubleChance);
  const q0 = 1 - p;
  const q1 = p * (1 - d);
  const q2 = p * d;
  const q12 = q1 + q2;

  if (target === 5 && start === 0) {
    let s0 = 1;
    let s1 = 0;
    let s2 = 0;
    let s3 = 0;
    let s4 = 0;
    let cleared = 0;
    let expectedAttemptsNumerator = 0;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const n0 = (s0 + s1) * q0;
      const n1 = s0 * q1 + s2 * q0;
      const n2 = s0 * q2 + s1 * q1 + s3 * q0;
      const n3 = s1 * q2 + s2 * q1 + s4 * q0;
      const n4 = s2 * q2 + s3 * q1;
      const reachedNow = s3 * q2 + s4 * q12;
      if (reachedNow > 0) {
        cleared += reachedNow;
        expectedAttemptsNumerator += attempt * reachedNow;
      }
      s0 = n0;
      s1 = n1;
      s2 = n2;
      s3 = n3;
      s4 = n4;
    }
    const clearChance = clamp01(cleared);
    return {
      clearChance,
      expectedAttemptsOnClear: clearChance > 0 ? expectedAttemptsNumerator / clearChance : null
    };
  }

  ensureEnhBuffers(target + 1);
  let cur = enhBufA;
  let nxt = enhBufB;
  cur.fill(0, 0, target + 1);
  cur[Math.min(start, target)] = 1;
  let cleared = 0;
  let expectedAttemptsNumerator = 0;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    nxt.fill(0, 0, target);
    let reachedNow = 0;
    for (let level = 0; level < target; level += 1) {
      const prob = cur[level];
      if (prob <= 0) continue;
      nxt[level > 0 ? level - 1 : 0] += prob * q0;
      if (level + 1 >= target) {
        reachedNow += prob * q12;
      } else if (level + 2 >= target) {
        nxt[level + 1] += prob * q1;
        reachedNow += prob * q2;
      } else {
        nxt[level + 1] += prob * q1;
        nxt[level + 2] += prob * q2;
      }
    }
    if (reachedNow > 0) {
      cleared += reachedNow;
      expectedAttemptsNumerator += attempt * reachedNow;
    }
    const tmp = cur;
    cur = nxt;
    nxt = tmp;
  }

  const clearChance = clamp01(cleared);
  return {
    clearChance,
    expectedAttemptsOnClear: clearChance > 0 ? expectedAttemptsNumerator / clearChance : null
  };
}

function calculateNonEnhancingClearStats(params) {
  const { attempts, successChance, doubleChance, progressPerSuccess, targetProgress } = params;
  const effectiveProgressPerSuccess = getEffectiveSkillingProgressPerSuccess(progressPerSuccess);
  if (!Number.isFinite(targetProgress) || targetProgress <= 0) {
    return { clearChance: 1, expectedAttemptsOnClear: 0 };
  }
  if (!Number.isFinite(attempts) || attempts <= 0) {
    return { clearChance: 0, expectedAttemptsOnClear: null };
  }
  if (!Number.isFinite(effectiveProgressPerSuccess) || effectiveProgressPerSuccess <= 0) {
    return { clearChance: 0, expectedAttemptsOnClear: null };
  }
  const neededUnits = Math.ceil(targetProgress / effectiveProgressPerSuccess - 1e-9);
  return solveNonEnhancingClearStats(attempts, successChance, doubleChance, neededUnits);
}

export function computeSkillingRoomClearChance(params, cache = defaultSharedStats, sharedCache = defaultSharedStats) {
  const progress = getEffectiveSkillingProgressPerSuccess(params.progressPerSuccess);
  const units = Math.ceil(params.targetProgress / progress - 1e-9);
  if (!(progress > 0) || !Number.isFinite(units)) return calculateNonEnhancingClearStats(params);
  const attempts = Number.isFinite(params.attempts) ? Math.floor(params.attempts) : -1;
  const pQ = Math.round(clamp01(params.successChance) * 1e9);
  const dQ = Math.round(clamp01(params.doubleChance) * 1e9);
  const key = `${attempts}|${pQ}|${dQ}|${units}`;
  const localHit = readCachedStats(cache, key);
  if (localHit) return localHit;
  if (sharedCache !== cache) {
    const sharedHit = sharedCache.get(key);
    if (sharedHit !== undefined) {
      sharedCache.delete(key);
      sharedCache.set(key, sharedHit);
      return rememberStats(cache, key, sharedHit);
    }
  }
  const result = calculateNonEnhancingClearStats(params);
  if (sharedCache !== cache) {
    sharedCache.delete(key);
    sharedCache.set(key, result);
    if (sharedCache.size > 2048) sharedCache.delete(sharedCache.keys().next().value);
  }
  return rememberStats(cache, key, result);
}

export function computeEnhancingRoomClearChance(params, cache = defaultEnhancingStats) {
  const attempts = Number.isFinite(params.attempts) ? Math.floor(params.attempts) : -1;
  const pQ = Math.round(clamp01(params.successChance) * 1e9);
  const dQ = Math.round(clamp01(params.doubleChance) * 1e9);
  const target = Math.max(0, Math.floor(finiteNumber(params.targetLevel, 0)));
  const start = Math.max(0, Math.floor(finiteNumber(params.startLevel, 0)));
  const key = `${attempts}|${pQ}|${dQ}|${target}|${start}`;
  const hit = readCachedStats(cache, key);
  if (hit) return hit;
  const result = solveEnhancingClearStats(
    params.attempts,
    params.successChance,
    params.doubleChance,
    params.targetLevel,
    params.startLevel
  );
  return rememberStats(cache, key, result);
}

export const computeNonEnhancingClearStats = computeSkillingRoomClearChance;
export const computeEnhancingClearStats = computeEnhancingRoomClearChance;

// 构建并缓存 1..maxLevel 生活/强化精确胜率曲线（单技能约 0.3ms）
export function getSkillingCurve(profile, requestedMaxLevel = 300, curveCache = defaultSkillingCurves) {
  if (!profile || !profile.coreProfileKey) return null;
  const targetMax = Math.max(300, Math.ceil(finiteNumber(requestedMaxLevel, 300)));
  const existing = curveCache.get(profile.coreProfileKey);
  if (existing && existing.maxLevel >= targetMax) {
    curveCache.delete(profile.coreProfileKey);
    curveCache.set(profile.coreProfileKey, existing);
    return existing;
  }

  const startLevel = existing ? existing.maxLevel + 1 : 1;
  const clearChanceArr = new Float64Array(targetMax);
  const expectedAttemptsArr = new Float64Array(targetMax);
  expectedAttemptsArr.fill(NaN);
  if (existing) {
    clearChanceArr.set(existing.clearChance);
    expectedAttemptsArr.set(existing.expectedAttempts);
  }

  const {
    isEnhancing,
    effectiveSkillLevel,
    successBonus,
    doubleChance,
    attempts,
    actionSpeedBonus,
    progressPerSuccess
  } = profile;
  const baseSuccessRate = finiteNumber(profile.baseSuccessRate, 0.7);
  let prevP = NaN;
  let prevUnits = -1;
  let prevAttempts = -1;
  let prevStats = null;

  for (let lv = startLevel; lv <= targetMax; lv += 1) {
    const levelDelta = effectiveSkillLevel - lv;
    const levelBonus = levelDelta >= 0 ? levelDelta * 0.005 : levelDelta * 0.01;
    const successChance = skillingSuccessChance(baseSuccessRate * (1 + levelBonus + successBonus));
    let stats;
    if (isEnhancing) {
      const targetEnh = getEnhancingTargetLevelByRoomLevel(lv);
      const lvAttempts = computeSkillingRoomTiming(true, actionSpeedBonus, levelDelta).attempts;
      if (successChance === prevP && targetEnh === prevUnits && lvAttempts === prevAttempts && prevStats) {
        stats = prevStats;
      } else {
        stats = solveEnhancingClearStats(lvAttempts, successChance, doubleChance, targetEnh, 0);
        prevP = successChance;
        prevUnits = targetEnh;
        prevAttempts = lvAttempts;
        prevStats = stats;
      }
    } else {
      const targetProgress = lv * 10;
      const neededUnits = progressPerSuccess > 0 ? Math.ceil(targetProgress / progressPerSuccess - 1e-9) : Infinity;
      if (successChance === prevP && neededUnits === prevUnits && prevStats) {
        stats = prevStats;
      } else {
        stats =
          progressPerSuccess > 0 && Number.isFinite(neededUnits)
            ? solveNonEnhancingClearStats(attempts, successChance, doubleChance, neededUnits)
            : { clearChance: 0, expectedAttemptsOnClear: null };
        prevP = successChance;
        prevUnits = neededUnits;
        prevStats = stats;
      }
    }
    clearChanceArr[lv - 1] = stats.clearChance;
    expectedAttemptsArr[lv - 1] = stats.expectedAttemptsOnClear === null ? NaN : stats.expectedAttemptsOnClear;
  }

  const entry = {
    coreProfileKey: profile.coreProfileKey,
    maxLevel: targetMax,
    clearChance: clearChanceArr,
    expectedAttempts: expectedAttemptsArr
  };
  curveCache.delete(profile.coreProfileKey);
  curveCache.set(profile.coreProfileKey, entry);
  if (curveCache.size > 256) {
    curveCache.delete(curveCache.keys().next().value);
  }
  return entry;
}

export const getOrBuildSkillingCurve = getSkillingCurve;

export function lookupSkillingCurveStats(profile, roomLevel, curveCache = defaultSkillingCurves) {
  const lv = Math.floor(finiteNumber(roomLevel, 0));
  if (!profile || lv < 1) return null;
  const curve = getSkillingCurve(profile, lv, curveCache);
  if (!curve) return null;
  const clearChance = curve.clearChance[lv - 1];
  const expected = curve.expectedAttempts[lv - 1];
  return {
    clearChance,
    expectedAttemptsOnClear: Number.isFinite(expected) ? expected : null
  };
}

export function clearSkillingCache() {
  defaultSharedStats.clear();
  defaultEnhancingStats.clear();
  defaultSkillingCurves.clear();
}

export function evaluateSkillingRoom(state, initClientData, room, maxEnhancementByItem, options = {}) {
  if (!room || room.roomType !== LABYRINTH_SKILLING_ROOM_TYPE || !room.skillHrid) return null;

  const sharedStatsCache = options._sharedStatsCache || defaultSharedStats;
  const enhancingStatsCache = options._enhancingStatsCache || defaultEnhancingStats;
  const curveCache = options._curveCache || defaultSkillingCurves;
  const roomLevel = Number(room.recommendedLevel || 0);
  const profile =
    options.profile && options.profile.skillHrid === room.skillHrid
      ? options.profile
      : typeof options.fingerprintTracker?.extractSkillingProfile === "function"
        ? options.fingerprintTracker.extractSkillingProfile(
            state,
            initClientData,
            room.skillHrid,
            maxEnhancementByItem,
            options
          )
        : null;

  let skillId;
  let actionTypeHrid;
  let isEnhancingRoom;
  let labyrinthUpgradeLevels;
  let labyrinthUpgradeMetrics;
  let labyrinthExperienceBonus;
  let globalMetrics;
  let roomLoadout;
  let baseSkillLevel;
  let skillLevelBonus;
  let efficiencyBonus;
  let actionSpeedBonus;
  let successBonus;
  let experienceBonusDetail;
  let experienceBonus;
  let doubleChance;
  let effectiveSkillLevel;
  let baseSuccessRate;
  let experienceMultiplier;

  if (profile) {
    skillId = profile.skillId;
    actionTypeHrid = profile.actionTypeHrid;
    isEnhancingRoom = profile.isEnhancing;
    labyrinthUpgradeLevels = profile.labyrinthUpgradeLevels;
    labyrinthUpgradeMetrics = profile.labyrinthUpgradeMetrics;
    labyrinthExperienceBonus = profile.labyrinthExperienceBonus;
    globalMetrics = profile.globalMetrics;
    roomLoadout = profile.roomLoadout;
    baseSkillLevel = profile.baseSkillLevel;
    skillLevelBonus = profile.skillLevelBonus;
    efficiencyBonus = profile.efficiencyBonus;
    actionSpeedBonus = profile.actionSpeedBonus;
    successBonus = profile.successBonus;
    experienceBonusDetail = profile.experienceBonusDetail;
    experienceBonus = profile.experienceBonus;
    doubleChance = profile.doubleChance;
    effectiveSkillLevel = profile.effectiveSkillLevel;
    baseSuccessRate = finiteNumber(profile.baseSuccessRate, 0.7);
    experienceMultiplier = profile.experienceMultiplier;
  } else {
    skillId = skillHridToSkillId(room.skillHrid);
    if (!skillId) return null;
    actionTypeHrid = skillIdToActionTypeHrid(skillId);
    isEnhancingRoom = skillId === "enhancing";
    const crateSelection = getLabyrinthCrateSelection(state);
    labyrinthUpgradeLevels = resolveUpgradeLevelsWithStorage(
      state,
      options.storage || null,
      options.labyrinthUpgradeLevels || null
    );
    const teaCrateItemHrid = String(crateSelection?.teaCrateItemHrid || "");
    const crateBuffs = getCrateBuffs(initClientData, teaCrateItemHrid);
    labyrinthUpgradeMetrics = buildLabyrinthUpgradeSkillingMetrics(labyrinthUpgradeLevels);
    labyrinthExperienceBonus = getLabyrinthUpgradeExperienceBonus(labyrinthUpgradeLevels);
    const includePersonalBuffs = false;
    const globalPair = getSkillingGlobalMetrics(state, skillId, actionTypeHrid, { includePersonalBuffs });
    globalMetrics = globalPair.globalMetrics;

    const fallbackMetrics = createEmptySkillingMetrics();
    addSkillingMetrics(fallbackMetrics, globalPair.equipmentMetrics);

    roomLoadout = getSkillingRoomLoadoutMetrics(
      state,
      initClientData,
      room,
      skillId,
      actionTypeHrid,
      maxEnhancementByItem,
      fallbackMetrics
    );
    const crateMetrics = getSkillingBuffMetrics(skillId, crateBuffs);
    const combinedMetrics = createEmptySkillingMetrics();
    addSkillingMetrics(combinedMetrics, globalMetrics);
    addSkillingMetrics(combinedMetrics, roomLoadout.metrics);
    addSkillingMetrics(combinedMetrics, crateMetrics);
    addSkillingMetrics(combinedMetrics, labyrinthUpgradeMetrics);

    baseSkillLevel = getSkillLevel(state?.characterSkillMap, room.skillHrid);
    skillLevelBonus = combinedMetrics.skillLevelBonus;
    efficiencyBonus = combinedMetrics.efficiencyBonus;
    actionSpeedBonus = combinedMetrics.actionSpeedBonus;
    successBonus = combinedMetrics.successBonus + finiteNumber(roomLoadout.challengeSuccess, 0);
    experienceBonusDetail = computeSkillingExperienceBonusForRoom(
      state,
      skillId,
      actionTypeHrid,
      roomLoadout.metrics,
      crateMetrics,
      includePersonalBuffs,
      labyrinthExperienceBonus,
      finiteNumber(roomLoadout.epiphany, 0)
    );
    experienceBonus = finiteNumber(experienceBonusDetail?.totalBonus, 0);
    doubleChance = clamp01(
      combinedMetrics.crateDoubleProgressBonus +
        combinedMetrics.gatheringBonus +
        finiteNumber(roomLoadout.challengeDouble, 0)
    );
    effectiveSkillLevel = baseSkillLevel + skillLevelBonus;
    baseSuccessRate = getLabyrinthSkillingBaseSuccessRate(initClientData, state);
    experienceMultiplier = Math.max(0, finiteNumber(experienceBonusDetail?.multiplier, 1));
  }

  const levelDelta = effectiveSkillLevel - roomLevel;
  const roomTiming = computeSkillingRoomTiming(isEnhancingRoom, actionSpeedBonus, levelDelta);
  const { baseActionSeconds, roomSpeed, actionSeconds, attempts } = roomTiming;
  const levelBonus = levelDelta >= 0 ? levelDelta * 0.005 : levelDelta * 0.01;
  const successChance = skillingSuccessChance(baseSuccessRate * (1 + levelBonus + successBonus));
  const rewardPreview = options.summaryOnly ? null : createRoomRewardPreview(state, room);

  const baseExperiencePerRoom = Math.max(0, roomLevel * 50);
  const experiencePerRoom = Math.max(0, baseExperiencePerRoom * experienceMultiplier);
  const experiencePerAction = attempts > 0 ? Math.max(0, experiencePerRoom / attempts) : experiencePerRoom;
  const speedDeltaForOneMoreAttempt = computeActionSpeedDeltaForOneMoreAttempt(baseActionSeconds, roomSpeed, attempts);

  let progressPerSuccess = null;
  let workPower = null;
  let targetProgress = null;
  let targetEnhLevel = null;
  let clearStats = null;
  let preview = null;

  const upgradeRate = (stats, seconds = actionSeconds) =>
    stats === null
      ? null
      : computeExperienceRate({
          chance: stats.clearChance,
          successSeconds: stats.expectedAttemptsOnClear === null ? null : stats.expectedAttemptsOnClear * seconds,
          experience: experiencePerRoom,
          duration: ROOM_DURATION_SECONDS,
          entry: ROOM_ENTRY_SECONDS
        });
  const summary = () => ({ clearChance: clearStats.clearChance, experiencePerHour: upgradeRate(clearStats) });
  const nextSpeedActionSeconds = Number.isFinite(speedDeltaForOneMoreAttempt)
    ? Math.max(
        1,
        Math.floor((1000 * baseActionSeconds) / Math.max(0.05, 1 + roomSpeed + speedDeltaForOneMoreAttempt) + 1e-9)
      ) / 1000
    : actionSeconds;

  const integerRoomLevel = Number.isInteger(roomLevel) && roomLevel >= 1 ? roomLevel : 0;

  if (isEnhancingRoom) {
    targetEnhLevel = getEnhancingTargetLevelByRoomLevel(roomLevel);
    clearStats =
      profile && integerRoomLevel
        ? lookupSkillingCurveStats(profile, integerRoomLevel, curveCache)
        : computeEnhancingRoomClearChance(
            { attempts, successChance, doubleChance, targetLevel: targetEnhLevel, startLevel: 0 },
            enhancingStatsCache
          );
    if (options.summaryOnly) return summary();

    const nextLevelDelta = effectiveSkillLevel + 1 - roomLevel;
    const nextLevelBonus = nextLevelDelta >= 0 ? nextLevelDelta * 0.005 : nextLevelDelta * 0.01;
    const nextLevelTiming = computeSkillingRoomTiming(true, actionSpeedBonus, nextLevelDelta);
    const nextLevelClearStats = computeEnhancingRoomClearChance(
      {
        attempts: nextLevelTiming.attempts,
        successChance: skillingSuccessChance(baseSuccessRate * (1 + nextLevelBonus + successBonus)),
        doubleChance,
        targetLevel: targetEnhLevel,
        startLevel: 0
      },
      enhancingStatsCache
    );
    const speedTierClearStats = Number.isFinite(speedDeltaForOneMoreAttempt)
      ? computeEnhancingRoomClearChance(
          { attempts: attempts + 1, successChance, doubleChance, targetLevel: targetEnhLevel, startLevel: 0 },
          enhancingStatsCache
        )
      : null;
    const skillingSuccessUpgradeLevel = getLabyrinthUpgradeLevel(
      labyrinthUpgradeLevels,
      LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS
    );
    const nextSkillingSuccessClearStats =
      skillingSuccessUpgradeLevel < LABYRINTH_STAT_UPGRADE_MAX_LEVEL
        ? computeEnhancingRoomClearChance(
            {
              attempts,
              successChance: skillingSuccessChance(
                baseSuccessRate * (1 + levelBonus + successBonus + LABYRINTH_UPGRADE_SKILLING_SUCCESS_STEP_RATIO)
              ),
              doubleChance,
              targetLevel: targetEnhLevel,
              startLevel: 0
            },
            enhancingStatsCache
          )
        : null;
    const skillingDoubleProgressUpgradeLevel = getLabyrinthUpgradeLevel(
      labyrinthUpgradeLevels,
      LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS
    );
    const nextSkillingDoubleProgressClearStats =
      skillingDoubleProgressUpgradeLevel < LABYRINTH_STAT_UPGRADE_MAX_LEVEL
        ? computeEnhancingRoomClearChance(
            {
              attempts,
              successChance,
              doubleChance: clamp01(doubleChance + LABYRINTH_UPGRADE_STEP_RATIO),
              targetLevel: targetEnhLevel,
              startLevel: 0
            },
            enhancingStatsCache
          )
        : null;

    preview = {
      type: "enhancing",
      targetLevel: targetEnhLevel,
      successChance,
      doubleChance,
      attempts,
      actionSeconds,
      speedDeltaForOneMoreAttempt,
      speedTierClearChance:
        speedTierClearStats === null ? null : clamp01(finiteNumber(speedTierClearStats.clearChance, 0)),
      nextLevelExperiencePerHour: upgradeRate(nextLevelClearStats, nextLevelTiming.actionSeconds),
      speedTierExperiencePerHour: upgradeRate(speedTierClearStats, nextSpeedActionSeconds),
      nextSkillingSuccessExperiencePerHour: upgradeRate(nextSkillingSuccessClearStats),
      nextSkillingDoubleProgressExperiencePerHour: upgradeRate(nextSkillingDoubleProgressClearStats),
      nextLevelClearChance: clamp01(finiteNumber(nextLevelClearStats.clearChance, 0)),
      nextSkillingSuccessClearChance:
        nextSkillingSuccessClearStats === null
          ? null
          : clamp01(finiteNumber(nextSkillingSuccessClearStats.clearChance, 0)),
      nextSkillingDoubleProgressClearChance:
        nextSkillingDoubleProgressClearStats === null
          ? null
          : clamp01(finiteNumber(nextSkillingDoubleProgressClearStats.clearChance, 0)),
      experiencePerAction,
      experiencePerRoom,
      experiencePerHour: 0,
      rewardPreview
    };
  } else {
    workPower = profile ? profile.workPower : Math.max(0, effectiveSkillLevel * (1 + efficiencyBonus));
    progressPerSuccess = profile ? profile.progressPerSuccess : getEffectiveSkillingProgressPerSuccess(workPower);
    targetProgress = roomLevel * 10;
    const neededUnits = progressPerSuccess > 0 ? Math.ceil(targetProgress / progressPerSuccess - 1e-9) : 0;
    const efficiencyDeltaForOneLessProgressUnit = options.summaryOnly
      ? null
      : computeEfficiencyDeltaForOneLessProgressUnit(targetProgress, effectiveSkillLevel, efficiencyBonus, neededUnits);
    clearStats =
      profile && integerRoomLevel
        ? lookupSkillingCurveStats(profile, integerRoomLevel, curveCache)
        : computeSkillingRoomClearChance(
            { attempts, successChance, doubleChance, progressPerSuccess, targetProgress },
            options.clearStatsCache || sharedStatsCache,
            sharedStatsCache
          );
    if (options.summaryOnly) return summary();

    const nextLevelEffectiveSkillLevel = effectiveSkillLevel + 1;
    const nextLevelDelta = nextLevelEffectiveSkillLevel - roomLevel;
    const nextLevelBonus = nextLevelDelta >= 0 ? nextLevelDelta * 0.005 : nextLevelDelta * 0.01;
    const nextLevelSuccessChance = skillingSuccessChance(baseSuccessRate * (1 + nextLevelBonus + successBonus));
    const nextLevelClearStats = computeSkillingRoomClearChance(
      {
        attempts,
        successChance: nextLevelSuccessChance,
        doubleChance,
        progressPerSuccess: getEffectiveSkillingProgressPerSuccess(
          nextLevelEffectiveSkillLevel * (1 + efficiencyBonus)
        ),
        targetProgress
      },
      sharedStatsCache,
      sharedStatsCache
    );
    const efficiencyTierClearStats =
      efficiencyDeltaForOneLessProgressUnit === null
        ? null
        : computeSkillingRoomClearChance(
            {
              attempts,
              successChance,
              doubleChance,
              progressPerSuccess: computeProgressPerSuccessForOneLessProgressUnit(targetProgress, neededUnits),
              targetProgress
            },
            sharedStatsCache,
            sharedStatsCache
          );
    const speedTierClearStats = Number.isFinite(speedDeltaForOneMoreAttempt)
      ? computeSkillingRoomClearChance(
          { attempts: attempts + 1, successChance, doubleChance, progressPerSuccess, targetProgress },
          sharedStatsCache,
          sharedStatsCache
        )
      : null;
    const skillingSuccessUpgradeLevel = getLabyrinthUpgradeLevel(
      labyrinthUpgradeLevels,
      LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS
    );
    const nextSkillingSuccessClearStats =
      skillingSuccessUpgradeLevel < LABYRINTH_STAT_UPGRADE_MAX_LEVEL
        ? computeSkillingRoomClearChance(
            {
              attempts,
              successChance: skillingSuccessChance(
                baseSuccessRate * (1 + levelBonus + successBonus + LABYRINTH_UPGRADE_SKILLING_SUCCESS_STEP_RATIO)
              ),
              doubleChance,
              progressPerSuccess,
              targetProgress
            },
            sharedStatsCache,
            sharedStatsCache
          )
        : null;
    const skillingDoubleProgressUpgradeLevel = getLabyrinthUpgradeLevel(
      labyrinthUpgradeLevels,
      LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS
    );
    const nextSkillingDoubleProgressClearStats =
      skillingDoubleProgressUpgradeLevel < LABYRINTH_STAT_UPGRADE_MAX_LEVEL
        ? computeSkillingRoomClearChance(
            {
              attempts,
              successChance,
              doubleChance: clamp01(doubleChance + LABYRINTH_UPGRADE_STEP_RATIO),
              progressPerSuccess,
              targetProgress
            },
            sharedStatsCache,
            sharedStatsCache
          )
        : null;

    preview = {
      type: "skilling",
      workPower,
      effectiveProgressPerSuccess: progressPerSuccess,
      successChance,
      doubleChance,
      attempts,
      actionSeconds,
      efficiencyDeltaForOneLessProgressUnit,
      efficiencyTierExperiencePerHour: upgradeRate(efficiencyTierClearStats),
      efficiencyTierProgressPerSuccess: computeProgressPerSuccessForOneLessProgressUnit(targetProgress, neededUnits),
      speedDeltaForOneMoreAttempt,
      nextLevelExperiencePerHour: upgradeRate(nextLevelClearStats),
      speedTierExperiencePerHour: upgradeRate(speedTierClearStats, nextSpeedActionSeconds),
      nextSkillingSuccessExperiencePerHour: upgradeRate(nextSkillingSuccessClearStats),
      nextSkillingDoubleProgressExperiencePerHour: upgradeRate(nextSkillingDoubleProgressClearStats),
      nextLevelClearChance: clamp01(finiteNumber(nextLevelClearStats.clearChance, 0)),
      efficiencyTierClearChance:
        efficiencyTierClearStats === null ? null : clamp01(finiteNumber(efficiencyTierClearStats.clearChance, 0)),
      speedTierClearChance:
        speedTierClearStats === null ? null : clamp01(finiteNumber(speedTierClearStats.clearChance, 0)),
      nextSkillingSuccessClearChance:
        nextSkillingSuccessClearStats === null
          ? null
          : clamp01(finiteNumber(nextSkillingSuccessClearStats.clearChance, 0)),
      nextSkillingDoubleProgressClearChance:
        nextSkillingDoubleProgressClearStats === null
          ? null
          : clamp01(finiteNumber(nextSkillingDoubleProgressClearStats.clearChance, 0)),
      experiencePerAction,
      experiencePerRoom,
      experiencePerHour: 0,
      rewardPreview
    };
  }

  const clearChance = clearStats.clearChance;
  const expectedSecondsOnSuccessfulRun = Number.isFinite(clearStats.expectedAttemptsOnClear)
    ? Math.min(clearStats.expectedAttemptsOnClear * actionSeconds, ROOM_DURATION_SECONDS)
    : null;
  const expectedSecondsPerClear =
    clearChance > 0 && Number.isFinite(expectedSecondsOnSuccessfulRun)
      ? (clearChance * expectedSecondsOnSuccessfulRun +
          (1 - clearChance) * ROOM_DURATION_SECONDS +
          ROOM_ENTRY_SECONDS) /
        clearChance
      : Infinity;
  const experiencePerHour = summary().experiencePerHour;

  if (preview && typeof preview === "object") {
    preview.upgradePreviewVersion = 2;
    preview.entrySeconds = ROOM_ENTRY_SECONDS;
    preview.roomLevel = roomLevel;
    if (profile?.fullProfileKey) preview.profileKey = profile.fullProfileKey;
    preview.nextSkillingSuccessCost = getLabyrinthStatUpgradeTokenCost(
      getLabyrinthUpgradeLevel(labyrinthUpgradeLevels, LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS)
    );
    preview.nextSkillingDoubleProgressCost = getLabyrinthStatUpgradeTokenCost(
      getLabyrinthUpgradeLevel(labyrinthUpgradeLevels, LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS)
    );
    preview.experiencePerHour = experiencePerHour;
    preview.challengeSuccess = finiteNumber(roomLoadout.challengeSuccess, 0);
    preview.challengeDouble = finiteNumber(roomLoadout.challengeDouble, 0);
    preview.skillId = skillId;
    preview.clearChance = clearChance;
    preview.expectedSecondsPerClear = expectedSecondsPerClear;
  }

  return {
    clearChance,
    expectedSecondsPerClear,
    skillingPreview: preview,
    debug: [
      `skill=${skillId}`,
      `loadout=${roomLoadout.loadoutInfo.loadout?.name || roomLoadout.loadoutInfo.loadoutId || "current"}`,
      `mode=${roomLoadout.mode}`,
      `base=${baseSkillLevel.toFixed(2)}`,
      `skill+${skillLevelBonus.toFixed(2)}`,
      `globalSkill+${globalMetrics.skillLevelBonus.toFixed(2)}`,
      `lvlBonus=${(levelBonus * 100).toFixed(1)}%`,
      `eff+${(efficiencyBonus * 100).toFixed(1)}%`,
      `globalEff+${(globalMetrics.efficiencyBonus * 100).toFixed(1)}%`,
      labyrinthUpgradeMetrics.actionSpeedBonus > 0
        ? `labAct+${(labyrinthUpgradeMetrics.actionSpeedBonus * 100).toFixed(1)}%`
        : "",
      labyrinthUpgradeMetrics.efficiencyBonus > 0
        ? `labEff+${(labyrinthUpgradeMetrics.efficiencyBonus * 100).toFixed(1)}%`
        : "",
      labyrinthUpgradeMetrics.successBonus > 0
        ? `labSuccess+${(labyrinthUpgradeMetrics.successBonus * 100).toFixed(1)}%`
        : "",
      labyrinthUpgradeMetrics.crateDoubleProgressBonus > 0
        ? `labDouble+${(labyrinthUpgradeMetrics.crateDoubleProgressBonus * 100).toFixed(1)}%`
        : "",
      `exp+${(experienceBonus * 100).toFixed(1)}%`,
      `exp(wisdom)=${(finiteNumber(experienceBonusDetail?.genericBonus, 0) * 100).toFixed(1)}%`,
      `exp(action)=${(finiteNumber(experienceBonusDetail?.actionExperienceBonus, 0) * 100).toFixed(1)}%`,
      `exp(skilling)=${(finiteNumber(experienceBonusDetail?.skillingBonus, 0) * 100).toFixed(1)}%`,
      `exp(skill)=${(finiteNumber(experienceBonusDetail?.skillBonus, 0) * 100).toFixed(1)}%`,
      labyrinthExperienceBonus > 0 ? `labExp+${(labyrinthExperienceBonus * 100).toFixed(1)}%` : "",
      `success=${(successChance * 100).toFixed(1)}%`,
      `globalSuccess+${(globalMetrics.successBonus * 100).toFixed(1)}%`,
      `double=${(doubleChance * 100).toFixed(1)}%`,
      isEnhancingRoom ? `target=+${targetEnhLevel}` : `target=${Math.round(targetProgress)}`,
      isEnhancingRoom
        ? ""
        : `work=${workPower.toFixed(2)}${Math.abs(workPower - progressPerSuccess) > 1e-9 ? `->${progressPerSuccess}` : ""}`,
      `attempts=${attempts}`,
      `eta=${formatEtaText(expectedSecondsPerClear)}`
    ]
      .filter(Boolean)
      .join(" | ")
  };
}

export function createSkillingSolver({ stateReader = null, storage = null, fingerprintTracker = null } = {}) {
  const sharedStats = new Map();
  const enhancingStats = new Map();
  const skillingCurves = new Map();

  return Object.freeze({
    solveNonEnhancingClearStats,
    solveEnhancingClearStats,
    computeSkillingRoomClearChance: (params, cache = sharedStats) =>
      computeSkillingRoomClearChance(params, cache, sharedStats),
    computeEnhancingRoomClearChance: (params) => computeEnhancingRoomClearChance(params, enhancingStats),
    getSkillingCurve: (profile, requestedMaxLevel = 300) =>
      getSkillingCurve(profile, requestedMaxLevel, skillingCurves),
    lookupSkillingCurveStats: (profile, roomLevel) => lookupSkillingCurveStats(profile, roomLevel, skillingCurves),
    evaluateSkillingRoom: (state, initClientData, room, maxEnhancementByItem, options = {}) => {
      const resolvedState = state ?? stateReader?.getGameState?.() ?? null;
      const resolvedInit = initClientData ?? stateReader?.getInitClientData?.() ?? null;
      return evaluateSkillingRoom(resolvedState, resolvedInit, room, maxEnhancementByItem, {
        storage,
        fingerprintTracker,
        ...options,
        _sharedStatsCache: sharedStats,
        _enhancingStatsCache: enhancingStats,
        _curveCache: skillingCurves
      });
    },
    clearSkillingCache: () => {
      sharedStats.clear();
      enhancingStats.clear();
      skillingCurves.clear();
    }
  });
}
