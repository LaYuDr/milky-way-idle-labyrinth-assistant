// 战斗房间评估入口、怪物预览模板缩放与悬停升级收益调度（移除闲置旧 FullFlow 与死函数 addNumericStat）

import {
  COMBAT_ONE_SECOND_NS,
  DEFAULT_COMBAT_SIM_SEED,
  LABYRINTH_COMBAT_ROOM_TYPE,
  ROOM_DURATION_SECONDS,
  ROOM_ENTRY_SECONDS,
  normalizeCombatSimTrials,
  t
} from "../core/config.js";
import { finiteNumber, positiveNumber } from "../core/utils.js";
import {
  buildCombatInputSnapshot,
  buildCombatPlayerDtoForRoom,
  getActiveGuildCombatShrineLevels,
  getCombatCrateBuffs,
  resolveUpgradeLevelsWithStorage
} from "../game/character-snapshot.js";
import { summarizeCombatExperience, toWorkerResult } from "./combat-stats.js";

// ---------- 失败原因与怪物面板预览辅助 ----------

export function formatCombatFailureReason(totalFailures, failedByTimeout, failedByDeath) {
  const failures = Math.max(0, Math.floor(finiteNumber(totalFailures, 0)));
  if (failures <= 0) return "";
  const timeoutCount = Math.max(0, Math.floor(finiteNumber(failedByTimeout, 0)));
  const deathCount = Math.max(0, Math.floor(finiteNumber(failedByDeath, 0)));
  return deathCount > timeoutCount ? t("failureDefense") : t("failureDamage");
}

export const deriveCombatFailureReasonFromCounts = formatCombatFailureReason;

export function getCombatStyleHrid(combatStats) {
  if (!combatStats) return "/combat_styles/smash";
  if (Array.isArray(combatStats.combatStyleHrids) && combatStats.combatStyleHrids.length > 0) {
    return combatStats.combatStyleHrids[0] || "/combat_styles/smash";
  }
  return combatStats.combatStyleHrid || "/combat_styles/smash";
}

export function getDamageTypeHrid(combatStats) {
  return combatStats?.damageType || "/damage_types/physical";
}

function getPositiveMultiplier(value) {
  return Math.max(0.05, 1 + finiteNumber(value, 0));
}

export function getAccuracyRating(details, combatStyle) {
  switch (combatStyle) {
    case "/combat_styles/stab":
      return positiveNumber(details.stabAccuracyRating, 1);
    case "/combat_styles/slash":
      return positiveNumber(details.slashAccuracyRating, 1);
    case "/combat_styles/ranged":
      return positiveNumber(details.rangedAccuracyRating, 1);
    case "/combat_styles/magic":
      return positiveNumber(details.magicAccuracyRating, 1);
    case "/combat_styles/smash":
    default:
      return positiveNumber(details.smashAccuracyRating, 1);
  }
}

export function getMaxDamage(details, combatStyle) {
  switch (combatStyle) {
    case "/combat_styles/stab":
      return positiveNumber(details.stabMaxDamage, 1);
    case "/combat_styles/slash":
      return positiveNumber(details.slashMaxDamage, 1);
    case "/combat_styles/ranged":
      return positiveNumber(details.rangedMaxDamage, 1);
    case "/combat_styles/magic":
      return positiveNumber(details.magicMaxDamage, 1);
    case "/combat_styles/smash":
    default:
      return positiveNumber(details.smashMaxDamage, 1);
  }
}

export function getEvasionRating(details, combatStyle) {
  switch (combatStyle) {
    case "/combat_styles/stab":
      return positiveNumber(details.stabEvasionRating, 1);
    case "/combat_styles/slash":
      return positiveNumber(details.slashEvasionRating, 1);
    case "/combat_styles/ranged":
      return positiveNumber(details.rangedEvasionRating, 1);
    case "/combat_styles/magic":
      return positiveNumber(details.magicEvasionRating, 1);
    case "/combat_styles/smash":
    default:
      return positiveNumber(details.smashEvasionRating, 1);
  }
}

export function getResistance(details, damageType) {
  switch (damageType) {
    case "/damage_types/water":
      return finiteNumber(details.totalWaterResistance, 0);
    case "/damage_types/nature":
      return finiteNumber(details.totalNatureResistance, 0);
    case "/damage_types/fire":
      return finiteNumber(details.totalFireResistance, 0);
    case "/damage_types/physical":
    default:
      return finiteNumber(details.totalArmor, 0);
  }
}

export function buildMazeMonsterDetailsForRoom(monsterDetails, roomLevel) {
  if (!monsterDetails || !monsterDetails.combatStats) return null;
  const resolvedRoomLevel = positiveNumber(roomLevel, positiveNumber(monsterDetails.combatLevel, 100));
  const mazeScale = resolvedRoomLevel / 100;
  const attack = positiveNumber(monsterDetails.attackLevel, 1) * mazeScale;
  const melee = positiveNumber(monsterDetails.meleeLevel, 1) * mazeScale;
  const defense = positiveNumber(monsterDetails.defenseLevel, 1) * mazeScale;
  const ranged = positiveNumber(monsterDetails.rangedLevel, 1) * mazeScale;
  const magic = positiveNumber(monsterDetails.magicLevel, 1) * mazeScale;
  const stamina = positiveNumber(monsterDetails.staminaLevel, 1) * mazeScale;
  const intelligence = positiveNumber(monsterDetails.intelligenceLevel, 1) * mazeScale;

  const srcStats = monsterDetails.combatStats;
  const combatStats = {};
  for (const [key, value] of Object.entries(srcStats)) {
    const num = Number(value);
    if (Number.isFinite(num)) combatStats[key] = num;
  }
  combatStats.combatStyleHrid = getCombatStyleHrid(srcStats);
  combatStats.damageType = getDamageTypeHrid(srcStats);
  const baseInterval = positiveNumber(monsterDetails.attackInterval || srcStats.attackInterval, COMBAT_ONE_SECOND_NS);
  combatStats.attackInterval =
    baseInterval / (1 + attack / 2000) / Math.max(0.05, 1 + finiteNumber(combatStats.attackSpeed, 0));
  combatStats.hpRegenPer10 = 0.01 + finiteNumber(combatStats.hpRegenPer10, 0);
  combatStats.mpRegenPer10 = 0.01 + finiteNumber(combatStats.mpRegenPer10, 0);
  combatStats.castSpeed = finiteNumber(combatStats.castSpeed, 0) + attack / 2000;

  let maxHitpoints = Math.floor(10 * (10 + stamina) + finiteNumber(combatStats.maxHitpoints, 0));
  let maxManapoints = Math.floor(10 * (10 + intelligence) + finiteNumber(combatStats.maxManapoints, 0));
  const hpRatio = finiteNumber(srcStats.maxHitpointsRatio, NaN);
  const mpRatio = finiteNumber(srcStats.maxManapointsRatio, NaN);
  if (Number.isFinite(hpRatio)) {
    maxHitpoints = Math.max(
      1,
      Math.floor((10 * (10 + stamina) + finiteNumber(srcStats.maxHitpoints, 0)) * (1 + hpRatio))
    );
  } else {
    const scaledTemplateMaxHp = finiteNumber(monsterDetails.maxHitpoints, NaN) * mazeScale;
    if (Number.isFinite(scaledTemplateMaxHp) && scaledTemplateMaxHp > 0) {
      maxHitpoints = Math.max(1, Math.floor(scaledTemplateMaxHp));
    }
  }
  if (Number.isFinite(mpRatio)) {
    maxManapoints = Math.max(
      1,
      Math.floor((10 * (10 + intelligence) + finiteNumber(srcStats.maxManapoints, 0)) * (1 + mpRatio))
    );
  } else {
    const scaledTemplateMaxMp = finiteNumber(monsterDetails.maxManapoints, NaN) * mazeScale;
    if (Number.isFinite(scaledTemplateMaxMp) && scaledTemplateMaxMp > 0) {
      maxManapoints = Math.max(1, Math.floor(scaledTemplateMaxMp));
    }
  }

  const totalArmor =
    finiteNumber(monsterDetails.totalArmor, 0.2 * defense + finiteNumber(combatStats.armor, 0)) * mazeScale;
  const totalWaterResistance =
    finiteNumber(monsterDetails.totalWaterResistance, 0.2 * defense + finiteNumber(combatStats.waterResistance, 0)) *
    mazeScale;
  const totalNatureResistance =
    finiteNumber(monsterDetails.totalNatureResistance, 0.2 * defense + finiteNumber(combatStats.natureResistance, 0)) *
    mazeScale;
  const totalFireResistance =
    finiteNumber(monsterDetails.totalFireResistance, 0.2 * defense + finiteNumber(combatStats.fireResistance, 0)) *
    mazeScale;
  const totalOverallResistance =
    ((totalWaterResistance + totalNatureResistance + totalFireResistance) / 3 + totalArmor) / 2;
  combatStats.overallResistance = totalOverallResistance;

  return {
    attackLevel: attack,
    meleeLevel: melee,
    defenseLevel: defense,
    rangedLevel: ranged,
    magicLevel: magic,
    staminaLevel: stamina,
    intelligenceLevel: intelligence,
    maxHitpoints,
    maxManapoints,
    currentHitpoints: maxHitpoints,
    currentManapoints: maxManapoints,
    stabAccuracyRating: (10 + attack) * getPositiveMultiplier(combatStats.stabAccuracy),
    slashAccuracyRating: (10 + attack) * getPositiveMultiplier(combatStats.slashAccuracy),
    smashAccuracyRating: (10 + attack) * getPositiveMultiplier(combatStats.smashAccuracy),
    rangedAccuracyRating: (10 + attack) * getPositiveMultiplier(combatStats.rangedAccuracy),
    magicAccuracyRating: (10 + attack) * getPositiveMultiplier(combatStats.magicAccuracy),
    stabMaxDamage: (10 + melee) * getPositiveMultiplier(combatStats.stabDamage),
    slashMaxDamage: (10 + melee) * getPositiveMultiplier(combatStats.slashDamage),
    smashMaxDamage: (10 + melee) * getPositiveMultiplier(combatStats.smashDamage),
    rangedMaxDamage: (10 + ranged) * getPositiveMultiplier(combatStats.rangedDamage),
    magicMaxDamage: (10 + magic) * getPositiveMultiplier(combatStats.magicDamage),
    defensiveMaxDamage: (10 + defense) * getPositiveMultiplier(combatStats.defensiveDamage),
    stabEvasionRating: (10 + defense) * getPositiveMultiplier(combatStats.stabEvasion),
    slashEvasionRating: (10 + defense) * getPositiveMultiplier(combatStats.slashEvasion),
    smashEvasionRating: (10 + defense) * getPositiveMultiplier(combatStats.smashEvasion),
    rangedEvasionRating: (10 + defense) * getPositiveMultiplier(combatStats.rangedEvasion),
    magicEvasionRating: (10 + defense) * getPositiveMultiplier(combatStats.magicEvasion),
    totalArmor,
    totalWaterResistance,
    totalNatureResistance,
    totalFireResistance,
    totalOverallResistance,
    combatStats
  };
}

export function createMonsterCombatTemplate(initClientData, room) {
  const monsterDetails = initClientData?.combatMonsterDetailMap?.[room?.monsterHrid]?.combatDetails;
  if (!monsterDetails) return null;
  const details = buildMazeMonsterDetailsForRoom(monsterDetails, room?.recommendedLevel);
  return {
    isPlayer: false,
    combatDetails: details || monsterDetails
  };
}

export function buildCombatRoomSimulationContext(
  state,
  initClientData,
  room,
  maxEnhancementByItem,
  combatTrials,
  roomKey = "",
  options = {}
) {
  const roomLevel = positiveNumber(room?.recommendedLevel, 1);
  const trials = normalizeCombatSimTrials(combatTrials);
  const combatCrate = getCombatCrateBuffs(state, initClientData);
  const guildCombatShrineLevels = getActiveGuildCombatShrineLevels(state);
  const combatCrateSignature = String(combatCrate.combatCrateSignature || combatCrate.teaCrateItemHrid || "");
  const playerData = buildCombatPlayerDtoForRoom(state, initClientData, room, maxEnhancementByItem, options);
  if (!playerData.playerDto) return null;
  const inputSnapshot = buildCombatInputSnapshot(playerData, room);
  if (inputSnapshot) inputSnapshot.roomKey = String(roomKey || "");
  const params = {
    playerDto: playerData.playerDto,
    monsterHrid: room.monsterHrid,
    mazeDifficulty: roomLevel,
    roomDurationSeconds: ROOM_DURATION_SECONDS,
    mazeCrateItemHrids: Array.isArray(combatCrate.combatCrateItemHrids) ? combatCrate.combatCrateItemHrids.slice() : [],
    trials,
    seed: options.seed ?? DEFAULT_COMBAT_SIM_SEED,
    parallel: options.parallel
  };
  return {
    roomLevel,
    trials,
    combatCrate,
    guildCombatShrineLevels,
    combatCrateSignature,
    playerData,
    inputSnapshot,
    params
  };
}

// ---------- 战斗执行门面 ----------

export function createCombatRunner({
  curveEngine,
  workerPool = null,
  fingerprintTracker = null,
  stateReader = null,
  storage = null
} = {}) {
  async function evaluateCombatRoom(
    state,
    initClientData,
    room,
    maxEnhancementByItem,
    progressTracker,
    combatTrials,
    roomKey = "",
    options = {}
  ) {
    if (!room || room.roomType !== LABYRINTH_COMBAT_ROOM_TYPE || !room.monsterHrid) return null;
    if (!curveEngine?.queryCombatRoomViaCurve) {
      throw new Error("战斗曲线引擎未初始化");
    }
    const resolvedState = state ?? stateReader?.getGameState?.() ?? null;
    const resolvedInit = initClientData ?? stateReader?.getInitClientData?.() ?? null;
    const trials = normalizeCombatSimTrials(combatTrials);
    const labyrinthUpgradeLevels = resolveUpgradeLevelsWithStorage(
      resolvedState,
      storage,
      options.labyrinthUpgradeLevels || null
    );
    const profile =
      options.profile && options.profile.monsterHrid === room.monsterHrid
        ? options.profile
        : fingerprintTracker?.extractCombatProfile?.(
            resolvedState,
            resolvedInit,
            room.monsterHrid,
            maxEnhancementByItem,
            { ...options, labyrinthUpgradeLevels }
          );
    const curveResult = await curveEngine.queryCombatRoomViaCurve(
      resolvedState,
      resolvedInit,
      room,
      maxEnhancementByItem,
      progressTracker,
      trials,
      roomKey,
      {
        ...options,
        profile,
        labyrinthUpgradeLevels,
        seed: options.seed ?? DEFAULT_COMBAT_SIM_SEED
      }
    );
    if (!curveResult) return null;
    return {
      ...curveResult,
      combatMeta: {
        ...(curveResult.combatMeta || {}),
        roomKey: String(roomKey || curveResult.combatMeta?.roomKey || "")
      }
    };
  }

  async function evaluateCombatUpgradesOnHover(state, initClientData, room, options = {}) {
    if (!curveEngine?.ensureCombatUpgradeImpactOnHover) return null;
    const resolvedState = state ?? stateReader?.getGameState?.() ?? null;
    const resolvedInit = initClientData ?? stateReader?.getInitClientData?.() ?? null;
    return curveEngine.ensureCombatUpgradeImpactOnHover(resolvedState, resolvedInit, room, options);
  }

  async function evaluateCombatUpgradesForParams(params, combatUpgrades, progressTracker = null, options = {}) {
    if (!Array.isArray(combatUpgrades)) return { upgradeImpact: undefined, failedUpgrades: [] };
    if (!workerPool) throw new Error("战斗 Worker 池未初始化");
    const upgradeImpact = {};
    const failedUpgrades = [];
    const calculateUpgrade = async ({ key, buff, level, cost }) => {
      if (options.isRunStale?.()) return;
      let clearChance = null;
      let experiencePerHour = null;
      if (cost !== null) {
        let reported = 0;
        const upgradeTracker = progressTracker
          ? {
              add(units = 1, message) {
                const n = Math.max(0, Math.floor(finiteNumber(units, 0)));
                const delta = Math.min(Math.max(0, params.trials - reported), n);
                if (delta > 0) {
                  reported += delta;
                  progressTracker.add(delta, message);
                }
              }
            }
          : null;
        const playerDto = {
          ...params.playerDto,
          labyrinthUpgrades: { ...params.playerDto.labyrinthUpgrades, [buff]: level + 1 }
        };
        try {
          const stats = await workerPool.runChunked(
            {
              playerDto,
              monsterHrid: params.monsterHrid,
              mazeDifficulty: params.mazeDifficulty,
              mazeCrateItemHrids: params.mazeCrateItemHrids,
              existingTrials: 0,
              trials: params.trials,
              seed: params.seed ?? DEFAULT_COMBAT_SIM_SEED,
              parallel: params.parallel !== false,
              priority: options.priority ?? 0
            },
            upgradeTracker
          );
          if (!stats) throw new Error("升级模拟返回空统计");
          const workerResult = toWorkerResult(stats, { entrySeconds: ROOM_ENTRY_SECONDS });
          clearChance = workerResult.clearChance;
          experiencePerHour = summarizeCombatExperience(workerResult, ROOM_ENTRY_SECONDS).experiencePerHour;
        } catch (error) {
          if (!options.tolerateUpgradeErrors || options.isRunStale?.()) throw error;
          const remaining = Math.max(0, params.trials - reported);
          if (remaining > 0) progressTracker?.add(remaining);
          failedUpgrades.push({ key, error });
        }
      }
      upgradeImpact[key] = { level, cost, clearChance, experiencePerHour };
    };

    if (options.parallel !== false) {
      const settled = await Promise.allSettled(combatUpgrades.map(calculateUpgrade));
      if (!options.tolerateUpgradeErrors) {
        const failure = settled.find((entry) => entry.status === "rejected");
        if (failure) throw failure.reason;
      }
    } else {
      for (const upgrade of combatUpgrades) await calculateUpgrade(upgrade);
    }
    return { upgradeImpact, failedUpgrades };
  }

  async function evaluateCombatRoomUpgradeImpact(
    state,
    initClientData,
    room,
    maxEnhancementByItem,
    progressTracker,
    combatTrials,
    roomKey = "",
    options = {}
  ) {
    if (
      !room ||
      room.roomType !== LABYRINTH_COMBAT_ROOM_TYPE ||
      !room.monsterHrid ||
      !Array.isArray(options.combatUpgrades)
    ) {
      return null;
    }
    const resolvedState = state ?? stateReader?.getGameState?.() ?? null;
    const resolvedInit = initClientData ?? stateReader?.getInitClientData?.() ?? null;
    const trials = normalizeCombatSimTrials(combatTrials);
    const simContext = buildCombatRoomSimulationContext(
      resolvedState,
      resolvedInit,
      room,
      maxEnhancementByItem,
      trials,
      roomKey,
      {
        ...options,
        storage,
        labyrinthUpgradeLevels: resolveUpgradeLevelsWithStorage(
          resolvedState,
          storage,
          options.labyrinthUpgradeLevels || null
        ),
        seed: options.seed ?? DEFAULT_COMBAT_SIM_SEED
      }
    );
    if (!simContext) return null;
    return evaluateCombatUpgradesForParams(simContext.params, options.combatUpgrades, progressTracker, options);
  }

  async function evaluateLiveCombatResume(params) {
    if (!workerPool?.runResume) throw new Error("战斗 Worker 池未初始化");
    return workerPool.runResume(params);
  }

  return Object.freeze({
    evaluateCombatRoom,
    evaluateCombatUpgradesOnHover,
    evaluateCombatUpgradesForParams,
    evaluateCombatRoomUpgradeImpact,
    evaluateLiveCombatResume,
    formatCombatFailureReason
  });
}
