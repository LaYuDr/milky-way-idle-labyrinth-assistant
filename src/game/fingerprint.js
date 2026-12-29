// 基于共享 CharacterSnapshot 的 128 位分域局部指纹与变更追踪器
// 彻底消除旧版 detectRoomProfileChanges 对 10 只怪物重复构建相同房屋/成就/社区/祭坛/补给箱对象的浪费

import {
  COMBAT_MODEL_SIGNATURE,
  LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES,
  LABYRINTH_AUTOMATION_SKILL_ROOM_TYPES,
  LABYRINTH_COMBAT_ROOM_TYPE,
  LABYRINTH_SKILLING_ROOM_TYPE,
  LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS,
  LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS
} from "../core/config.js";
import {
  clamp01,
  finiteNumber,
  hash128,
  quantize,
  skillHridToSkillId,
  skillIdToActionTypeHrid
} from "../core/utils.js";
import { MWISIM_ENGINE_TAG } from "../engine/combat-assets.js";
import {
  addSkillingMetrics,
  buildCombatPlayerDtoForRoom,
  computeSkillingExperienceBonusForRoom,
  computeSkillingRoomTiming,
  createCharacterSnapshot,
  createEmptySkillingMetrics,
  getCrateBuffs,
  getEffectiveSkillingProgressPerSuccess,
  getLabyrinthUpgradeLevel,
  getSkillLevel,
  getSkillingBuffMetrics,
  getSkillingGlobalMetrics,
  getSkillingRoomLoadoutMetrics
} from "./character-snapshot.js";

export function normalizeCombatProfilePayload(playerDto, mazeCrateItemHrids) {
  if (!playerDto || typeof playerDto !== "object") return null;
  const sortedEquipment = Object.entries(playerDto.equipment || {})
    .filter(([, item]) => item?.hrid)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([slot, item]) => [slot, String(item.hrid), Math.max(0, Math.floor(Number(item.enhancementLevel) || 0))]);
  const abilities = (Array.isArray(playerDto.abilities) ? playerDto.abilities : []).map((ab) =>
    ab?.hrid
      ? [
          String(ab.hrid),
          Math.max(1, Math.floor(Number(ab.level) || 1)),
          (Array.isArray(ab.triggers) ? ab.triggers : []).map((t) => [
            String(t.dependencyHrid || ""),
            String(t.conditionHrid || ""),
            String(t.comparatorHrid || ""),
            Number(t.value) || 0
          ])
        ]
      : null
  );
  const sortNonZero = (obj) =>
    Object.entries(obj || {})
      .filter(([, v]) => Number(v) > 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, Number(v)]);
  const achievements = Object.entries(playerDto.achievements || {})
    .filter(([, v]) => v === true)
    .map(([k]) => k)
    .sort();
  const crates = (Array.isArray(mazeCrateItemHrids) ? mazeCrateItemHrids : []).filter(Boolean).map(String).sort();
  const rawComm =
    playerDto.communityBuffs && typeof playerDto.communityBuffs === "object" ? playerDto.communityBuffs : null;
  const slottedTalismans = (Array.isArray(playerDto.slottedTalismans) ? playerDto.slottedTalismans : [])
    .filter((t) => t && Number.isInteger(Number(t.slotIndex)))
    .sort((a, b) => Number(a.slotIndex) - Number(b.slotIndex))
    .map((t) => [
      Number(t.slotIndex),
      String(t.talismanTypeHrid || ""),
      (Array.isArray(t.modifiers) ? t.modifiers : []).map((m) => [
        String(m?.hrid || ""),
        Math.max(1, Math.floor(Number(m?.grade) || 1))
      ])
    ]);

  return {
    levels: [
      Math.floor(Number(playerDto.staminaLevel) || 1),
      Math.floor(Number(playerDto.intelligenceLevel) || 1),
      Math.floor(Number(playerDto.attackLevel) || 1),
      Math.floor(Number(playerDto.meleeLevel) || 1),
      Math.floor(Number(playerDto.defenseLevel) || 1),
      Math.floor(Number(playerDto.rangedLevel) || 1),
      Math.floor(Number(playerDto.magicLevel) || 1)
    ],
    equipment: sortedEquipment,
    abilities,
    houseRooms: sortNonZero(playerDto.houseRooms),
    achievements,
    labyrinthUpgrades: sortNonZero(playerDto.labyrinthUpgrades),
    guildBuffs: sortNonZero(playerDto.guildBuffs),
    communityBuffs: [Boolean(rawComm?.mooPass), Math.min(20, Math.max(0, Math.round(Number(rawComm?.comExp) || 0)))],
    slottedTalismans,
    crates,
    debuffOnLevelGap: Number(playerDto.debuffOnLevelGap) || 0
  };
}

export function createFingerprintTracker({ getCachedInitClientDataRaw = null, storage = null } = {}) {
  let cachedGameDataRef = null;
  let cachedGameDataRaw = "";
  let cachedGameDataHash = "";
  let lastSnapshotIdentity = "";
  let lastSkillKeys = new Map();
  let lastCombatKeys = new Map();

  function getSyncGameDataHash(initClientData) {
    const raw = getCachedInitClientDataRaw?.() || "";
    if (raw) {
      if (raw === cachedGameDataRaw && cachedGameDataHash) return cachedGameDataHash;
      cachedGameDataRaw = raw;
      cachedGameDataRef = initClientData || null;
      cachedGameDataHash = hash128(raw);
      return cachedGameDataHash;
    }
    if (!initClientData) return "";
    if (initClientData === cachedGameDataRef && cachedGameDataHash) return cachedGameDataHash;
    cachedGameDataRef = initClientData;
    cachedGameDataRaw = "";
    cachedGameDataHash = hash128(JSON.stringify(initClientData));
    return cachedGameDataHash;
  }

  function extractSkillingProfile(state, initClientData, skillHrid, maxEnhancementByItem, options = {}) {
    if (!state || !skillHrid) return null;
    const skillId = skillHridToSkillId(skillHrid);
    if (!skillId) return null;
    const actionTypeHrid = skillIdToActionTypeHrid(skillId);
    const isEnhancing = skillId === "enhancing";
    const snapshot =
      options.snapshot || createCharacterSnapshot(state, initClientData, { storage, maxEnhancementByItem, ...options });
    const teaCrateItemHrid = String(snapshot.crateSelection?.teaCrateItemHrid || "");
    const crateBuffs = getCrateBuffs(initClientData, teaCrateItemHrid);
    const { equipmentMetrics, globalMetrics } = getSkillingGlobalMetrics(state, skillId, actionTypeHrid, {
      includePersonalBuffs: false
    });
    const fallbackMetrics = createEmptySkillingMetrics();
    addSkillingMetrics(fallbackMetrics, equipmentMetrics);

    const roomLoadout = getSkillingRoomLoadoutMetrics(
      state,
      initClientData,
      { roomType: LABYRINTH_SKILLING_ROOM_TYPE, skillHrid },
      skillId,
      actionTypeHrid,
      snapshot.maxEnhancementByItem,
      fallbackMetrics,
      { snapshot }
    );
    const crateMetrics = getSkillingBuffMetrics(skillId, crateBuffs);
    const combinedMetrics = createEmptySkillingMetrics();
    addSkillingMetrics(combinedMetrics, globalMetrics);
    addSkillingMetrics(combinedMetrics, roomLoadout.metrics);
    addSkillingMetrics(combinedMetrics, crateMetrics);
    addSkillingMetrics(combinedMetrics, snapshot.skillingUpgradeMetrics);

    const baseSkillLevel = getSkillLevel(state.characterSkillMap, skillHrid);
    const skillLevelBonus = combinedMetrics.skillLevelBonus;
    const efficiencyBonus = combinedMetrics.efficiencyBonus;
    const actionSpeedBonus = combinedMetrics.actionSpeedBonus;
    const challengeSuccess = finiteNumber(roomLoadout.challengeSuccess, 0);
    const challengeDouble = finiteNumber(roomLoadout.challengeDouble, 0);
    const epiphany = finiteNumber(roomLoadout.epiphany, 0);
    const successBonus = combinedMetrics.successBonus + challengeSuccess;
    const crateDoubleProgressBonus = combinedMetrics.crateDoubleProgressBonus;
    const gatheringBonus = combinedMetrics.gatheringBonus;
    const effectiveSkillLevel = baseSkillLevel + skillLevelBonus;
    const doubleChance = clamp01(crateDoubleProgressBonus + gatheringBonus + challengeDouble);
    const baseSuccessRate = snapshot.skillingBaseSuccessRate;

    const { baseActionSeconds, actionSeconds, attempts } = computeSkillingRoomTiming(isEnhancing, actionSpeedBonus, 0);
    const workPower = isEnhancing ? null : Math.max(0, effectiveSkillLevel * (1 + efficiencyBonus));
    const progressPerSuccess = isEnhancing ? null : getEffectiveSkillingProgressPerSuccess(workPower);

    const experienceBonusDetail = computeSkillingExperienceBonusForRoom(
      state,
      skillId,
      actionTypeHrid,
      roomLoadout.metrics,
      crateMetrics,
      false,
      snapshot.labyrinthExperienceBonus,
      epiphany,
      globalMetrics
    );
    const experienceBonus = finiteNumber(experienceBonusDetail?.totalBonus, 0);
    const experienceMultiplier = Math.max(0, finiteNumber(experienceBonusDetail?.multiplier, 1));

    const coreProfileKey = [
      skillId,
      isEnhancing ? 1 : 0,
      quantize(baseSuccessRate, 1e6),
      quantize(effectiveSkillLevel, 1e6),
      isEnhancing ? 0 : quantize(progressPerSuccess, 1e6),
      quantize(successBonus, 1e9),
      quantize(doubleChance, 1e9),
      isEnhancing ? quantize(actionSpeedBonus, 1e9) : attempts
    ].join("|");

    const fullProfileKey = [
      coreProfileKey,
      quantize(actionSpeedBonus, 1e9),
      quantize(efficiencyBonus, 1e9),
      quantize(challengeSuccess, 1e9),
      quantize(challengeDouble, 1e9),
      quantize(epiphany, 1e9),
      quantize(experienceMultiplier, 1e9),
      quantize(baseSkillLevel, 1e6),
      getLabyrinthUpgradeLevel(snapshot.labyrinthUpgradeLevels, LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS),
      getLabyrinthUpgradeLevel(snapshot.labyrinthUpgradeLevels, LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS)
    ].join("|");

    return {
      skillId,
      skillHrid,
      actionTypeHrid,
      isEnhancing,
      baseSuccessRate,
      baseSkillLevel,
      skillLevelBonus,
      effectiveSkillLevel,
      efficiencyBonus,
      actionSpeedBonus,
      challengeSuccess,
      challengeDouble,
      epiphany,
      successBonus,
      doubleChance,
      crateDoubleProgressBonus,
      gatheringBonus,
      baseActionSeconds,
      actionSeconds,
      attempts,
      workPower,
      progressPerSuccess,
      experienceBonusDetail,
      experienceBonus,
      experienceMultiplier,
      globalMetrics,
      roomLoadout,
      crateMetrics,
      labyrinthUpgradeLevels: snapshot.labyrinthUpgradeLevels,
      labyrinthUpgradeMetrics: snapshot.skillingUpgradeMetrics,
      labyrinthExperienceBonus: snapshot.labyrinthExperienceBonus,
      coreProfileKey,
      fullProfileKey
    };
  }

  function extractCombatProfile(state, initClientData, monsterHrid, maxEnhancementByItem, options = {}) {
    if (!state || !monsterHrid) return null;
    const snapshot =
      options.snapshot || createCharacterSnapshot(state, initClientData, { storage, maxEnhancementByItem, ...options });
    const room = {
      roomType: LABYRINTH_COMBAT_ROOM_TYPE,
      monsterHrid: String(monsterHrid),
      recommendedLevel: 1
    };
    const playerData = buildCombatPlayerDtoForRoom(state, initClientData, room, snapshot.maxEnhancementByItem, {
      ...options,
      snapshot
    });
    if (!playerData?.playerDto) return null;

    const mazeCrateItemHrids = snapshot.combatCrate.combatCrateItemHrids.slice();
    const gameDataHash = options.gameDataHash || getSyncGameDataHash(initClientData);
    const engineSignature = `${COMBAT_MODEL_SIGNATURE}|${MWISIM_ENGINE_TAG}`;
    const loadoutInfo = playerData.loadoutInfo;
    const hashCache = options.combatHashCache instanceof Map ? options.combatHashCache : null;
    const hashCacheKey = hashCache
      ? loadoutInfo?.source === "current"
        ? "__current__"
        : loadoutInfo?.loadoutId > 0
          ? loadoutInfo.loadoutId
          : loadoutInfo?.loadout || null
      : null;
    let playerProfileHash = hashCacheKey !== null ? hashCache.get(hashCacheKey) : undefined;
    if (!playerProfileHash) {
      const normalized = normalizeCombatProfilePayload(playerData.playerDto, mazeCrateItemHrids);
      playerProfileHash = hash128(JSON.stringify([engineSignature, gameDataHash, normalized]));
      if (hashCacheKey !== null) hashCache.set(hashCacheKey, playerProfileHash);
    }
    const characterId = String(options.identity ?? snapshot.identity ?? "");
    const curveKey = characterId ? `${characterId}:${monsterHrid}:${playerProfileHash}` : "";

    return {
      characterId,
      monsterHrid: String(monsterHrid),
      playerProfileHash,
      profileHash: playerProfileHash,
      curveKey,
      engineSignature,
      gameDataHash,
      playerData,
      playerDto: playerData.playerDto,
      mazeCrateItemHrids,
      combatCrate: snapshot.combatCrate,
      combatCrateSignature: String(
        snapshot.combatCrate.combatCrateSignature || snapshot.combatCrate.teaCrateItemHrid || ""
      ),
      guildCombatShrineLevels: snapshot.guildBuffs,
      labyrinthUpgradeLevels: snapshot.labyrinthUpgradeLevels
    };
  }

  function detectRoomProfileChanges(state, initClientData, options = {}) {
    const identity = String(options.identity ?? state?.character?.id ?? state?.characterId ?? "");
    const identityChanged = identity !== lastSnapshotIdentity;
    if (!state || !initClientData) {
      if (identityChanged) {
        lastSnapshotIdentity = identity;
        lastSkillKeys = new Map();
        lastCombatKeys = new Map();
      }
      return {
        identityChanged,
        changedSkills: [],
        changedMonsters: [],
        skillProfiles: new Map(),
        combatProfiles: new Map()
      };
    }

    // 一次提取全局快照并跨全部 20 个房间类型复用（同 loadoutId 复用装备/能力/符石解析与战斗指纹）
    const snapshot = createCharacterSnapshot(state, initClientData, { storage, ...options, identity });
    const gameDataHash = getSyncGameDataHash(initClientData);
    const combatHashCache = new Map();
    const sharedOpts = { ...options, identity, snapshot, gameDataHash, combatHashCache };

    const skillProfiles = new Map();
    const combatProfiles = new Map();
    const nextSkillKeys = new Map();
    const nextCombatKeys = new Map();
    const changedSkills = [];
    const changedMonsters = [];

    for (const entry of LABYRINTH_AUTOMATION_SKILL_ROOM_TYPES) {
      const profile = extractSkillingProfile(
        state,
        initClientData,
        entry.skillHrid,
        snapshot.maxEnhancementByItem,
        sharedOpts
      );
      if (!profile) continue;
      skillProfiles.set(entry.skillHrid, profile);
      nextSkillKeys.set(entry.skillHrid, profile.fullProfileKey);
      if (identityChanged || lastSkillKeys.get(entry.skillHrid) !== profile.fullProfileKey) {
        changedSkills.push(entry.skillHrid);
      }
    }

    for (const entry of LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES) {
      const profile = extractCombatProfile(
        state,
        initClientData,
        entry.monsterHrid,
        snapshot.maxEnhancementByItem,
        sharedOpts
      );
      if (!profile) continue;
      combatProfiles.set(entry.monsterHrid, profile);
      nextCombatKeys.set(entry.monsterHrid, profile.profileHash);
      if (identityChanged || lastCombatKeys.get(entry.monsterHrid) !== profile.profileHash) {
        changedMonsters.push(entry.monsterHrid);
      }
    }

    if (options.commit !== false) {
      lastSnapshotIdentity = identity;
      lastSkillKeys = nextSkillKeys;
      lastCombatKeys = nextCombatKeys;
    }

    return {
      identityChanged,
      changedSkills,
      changedMonsters,
      skillProfiles,
      combatProfiles,
      snapshot,
      maxEnhancementByItem: snapshot.maxEnhancementByItem,
      labyrinthUpgradeLevels: snapshot.labyrinthUpgradeLevels
    };
  }

  return Object.freeze({
    getSyncGameDataHash,
    extractSkillingProfile,
    extractCombatProfile,
    detectRoomProfileChanges,
    getLatestSkillProfileKey: (skillHrid) => (skillHrid ? lastSkillKeys.get(String(skillHrid)) || "" : ""),
    getLatestCombatProfileHash: (monsterHrid) => (monsterHrid ? lastCombatKeys.get(String(monsterHrid)) || "" : ""),
    reset: () => {
      lastSnapshotIdentity = "";
      lastSkillKeys = new Map();
      lastCombatKeys = new Map();
    }
  });
}
