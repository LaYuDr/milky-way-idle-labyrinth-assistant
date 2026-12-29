// 统一权威角色、配装、符石、补给箱、升级与 Buff 解析层：
// - 取代旧版 game-data.js + loadouts.js + planner-game-reader.js 三重重复实现；
// - 通过 createCharacterSnapshot() 一次性提取共享全局状态（房屋/成就/社区/公会/补给箱/库存索引/迷宫升级），
//   避免 10 场怪物与 10 个生活房间重复扫描与分配对象；
// - 完整保留游戏原生规则：缺件保留当前穿戴槽位、双手与主副手互斥、仅计算已提交符石词条、v1.20261223.0 正式服 0.7 基础成功率。

import {
  BASE_ACTION_SECONDS,
  BASE_ENHANCING_ACTION_SECONDS,
  COMBAT_SKILL_HRID_BY_KEY,
  COMBAT_SLOT_COUNT,
  COMBAT_STAT_UPGRADES,
  LABYRINTH_COMBAT_ROOM_TYPE,
  LABYRINTH_SKILLING_ROOM_TYPE,
  LABYRINTH_STAT_UPGRADE_MAX_LEVEL,
  LABYRINTH_UPGRADE_KEYS,
  LABYRINTH_UPGRADE_KEY_ATTACK_SPEED,
  LABYRINTH_UPGRADE_KEY_CAST_SPEED,
  LABYRINTH_UPGRADE_KEY_COMBAT_DAMAGE,
  LABYRINTH_UPGRADE_KEY_CRITICAL_RATE,
  LABYRINTH_UPGRADE_KEY_LABYRINTH_EXPERIENCE,
  LABYRINTH_UPGRADE_KEY_SKILL_ACTION_SPEED,
  LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS,
  LABYRINTH_UPGRADE_KEY_SKILLING_EFFICIENCY,
  LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS,
  LABYRINTH_UPGRADE_SKILLING_SUCCESS_STEP_RATIO,
  LABYRINTH_UPGRADE_STEP_RATIO,
  ROOM_DURATION_SECONDS,
  SIMULATOR_SUPPORTED_EQUIPMENT_TYPES,
  SPECIAL_TALISMAN_MODIFIER_GROUP_HRID,
  STORAGE_KEYS
} from "../core/config.js";
import {
  finiteNumber,
  getContainerEntries,
  getContainerValue,
  hasAnyContainerEntries,
  hasContainerKey,
  isGatheringSkillId,
  isMapObject,
  parseLabyrinthPathData,
  positiveNumber,
  skillHridToSkillId,
  toPascalCase
} from "../core/utils.js";

// ---------- 规则与时间 ----------

function hasOwnKey(obj) {
  if (!obj || typeof obj !== "object") return false;
  for (const key in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) return true;
  }
  return false;
}

export function isLabyrinthTestRulesActive(initClientData, state = null, hostname = "") {
  if (initClientData && typeof initClientData.testRules === "boolean") return initClientData.testRules;
  if (initClientData?.testServer === true) return true;
  if (initClientData?.talismanInfo && typeof initClientData.talismanInfo === "object") return true;
  if (hasOwnKey(initClientData?.talismanModifierDetailMap)) return true;
  if (state && state.characterTalismanMap !== undefined && state.characterTalismanMap !== null) return true;
  if (/^test\./i.test(String(hostname || globalThis.window?.location?.hostname || ""))) return true;
  // 正式服 v1.20261223.0 默认 0.7；仅在显式传入不含符石体系的旧目录时保留 0.8 兼容
  const hasExplicitPreTalismanCatalog = Boolean(
    initClientData &&
    typeof initClientData === "object" &&
    (hasOwnKey(initClientData.itemDetailMap) ||
      hasOwnKey(initClientData.abilityDetailMap) ||
      hasOwnKey(initClientData.combatMonsterDetailMap))
  );
  return !hasExplicitPreTalismanCatalog;
}

export function getLabyrinthSkillingBaseSuccessRate(initClientData, state = null, hostname = "") {
  return isLabyrinthTestRulesActive(initClientData, state, hostname) ? 0.7 : 0.8;
}

export function computeSkillingRoomTiming(isEnhancing, actionSpeedBonus = 0, levelDelta = 0) {
  const baseActionSeconds = isEnhancing ? BASE_ENHANCING_ACTION_SECONDS : BASE_ACTION_SECONDS;
  const roomSpeed =
    finiteNumber(actionSpeedBonus, 0) + (isEnhancing ? Math.max(0, finiteNumber(levelDelta, 0)) * 0.01 : 0);
  const actionMs = Math.max(1, Math.floor((1000 * baseActionSeconds) / Math.max(0.05, 1 + roomSpeed) + 1e-9));
  const actionSeconds = actionMs / 1000;
  const attempts = Math.max(1, Math.floor((ROOM_DURATION_SECONDS * 1000) / actionMs));
  return { baseActionSeconds, roomSpeed, actionMs, actionSeconds, attempts };
}

export function getEffectiveSkillingProgressPerSuccess(workPower) {
  return Math.max(0, Math.floor(finiteNumber(workPower, 0)));
}

export function computeProgressPerSuccessForOneLessProgressUnit(targetProgress, neededUnits) {
  const target = finiteNumber(targetProgress, 0);
  const units = Math.floor(finiteNumber(neededUnits, 0));
  if (!(target > 0) || units <= 1) return null;
  return Math.max(1, Math.ceil(target / (units - 1) - 1e-9));
}

// ---------- 符石 ----------

export function getTalismanModifierDetailMap(state, initClientData) {
  const fromState = state?.talismanModifierDetailDict;
  if (fromState && typeof fromState === "object") return fromState;
  const fromClient = initClientData?.talismanModifierDetailMap;
  return fromClient && typeof fromClient === "object" ? fromClient : {};
}

export function getTalismanMaxSlotCount(initClientData) {
  return Math.max(1, Math.min(6, Math.floor(finiteNumber(initClientData?.talismanInfo?.maxSlotCount, 3))));
}

export function computeTalismanStats(
  slottedTalismans,
  talismanSlots = 0,
  talismanPower = 0,
  modifierMap = {},
  options = {}
) {
  const talismanTypeHrid = options.talismanTypeHrid || "/talisman_types/combat";
  const targetHrid = options.targetHrid || "/talisman_modifier_targets/combat_stat";
  const slotCap = Math.max(0, Math.floor(finiteNumber(talismanSlots, 0)));
  const power = finiteNumber(talismanPower, 0);
  if (slotCap <= 0 || !Array.isArray(slottedTalismans) || !slottedTalismans.length) {
    return { stats: {}, activeCount: 0 };
  }

  const activeTalismans = slottedTalismans.filter(
    (talisman) =>
      talisman &&
      Number(talisman.slotIndex) >= 1 &&
      Number(talisman.slotIndex) <= slotCap &&
      (talisman.talismanTypeHrid || talismanTypeHrid) === talismanTypeHrid
  );

  const activePositions = new Set();
  const bestSpecialPositions = new Map();

  activeTalismans.forEach((talisman, listIndex) => {
    const seenHrids = new Set();
    (Array.isArray(talisman.modifiers) ? talisman.modifiers : []).forEach((modifier, modifierIndex) => {
      if (!modifier?.hrid || seenHrids.has(modifier.hrid)) return;
      seenHrids.add(modifier.hrid);
      const positionKey = `${listIndex}:${modifierIndex}`;
      const detail = modifierMap?.[modifier.hrid];
      if (!detail || detail.groupHrid !== SPECIAL_TALISMAN_MODIFIER_GROUP_HRID) {
        activePositions.add(positionKey);
        return;
      }
      const grade = finiteNumber(modifier.grade, 1);
      const best = bestSpecialPositions.get(modifier.hrid);
      if (!best || grade > best.grade) {
        bestSpecialPositions.set(modifier.hrid, { positionKey, grade });
      }
    });
  });

  for (const best of bestSpecialPositions.values()) activePositions.add(best.positionKey);

  const stats = {};
  let activeCount = 0;
  activeTalismans.forEach((talisman, listIndex) => {
    const tType = talisman.talismanTypeHrid || talismanTypeHrid;
    (Array.isArray(talisman.modifiers) ? talisman.modifiers : []).forEach((modifier, modifierIndex) => {
      if (!activePositions.has(`${listIndex}:${modifierIndex}`)) return;
      const detail = modifierMap?.[modifier.hrid];
      if (!detail || detail.talismanTypeHrid !== tType || detail.targetHrid !== targetHrid) return;
      const gradeValues = Array.isArray(detail.gradeValues) ? detail.gradeValues : [];
      if (!gradeValues.length) return;
      const grade = Math.min(Math.max(Math.floor(finiteNumber(modifier.grade, 1)), 1), gradeValues.length);
      const value = finiteNumber(gradeValues[grade - 1], 0) * (1 + power);
      activeCount += 1;
      for (const key of Array.isArray(detail.keys) ? detail.keys : []) {
        if (!key) continue;
        const stat = key.charAt(0).toLowerCase() + key.slice(1);
        stats[stat] = finiteNumber(stats[stat], 0) + value;
      }
    });
  });

  return { stats, activeCount };
}

// ---------- 迷宫商店升级 ----------

function clampUpgradeLevel(value, fallback = 0) {
  return Math.min(LABYRINTH_STAT_UPGRADE_MAX_LEVEL, Math.max(0, Math.floor(finiteNumber(value, fallback))));
}

export function createEmptyLabyrinthUpgradeLevels() {
  const result = {};
  for (const key of LABYRINTH_UPGRADE_KEYS) result[key] = 0;
  return result;
}

export function normalizeLabyrinthUpgradeLevels(raw) {
  const result = createEmptyLabyrinthUpgradeLevels();
  if (!raw || typeof raw !== "object") return result;
  for (const key of LABYRINTH_UPGRADE_KEYS) result[key] = clampUpgradeLevel(raw[key], 0);
  return result;
}

export function mergeLabyrinthUpgradeLevels(base, override) {
  const result = normalizeLabyrinthUpgradeLevels(base);
  if (!override || typeof override !== "object") return result;
  for (const key of LABYRINTH_UPGRADE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(override, key)) {
      result[key] = clampUpgradeLevel(override[key], result[key]);
    }
  }
  return result;
}

export function areLabyrinthUpgradeLevelsEqual(left, right) {
  for (const key of LABYRINTH_UPGRADE_KEYS) {
    if (clampUpgradeLevel(left?.[key], 0) !== clampUpgradeLevel(right?.[key], 0)) return false;
  }
  return true;
}

function readLabyrinthUpgradeLevelsWithCount(state) {
  const info = state?.characterInfo;
  if (!info || typeof info !== "object") return null;
  const result = {};
  let matched = 0;
  const assign = (key, value) => {
    if (!Number.isFinite(Number(value))) return;
    result[key] = clampUpgradeLevel(Number(value), 0);
    matched += 1;
  };
  assign(LABYRINTH_UPGRADE_KEY_SKILL_ACTION_SPEED, info.labyrinthSkillActionSpeedLevel);
  assign(LABYRINTH_UPGRADE_KEY_SKILLING_EFFICIENCY, info.labyrinthSkillingEfficiencyLevel);
  assign(LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS, info.labyrinthSkillingSuccessLevel);
  assign(LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS, info.labyrinthSkillingDoubleProgressLevel);
  assign(LABYRINTH_UPGRADE_KEY_COMBAT_DAMAGE, info.labyrinthCombatDamageLevel);
  assign(LABYRINTH_UPGRADE_KEY_ATTACK_SPEED, info.labyrinthAttackSpeedLevel);
  assign(LABYRINTH_UPGRADE_KEY_CAST_SPEED, info.labyrinthCastSpeedLevel);
  assign(LABYRINTH_UPGRADE_KEY_CRITICAL_RATE, info.labyrinthCriticalRateLevel);
  assign(LABYRINTH_UPGRADE_KEY_LABYRINTH_EXPERIENCE, info.labyrinthExperienceLevel);
  return matched > 0 ? { levels: result, matched } : null;
}

export function readLabyrinthUpgradeLevelsFromState(state) {
  return readLabyrinthUpgradeLevelsWithCount(state)?.levels || null;
}

export function getLabyrinthUpgradeLevel(levels, upgradeKey) {
  return clampUpgradeLevel(levels?.[upgradeKey], 0);
}

export function getLabyrinthStatUpgradeTokenCost(currentLevel) {
  if (!Number.isSafeInteger(currentLevel) || currentLevel < 0 || currentLevel >= LABYRINTH_STAT_UPGRADE_MAX_LEVEL) {
    return null;
  }
  return 40 * (currentLevel + 1);
}

export function getCombatUpgradeOptions(labyrinthUpgradeLevels) {
  return COMBAT_STAT_UPGRADES.map(({ key, buff }) => {
    const level = getLabyrinthUpgradeLevel(labyrinthUpgradeLevels, key);
    return { key, buff, level, cost: getLabyrinthStatUpgradeTokenCost(level) };
  });
}

const upgradeStorageCache = new WeakMap();

function serializeUpgradeLevels(levels) {
  let out = "";
  for (let i = 0; i < LABYRINTH_UPGRADE_KEYS.length; i += 1) {
    if (i > 0) out += ",";
    out += String(clampUpgradeLevel(levels?.[LABYRINTH_UPGRADE_KEYS[i]], 0));
  }
  return out;
}

function getUpgradeCacheSlot(storage, identity) {
  if (!storage || typeof storage !== "object") return null;
  return upgradeStorageCache.get(storage)?.get(identity) || null;
}

function setUpgradeCacheSlot(storage, identity, entry) {
  if (!storage || typeof storage !== "object") return;
  let byIdentity = upgradeStorageCache.get(storage);
  if (!byIdentity) {
    byIdentity = new Map();
    upgradeStorageCache.set(storage, byIdentity);
  }
  byIdentity.set(identity, entry);
}

function readStoredUpgradeLevelsCached(storage, identity) {
  let raw = "";
  try {
    raw = storage.getItem(STORAGE_KEYS.UPGRADE_LEVELS) || "";
  } catch {
    return { raw: "", parsed: createEmptyLabyrinthUpgradeLevels() };
  }
  const cached = getUpgradeCacheSlot(storage, identity);
  if (cached && cached.raw === raw) {
    return { raw, parsed: cached.parsed };
  }
  let parsed = createEmptyLabyrinthUpgradeLevels();
  if (raw) {
    try {
      parsed = normalizeLabyrinthUpgradeLevels(JSON.parse(raw));
    } catch {
      /* 忽略损坏缓存 */
    }
  }
  setUpgradeCacheSlot(storage, identity, { raw, parsed, syncedSig: serializeUpgradeLevels(parsed) });
  return { raw, parsed };
}

export function resolveUpgradeLevelsWithStorage(state, storage = null, overrideLevels = null) {
  if (overrideLevels && typeof overrideLevels === "object") {
    return normalizeLabyrinthUpgradeLevels(overrideLevels);
  }
  const stateInfo = readLabyrinthUpgradeLevelsWithCount(state);
  const identity = String(state?.character?.id ?? state?.characterId ?? "");

  // state.characterInfo 已含全部升级等级时直接优先使用，避免高频读/解析 localStorage
  if (stateInfo && stateInfo.matched === LABYRINTH_UPGRADE_KEYS.length) {
    const resolved = stateInfo.levels;
    if (storage) {
      const resolvedSig = serializeUpgradeLevels(resolved);
      const cached = identity ? getUpgradeCacheSlot(storage, identity) : null;
      if (!cached || cached.syncedSig !== resolvedSig) {
        const { raw, parsed: stored } = readStoredUpgradeLevelsCached(storage, identity);
        if (!areLabyrinthUpgradeLevelsEqual(resolved, stored)) {
          const json = JSON.stringify(resolved);
          try {
            storage.setItem(STORAGE_KEYS.UPGRADE_LEVELS, json);
          } catch {
            /* 忽略写入失败 */
          }
          if (identity) {
            setUpgradeCacheSlot(storage, identity, { raw: json, parsed: { ...resolved }, syncedSig: resolvedSig });
          }
        } else if (identity) {
          setUpgradeCacheSlot(storage, identity, { raw, parsed: { ...resolved }, syncedSig: resolvedSig });
        }
      }
    }
    return { ...resolved };
  }

  const stored = storage
    ? readStoredUpgradeLevelsCached(storage, identity).parsed
    : createEmptyLabyrinthUpgradeLevels();
  const resolved = stateInfo ? mergeLabyrinthUpgradeLevels(stored, stateInfo.levels) : { ...stored };
  if (storage && stateInfo && !areLabyrinthUpgradeLevelsEqual(resolved, stored)) {
    const json = JSON.stringify(resolved);
    try {
      storage.setItem(STORAGE_KEYS.UPGRADE_LEVELS, json);
    } catch {
      /* 忽略写入失败 */
    }
    setUpgradeCacheSlot(storage, identity, {
      raw: json,
      parsed: { ...resolved },
      syncedSig: serializeUpgradeLevels(resolved)
    });
  }
  return { ...resolved };
}

export function buildSimulatorLabyrinthUpgrades(levels) {
  return {
    ...Object.fromEntries(COMBAT_STAT_UPGRADES.map(({ key, buff }) => [buff, getLabyrinthUpgradeLevel(levels, key)])),
    "/buff_uniques/labyrinth_upgrade_experience": getLabyrinthUpgradeLevel(
      levels,
      LABYRINTH_UPGRADE_KEY_LABYRINTH_EXPERIENCE
    )
  };
}

export function buildSimulatorLabyrinthImportLevels(upgrades) {
  return {
    labyrinthAttackSpeedLevel: upgrades?.["/buff_uniques/labyrinth_upgrade_attack_speed"] || 0,
    labyrinthCastSpeedLevel: upgrades?.["/buff_uniques/labyrinth_upgrade_cast_speed"] || 0,
    labyrinthCombatDamageLevel: upgrades?.["/buff_uniques/labyrinth_upgrade_combat_damage"] || 0,
    labyrinthCriticalRateLevel: upgrades?.["/buff_uniques/labyrinth_upgrade_critical_rate"] || 0,
    labyrinthExperienceLevel: upgrades?.["/buff_uniques/labyrinth_upgrade_experience"] || 0
  };
}

// ---------- 生活指标与 Buff ----------

export function getBuffAmount(buff) {
  if (!buff) return 0;
  return (
    finiteNumber(buff.flatBoost, 0) +
    finiteNumber(buff.flatBoostLevelBonus, 0) +
    finiteNumber(buff.ratioBoost, 0) +
    finiteNumber(buff.ratioBoostLevelBonus, 0)
  );
}

export function createEmptySkillingMetrics() {
  return {
    skillLevelBonus: 0,
    efficiencyBonus: 0,
    actionSpeedBonus: 0,
    successBonus: 0,
    experienceBonus: 0,
    genericExperienceBonus: 0,
    actionExperienceBonus: 0,
    skillingExperienceBonus: 0,
    skillExperienceBonus: 0,
    crateDoubleProgressBonus: 0,
    gatheringBonus: 0
  };
}

export function cloneSkillingMetrics(metrics) {
  const out = createEmptySkillingMetrics();
  if (!metrics) return out;
  for (const key of Object.keys(out)) out[key] = finiteNumber(metrics[key], 0);
  return out;
}

export function addSkillingMetrics(target, source) {
  if (!target || !source) return target;
  for (const key of Object.keys(target)) target[key] += finiteNumber(source[key], 0);
  return target;
}

export function subtractSkillingMetrics(target, source) {
  if (!target || !source) return target;
  for (const key of Object.keys(target)) target[key] -= finiteNumber(source[key], 0);
  return target;
}

export function buildLabyrinthUpgradeSkillingMetrics(levels) {
  const metrics = createEmptySkillingMetrics();
  metrics.actionSpeedBonus +=
    getLabyrinthUpgradeLevel(levels, LABYRINTH_UPGRADE_KEY_SKILL_ACTION_SPEED) * LABYRINTH_UPGRADE_STEP_RATIO;
  metrics.efficiencyBonus +=
    getLabyrinthUpgradeLevel(levels, LABYRINTH_UPGRADE_KEY_SKILLING_EFFICIENCY) * LABYRINTH_UPGRADE_STEP_RATIO;
  metrics.successBonus +=
    getLabyrinthUpgradeLevel(levels, LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS) *
    LABYRINTH_UPGRADE_SKILLING_SUCCESS_STEP_RATIO;
  metrics.crateDoubleProgressBonus +=
    getLabyrinthUpgradeLevel(levels, LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS) * LABYRINTH_UPGRADE_STEP_RATIO;
  return metrics;
}

export function getLabyrinthUpgradeExperienceBonus(levels) {
  return getLabyrinthUpgradeLevel(levels, LABYRINTH_UPGRADE_KEY_LABYRINTH_EXPERIENCE) * LABYRINTH_UPGRADE_STEP_RATIO;
}

export function getSkillingBuffMetrics(skillId, buffs) {
  const metrics = createEmptySkillingMetrics();
  const skillLevelType = `/buff_types/${skillId}_level`;
  const skillSuccessType = `/buff_types/${skillId}_success`;
  const skillExperienceType = `/buff_types/${skillId}_experience`;
  const gathering = isGatheringSkillId(skillId);

  for (const buff of Array.isArray(buffs) ? buffs : []) {
    if (!buff?.typeHrid) continue;
    const amount = getBuffAmount(buff);
    if (!Number.isFinite(amount) || amount === 0) continue;
    const type = buff.typeHrid;
    if (type === skillLevelType) metrics.skillLevelBonus += amount;
    else if (type === "/buff_types/efficiency") metrics.efficiencyBonus += amount;
    else if (type === "/buff_types/action_speed") metrics.actionSpeedBonus += amount;
    else if (type === "/buff_types/labyrinth_double_progress") metrics.crateDoubleProgressBonus += amount;
    else if (type === "/buff_types/experience" || type === "/buff_types/wisdom") {
      metrics.experienceBonus += amount;
      metrics.genericExperienceBonus += amount;
    } else if (type === "/buff_types/action_experience") {
      metrics.experienceBonus += amount;
      metrics.actionExperienceBonus += amount;
    } else if (type === "/buff_types/skilling_experience") {
      metrics.experienceBonus += amount;
      metrics.skillingExperienceBonus += amount;
    } else if (type === skillExperienceType) {
      metrics.experienceBonus += amount;
      metrics.skillExperienceBonus += amount;
    } else if (gathering && type === "/buff_types/gathering") {
      metrics.gatheringBonus += amount;
    } else if (type === "/buff_types/success_rate" || type === skillSuccessType) {
      metrics.successBonus += amount;
    }
  }
  return metrics;
}

export function getSkillingActionMetricsFromState(state, skillId, actionTypeHrid, stateKey) {
  const buffs = state?.[stateKey]?.[actionTypeHrid];
  return getSkillingBuffMetrics(skillId, Array.isArray(buffs) ? buffs : []);
}

export function getSkillingGlobalMetrics(state, skillId, actionTypeHrid, options = {}) {
  const includePersonalBuffs = options?.includePersonalBuffs !== false;
  const equipmentMetrics = getSkillingActionMetricsFromState(
    state,
    skillId,
    actionTypeHrid,
    "equipmentActionTypeBuffsDict"
  );
  const hasTotalBuffs = Array.isArray(state?.skillingActionTypeBuffsDict?.[actionTypeHrid]);
  if (!hasTotalBuffs) {
    const fallbackGlobalMetrics = createEmptySkillingMetrics();
    const keys = [
      "communityActionTypeBuffsDict",
      "houseActionTypeBuffsDict",
      "guildActionTypeBuffsDict",
      "achievementActionTypeBuffsDict",
      "mooPassActionTypeBuffsDict"
    ];
    if (includePersonalBuffs) keys.unshift("personalActionTypeBuffsDict");
    for (const key of keys) {
      addSkillingMetrics(fallbackGlobalMetrics, getSkillingActionMetricsFromState(state, skillId, actionTypeHrid, key));
    }
    return { equipmentMetrics, globalMetrics: fallbackGlobalMetrics };
  }

  const totalMetrics = getSkillingActionMetricsFromState(state, skillId, actionTypeHrid, "skillingActionTypeBuffsDict");
  const consumableMetrics = getSkillingActionMetricsFromState(
    state,
    skillId,
    actionTypeHrid,
    "consumableActionTypeBuffsDict"
  );
  const globalMetrics = cloneSkillingMetrics(totalMetrics);
  subtractSkillingMetrics(globalMetrics, equipmentMetrics);
  subtractSkillingMetrics(globalMetrics, consumableMetrics);
  if (!includePersonalBuffs) {
    subtractSkillingMetrics(
      globalMetrics,
      getSkillingActionMetricsFromState(state, skillId, actionTypeHrid, "personalActionTypeBuffsDict")
    );
  }
  return { equipmentMetrics, globalMetrics };
}

export function computeSkillingExperienceBonusForRoom(
  state,
  skillId,
  actionTypeHrid,
  roomLoadoutMetrics,
  crateMetrics,
  includePersonalBuffs,
  labyrinthExperienceBonus = 0,
  epiphanyBonus = 0,
  precomputedGlobalWithoutPersonal = null
) {
  const globalWithoutPersonal =
    precomputedGlobalWithoutPersonal ||
    getSkillingGlobalMetrics(state, skillId, actionTypeHrid, {
      includePersonalBuffs: false
    }).globalMetrics;
  let genericBonus = 0;
  let actionExperienceBonus = 0;
  let skillingBonus = 0;
  let skillBonus = 0;

  const append = (m) => {
    genericBonus += finiteNumber(m?.genericExperienceBonus, 0);
    actionExperienceBonus += finiteNumber(m?.actionExperienceBonus, 0);
    skillingBonus += finiteNumber(m?.skillingExperienceBonus, 0);
    skillBonus += finiteNumber(m?.skillExperienceBonus, 0);
  };
  append(globalWithoutPersonal);
  append(roomLoadoutMetrics);
  append(crateMetrics);
  genericBonus += finiteNumber(labyrinthExperienceBonus, 0);
  if (includePersonalBuffs) {
    append(getSkillingActionMetricsFromState(state, skillId, actionTypeHrid, "personalActionTypeBuffsDict"));
  }

  const multiplier =
    Math.max(0, 1 + genericBonus) *
    Math.max(0, 1 + actionExperienceBonus) *
    Math.max(0, 1 + skillingBonus) *
    Math.max(0, 1 + skillBonus) *
    Math.max(0, 1 + finiteNumber(epiphanyBonus, 0));
  return {
    genericBonus,
    actionExperienceBonus,
    skillingBonus,
    skillBonus,
    epiphanyBonus: finiteNumber(epiphanyBonus, 0),
    multiplier,
    totalBonus: multiplier - 1
  };
}

// ---------- 技能、补给箱、公会祭坛、社区 Buff ----------

export function getSkillLevel(skillMap, skillHrid) {
  if (!skillMap) return 0;
  return Number(getContainerValue(skillMap, skillHrid)?.level || 0);
}

export function getCombatSkillLevelsFromState(state) {
  const levels = {};
  for (const [key, hrid] of Object.entries(COMBAT_SKILL_HRID_BY_KEY)) {
    levels[key] = positiveNumber(getSkillLevel(state?.characterSkillMap, hrid), 1);
  }
  if (!state?.characterSkillMap && state?.combatUnit?.combatDetails) {
    const cd = state.combatUnit.combatDetails;
    levels.attack = positiveNumber(cd.attackLevel, levels.attack);
    levels.melee = positiveNumber(cd.meleeLevel, levels.melee);
    levels.defense = positiveNumber(cd.defenseLevel, levels.defense);
    levels.ranged = positiveNumber(cd.rangedLevel, levels.ranged);
    levels.magic = positiveNumber(cd.magicLevel, levels.magic);
    levels.stamina = positiveNumber(cd.staminaLevel, levels.stamina);
    levels.intelligence = positiveNumber(cd.intelligenceLevel, levels.intelligence);
  }
  return levels;
}

export function getCrateBuffs(initClientData, crateItemHrid) {
  if (!initClientData || !crateItemHrid) return [];
  const buffs = initClientData.labyrinthCrateDetailMap?.[crateItemHrid];
  return Array.isArray(buffs) ? buffs : [];
}

export function normalizeCombatBuffEntry(buff) {
  if (!buff?.typeHrid) return null;
  return {
    uniqueHrid: String(buff.uniqueHrid || ""),
    typeHrid: String(buff.typeHrid || ""),
    ratioBoost: finiteNumber(buff.ratioBoost, 0),
    ratioBoostLevelBonus: finiteNumber(buff.ratioBoostLevelBonus, 0),
    flatBoost: finiteNumber(buff.flatBoost, 0),
    flatBoostLevelBonus: finiteNumber(buff.flatBoostLevelBonus, 0),
    startTime: String(buff.startTime || "0001-01-01T00:00:00Z"),
    duration: Math.max(0, finiteNumber(buff.duration, 0))
  };
}

export function appendNormalizedCombatBuffs(target, seen, rawBuffs) {
  if (!Array.isArray(rawBuffs)) return target;
  const dedupeSet = seen instanceof Set ? seen : new Set();
  for (const buff of rawBuffs) {
    const normalized = normalizeCombatBuffEntry(buff);
    if (!normalized) continue;
    const key = `${normalized.typeHrid}|${normalized.ratioBoost}|${normalized.ratioBoostLevelBonus}|${normalized.flatBoost}|${normalized.flatBoostLevelBonus}|${normalized.duration}`;
    if (dedupeSet.has(key)) continue;
    dedupeSet.add(key);
    target.push(normalized);
  }
  return target;
}

export function isLabyrinthRunActiveForCrateSelection(state) {
  const labyrinth = state?.characterLabyrinth;
  if (!labyrinth) return false;
  if (Array.isArray(labyrinth.roomData) && labyrinth.roomData.length > 0) return true;
  if (parseLabyrinthPathData(labyrinth.pathData).length > 0) return true;
  if (state.labyrinthRoomProgress) return true;
  return Array.isArray(state.labyrinthBattleMonsters) && state.labyrinthBattleMonsters.length > 0;
}

export function getLabyrinthCrateSelection(state) {
  const labyrinth = state?.characterLabyrinth || {};
  const setting = state?.characterSetting || {};
  const hasSettingKeys =
    Object.prototype.hasOwnProperty.call(setting, "labyrinthTeaCrateHrid") ||
    Object.prototype.hasOwnProperty.call(setting, "labyrinthCoffeeCrateHrid") ||
    Object.prototype.hasOwnProperty.call(setting, "labyrinthFoodCrateHrid");
  if (!isLabyrinthRunActiveForCrateSelection(state) && hasSettingKeys) {
    return {
      teaCrateItemHrid: String(setting.labyrinthTeaCrateHrid || ""),
      coffeeCrateItemHrid: String(setting.labyrinthCoffeeCrateHrid || ""),
      foodCrateItemHrid: String(setting.labyrinthFoodCrateHrid || ""),
      source: "setting"
    };
  }
  return {
    teaCrateItemHrid: String(labyrinth.teaCrateItemHrid || ""),
    coffeeCrateItemHrid: String(labyrinth.coffeeCrateItemHrid || ""),
    foodCrateItemHrid: String(labyrinth.foodCrateItemHrid || ""),
    source: "labyrinth"
  };
}

export function getCombatCrateBuffs(state, initClientData) {
  const sel = getLabyrinthCrateSelection(state);
  const combatCrateItemHrids = [];
  if (sel.coffeeCrateItemHrid) combatCrateItemHrids.push(sel.coffeeCrateItemHrid);
  if (sel.foodCrateItemHrid) combatCrateItemHrids.push(sel.foodCrateItemHrid);
  if (!combatCrateItemHrids.length && sel.teaCrateItemHrid) {
    if (sel.teaCrateItemHrid.includes("coffee_crate") || sel.teaCrateItemHrid.includes("food_crate")) {
      combatCrateItemHrids.push(sel.teaCrateItemHrid);
    }
  }
  const combatBuffs = [];
  const seen = new Set();
  for (const itemHrid of combatCrateItemHrids) {
    appendNormalizedCombatBuffs(combatBuffs, seen, getCrateBuffs(initClientData, itemHrid));
  }
  return {
    teaCrateItemHrid: sel.teaCrateItemHrid,
    coffeeCrateItemHrid: sel.coffeeCrateItemHrid,
    foodCrateItemHrid: sel.foodCrateItemHrid,
    combatCrateItemHrids,
    combatCrateSignature: combatCrateItemHrids.join("+"),
    combatBuffs
  };
}

export function getActiveGuildCombatShrineLevels(state) {
  const noGuild =
    state?.character &&
    typeof state.character === "object" &&
    Object.prototype.hasOwnProperty.call(state.character, "guildId") &&
    (state.character.guildId === 0 || state.character.guildId === null);
  const activeBuffs = state?.characterGuildBuffDict || {};
  const buildingDict =
    state?.guildBuildingLevelDict && typeof state.guildBuildingLevelDict === "object"
      ? state.guildBuildingLevelDict
      : state?.guildBuildingLevelMap && typeof state.guildBuildingLevelMap === "object"
        ? state.guildBuildingLevelMap
        : null;
  const readLevel = (hrid, shrineHrid) => {
    if (noGuild) return 0;
    const owned = Math.max(0, Math.floor(finiteNumber(activeBuffs?.[hrid]?.level, 0)));
    if (!buildingDict) return owned;
    return Math.min(owned, Math.max(0, Math.floor(finiteNumber(buildingDict[shrineHrid], 0))));
  };
  return {
    "/guild_buffs/force_combat": readLevel("/guild_buffs/force_combat", "/guild_shrines/force"),
    "/guild_buffs/rarity_combat": readLevel("/guild_buffs/rarity_combat", "/guild_shrines/rarity"),
    "/guild_buffs/scholar_combat": readLevel("/guild_buffs/scholar_combat", "/guild_shrines/scholar"),
    "/guild_buffs/spirit_combat": readLevel("/guild_buffs/spirit_combat", "/guild_shrines/spirit"),
    "/guild_buffs/tempo_combat": readLevel("/guild_buffs/tempo_combat", "/guild_shrines/tempo")
  };
}

export function getActiveCombatCommunityBuffs(state) {
  let comExp = 0;
  const recordComExp = (lv) => {
    const n = Math.round(finiteNumber(lv, 0));
    if (n > comExp) comExp = Math.min(20, Math.max(0, n));
  };
  const now = Date.now();
  const rawBuffs = state?.communityBuffs;
  if (rawBuffs) {
    const entries = Array.isArray(rawBuffs)
      ? rawBuffs.map((v) => [v?.hrid || v?.typeHrid || "", v])
      : getContainerEntries(rawBuffs);
    for (const [key, item] of entries) {
      if (!item) continue;
      const hrid = String(item?.hrid || item?.communityBuffTypeHrid || item?.typeHrid || key || "");
      if (hrid !== "/community_buff_types/experience") continue;
      const exp = item?.expireTime || item?.expiresAt || item?.endTime || null;
      if (typeof exp === "string" && exp) {
        const ts = Date.parse(exp);
        if (Number.isFinite(ts) && ts <= now) continue;
      }
      recordComExp(typeof item === "number" ? item : (item?.level ?? item?.currentLevel ?? item?.buffLevel));
    }
  }
  if (comExp === 0 && state?.communityActionTypeBuffsDict && typeof state.communityActionTypeBuffsDict === "object") {
    const combatBuffs = state.communityActionTypeBuffsDict["/action_types/combat"];
    const lists = Array.isArray(combatBuffs)
      ? [combatBuffs]
      : Object.values(state.communityActionTypeBuffsDict).filter(Array.isArray);
    for (const list of lists) {
      for (const b of list) {
        if (!b || typeof b !== "object") continue;
        if (b.uniqueHrid !== "/buff_uniques/experience_community_buff" && b.typeHrid !== "/buff_types/wisdom") continue;
        if (Number(b.level) > 0) recordComExp(b.level);
        else {
          const boost = finiteNumber(b.flatBoost, 0) + finiteNumber(b.ratioBoost, 0);
          if (boost >= 0.2 - 1e-4) recordComExp(Math.round((boost - 0.2) / 0.005) + 1);
        }
      }
    }
  }

  let mooPass = null;
  const mpDict = state?.mooPassActionTypeBuffsDict;
  if (mpDict && typeof mpDict === "object") {
    mooPass = Object.values(mpDict).some((list) => Array.isArray(list) && list.length > 0);
  }
  if (mooPass === null && Array.isArray(state?.mooPassBuffs)) {
    mooPass = state.mooPassBuffs.length > 0;
  }
  if (mooPass === null) {
    for (const src of [state?.characterInfo, state?.character, state]) {
      const exp = src?.mooPassExpireTime || src?.mooPassExpiresAt;
      if (typeof exp === "string" && exp) {
        const ts = Date.parse(exp);
        if (Number.isFinite(ts)) {
          mooPass = ts > now;
          break;
        }
      } else if (typeof src?.hasMooPass === "boolean") {
        mooPass = src.hasMooPass;
        break;
      }
    }
  }
  return { mooPass: Boolean(mooPass), comExp };
}

export function buildHouseRoomLevelMap(state) {
  const result = {};
  for (const [roomHrid, room] of getContainerEntries(state?.characterHouseRoomDict)) {
    if (!roomHrid) continue;
    result[roomHrid] = Math.max(0, Math.floor(finiteNumber(room?.level, 0)));
  }
  return result;
}

export function buildAchievementCompletionMap(state) {
  const result = {};
  for (const [achievementHrid, info] of getContainerEntries(state?.characterAchievementMap)) {
    if (!achievementHrid) continue;
    if (info === true || info?.isCompleted === true) result[achievementHrid] = true;
  }
  return result;
}

// ---------- 配装、库存与穿戴解析 ----------

export function getItemDetailByHrid(state, initClientData, itemHrid) {
  if (!itemHrid) return null;
  return state?.itemDetailDict?.[itemHrid] || initClientData?.itemDetailMap?.[itemHrid] || null;
}

export function getAbilityDetailByHrid(state, initClientData, abilityHrid) {
  if (!abilityHrid) return null;
  return (
    getContainerValue(state?.abilityDetailDict, abilityHrid) ||
    getContainerValue(initClientData?.abilityDetailMap, abilityHrid) ||
    null
  );
}

export function getAbilityLevelFromState(state, abilityHrid) {
  if (!abilityHrid) return 1;
  return positiveNumber(getContainerValue(state?.characterAbilityMap, abilityHrid)?.level, 1);
}

export function normalizeTriggerList(rawList) {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .slice(0, 4)
    .map((trigger) => ({
      dependencyHrid: String(trigger?.dependencyHrid || ""),
      conditionHrid: String(trigger?.conditionHrid || ""),
      comparatorHrid: String(trigger?.comparatorHrid || ""),
      value: finiteNumber(trigger?.value, 0)
    }))
    .filter((trigger) => trigger.dependencyHrid && trigger.conditionHrid && trigger.comparatorHrid);
}

export function getCombatTriggerList(triggerMap, triggerKey) {
  const value = getContainerValue(triggerMap, triggerKey);
  return Array.isArray(value) ? normalizeTriggerList(value) : null;
}

export function getDefaultAbilityTriggers(state, initClientData, abilityHrid) {
  return normalizeTriggerList(getAbilityDetailByHrid(state, initClientData, abilityHrid)?.defaultCombatTriggers);
}

export function getLabyrinthRoomLoadoutSettingKey(room) {
  if (!room) return "";
  if (room.roomType === LABYRINTH_SKILLING_ROOM_TYPE && room.skillHrid) {
    const suffix = toPascalCase(skillHridToSkillId(room.skillHrid));
    return suffix ? `labyrinthLoadout${suffix}` : "";
  }
  if (room.roomType === LABYRINTH_COMBAT_ROOM_TYPE && room.monsterHrid) {
    const suffix = toPascalCase(String(room.monsterHrid).split("/").pop() || "");
    return suffix ? `labyrinthLoadout${suffix}` : "";
  }
  return "";
}

export function getLoadoutById(loadoutDict, loadoutId) {
  if (!loadoutDict || typeof loadoutDict !== "object") return null;
  const num = Number(loadoutId);
  if (!Number.isFinite(num) || num <= 0) return null;
  if (loadoutDict[num]) return loadoutDict[num];
  if (loadoutDict[String(num)]) return loadoutDict[String(num)];
  for (const value of Object.values(loadoutDict)) {
    if (Number(value?.id) === num) return value;
  }
  return null;
}

export function getLabyrinthRoomLoadout(state, room) {
  const settingKey = getLabyrinthRoomLoadoutSettingKey(room);
  const loadoutId = Number(state?.characterSetting?.[settingKey] || 0);
  const loadout = getLoadoutById(state?.characterLoadoutDict, loadoutId);
  return { settingKey, loadoutId, loadout };
}

export function isCombatLoadout(loadout) {
  return Boolean(loadout && loadout.actionTypeHrid === "/action_types/combat");
}

export function isUsableCombatRoomLoadout(loadout) {
  return Boolean(loadout && (loadout.actionTypeHrid === "/action_types/combat" || loadout.actionTypeHrid === ""));
}

export function parseWearableReference(rawValue) {
  if (!rawValue) return null;
  const parts = String(rawValue).split("::");
  if (parts.length < 4) return null;
  return { itemHrid: parts[2] || "", enhancementLevel: finiteNumber(Number(parts[3]), 0) };
}

export function hasInventoryData(state) {
  const itemMap = state?.characterItemMap;
  return Boolean(itemMap && (isMapObject(itemMap) || typeof itemMap === "object"));
}

const maxEnhancementByItemCache = new WeakMap();

export function buildMaxEnhancementByItem(state) {
  const itemMap = state?.characterItemMap;
  const cacheable = Boolean(itemMap && typeof itemMap === "object");
  const mapSize = isMapObject(itemMap) ? itemMap.size : -1;
  if (cacheable) {
    const cached = maxEnhancementByItemCache.get(itemMap);
    if (cached && cached.size === mapSize) {
      return cached.result;
    }
  }

  const maxByItem = new Map();
  const ownedByItem = new Map();

  const consume = (item) => {
    if (!item?.itemHrid) return;
    if (!Number.isFinite(Number(item.count)) || Number(item.count) <= 0) return;
    const locationHrid = String(item.itemLocationHrid || "");
    if (locationHrid && locationHrid.includes("market")) return;
    const itemHrid = String(item.itemHrid);
    const enhancement = Math.min(20, Math.max(0, Math.floor(finiteNumber(item.enhancementLevel, 0))));
    const existing = maxByItem.get(itemHrid);
    if (!Number.isFinite(existing) || enhancement > existing) maxByItem.set(itemHrid, enhancement);
    let entries = ownedByItem.get(itemHrid);
    if (!entries) {
      entries = [];
      ownedByItem.set(itemHrid, entries);
    }
    entries.push({ locationHrid, enhancementLevel: enhancement });
  };

  if (isMapObject(itemMap)) {
    for (const item of itemMap.values()) consume(item);
  } else if (itemMap && typeof itemMap === "object") {
    for (const item of Object.values(itemMap)) consume(item);
  }

  Object.defineProperty(maxByItem, "_ownedByItem", {
    value: ownedByItem,
    enumerable: false,
    configurable: true
  });
  if (cacheable) {
    maxEnhancementByItemCache.set(itemMap, { size: mapSize, result: maxByItem });
  }
  return maxByItem;
}

export function getCurrentEquippedItemForLocation(state, itemLocationHrid) {
  const location = String(itemLocationHrid || "");
  if (!location) return null;
  const locationMap = state?.characterItemByLocationMap;
  let item = null;
  if (isMapObject(locationMap)) item = locationMap.get(location) || null;
  else if (locationMap && typeof locationMap === "object") item = locationMap[location] || null;
  else if (state?.characterItemMap) {
    const rawItems = isMapObject(state.characterItemMap)
      ? state.characterItemMap.values()
      : typeof state.characterItemMap === "object"
        ? Object.values(state.characterItemMap)
        : [];
    for (const candidate of rawItems) {
      if (String(candidate?.itemLocationHrid || "") === location && candidate?.itemHrid) {
        if (!Number.isFinite(Number(candidate.count)) || Number(candidate.count) > 0) {
          item = candidate;
          break;
        }
      }
    }
  }
  if (!item?.itemHrid || (Number.isFinite(Number(item.count)) && Number(item.count) <= 0)) return null;
  return {
    itemHrid: String(item.itemHrid),
    enhancementLevel: Math.max(0, finiteNumber(item.enhancementLevel, 0)),
    fromCurrentEquipment: true
  };
}

export function resolveWearableEnhancement(entry, loadout, maxEnhancementByItem) {
  if (!entry) return 0;
  if (entry.fromCurrentEquipment || loadout?.useExactEnhancement) {
    return Math.max(0, finiteNumber(entry.enhancementLevel, 0));
  }
  const highest = isMapObject(maxEnhancementByItem)
    ? maxEnhancementByItem.get(entry.itemHrid)
    : maxEnhancementByItem && typeof maxEnhancementByItem === "object"
      ? maxEnhancementByItem[entry.itemHrid]
      : undefined;
  return Number.isFinite(highest) ? Math.max(0, highest) : Math.max(0, finiteNumber(entry.enhancementLevel, 0));
}

export function resolveOwnedWearableEntry(state, slotLocationHrid, entry, loadout, maxEnhancementByItem) {
  if (!entry?.itemHrid) return { status: "empty", entry: null };
  if (entry.fromCurrentEquipment) {
    return {
      status: "owned",
      entry: {
        itemHrid: String(entry.itemHrid),
        enhancementLevel: Math.min(20, Math.max(0, Math.floor(finiteNumber(entry.enhancementLevel, 0))))
      }
    };
  }
  if (!hasInventoryData(state)) {
    return {
      status: "owned",
      entry: {
        itemHrid: String(entry.itemHrid),
        enhancementLevel: Math.min(
          20,
          Math.max(0, Math.floor(resolveWearableEnhancement(entry, loadout, maxEnhancementByItem)))
        )
      }
    };
  }
  const ownedIndex =
    maxEnhancementByItem?._ownedByItem instanceof Map
      ? maxEnhancementByItem._ownedByItem
      : buildMaxEnhancementByItem(state)._ownedByItem;
  const candidates = (ownedIndex.get(String(entry.itemHrid)) || []).filter(
    (c) => !c.locationHrid || c.locationHrid === "/item_locations/inventory" || c.locationHrid === slotLocationHrid
  );
  if (!candidates.length) return { status: "missing", entry: null };
  if (loadout?.useExactEnhancement) {
    const targetLevel = Math.min(20, Math.max(0, Math.floor(finiteNumber(entry.enhancementLevel, 0))));
    if (!candidates.some((c) => c.enhancementLevel === targetLevel)) return { status: "missing", entry: null };
    return { status: "owned", entry: { itemHrid: String(entry.itemHrid), enhancementLevel: targetLevel } };
  }
  let bestLevel = -1;
  for (const c of candidates) {
    if (c.enhancementLevel > bestLevel) bestLevel = c.enhancementLevel;
  }
  return bestLevel < 0
    ? { status: "missing", entry: null }
    : { status: "owned", entry: { itemHrid: String(entry.itemHrid), enhancementLevel: bestLevel } };
}

export function resolveLoadoutWearableMap(state, loadout, maxEnhancementByItem) {
  const resolved = new Map();
  const wearableMap = loadout?.wearableMap;
  if (!wearableMap || typeof wearableMap !== "object") return resolved;
  const TWO_HAND = "/item_locations/two_hand";
  const MAIN_HAND = "/item_locations/main_hand";
  const OFF_HAND = "/item_locations/off_hand";
  const ownedIndex =
    hasInventoryData(state) && !(maxEnhancementByItem?._ownedByItem instanceof Map)
      ? buildMaxEnhancementByItem(state)
      : maxEnhancementByItem;

  for (const [slotKey, rawRef] of Object.entries(wearableMap)) {
    if (slotKey === TWO_HAND || slotKey === MAIN_HAND || slotKey === OFF_HAND) continue;
    const parsed = parseWearableReference(rawRef);
    if (!parsed?.itemHrid) continue;
    const match = resolveOwnedWearableEntry(state, slotKey, parsed, loadout, ownedIndex);
    if (match.status === "owned") {
      resolved.set(slotKey, { locationHrid: slotKey, ...match.entry });
    } else if (match.status === "missing") {
      const current = getCurrentEquippedItemForLocation(state, slotKey);
      if (current?.itemHrid) resolved.set(slotKey, { locationHrid: slotKey, ...current });
    }
  }

  const twoHandMatch = resolveOwnedWearableEntry(
    state,
    TWO_HAND,
    parseWearableReference(wearableMap[TWO_HAND]),
    loadout,
    ownedIndex
  );
  const mainHandMatch = resolveOwnedWearableEntry(
    state,
    MAIN_HAND,
    parseWearableReference(wearableMap[MAIN_HAND]),
    loadout,
    ownedIndex
  );
  const offHandMatch = resolveOwnedWearableEntry(
    state,
    OFF_HAND,
    parseWearableReference(wearableMap[OFF_HAND]),
    loadout,
    ownedIndex
  );

  if (twoHandMatch.status === "owned") {
    resolved.set(TWO_HAND, { locationHrid: TWO_HAND, ...twoHandMatch.entry });
  } else if (twoHandMatch.status === "missing") {
    if (offHandMatch.status === "owned") {
      resolved.set(OFF_HAND, { locationHrid: OFF_HAND, ...offHandMatch.entry });
    } else {
      const curTwo = getCurrentEquippedItemForLocation(state, TWO_HAND);
      if (curTwo?.itemHrid) {
        resolved.set(TWO_HAND, { locationHrid: TWO_HAND, ...curTwo });
      } else {
        const curMain = getCurrentEquippedItemForLocation(state, MAIN_HAND);
        if (curMain?.itemHrid) resolved.set(MAIN_HAND, { locationHrid: MAIN_HAND, ...curMain });
        const curOff = getCurrentEquippedItemForLocation(state, OFF_HAND);
        if (curOff?.itemHrid) resolved.set(OFF_HAND, { locationHrid: OFF_HAND, ...curOff });
      }
    }
  } else {
    const equippedMain = mainHandMatch.status === "owned";
    const equippedOff = offHandMatch.status === "owned";
    if (equippedMain) resolved.set(MAIN_HAND, { locationHrid: MAIN_HAND, ...mainHandMatch.entry });
    if (equippedOff) resolved.set(OFF_HAND, { locationHrid: OFF_HAND, ...offHandMatch.entry });
    if (mainHandMatch.status === "missing") {
      const curMain = getCurrentEquippedItemForLocation(state, MAIN_HAND);
      if (curMain?.itemHrid) resolved.set(MAIN_HAND, { locationHrid: MAIN_HAND, ...curMain });
      else if (!equippedOff) {
        const curTwo = getCurrentEquippedItemForLocation(state, TWO_HAND);
        if (curTwo?.itemHrid) resolved.set(TWO_HAND, { locationHrid: TWO_HAND, ...curTwo });
      }
    }
    if (offHandMatch.status === "missing") {
      const curOff = getCurrentEquippedItemForLocation(state, OFF_HAND);
      if (curOff?.itemHrid) resolved.set(OFF_HAND, { locationHrid: OFF_HAND, ...curOff });
      else if (!equippedMain && !resolved.has(TWO_HAND)) {
        const curTwo = getCurrentEquippedItemForLocation(state, TWO_HAND);
        if (curTwo?.itemHrid) resolved.set(TWO_HAND, { locationHrid: TWO_HAND, ...curTwo });
      }
    }
  }
  return resolved;
}

export function getSupportedCombatEquipmentLocationHrids() {
  const locations = [];
  for (const eq of SIMULATOR_SUPPORTED_EQUIPMENT_TYPES) {
    if (eq.startsWith("/equipment_types/")) locations.push(eq.replace("/equipment_types/", "/item_locations/"));
  }
  return locations;
}

export function getCurrentEquippedCombatItems(state) {
  const locations = getSupportedCombatEquipmentLocationHrids();
  const locationSet = new Set(locations);
  const items = [];
  const seen = new Set();

  if (state?.characterItemByLocationMap) {
    for (const loc of locations) {
      const entry = getCurrentEquippedItemForLocation(state, loc);
      if (!entry?.itemHrid) continue;
      seen.add(loc);
      items.push({ ...entry, locationHrid: loc });
    }
    return items;
  }

  const itemMap = state?.characterItemMap;
  const rawItems = isMapObject(itemMap)
    ? itemMap.values()
    : itemMap && typeof itemMap === "object"
      ? Object.values(itemMap)
      : [];
  for (const item of rawItems) {
    const loc = String(item?.itemLocationHrid || "");
    if (!loc || !locationSet.has(loc) || seen.has(loc)) continue;
    if (!item?.itemHrid || (Number.isFinite(Number(item.count)) && Number(item.count) <= 0)) continue;
    seen.add(loc);
    items.push({
      locationHrid: loc,
      itemHrid: String(item.itemHrid),
      enhancementLevel: Math.max(0, finiteNumber(item.enhancementLevel, 0)),
      fromCurrentEquipment: true
    });
  }
  return items;
}

export function buildCurrentEquippedAbilityMap(state) {
  const abilityMap = {};
  for (const [key, ability] of getContainerEntries(state?.characterAbilityMap)) {
    const slot = Number(ability?.slotNumber);
    if (!Number.isInteger(slot) || slot < 1 || slot > COMBAT_SLOT_COUNT) continue;
    const abilityHrid = String(ability?.abilityHrid || key || "");
    if (abilityHrid) abilityMap[slot] = abilityHrid;
  }
  return abilityMap;
}

export function hasCurrentCombatSetup(state) {
  const locMap = state?.characterItemByLocationMap;
  if (isMapObject(locMap) || (locMap && typeof locMap === "object" && Object.keys(locMap).length > 0)) return true;
  if (getCurrentEquippedCombatItems(state).length > 0) return true;
  return Object.keys(buildCurrentEquippedAbilityMap(state)).length > 0;
}

export function resolveCombatRoomLoadout(state, room) {
  const direct = getLabyrinthRoomLoadout(state, room);
  const selectedLoadoutId = Number(direct.loadoutId || 0);
  if (isUsableCombatRoomLoadout(direct.loadout) && selectedLoadoutId > 0) {
    return { ...direct, source: "room", selectedLoadoutId };
  }
  if (hasCurrentCombatSetup(state)) {
    return { ...direct, loadoutId: 0, loadout: null, source: "current", selectedLoadoutId };
  }
  // 兜底：当前层最常用战斗配装 -> 首个可用战斗配装
  const roomData = state?.characterLabyrinth?.roomData;
  if (Array.isArray(roomData)) {
    const counts = new Map();
    for (const row of roomData) {
      if (!Array.isArray(row)) continue;
      for (const cell of row) {
        if (cell?.roomType !== LABYRINTH_COMBAT_ROOM_TYPE) continue;
        const id = Number(state?.characterSetting?.[getLabyrinthRoomLoadoutSettingKey(cell)] || 0);
        if (id > 0 && isUsableCombatRoomLoadout(getLoadoutById(state?.characterLoadoutDict, id))) {
          counts.set(id, (counts.get(id) || 0) + 1);
        }
      }
    }
    let bestId = 0;
    let bestCount = 0;
    for (const [id, count] of counts) {
      if (count > bestCount || (count === bestCount && id < bestId)) {
        bestId = id;
        bestCount = count;
      }
    }
    if (bestId > 0) {
      const fb = getLoadoutById(state?.characterLoadoutDict, bestId);
      if (isUsableCombatRoomLoadout(fb)) {
        return { ...direct, loadoutId: bestId, loadout: fb, source: "fallback-floor", selectedLoadoutId };
      }
    }
  }
  const allLoadouts = Object.values(state?.characterLoadoutDict || {}).sort(
    (a, b) => Number(a?.id || 0) - Number(b?.id || 0)
  );
  const fb = allLoadouts.find(isCombatLoadout) || allLoadouts.find(isUsableCombatRoomLoadout);
  if (fb) return { ...direct, loadoutId: Number(fb.id || 0), loadout: fb, source: "fallback-any", selectedLoadoutId };
  return { ...direct, loadout: null, source: "missing", selectedLoadoutId };
}

export function shouldIncludeCombatEquipment(itemHrid, equipmentType) {
  const typeHrid = String(equipmentType || "");
  if (!typeHrid || !SIMULATOR_SUPPORTED_EQUIPMENT_TYPES.has(typeHrid)) return false;
  const tail =
    String(itemHrid || "")
      .split("/")
      .pop() || "";
  return !tail.includes("task_badge");
}

export function getEnhancementBonusMultiplier(initClientData, enhancementLevel) {
  const level = Math.max(0, Math.floor(finiteNumber(enhancementLevel, 0)));
  const table = initClientData?.enhancementLevelTotalBonusMultiplierTable;
  const fromTable = table && Object.prototype.hasOwnProperty.call(table, level) ? Number(table[level]) : Number.NaN;
  return Number.isFinite(fromTable) ? fromTable : level;
}

export function resolveRoomTalismans(
  state,
  initClientData,
  loadout,
  maxEnhancementByItem,
  kind,
  resolvedWearableMap = null
) {
  const beltSlot = "/item_locations/belt";
  const beltEntry = loadout
    ? (resolvedWearableMap || resolveLoadoutWearableMap(state, loadout, maxEnhancementByItem)).get(beltSlot) || null
    : getCurrentEquippedItemForLocation(state, beltSlot);
  if (!beltEntry?.itemHrid) return { belt: null, talismanSlots: 0, talismanPower: 0, slots: [] };

  const enhancementLevel = Math.min(
    20,
    Math.max(
      0,
      Math.floor(
        resolveWearableEnhancement({ ...beltEntry, fromCurrentEquipment: true }, loadout, maxEnhancementByItem)
      )
    )
  );
  const belt = { hrid: String(beltEntry.itemHrid), enhancementLevel };
  const detail = getItemDetailByHrid(state, initClientData, belt.hrid)?.equipmentDetail;
  const talismanSlots = Math.min(
    getTalismanMaxSlotCount(initClientData),
    Math.max(0, Math.floor(finiteNumber(detail?.combatStats?.talismanSlots, 0)))
  );
  const enhMult = getEnhancementBonusMultiplier(initClientData, belt.enhancementLevel);
  const talismanPower =
    finiteNumber(detail?.combatStats?.talismanPower, 0) +
    finiteNumber(detail?.combatEnhancementBonuses?.talismanPower, 0) * enhMult;
  if (talismanSlots <= 0) return { belt, talismanSlots: 0, talismanPower, slots: [] };

  const expectedType = `/talisman_types/${kind}`;
  const stones = state?.characterTalismanMap;
  const lookupStone = (rawId) => {
    const id = Number(rawId);
    if (!Number.isFinite(id) || id <= 0 || !stones) return null;
    return isMapObject(stones)
      ? stones.get(id) || stones.get(String(id)) || null
      : stones[id] || stones[String(id)] || null;
  };
  const normalizeStone = (slotIndex, stone) => {
    if (!stone || stone.talismanTypeHrid !== expectedType) return null;
    const modifiers = (Array.isArray(stone.modifiers) ? stone.modifiers : [])
      .filter((m) => m && m.hrid)
      .map((m) => ({ hrid: String(m.hrid), grade: Math.max(1, Math.floor(finiteNumber(m.grade, 1))) }));
    return { slotIndex, talismanTypeHrid: expectedType, modifiers };
  };

  const slots = [];
  if (loadout) {
    const idMap = loadout.talismanIdMap;
    if (idMap && typeof idMap === "object") {
      for (let i = 1; i <= talismanSlots; i += 1) {
        const rawId = isMapObject(idMap) ? (idMap.get(i) ?? idMap.get(String(i))) : (idMap[i] ?? idMap[String(i)]);
        const entry = normalizeStone(i, lookupStone(rawId));
        if (entry) slots.push(entry);
      }
    }
  } else if (stones) {
    const currentBySlot = new Map();
    const explicitIdMap =
      state?.characterSlottedTalismanIdMap ||
      state?.slottedTalismanIdMap ||
      state?.characterTalismanIdMapByType?.[expectedType] ||
      null;
    if (explicitIdMap && typeof explicitIdMap === "object") {
      for (let i = 1; i <= talismanSlots; i += 1) {
        const rawId = isMapObject(explicitIdMap)
          ? (explicitIdMap.get(i) ?? explicitIdMap.get(String(i)))
          : (explicitIdMap[i] ?? explicitIdMap[String(i)]);
        const entry = normalizeStone(i, lookupStone(rawId));
        if (entry) currentBySlot.set(i, entry);
      }
    }
    if (currentBySlot.size === 0) {
      for (const [, stone] of getContainerEntries(stones)) {
        if (!stone || stone.talismanTypeHrid !== expectedType) continue;
        const slotIndex = Number(stone.slotIndex ?? stone.slotNumber ?? stone.talismanSlot ?? 0);
        if (!Number.isInteger(slotIndex) || slotIndex < 1 || slotIndex > talismanSlots || currentBySlot.has(slotIndex))
          continue;
        const entry = normalizeStone(slotIndex, stone);
        if (entry) currentBySlot.set(slotIndex, entry);
      }
    }
    for (let i = 1; i <= talismanSlots; i += 1) {
      if (currentBySlot.has(i)) slots.push(currentBySlot.get(i));
    }
  }
  return { belt, talismanSlots, talismanPower, slots };
}

export function buildCombatEquipmentDto(
  state,
  initClientData,
  loadout,
  maxEnhancementByItem,
  resolvedWearableMap = null
) {
  const equipment = {};
  const entries = loadout
    ? (resolvedWearableMap || resolveLoadoutWearableMap(state, loadout, maxEnhancementByItem)).values()
    : getCurrentEquippedCombatItems(state);
  for (const entry of entries) {
    if (!entry?.itemHrid) continue;
    const eqType = getItemDetailByHrid(state, initClientData, entry.itemHrid)?.equipmentDetail?.type;
    if (!shouldIncludeCombatEquipment(entry.itemHrid, eqType)) continue;
    equipment[eqType] = {
      hrid: entry.itemHrid,
      enhancementLevel: Math.min(20, Math.max(0, Math.floor(finiteNumber(entry.enhancementLevel, 0))))
    };
  }
  if (equipment["/equipment_types/two_hand"]) {
    delete equipment["/equipment_types/main_hand"];
    delete equipment["/equipment_types/off_hand"];
  }
  return equipment;
}

export function buildCombatAbilityDtos(state, initClientData, loadout, intelligenceLevel) {
  const abilityDtos = [];
  const reqList = Array.isArray(state?.abilitySlotsLevelRequirementList)
    ? state.abilitySlotsLevelRequirementList
    : [0, 1, 1, 20, 50, 90];
  const useCurrent = !loadout || (loadout.actionTypeHrid === "" && !hasAnyContainerEntries(loadout.abilityMap));
  const abilityMap = useCurrent ? buildCurrentEquippedAbilityMap(state) : loadout?.abilityMap || {};
  const loadoutTriggerMap = useCurrent ? null : loadout?.abilityCombatTriggersMap;
  const globalTriggerMap = state?.abilityCombatTriggersDict;
  const loadoutHasTriggers = hasAnyContainerEntries(loadoutTriggerMap);

  for (let slot = 1; slot <= COMBAT_SLOT_COUNT; slot += 1) {
    const abilityHrid = String(abilityMap[slot] || abilityMap[String(slot)] || "");
    if (!abilityHrid || intelligenceLevel < Math.max(0, Math.floor(finiteNumber(reqList[slot], 0)))) {
      abilityDtos.push(null);
      continue;
    }
    let triggers;
    if (loadoutHasTriggers) {
      triggers = hasContainerKey(loadoutTriggerMap, abilityHrid)
        ? getCombatTriggerList(loadoutTriggerMap, abilityHrid) || []
        : [];
    } else {
      triggers =
        getCombatTriggerList(globalTriggerMap, abilityHrid) ||
        getDefaultAbilityTriggers(state, initClientData, abilityHrid);
    }
    abilityDtos.push({ hrid: abilityHrid, level: getAbilityLevelFromState(state, abilityHrid), triggers });
  }
  return abilityDtos;
}

function getSnapshotWearableMap(snapshot, state, loadout, maxEnhancementByItem) {
  if (!loadout) return null;
  const cache = snapshot?._wearableMapCache;
  if (cache?.has(loadout)) return cache.get(loadout);
  const resolved = resolveLoadoutWearableMap(state, loadout, maxEnhancementByItem);
  cache?.set(loadout, resolved);
  return resolved;
}

// 共享单次角色全局快照（彻底消除 detectRoomProfileChanges 中 10 只怪物重复构建房屋/成就/社区/公会/补给箱）
export function createCharacterSnapshot(state, initClientData, options = {}) {
  const maxEnhancementByItem = options.maxEnhancementByItem || buildMaxEnhancementByItem(state);
  const labyrinthUpgradeLevels = resolveUpgradeLevelsWithStorage(
    state,
    options.storage || null,
    options.labyrinthUpgradeLevels || null
  );
  return {
    state,
    initClientData,
    identity: String(options.identity ?? state?.character?.id ?? state?.characterId ?? ""),
    maxEnhancementByItem,
    labyrinthUpgradeLevels,
    combatLevels: getCombatSkillLevelsFromState(state),
    houseRooms: buildHouseRoomLevelMap(state),
    achievements: buildAchievementCompletionMap(state),
    guildBuffs: getActiveGuildCombatShrineLevels(state),
    communityBuffs: getActiveCombatCommunityBuffs(state),
    crateSelection: getLabyrinthCrateSelection(state),
    combatCrate: getCombatCrateBuffs(state, initClientData),
    simulatorUpgrades: buildSimulatorLabyrinthUpgrades(labyrinthUpgradeLevels),
    skillingUpgradeMetrics: buildLabyrinthUpgradeSkillingMetrics(labyrinthUpgradeLevels),
    labyrinthExperienceBonus: getLabyrinthUpgradeExperienceBonus(labyrinthUpgradeLevels),
    skillingBaseSuccessRate: getLabyrinthSkillingBaseSuccessRate(initClientData, state),
    _wearableMapCache: new Map(),
    _combatLoadoutCache: new Map(),
    _skillingTalismanStatsCache: new Map()
  };
}

export function buildCombatPlayerDtoForRoom(state, initClientData, room, maxEnhancementByItem, options = {}) {
  const snapshot =
    options.snapshot || createCharacterSnapshot(state, initClientData, { ...options, maxEnhancementByItem });
  const loadoutInfo = resolveCombatRoomLoadout(state, room);
  const loadout = loadoutInfo.loadout;
  const useCurrent = loadoutInfo.source === "current";
  if (!useCurrent && !isUsableCombatRoomLoadout(loadout)) {
    return { playerDto: null, loadoutInfo };
  }

  const levels = snapshot.combatLevels;
  const intelligenceLevel = positiveNumber(levels.intelligence, 1);
  const effectiveLoadout = useCurrent ? null : loadout;
  const canCacheLoadout = !options.resolvedWearableMap && Boolean(snapshot._combatLoadoutCache);
  const loadoutCacheKey = effectiveLoadout
    ? loadoutInfo.loadoutId > 0
      ? loadoutInfo.loadoutId
      : effectiveLoadout
    : "__current__";

  let cachedCombat = canCacheLoadout ? snapshot._combatLoadoutCache.get(loadoutCacheKey) : null;
  if (!cachedCombat) {
    const resolvedWearableMap = effectiveLoadout
      ? options.resolvedWearableMap ||
        getSnapshotWearableMap(snapshot, state, effectiveLoadout, snapshot.maxEnhancementByItem)
      : null;
    const equipment = buildCombatEquipmentDto(
      state,
      initClientData,
      effectiveLoadout,
      snapshot.maxEnhancementByItem,
      resolvedWearableMap
    );
    const abilities = buildCombatAbilityDtos(state, initClientData, effectiveLoadout, intelligenceLevel);
    const combatTalismans = resolveRoomTalismans(
      state,
      initClientData,
      effectiveLoadout,
      snapshot.maxEnhancementByItem,
      "combat",
      resolvedWearableMap
    );
    cachedCombat = { equipment, abilities, combatTalismans };
    if (canCacheLoadout) snapshot._combatLoadoutCache.set(loadoutCacheKey, cachedCombat);
  }

  const { equipment, abilities, combatTalismans } = cachedCombat;

  const playerDto = {
    hrid: "player1",
    staminaLevel: positiveNumber(levels.stamina, 1),
    intelligenceLevel,
    attackLevel: positiveNumber(levels.attack, 1),
    meleeLevel: positiveNumber(levels.melee, 1),
    defenseLevel: positiveNumber(levels.defense, 1),
    rangedLevel: positiveNumber(levels.ranged, 1),
    magicLevel: positiveNumber(levels.magic, 1),
    equipment,
    food: [],
    drinks: [],
    abilities,
    houseRooms: snapshot.houseRooms,
    achievements: snapshot.achievements,
    labyrinthUpgrades: options.labyrinthUpgradeLevels
      ? buildSimulatorLabyrinthUpgrades(normalizeLabyrinthUpgradeLevels(options.labyrinthUpgradeLevels))
      : snapshot.simulatorUpgrades,
    guildBuffs: snapshot.guildBuffs,
    communityBuffs: snapshot.communityBuffs,
    ...(combatTalismans.slots.length ? { slottedTalismans: combatTalismans.slots } : {}),
    debuffOnLevelGap: 0
  };
  return { playerDto, loadoutInfo };
}

export function buildCombatInputSnapshot(playerData, room) {
  const playerDto = playerData?.playerDto;
  const loadoutInfo = playerData?.loadoutInfo || {};
  const loadout = loadoutInfo.loadout || null;
  if (!playerDto) return null;

  const equipment = Object.entries(playerDto.equipment || {})
    .filter(([, d]) => d?.hrid)
    .map(([slot, d]) => ({
      slot: String(slot),
      hrid: String(d.hrid),
      enhancementLevel: Math.max(0, Math.floor(finiteNumber(d.enhancementLevel, 0)))
    }))
    .sort((a, b) => a.slot.localeCompare(b.slot));

  const abilitySlots = [];
  const abilityList = Array.isArray(playerDto.abilities) ? playerDto.abilities : [];
  for (let i = 0; i < abilityList.length; i += 1) {
    if (!abilityList[i]?.hrid) continue;
    abilitySlots.push({
      slot: i + 1,
      hrid: String(abilityList[i].hrid),
      level: Math.max(1, Math.floor(finiteNumber(abilityList[i].level, 1)))
    });
  }

  return {
    roomKey: "",
    roomMonsterHrid: String(room?.monsterHrid || ""),
    roomRecommendedLevel: Math.max(0, Math.floor(finiteNumber(room?.recommendedLevel, 0))),
    loadoutId: Number(loadoutInfo.loadoutId || 0),
    loadoutName: String(loadout?.name || ""),
    loadoutMode: loadout ? (loadout.useExactEnhancement ? "exact" : "highest") : "current",
    loadoutSource: String(loadoutInfo.source || "room"),
    selectedLoadoutId: Number(loadoutInfo.selectedLoadoutId || loadoutInfo.loadoutId || 0),
    loadoutSettingKey: String(loadoutInfo.settingKey || ""),
    levels: {
      stamina: positiveNumber(playerDto.staminaLevel, 1),
      intelligence: positiveNumber(playerDto.intelligenceLevel, 1),
      attack: positiveNumber(playerDto.attackLevel, 1),
      melee: positiveNumber(playerDto.meleeLevel, 1),
      defense: positiveNumber(playerDto.defenseLevel, 1),
      ranged: positiveNumber(playerDto.rangedLevel, 1),
      magic: positiveNumber(playerDto.magicLevel, 1)
    },
    equipment,
    abilitySlots,
    talismanSlotsCount: Array.isArray(playerDto.slottedTalismans) ? playerDto.slottedTalismans.length : 0,
    houseRoomCount: Object.keys(playerDto.houseRooms || {}).length,
    achievementCount: Object.keys(playerDto.achievements || {}).length
  };
}

// ---------- 生活配装非战斗属性 ----------

export function getToolSlotForActionType(actionTypeHrid) {
  if (!actionTypeHrid || typeof actionTypeHrid !== "string" || !actionTypeHrid.startsWith("/action_types/")) return "";
  const skillId = actionTypeHrid.slice("/action_types/".length);
  return !skillId || skillId === "combat" || skillId === "special" || skillId === "labyrinth"
    ? ""
    : `/item_locations/${skillId}_tool`;
}

export function buildLoadoutNoncombatStatTotals(
  state,
  initClientData,
  loadout,
  maxEnhancementByItem,
  actionTypeHrid,
  options = null
) {
  const totals = {};
  if (!loadout) return totals;
  const requiredToolSlot = getToolSlotForActionType(actionTypeHrid);
  const snapshot = options?.snapshot || null;
  const resolvedSlots =
    options?.resolvedWearableMap || getSnapshotWearableMap(snapshot, state, loadout, maxEnhancementByItem);

  const addEntry = (entry) => {
    if (!entry?.itemHrid) return;
    const eqDetail = getItemDetailByHrid(state, initClientData, entry.itemHrid)?.equipmentDetail;
    if (!eqDetail) return;
    const mult = getEnhancementBonusMultiplier(
      initClientData,
      resolveWearableEnhancement(entry, loadout, maxEnhancementByItem)
    );
    for (const [k, v] of Object.entries(eqDetail.noncombatStats || {})) {
      if (Number.isFinite(Number(v))) totals[k] = finiteNumber(totals[k], 0) + Number(v);
    }
    for (const [k, v] of Object.entries(eqDetail.noncombatEnhancementBonuses || {})) {
      if (Number.isFinite(Number(v))) totals[k] = finiteNumber(totals[k], 0) + Number(v) * mult;
    }
  };

  let sawRequiredTool = false;
  for (const [slotKey, entry] of resolvedSlots.entries()) {
    if (slotKey.endsWith("_tool") && (!requiredToolSlot || slotKey !== requiredToolSlot)) continue;
    if (requiredToolSlot && slotKey === requiredToolSlot) sawRequiredTool = true;
    addEntry({ ...entry, fromCurrentEquipment: true });
  }
  if (
    requiredToolSlot &&
    !sawRequiredTool &&
    !parseWearableReference(loadout.wearableMap?.[requiredToolSlot])?.itemHrid
  ) {
    addEntry(getCurrentEquippedItemForLocation(state, requiredToolSlot));
  }

  const talismanCache = !options?.resolvedWearableMap ? snapshot?._skillingTalismanStatsCache : null;
  let talismanStats = talismanCache?.has(loadout) ? talismanCache.get(loadout) : null;
  if (!talismanStats) {
    const { belt, talismanSlots, talismanPower, slots } = resolveRoomTalismans(
      state,
      initClientData,
      loadout,
      maxEnhancementByItem,
      "skilling",
      resolvedSlots
    );
    talismanStats =
      belt && slots.length && talismanSlots > 0
        ? computeTalismanStats(
            slots,
            talismanSlots,
            talismanPower,
            getTalismanModifierDetailMap(state, initClientData),
            {
              talismanTypeHrid: "/talisman_types/skilling",
              targetHrid: "/talisman_modifier_targets/noncombat_stat"
            }
          ).stats
        : {};
    talismanCache?.set(loadout, talismanStats);
  }
  for (const [k, v] of Object.entries(talismanStats)) {
    if (Number.isFinite(Number(v))) totals[k] = finiteNumber(totals[k], 0) + Number(v);
  }
  return totals;
}

export function buildSkillingEquipmentBuffsFromTotals(skillId, totals) {
  const buffs = [];
  if (!skillId || !totals) return buffs;
  const push = (typeHrid, amount, ratio = false) => {
    const v = finiteNumber(amount, 0);
    if (!typeHrid || !v) return;
    buffs.push({
      typeHrid,
      flatBoost: ratio ? 0 : v,
      flatBoostLevelBonus: 0,
      ratioBoost: ratio ? v : 0,
      ratioBoostLevelBonus: 0
    });
  };
  push("/buff_types/action_speed", finiteNumber(totals[`${skillId}Speed`], 0) + finiteNumber(totals.skillingSpeed, 0));
  push(
    "/buff_types/efficiency",
    finiteNumber(totals[`${skillId}Efficiency`], 0) + finiteNumber(totals.skillingEfficiency, 0)
  );
  push("/buff_types/gathering", finiteNumber(totals.gatheringQuantity, 0));
  push(`/buff_types/${skillId}_success`, finiteNumber(totals[`${skillId}Success`], 0), true);
  push("/buff_types/wisdom", finiteNumber(totals.wisdom, 0) + finiteNumber(totals.skillingExperience, 0));
  push("/buff_types/action_experience", finiteNumber(totals[`${skillId}Experience`], 0), true);
  return buffs;
}

export function getSkillingRoomLoadoutMetrics(
  state,
  initClientData,
  room,
  skillId,
  actionTypeHrid,
  maxEnhancementByItem,
  fallbackMetrics,
  options = null
) {
  const loadoutInfo = getLabyrinthRoomLoadout(state, room);
  const extractChallenge = (stats) => ({
    challengeSuccess:
      finiteNumber(stats?.skillingChallengeSuccess, 0) + finiteNumber(stats?.[`${skillId}ChallengeSuccess`], 0),
    challengeDouble: finiteNumber(stats?.skillingChallengeDoubleProgress, 0),
    epiphany: finiteNumber(stats?.epiphany, 0)
  });
  const loadout = loadoutInfo.loadout;
  if (!loadout) {
    return {
      metrics: cloneSkillingMetrics(fallbackMetrics),
      ...extractChallenge(state?.noncombatStats),
      loadoutInfo,
      mode: "current"
    };
  }
  const totals = buildLoadoutNoncombatStatTotals(
    state,
    initClientData,
    loadout,
    maxEnhancementByItem,
    actionTypeHrid,
    options
  );
  const metrics = getSkillingBuffMetrics(skillId, buildSkillingEquipmentBuffsFromTotals(skillId, totals));
  const mode =
    loadout.actionTypeHrid === actionTypeHrid ? (loadout.useExactEnhancement ? "exact" : "highest") : "configured";
  return { metrics, ...extractChallenge(totals), loadoutInfo, mode };
}

// 供外部规划助手导出使用的轻量快照（只读当前角色与游戏内已查看的队友弹窗，不含主动 fetch 或公会邀请桥接）
export function buildExternalCharacterSnapshot(state, initClientData) {
  if (!state) return null;
  const snapshot = createCharacterSnapshot(state, initClientData);
  const skills = {};
  for (const [hrid, info] of getContainerEntries(state.characterSkillMap)) {
    if (hrid && info) skills[hrid] = { level: Number(info.level || 0), experience: Number(info.experience || 0) };
  }
  const abilities = {};
  for (const [hrid, info] of getContainerEntries(state.characterAbilityMap)) {
    if (hrid && info) abilities[hrid] = { level: Number(info.level || 1), slotNumber: Number(info.slotNumber || 0) };
  }
  const loadouts = Object.values(state.characterLoadoutDict || {})
    .filter(Boolean)
    .sort((a, b) => Number(a.ordinal ?? a.id ?? 0) - Number(b.ordinal ?? b.id ?? 0));
  return {
    characterId: snapshot.identity,
    characterName: String(state.character?.name || ""),
    skills,
    abilities,
    houseRooms: snapshot.houseRooms,
    achievements: snapshot.achievements,
    guildBuffs: snapshot.guildBuffs,
    communityBuffs: snapshot.communityBuffs,
    labyrinthUpgrades: snapshot.labyrinthUpgradeLevels,
    crates: snapshot.crateSelection,
    loadouts,
    characterSetting: state.characterSetting || {},
    characterTalismanMap: Object.fromEntries(getContainerEntries(state.characterTalismanMap)),
    maxEnhancementByItem: Object.fromEntries(snapshot.maxEnhancementByItem.entries())
  };
}
