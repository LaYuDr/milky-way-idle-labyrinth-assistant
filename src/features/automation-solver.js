// 迷宫自动化估算与三模式推荐纯算法执行器（彻底与 DOM 解耦）：
// - 合并原 runAutomationRecommendCalculation 与 runAutomationEstimateCalculation 约 70% 重复的前置校验/快照/取消/并发/收尾骨架；
// - 消除原 getAutomationCombatBaseLevel 中重复的战斗等级计算公式；
// - 完整保留按胜率、按预计耗时、按经验效率推荐，指数探测+二分查找+高目标向上验证，单行结果回调与取消令牌。

import {
  AUTOMATION_ESTIMATE_DEFAULT_SKIP_THRESHOLD,
  AUTOMATION_RECOMMEND_MAX_DELTA,
  AUTOMATION_RECOMMEND_MIN_DELTA,
  COMBAT_LEVEL_SKILL_HRID,
  COMBAT_MIN_ROOM_LEVEL,
  COMBAT_SKILL_HRID_BY_KEY,
  DEFAULT_COMBAT_SIM_SEED,
  LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES,
  LABYRINTH_AUTOMATION_SKILL_NAME_ZH_BY_KEY,
  LABYRINTH_AUTOMATION_SKILL_ROOM_TYPES,
  LABYRINTH_COMBAT_ROOM_TYPE,
  LABYRINTH_MONSTER_NAME_ZH_BY_TAIL,
  LABYRINTH_MONSTER_NAME_ZH_MAP,
  LABYRINTH_SKILLING_ROOM_TYPE,
  ROOM_DURATION_SECONDS,
  ROOM_ENTRY_SECONDS,
  normalizeCombatSimTrials,
  t
} from "../core/config.js";
import {
  clamp01,
  finiteNumber,
  getContainerValue,
  positiveNumber,
  skillHridToSkillId,
  toPascalCase
} from "../core/utils.js";
import {
  buildMaxEnhancementByItem,
  getBuffAmount,
  getCombatCrateBuffs,
  getCombatSkillLevelsFromState,
  getCrateBuffs,
  getLabyrinthCrateSelection,
  getSkillLevel,
  getSkillingBuffMetrics,
  resolveUpgradeLevelsWithStorage
} from "../game/character-snapshot.js";
import { formatEtaText } from "../live/progress-tracker.js";

const COMBAT_CRATE_SKILL_LEVEL_TYPES = new Set([
  "/buff_types/stamina_level",
  "/buff_types/intelligence_level",
  "/buff_types/attack_level",
  "/buff_types/defense_level",
  "/buff_types/melee_level",
  "/buff_types/ranged_level",
  "/buff_types/magic_level"
]);

const SNAPSHOT_STATE_KEYS = Object.freeze([
  "characterSkillMap",
  "characterLoadoutDict",
  "characterSetting",
  "characterLabyrinth",
  "characterItemMap",
  "characterItemByLocationMap",
  "characterAbilityMap",
  "abilityCombatTriggersDict",
  "characterHouseRoomDict",
  "characterAchievementMap",
  "characterGuildBuffDict",
  "guildBuildingLevelDict",
  "guildActionTypeBuffsDict",
  "communityBuffs",
  "mooPassBuffs",
  "labyrinthRoomProgress",
  "labyrinthBattleMonsters",
  "equipmentActionTypeBuffsDict",
  "skillingActionTypeBuffsDict",
  "consumableActionTypeBuffsDict",
  "personalActionTypeBuffsDict",
  "communityActionTypeBuffsDict",
  "houseActionTypeBuffsDict",
  "achievementActionTypeBuffsDict",
  "mooPassActionTypeBuffsDict",
  "characterTalismanMap",
  "characterSlottedTalismanIdMap",
  "slottedTalismanIdMap",
  "characterTalismanIdMapByType",
  "noncombatStats",
  "talismanInfo"
]);

// ---------- 统计、等级与经验效率纯算法 ----------

export function wilsonLower(wins, trials) {
  if (!(trials > 0) || !Number.isFinite(wins)) return 0;
  const p = clamp01(wins / trials);
  const z = 1.96;
  const z2 = z * z;
  return (
    (p + z2 / (2 * trials) - z * Math.sqrt((p * (1 - p)) / trials + z2 / (4 * trials * trials))) / (1 + z2 / trials)
  );
}

export function computeExperienceRate({
  chance,
  successSeconds,
  experience,
  duration = ROOM_DURATION_SECONDS,
  entry = ROOM_ENTRY_SECONDS
}) {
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

export async function scanExperienceLevels({
  minLevel = 1,
  maxLevel,
  target,
  evaluate,
  concurrency = 1,
  tailLevels = null,
  futureUpperBound = null,
  onProgress = () => {},
  cancelled = () => false,
  yieldControl = async () => {}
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
  const ranges = [];
  let best = null;
  let peak = null;
  let firstMiss = null;
  let stopReason = null;
  let scannedTo = minLevel - 1;

  for (let next = minLevel; next <= maxLevel;) {
    if (cancelled()) throw new Error("计算输入已变化");
    const step = Math.min(concurrency, tailLevels === null ? concurrency : tailLevels + 1);
    const end = Math.min(
      maxLevel,
      next + step - 1,
      firstMiss !== null && tailLevels !== null ? firstMiss + tailLevels : Infinity
    );
    const levels = Array.from({ length: end - next + 1 }, (_, i) => next + i);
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
      if (!peak || hourly > peak.experiencePerHour) peak = current;
      if (hourly > target) {
        firstMiss = null;
        best = current;
        const last = ranges[ranges.length - 1];
        if (last && last[1] === level - 1) last[1] = level;
        else ranges.push([level, level]);
      } else if (firstMiss === null) {
        firstMiss = level;
      }
    }

    onProgress({ completed: scannedTo - minLevel + 1, level: scannedTo });
    if (futureUpperBound && scannedTo < maxLevel) {
      const bound = futureUpperBound(batch[batch.length - 1].value, scannedTo, maxLevel);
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
    if (concurrency > 1 || (scannedTo - minLevel + 1) % 8 === 0) await yieldControl();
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

// ---------- 房间条目、等级、补给与快照工具 ----------

export function normalizeAutomationRoomTypeEntry(rawEntry, isCombat) {
  const key = String(rawEntry?.key || "");
  if (!key) return null;
  if (isCombat) {
    const monsterHrid = String(rawEntry?.monsterHrid || "");
    return monsterHrid ? { key, isCombat: true, monsterHrid } : null;
  }
  const skillHrid = String(rawEntry?.skillHrid || "");
  return skillHrid ? { key, isCombat: false, skillHrid } : null;
}

export function getAutomationRoomTypeEntries(panelInstance = null) {
  const skillingFromPanel =
    typeof panelInstance?.getSkillingRoomTypes === "function" ? panelInstance.getSkillingRoomTypes() : null;
  const combatFromPanel =
    typeof panelInstance?.getCombatRoomTypes === "function" ? panelInstance.getCombatRoomTypes() : null;
  const skillingRaw =
    Array.isArray(skillingFromPanel) && skillingFromPanel.length > 0
      ? skillingFromPanel
      : LABYRINTH_AUTOMATION_SKILL_ROOM_TYPES;
  const combatRaw =
    Array.isArray(combatFromPanel) && combatFromPanel.length > 0
      ? combatFromPanel
      : LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES;

  const result = [];
  for (const raw of skillingRaw) {
    const normalized = normalizeAutomationRoomTypeEntry(raw, false);
    if (normalized) result.push(normalized);
  }
  for (const raw of combatRaw) {
    const normalized = normalizeAutomationRoomTypeEntry(raw, true);
    if (normalized) result.push(normalized);
  }
  return result;
}

export function createAutomationRoomFromEntry(entry, roomLevel) {
  const level = Math.max(1, Math.floor(finiteNumber(roomLevel, 1)));
  if (entry?.isCombat) {
    return {
      roomType: LABYRINTH_COMBAT_ROOM_TYPE,
      monsterHrid: String(entry.monsterHrid || ""),
      recommendedLevel: level
    };
  }
  return {
    roomType: LABYRINTH_SKILLING_ROOM_TYPE,
    skillHrid: String(entry?.skillHrid || ""),
    recommendedLevel: level
  };
}

function isNumericSetting(value) {
  return value !== null && value !== undefined && String(value).trim() !== "" && Number.isFinite(Number(value));
}

export function resolveAutomationRoomLoadoutId(panelInstance, key, state) {
  let value =
    typeof panelInstance?.getLoadoutIdForRoomType === "function" ? panelInstance.getLoadoutIdForRoomType(key) : null;
  if (!isNumericSetting(value)) {
    value = state?.characterSetting?.[`labyrinthLoadout${toPascalCase(key)}`];
  }
  return Math.max(0, Math.floor(isNumericSetting(value) ? Number(value) : 0));
}

export function resolveAutomationSkipThreshold(panelInstance, key, state, skipThresholdOverrides = null) {
  let value = null;
  if (skipThresholdOverrides instanceof Map && skipThresholdOverrides.has(String(key || ""))) {
    value = skipThresholdOverrides.get(String(key || ""));
  }
  if (!isNumericSetting(value) && typeof panelInstance?.getSkipThresholdForRoomType === "function") {
    value = panelInstance.getSkipThresholdForRoomType(key);
  }
  if (!isNumericSetting(value)) {
    value = state?.characterSetting?.[`labyrinthSkip${toPascalCase(key)}`];
  }
  if (!isNumericSetting(value)) {
    value = AUTOMATION_ESTIMATE_DEFAULT_SKIP_THRESHOLD;
  }
  return Math.floor(Number(value));
}

// 统一战斗等级公式（消除原代码重复拷贝）
export function computeCombatLevelFromSkills(levels) {
  const stamina = finiteNumber(levels?.stamina, 1);
  const intelligence = finiteNumber(levels?.intelligence, 1);
  const attack = finiteNumber(levels?.attack, 1);
  const defense = finiteNumber(levels?.defense, 1);
  const melee = finiteNumber(levels?.melee, 1);
  const ranged = finiteNumber(levels?.ranged, 1);
  const magic = finiteNumber(levels?.magic, 1);
  const maxAttackStyle = Math.max(melee, ranged, magic);
  const maxPrimary = Math.max(attack, defense, melee, ranged, magic);
  return Math.max(0, Math.floor(0.1 * (stamina + intelligence + attack + defense + maxAttackStyle) + 0.5 * maxPrimary));
}

export function getAutomationCombatBaseLevel(state) {
  const fromCombatSkill = finiteNumber(getSkillLevel(state?.characterSkillMap, COMBAT_LEVEL_SKILL_HRID), NaN);
  if (Number.isFinite(fromCombatSkill) && fromCombatSkill > 0) return Math.floor(fromCombatSkill);

  if (state?.characterSkillMap) {
    const hasAnyCombatSkill = Object.values(COMBAT_SKILL_HRID_BY_KEY).some(
      (hrid) => getSkillLevel(state.characterSkillMap, hrid) > 0
    );
    if (hasAnyCombatSkill) return computeCombatLevelFromSkills(getCombatSkillLevelsFromState(state));
  }

  for (const candidate of [
    state?.character?.combatLevel,
    state?.combatUnit?.combatLevel,
    state?.combatUnit?.combatDetails?.combatLevel
  ]) {
    const num = finiteNumber(candidate, NaN);
    if (Number.isFinite(num) && num > 0) return Math.floor(num);
  }
  return computeCombatLevelFromSkills(getCombatSkillLevelsFromState(state));
}

export function getAutomationCombatCrateLevelBonus(state, initClientData) {
  if (!state || !initClientData) return 0;
  const combatCrate = getCombatCrateBuffs(state, initClientData);
  const buffs = Array.isArray(combatCrate?.combatBuffs) ? combatCrate.combatBuffs : [];
  if (!buffs.length) return 0;

  let directLevelBonus = 0;
  let skillLevelSum = 0;
  let skillLevelCount = 0;
  for (const buff of buffs) {
    const typeHrid = String(buff?.typeHrid || "");
    const amount = getBuffAmount(buff);
    if (!typeHrid || !Number.isFinite(amount) || amount === 0) continue;
    if (typeHrid === "/buff_types/combat_level" || typeHrid === "/buff_types/action_level") {
      directLevelBonus += amount;
    } else if (COMBAT_CRATE_SKILL_LEVEL_TYPES.has(typeHrid)) {
      skillLevelSum += amount;
      skillLevelCount += 1;
    }
  }
  return Math.max(0, directLevelBonus + (skillLevelCount > 0 ? skillLevelSum / skillLevelCount : 0));
}

export function resolveAutomationEffectiveLevel(panelInstance, entry, state, initClientData, options = {}) {
  const includePersonalBuffs = options?.includePersonalBuffs !== false;
  if (!entry?.isCombat) {
    if (includePersonalBuffs && typeof panelInstance?.getEffectiveLevelForRoom === "function") {
      const fromPanel = finiteNumber(
        panelInstance.getEffectiveLevelForRoom(createAutomationRoomFromEntry(entry, 1)),
        NaN
      );
      if (Number.isFinite(fromPanel)) return Math.max(0, fromPanel);
    }
    const baseLevel = positiveNumber(getSkillLevel(state?.characterSkillMap, entry.skillHrid), 1);
    const teaCrateItemHrid = String(getLabyrinthCrateSelection(state)?.teaCrateItemHrid || "");
    const skillId = skillHridToSkillId(entry.skillHrid);
    const crateMetrics = getSkillingBuffMetrics(skillId, getCrateBuffs(initClientData, teaCrateItemHrid));
    return Math.max(0, baseLevel + finiteNumber(crateMetrics.skillLevelBonus, 0));
  }
  return Math.max(
    0,
    Math.floor(getAutomationCombatBaseLevel(state) + getAutomationCombatCrateLevelBonus(state, initClientData))
  );
}

export function computeAutomationTargetRoomLevel(effectiveLevel, skipThreshold) {
  const effective = finiteNumber(effectiveLevel, 0);
  const threshold = Math.floor(finiteNumber(skipThreshold, AUTOMATION_ESTIMATE_DEFAULT_SKIP_THRESHOLD));
  return Math.floor(effective + threshold - 1);
}

export function computeAutomationMaxFloorByRoomLevel(roomLevel) {
  const level = Math.max(0, Math.floor(finiteNumber(roomLevel, 0)));
  return level <= 0 ? 0 : Math.floor(level / 20);
}

export function getAutomationRoomLabel(entry, initClientData = null) {
  if (entry?.isCombat) {
    const monsterHrid = String(entry.monsterHrid || "");
    const tail = monsterHrid.split("/").pop() || "";
    const detail = monsterHrid ? getContainerValue(initClientData?.combatMonsterDetailMap, monsterHrid) : null;
    return String(
      LABYRINTH_MONSTER_NAME_ZH_MAP[monsterHrid] ||
        LABYRINTH_MONSTER_NAME_ZH_BY_TAIL[tail] ||
        detail?.name ||
        tail ||
        monsterHrid ||
        "--"
    );
  }
  const key = String(entry?.key || "");
  return LABYRINTH_AUTOMATION_SKILL_NAME_ZH_BY_KEY[key] || key || "--";
}

export function getAutomationMissingCratesForEntry(entry, crateSelection) {
  const tea = String(crateSelection?.teaCrateItemHrid || "");
  const coffee = String(crateSelection?.coffeeCrateItemHrid || "");
  const food = String(crateSelection?.foodCrateItemHrid || "");
  if (entry?.isCombat) {
    const missing = [];
    if (!coffee) missing.push(t("missingCoffeeCrate"));
    if (!food) missing.push(t("missingFoodCrate"));
    return missing;
  }
  return tea ? [] : [t("missingTeaCrate")];
}

export function formatAutomationSignedDelta(value) {
  const n = Math.floor(finiteNumber(value, 0));
  return n > 0 ? `+${n}` : String(n);
}

export function getStepByChanceDiff(chanceDiff) {
  const diffPercent = Math.abs(clamp01(finiteNumber(chanceDiff, 0))) * 100;
  if (diffPercent >= 70) return 64;
  if (diffPercent >= 55) return 48;
  if (diffPercent >= 40) return 32;
  if (diffPercent >= 25) return 20;
  if (diffPercent >= 15) return 12;
  if (diffPercent >= 8) return 6;
  if (diffPercent >= 4) return 3;
  if (diffPercent >= 2) return 2;
  return 1;
}

// 冻结计算输入快照（不克隆 React 组件和数 MB 只读字典）
export function createCalculationRunSnapshot(
  state,
  { identity = "", storage = null, labyrinthUpgradeLevels = null } = {}
) {
  const pick = {};
  for (const key of SNAPSHOT_STATE_KEYS) pick[key] = state[key];
  pick.character = state.character
    ? {
        id: state.character.id,
        combatLevel: state.character.combatLevel,
        ...(Object.prototype.hasOwnProperty.call(state.character, "guildId")
          ? { guildId: state.character.guildId }
          : {})
      }
    : undefined;
  pick.characterInfo = state.characterInfo ? { mooPassExpireTime: state.characterInfo.mooPassExpireTime } : undefined;
  pick.combatUnit = state.combatUnit
    ? { combatLevel: state.combatUnit.combatLevel, combatDetails: state.combatUnit.combatDetails }
    : undefined;

  const clonedState = structuredClone(pick);
  clonedState.abilityDetailDict = state.abilityDetailDict;
  clonedState.itemDetailDict = state.itemDetailDict;
  clonedState.abilitySlotsLevelRequirementList = state.abilitySlotsLevelRequirementList;
  clonedState.talismanModifierDetailDict = state.talismanModifierDetailDict;

  return {
    identity: String(identity || state?.character?.id || state?.characterId || ""),
    labyrinthUpgradeLevels: structuredClone(resolveUpgradeLevelsWithStorage(state, storage, labyrinthUpgradeLevels)),
    state: clonedState
  };
}

// ---------- 指数探测 + 二分查找推荐算法 ----------

export async function findRecommendedLevelDelta({
  state,
  initClientData,
  entry,
  maxEnhancementByItem,
  recommendCombatTrials,
  effectiveLevel,
  targetChance,
  targetSeconds = 0,
  labyrinthUpgradeLevels = null,
  cachedProfile = null,
  fingerprintTracker = null,
  evaluateSkillingRoom,
  evaluateCombatRoom,
  isCancelled = () => false,
  yieldControl = async () => {}
}) {
  const safeTargetChance = clamp01(finiteNumber(targetChance, 0));
  const targetPercent = safeTargetChance * 100;
  const safeTargetSeconds = Math.max(0, finiteNumber(targetSeconds, 0));
  const safeEffective = Math.max(0, finiteNumber(effectiveLevel, 0));
  const maxDelta = Math.max(0, Math.floor(AUTOMATION_RECOMMEND_MAX_DELTA));
  const isCombatEntry = Boolean(entry?.isCombat);
  const minRoomLevel = isCombatEntry ? COMBAT_MIN_ROOM_LEVEL : 1;
  const trials = normalizeCombatSimTrials(recommendCombatTrials);
  const clearStatsCache = isCombatEntry ? null : new Map();
  let lastYieldAt = Date.now();

  let profile = cachedProfile;
  if (!profile && fingerprintTracker) {
    profile = isCombatEntry
      ? fingerprintTracker.extractCombatProfile?.(state, initClientData, entry.monsterHrid, maxEnhancementByItem, {
          labyrinthUpgradeLevels
        }) || null
      : fingerprintTracker.extractSkillingProfile?.(state, initClientData, entry.skillHrid, maxEnhancementByItem, {
          labyrinthUpgradeLevels
        }) || null;
  }

  const minDelta = Math.min(
    -1,
    Math.max(Math.floor(AUTOMATION_RECOMMEND_MIN_DELTA), Math.ceil(minRoomLevel - safeEffective))
  );
  const evalCache = new Map();
  let bestMatch = null;

  const isAtOrAboveTarget = (sample) => {
    if (!sample) return false;
    if ((sample.constraintChance ?? sample.clearChance) + 1e-12 < safeTargetChance) return false;
    return (
      safeTargetSeconds <= 0 || finiteNumber(sample.result?.expectedSecondsPerClear, Infinity) <= safeTargetSeconds
    );
  };

  const rememberBest = (sample) => {
    if (!sample || !isAtOrAboveTarget(sample)) return;
    if (!bestMatch || sample.levelDelta > bestMatch.levelDelta) {
      bestMatch = {
        ...sample,
        displayChancePercent: Math.round(clamp01(sample.clearChance) * 100),
        targetMet: true
      };
    }
  };

  const evaluateDelta = async (rawDelta) => {
    if (isCancelled()) throw new Error("计算已停止或输入已变化");
    const levelDelta = Math.max(minDelta, Math.min(maxDelta, Math.floor(finiteNumber(rawDelta, 0))));
    if (evalCache.has(levelDelta)) return evalCache.get(levelDelta);

    const roomLevel = Math.max(minRoomLevel, Math.floor(safeEffective + levelDelta));
    const room = createAutomationRoomFromEntry(entry, roomLevel);
    let result;
    if (isCombatEntry) {
      result = await evaluateCombatRoom({
        state,
        initClientData,
        room,
        maxEnhancementByItem,
        trials,
        cacheKey: `auto:recommend:${entry.key}:${roomLevel}:target${Math.round(safeTargetChance * 1000)}`,
        includePersonalBuffs: false,
        parallel: true,
        priority: 1,
        tag: "automation",
        profile,
        labyrinthUpgradeLevels
      });
    } else {
      result = evaluateSkillingRoom({
        state,
        initClientData,
        room,
        maxEnhancementByItem,
        includePersonalBuffs: false,
        profile,
        labyrinthUpgradeLevels,
        summaryOnly: true,
        clearStatsCache
      });
      const now = Date.now();
      if (now - lastYieldAt >= 10) {
        await yieldControl();
        lastYieldAt = Date.now();
        if (isCancelled()) throw new Error("计算已停止或输入已变化");
      }
    }

    const sample = result
      ? {
          levelDelta,
          roomLevel,
          clearChance: clamp01(finiteNumber(result.clearChance, 0)),
          constraintChance: isCombatEntry
            ? wilsonLower(result.combatMeta?.successes, result.combatMeta?.trials)
            : clamp01(finiteNumber(result.clearChance, 0)),
          result
        }
      : null;
    evalCache.set(levelDelta, sample);
    rememberBest(sample);
    return sample;
  };

  const shouldValidateHighTarget = targetPercent >= 99;
  const upwardValidationMaxSteps = isCombatEntry ? 14 : 48;
  const upwardValidationFailStreak = isCombatEntry ? 5 : 14;
  const sweepUpwardForHighestPass = async (startDelta) => {
    let highestPass = Math.max(minDelta, Math.min(maxDelta, Math.floor(finiteNumber(startDelta, minDelta))));
    let failStreak = 0;
    let steps = 0;
    let probe = highestPass + 1;
    while (probe <= maxDelta && steps < upwardValidationMaxSteps) {
      const sample = await evaluateDelta(probe);
      steps += 1;
      if (isAtOrAboveTarget(sample)) {
        highestPass = probe;
        failStreak = 0;
      } else {
        failStreak += 1;
        if (failStreak >= upwardValidationFailStreak) break;
      }
      probe += 1;
    }
    return highestPass;
  };

  const getInitialStep = (diff) => Math.max(isCombatEntry ? 8 : 4, getStepByChanceDiff(diff));
  const getNextStep = (curStep, diff) =>
    Math.max(getStepByChanceDiff(diff), Math.min(isCombatEntry ? 96 : 64, Math.max(1, curStep * 2)));

  const base = await evaluateDelta(0);
  if (!base) return null;

  if (isAtOrAboveTarget(base)) {
    let passDelta = 0;
    let failDelta = maxDelta + 1;
    let step = getInitialStep(base.clearChance - safeTargetChance);
    let probe = Math.min(maxDelta, passDelta + step);
    while (probe <= maxDelta) {
      const sample = await evaluateDelta(probe);
      if (!sample) {
        failDelta = probe;
        break;
      }
      if (isAtOrAboveTarget(sample)) {
        passDelta = probe;
        if (passDelta >= maxDelta) break;
        step = getNextStep(step, sample.clearChance - safeTargetChance);
        probe = Math.min(maxDelta, passDelta + step);
        if (probe <= passDelta) break;
        continue;
      }
      failDelta = probe;
      break;
    }
    if (failDelta <= maxDelta) {
      while (failDelta - passDelta > 1) {
        const mid = Math.floor((passDelta + failDelta) / 2);
        const midSample = await evaluateDelta(mid);
        if (midSample && isAtOrAboveTarget(midSample)) passDelta = mid;
        else failDelta = mid;
      }
      await evaluateDelta(passDelta);
      await evaluateDelta(failDelta);
    } else {
      await evaluateDelta(passDelta);
      if (passDelta < maxDelta) await evaluateDelta(maxDelta);
    }
    if (shouldValidateHighTarget && passDelta < maxDelta) {
      passDelta = await sweepUpwardForHighestPass(passDelta);
      await evaluateDelta(passDelta);
    }
  } else {
    let passDelta = minDelta - 1;
    let failDelta = 0;
    let step = getInitialStep(base.clearChance - safeTargetChance);
    let probe = Math.max(minDelta, failDelta - step);
    while (probe >= minDelta) {
      const sample = await evaluateDelta(probe);
      if (!sample) break;
      if (isAtOrAboveTarget(sample)) {
        passDelta = probe;
        break;
      }
      if (probe === minDelta) break;
      failDelta = probe;
      step = getNextStep(step, sample.clearChance - safeTargetChance);
      probe = Math.max(minDelta, failDelta - step);
      if (probe >= failDelta) break;
    }
    if (passDelta >= minDelta) {
      while (failDelta - passDelta > 1) {
        const mid = Math.floor((passDelta + failDelta) / 2);
        const midSample = await evaluateDelta(mid);
        if (midSample && isAtOrAboveTarget(midSample)) passDelta = mid;
        else failDelta = mid;
      }
      await evaluateDelta(passDelta);
      await evaluateDelta(failDelta);
      if (shouldValidateHighTarget && passDelta < maxDelta) {
        passDelta = await sweepUpwardForHighestPass(passDelta);
        await evaluateDelta(passDelta);
      }
    } else {
      await evaluateDelta(failDelta);
      if (failDelta > minDelta) await evaluateDelta(minDelta);
    }
  }

  if (bestMatch && !isCombatEntry) {
    if (isCancelled()) throw new Error("计算已停止或输入已变化");
    const fullResult = evaluateSkillingRoom({
      state,
      initClientData,
      room: createAutomationRoomFromEntry(entry, bestMatch.roomLevel),
      maxEnhancementByItem,
      includePersonalBuffs: false,
      profile,
      labyrinthUpgradeLevels,
      clearStatsCache
    });
    if (fullResult) {
      bestMatch = { ...bestMatch, result: fullResult };
    }
  }

  return bestMatch;
}

export async function findExperienceRecommendation({
  state,
  initClientData,
  entry,
  maxEnhancementByItem,
  recommendCombatTrials,
  effectiveLevel,
  targetExperience,
  scanMode = "quick",
  labyrinthUpgradeLevels = null,
  concurrency = 1,
  fingerprintTracker = null,
  evaluateSkillingRoom,
  evaluateCombatRoom,
  onProgress = () => {},
  isCancelled = () => false,
  yieldControl = async () => {}
}) {
  if (!Number.isFinite(effectiveLevel) || effectiveLevel < 0) throw new Error("缺少有效技能等级");
  const maxLevel = Math.max(1, Math.floor(effectiveLevel + AUTOMATION_RECOMMEND_MAX_DELTA));
  const baseLevel = entry.isCombat
    ? getAutomationCombatBaseLevel(state)
    : getSkillLevel(state?.characterSkillMap, entry.skillHrid);
  const minLevel = Math.max(1, Math.floor(Number(baseLevel) || 1));
  const clearStatsCache = new Map();
  const ordinaryLife = !entry.isCombat && entry.skillHrid !== "/skills/enhancing";

  const skillingProfile =
    !entry.isCombat && fingerprintTracker?.extractSkillingProfile
      ? fingerprintTracker.extractSkillingProfile(state, initClientData, entry.skillHrid, maxEnhancementByItem, {
          labyrinthUpgradeLevels
        })
      : null;
  const combatProfile =
    entry.isCombat && fingerprintTracker?.extractCombatProfile
      ? fingerprintTracker.extractCombatProfile(state, initClientData, entry.monsterHrid, maxEnhancementByItem, {
          labyrinthUpgradeLevels
        })
      : null;

  const analysis = await scanExperienceLevels({
    minLevel,
    maxLevel: Math.max(minLevel, maxLevel),
    concurrency: entry.isCombat ? Math.max(1, Math.min(16, Math.floor(concurrency))) : 1,
    tailLevels: entry.isCombat && scanMode === "quick" ? 5 : null,
    futureUpperBound: ordinaryLife ? (sample, level, max) => sample.experiencePerHour * (max / level) : null,
    onProgress,
    target: targetExperience,
    cancelled: isCancelled,
    yieldControl,
    evaluate: async (roomLevel) => {
      const room = createAutomationRoomFromEntry(entry, roomLevel);
      if (!entry.isCombat) {
        return evaluateSkillingRoom({
          state,
          initClientData,
          room,
          maxEnhancementByItem,
          includePersonalBuffs: false,
          labyrinthUpgradeLevels,
          profile: skillingProfile,
          summaryOnly: true,
          clearStatsCache
        });
      }
      const result = await evaluateCombatRoom({
        state,
        initClientData,
        room,
        maxEnhancementByItem,
        trials: normalizeCombatSimTrials(recommendCombatTrials),
        cacheKey: `auto:experience:${entry.key}:${roomLevel}`,
        includePersonalBuffs: false,
        seed: DEFAULT_COMBAT_SIM_SEED,
        reuseSimulation: true,
        parallel: true,
        priority: 1,
        allowExtremeBaseHit: true,
        tag: "automation",
        profile: combatProfile,
        labyrinthUpgradeLevels
      });
      return { clearChance: result?.clearChance, experiencePerHour: result?.experiencePerHour, result };
    }
  });

  analysis.scanMode = entry.isCombat ? scanMode : "full";
  if (analysis.best) {
    if (!entry.isCombat) {
      const room = createAutomationRoomFromEntry(entry, analysis.best.roomLevel);
      analysis.best.result = evaluateSkillingRoom({
        state,
        initClientData,
        room,
        maxEnhancementByItem,
        includePersonalBuffs: false,
        profile: skillingProfile,
        labyrinthUpgradeLevels
      });
    }
    analysis.best.levelDelta = Math.floor(analysis.best.roomLevel - effectiveLevel);
  }
  return analysis;
}

// ---------- 共享并发执行骨架（合并估算与推荐约 70% 重复逻辑） ----------

export function createAutomationSolver({
  getGameState = () => null,
  getInitClientData = () => null,
  getIdentity = () => "",
  getInputRevision = () => 0,
  getExperienceRevision = () => 0,
  getCombatParallelism = () => 1,
  getActiveWorkerCount = () => 1,
  combatWorkerPool = null,
  onCancelTasks = null,
  storage = null,
  fingerprintTracker = null,
  evaluateSkillingRoom,
  evaluateCombatRoom,
  buildCombatPreview = null,
  onReleaseIdleWorkers = null,
  yieldControl = () =>
    new Promise((resolve) => {
      setTimeout(resolve, 0);
    })
} = {}) {
  let running = false;
  let runningMode = "";
  let runningBasis = "";
  let stopRequested = false;
  let activeSnapshot = null;

  function cancelTaggedWorkers() {
    combatWorkerPool?.cancelByTag?.("automation");
    onCancelTasks?.("automation");
  }

  function formatStatusText(reason, completed, total, errors) {
    if (reason) return `${reason} · ${completed}/${total}`;
    if (errors) return `完成 ${completed}/${total} · ${errors} 项失败`;
    return `计算完成 · ${completed}/${total}`;
  }

  async function runEntriesInParallel(entries, isCancelled, task, onProgress, maxLanes = null) {
    let next = 0;
    let finished = 0;
    let failure = null;
    const defaultLanes = Math.max(1, Math.floor(getCombatParallelism() || 1));
    const requestedLanes = maxLanes != null ? Math.max(1, Math.floor(maxLanes)) : defaultLanes;
    const lanes = Math.max(1, Math.min(entries.length, requestedLanes));

    const worker = async () => {
      while (!failure && !isCancelled()) {
        const i = next++;
        if (i >= entries.length) return;
        try {
          await task(entries[i], i);
        } catch (error) {
          failure ||= error;
          return;
        }
        if (isCancelled()) return;
        finished += 1;
        const active = Math.max(1, Math.floor(getActiveWorkerCount() || 1));
        onProgress?.(finished, entries.length, active);
        await yieldControl();
      }
    };

    await Promise.all(
      Array.from({ length: lanes }, () =>
        worker().catch((error) => {
          failure ||= error;
        })
      )
    );
    if (failure) throw failure;
    return finished;
  }

  // 共享骨架：校验 → 快照冻结 → 取消令牌 → 并发逐行求解 → 释放空闲 Worker 与收尾状态
  async function runAutomationTask({
    mode,
    basis = "",
    entries,
    maxLanes = null,
    watchExperienceRevision = false,
    onPrepare = null,
    solveEntry,
    onRowResult = null,
    onStatus = null
  }) {
    if (running) return { started: false, reason: "already_running" };
    const liveState = getGameState();
    const initClientData = getInitClientData();
    if (!liveState?.characterLabyrinth) {
      const message = t("automationListNotFound");
      onStatus?.({ running: false, mode, basis, message });
      return { started: false, message };
    }
    if (!Array.isArray(entries) || !entries.length) {
      const message = t("noCalculableRooms");
      onStatus?.({ running: false, mode, basis, message });
      return { started: false, message };
    }
    if (!initClientData) {
      const message = t("missingClientData");
      onStatus?.({ running: false, mode, basis, message });
      return { started: false, message };
    }

    const startInputRev = getInputRevision();
    const startExpRev = watchExperienceRevision ? getExperienceRevision() : null;
    let snapshotIdentity = String(getIdentity() || "");

    stopRequested = false;
    running = true;
    runningMode = mode;
    runningBasis = basis;
    onStatus?.({ running: true, mode, basis, message: t("preparing") });

    const cancellationReason = () => {
      if (stopRequested) return "已手动停止";
      if (getIdentity() !== snapshotIdentity) return "已切换角色";
      if (getInputRevision() !== startInputRev) return "计算输入已变化";
      if (startExpRev !== null && getExperienceRevision() !== startExpRev) return "经验目标已变化";
      return "";
    };
    const isCancelled = () => Boolean(cancellationReason());

    const results = new Map();
    let errorCount = 0;
    let processedCount = 0;
    let finalMessage = "";

    try {
      activeSnapshot = createCalculationRunSnapshot(liveState, { identity: snapshotIdentity, storage });
      const snapshotState = activeSnapshot.state;
      snapshotIdentity = activeSnapshot.identity;

      const maxEnhancementByItem = buildMaxEnhancementByItem(snapshotState);
      const sharedCtx = {
        state: snapshotState,
        initClientData,
        maxEnhancementByItem,
        labyrinthUpgradeLevels: activeSnapshot.labyrinthUpgradeLevels,
        isCancelled
      };
      onPrepare?.(sharedCtx);

      processedCount = await runEntriesInParallel(
        entries,
        isCancelled,
        async (entry, index) => {
          const roomLabel = getAutomationRoomLabel(entry, initClientData);
          let record;
          try {
            record = await solveEntry(entry, index, roomLabel, sharedCtx);
          } catch (error) {
            if (isCancelled()) return;
            errorCount += 1;
            record = {
              status: "error",
              ...(basis ? { basis } : {}),
              roomLabel,
              isCombat: entry.isCombat,
              message: String(error?.message || t("calcFailed"))
            };
          }
          if (isCancelled() || !record) return;
          if (record.status === "error" && record.countedAsError) {
            errorCount += 1;
            delete record.countedAsError;
          }
          results.set(entry.key, record);
          onRowResult?.(entry, record);
          if ((index + 1) % 2 === 0) await yieldControl();
        },
        (done, total, active) => {
          onStatus?.({
            running: true,
            mode,
            basis,
            message: `计算中 ${done}/${total}${active > 1 ? ` · ${active}路` : ""}`
          });
        },
        maxLanes
      );

      finalMessage = formatStatusText(cancellationReason(), processedCount, entries.length, errorCount);
      return {
        started: true,
        cancelled: isCancelled(),
        reason: cancellationReason(),
        processedCount,
        total: entries.length,
        errorCount,
        results,
        message: finalMessage
      };
    } catch (error) {
      finalMessage = `${t("calcFailed")}：${String(error?.message || error)}`;
      return {
        started: true,
        cancelled: isCancelled(),
        error,
        processedCount,
        total: entries.length,
        errorCount: errorCount + 1,
        results,
        message: finalMessage
      };
    } finally {
      if (isCancelled()) cancelTaggedWorkers();
      activeSnapshot = null;
      running = false;
      runningMode = "";
      runningBasis = "";
      onReleaseIdleWorkers?.(60000);
      onStatus?.({ running: false, mode, basis, message: finalMessage });
    }
  }

  function runEstimate({
    entries = null,
    panelInstance = null,
    combatTrials,
    skipThresholdOverrides = null,
    onPrepare = null,
    onRowResult = null,
    onStatus = null
  } = {}) {
    const resolvedEntries = entries || getAutomationRoomTypeEntries(panelInstance);
    const safeTrials = normalizeCombatSimTrials(combatTrials);
    return runAutomationTask({
      mode: "estimate",
      entries: resolvedEntries,
      onPrepare,
      onRowResult,
      onStatus,
      solveEntry: async (
        entry,
        _idx,
        roomLabel,
        { state, initClientData, maxEnhancementByItem, labyrinthUpgradeLevels, isCancelled }
      ) => {
        const skipThreshold = resolveAutomationSkipThreshold(panelInstance, entry.key, state, skipThresholdOverrides);
        const effectiveLevel = resolveAutomationEffectiveLevel(panelInstance, entry, state, initClientData, {
          includePersonalBuffs: false
        });
        const roomLevel = computeAutomationTargetRoomLevel(effectiveLevel, skipThreshold);
        if (roomLevel < 1) {
          return {
            status: "skipped",
            roomLabel,
            roomLevel,
            isCombat: entry.isCombat,
            message: t("skipRoom")
          };
        }
        const room = createAutomationRoomFromEntry(entry, roomLevel);
        const result = entry.isCombat
          ? await evaluateCombatRoom({
              state,
              initClientData,
              room,
              maxEnhancementByItem,
              trials: safeTrials,
              cacheKey: `auto:${entry.key}:${roomLevel}`,
              includePersonalBuffs: false,
              parallel: true,
              allowExtremeBaseHit: true,
              tag: "automation",
              labyrinthUpgradeLevels
            })
          : evaluateSkillingRoom({
              state,
              initClientData,
              room,
              maxEnhancementByItem,
              includePersonalBuffs: false,
              labyrinthUpgradeLevels
            });
        if (isCancelled()) return null;
        if (!result) {
          return {
            status: "error",
            countedAsError: true,
            roomLabel,
            roomLevel,
            isCombat: entry.isCombat,
            message: t("calcFailed")
          };
        }
        const clearChance = clamp01(finiteNumber(result.clearChance, 0));
        const expectedSeconds = finiteNumber(result.expectedSecondsPerClear, Infinity);
        const detailPreview = entry.isCombat
          ? buildCombatPreview?.(state, room, initClientData, result) || null
          : result.skillingPreview || null;
        return {
          status: "ready",
          roomLabel,
          roomLevel,
          isCombat: entry.isCombat,
          clearChance,
          expectedSeconds,
          etaText: formatEtaText(expectedSeconds),
          failureReason: String(result?.combatMeta?.failureReason || ""),
          combatTrials: entry.isCombat ? safeTrials : 0,
          detailPreview
        };
      }
    });
  }

  function runRecommend({
    basis = "winRate",
    entries = null,
    panelInstance = null,
    combatTrials,
    targetWinRate = 70,
    targetSeconds = 0,
    experienceTargets = {},
    scanMode = "quick",
    onPrepare = null,
    onRowResult = null,
    onStatus = null
  } = {}) {
    const resolvedEntries = entries || getAutomationRoomTypeEntries(panelInstance);
    const safeTrials = normalizeCombatSimTrials(combatTrials);
    const targetChance = basis === "seconds" ? 0 : clamp01(finiteNumber(targetWinRate, 70) / 100);
    const safeTargetSeconds = basis === "seconds" ? Math.max(0, finiteNumber(targetSeconds, 0)) : 0;

    // 按经验推荐时外层×内层共享并行预算，避免 10×16 并发相乘撑爆 Worker 队列
    const totalBudget = Math.max(1, Math.floor(getCombatParallelism() || 1));
    let maxLanes = null;
    let experienceCombatConcurrency = totalBudget;
    if (basis === "experience") {
      const activeCombatCount = resolvedEntries.filter(
        (entry) => entry?.isCombat && experienceTargets?.[entry.key] !== undefined
      ).length;
      const outerCombatLanes = activeCombatCount <= 1 ? 1 : Math.min(2, activeCombatCount, Math.max(1, totalBudget));
      maxLanes =
        activeCombatCount <= 1
          ? Math.min(resolvedEntries.length, Math.max(2, totalBudget))
          : Math.min(resolvedEntries.length, outerCombatLanes);
      experienceCombatConcurrency = Math.max(1, Math.floor(Math.max(1, totalBudget) / Math.max(1, outerCombatLanes)));
    }

    return runAutomationTask({
      mode: "recommend",
      basis,
      entries: resolvedEntries,
      maxLanes,
      watchExperienceRevision: basis === "experience",
      onPrepare,
      onRowResult,
      onStatus,
      solveEntry: async (
        entry,
        _idx,
        roomLabel,
        { state, initClientData, maxEnhancementByItem, labyrinthUpgradeLevels, isCancelled }
      ) => {
        if (basis === "experience" && experienceTargets?.[entry.key] === undefined) {
          return {
            status: "excluded",
            basis,
            roomLabel,
            isCombat: entry.isCombat,
            message: "-"
          };
        }
        const effectiveLevel = resolveAutomationEffectiveLevel(panelInstance, entry, state, initClientData, {
          includePersonalBuffs: false
        });
        let experienceAnalysis = null;
        let match = null;
        if (basis === "experience") {
          const concurrency = entry.isCombat ? experienceCombatConcurrency : 1;
          experienceAnalysis = await findExperienceRecommendation({
            state,
            initClientData,
            entry,
            maxEnhancementByItem,
            recommendCombatTrials: safeTrials,
            effectiveLevel,
            targetExperience: experienceTargets[entry.key],
            scanMode,
            labyrinthUpgradeLevels,
            concurrency,
            fingerprintTracker,
            evaluateSkillingRoom,
            evaluateCombatRoom,
            isCancelled,
            yieldControl,
            onProgress: ({ completed, level }) => {
              if (!running) return;
              onStatus?.({
                running: true,
                mode: "recommend",
                basis,
                message: `${roomLabel} · Lv.${level} (${completed})${concurrency > 1 ? ` · ${concurrency}路` : ""}`
              });
            }
          });
          match = experienceAnalysis.best;
        } else {
          match = await findRecommendedLevelDelta({
            state,
            initClientData,
            entry,
            maxEnhancementByItem,
            recommendCombatTrials: safeTrials,
            effectiveLevel,
            targetChance,
            targetSeconds: safeTargetSeconds,
            labyrinthUpgradeLevels,
            fingerprintTracker,
            evaluateSkillingRoom,
            evaluateCombatRoom,
            isCancelled,
            yieldControl
          });
        }

        if (isCancelled()) return null;
        if (!match) {
          return {
            status: "error",
            basis,
            experienceAnalysis,
            roomLabel,
            isCombat: entry.isCombat,
            message: "未达标"
          };
        }
        const recommendedRoomLevel = Math.max(1, Math.floor(finiteNumber(match.roomLevel, 1)));
        const recommendedRoom = createAutomationRoomFromEntry(entry, recommendedRoomLevel);
        const detailPreview = entry.isCombat
          ? buildCombatPreview?.(state, recommendedRoom, initClientData, match.result) || null
          : match.result?.skillingPreview || null;
        return {
          status: "ready",
          basis,
          experienceAnalysis,
          roomLabel,
          isCombat: entry.isCombat,
          levelDelta: Math.floor(finiteNumber(match.levelDelta, 0)),
          roomLevel: recommendedRoomLevel,
          clearChance: clamp01(finiteNumber(match.clearChance, 0)),
          detailPreview,
          failureReason: String(match.result?.combatMeta?.failureReason || "")
        };
      }
    });
  }

  return Object.freeze({
    runEstimate,
    runRecommend,
    cancel: () => {
      stopRequested = true;
      cancelTaggedWorkers();
    },
    isRunning: () => running,
    getRunningMode: () => runningMode,
    getRunningBasis: () => runningBasis,
    getActiveSnapshot: () => activeSnapshot
  });
}
