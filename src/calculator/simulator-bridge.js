// Adapted from 迷宫胜率计算器 1.6.0, dakonglong, MIT. See docs/THIRD_PARTY.md.
(function (root) {
  "use strict";
  root.MwiLabyrinthCalculatorModules ||= {};
  root.MwiLabyrinthCalculatorModules["simulator-bridge"] = function (ctx) {
    ctx.equipmentTypeToItemLocationHrid = function equipmentTypeToItemLocationHrid(equipmentTypeHrid) {
      const raw = String(equipmentTypeHrid || "");
      if (!raw.startsWith("/equipment_types/")) {
        return "";
      }
      return raw.replace("/equipment_types/", "/item_locations/");
    };

    ctx.normalizeSimulatorImportConsumableSlots = function normalizeSimulatorImportConsumableSlots(
      entries,
      slotCount = 3
    ) {
      const result = [];
      const source = Array.isArray(entries) ? entries : [];
      for (const entry of source) {
        const itemHrid = String(entry?.hrid || entry?.itemHrid || "");
        result.push({ itemHrid });
        if (result.length >= slotCount) {
          break;
        }
      }
      while (result.length < slotCount) {
        result.push({ itemHrid: "" });
      }
      return result;
    };

    ctx.normalizeSimulatorImportAbilitySlots = function normalizeSimulatorImportAbilitySlots(entries, slotCount = 5) {
      const result = [];
      const source = Array.isArray(entries) ? entries : [];
      for (let i = 0; i < slotCount; i += 1) {
        const ability = source[i];
        const abilityHrid = String(ability?.hrid || ability?.abilityHrid || "");
        const level = Math.max(1, Math.floor(ctx.finiteNumber(ability?.level, 1)));
        result.push({
          abilityHrid,
          level: String(level)
        });
      }
      return result;
    };

    ctx.buildSimulatorImportTriggerMap = function buildSimulatorImportTriggerMap(playerDto, options = {}) {
      const includeConsumables = options?.includeConsumables !== false;
      const triggerMap = {};

      function include(entry) {
        const hrid = String(entry?.hrid || "");
        if (!hrid) {
          return;
        }
        const triggers = ctx.normalizeTriggerList(entry?.triggers || []);
        if (!triggers.length && options?.keepEmptyAbilityTriggers !== true) {
          return;
        }
        triggerMap[hrid] = ctx.deepCloneJson(triggers);
      }

      const foods = Array.isArray(playerDto?.food) ? playerDto.food : [];
      const drinks = Array.isArray(playerDto?.drinks) ? playerDto.drinks : [];
      const abilities = Array.isArray(playerDto?.abilities) ? playerDto.abilities : [];

      if (includeConsumables) {
        for (const entry of foods) {
          include(entry);
        }
        for (const entry of drinks) {
          include(entry);
        }
      }
      for (const entry of abilities) {
        include(entry);
      }

      return triggerMap;
    };

    ctx.buildCombatZoneCandidatesByMonster = function buildCombatZoneCandidatesByMonster(initClientData, monsterHrid) {
      const targetMonsterHrid = String(monsterHrid || "");
      if (!targetMonsterHrid) {
        return [];
      }
      const actionDetailMap = initClientData?.actionDetailMap;
      if (!actionDetailMap) {
        return [];
      }

      const candidateMap = new Map();

      function pushCandidate(actionHrid, actionDetail, difficultyTier, sourceTag, waveHint = 0) {
        const normalizedActionHrid = String(actionHrid || "");
        if (!normalizedActionHrid) {
          return;
        }
        const normalizedDifficultyTier = Math.max(0, Math.floor(ctx.finiteNumber(difficultyTier, 0)));
        const normalizedWaveHint = Math.max(0, Math.floor(ctx.finiteNumber(waveHint, 0)));
        const key = `${normalizedActionHrid}|${normalizedDifficultyTier}`;
        const current = candidateMap.get(key);
        if (!current) {
          candidateMap.set(key, {
            actionHrid: normalizedActionHrid,
            difficultyTier: normalizedDifficultyTier,
            source: sourceTag,
            sortIndex: ctx.finiteNumber(actionDetail?.sortIndex, Number.MAX_SAFE_INTEGER),
            isDungeon: actionDetail?.combatZoneInfo?.isDungeon === true,
            startWave:
              normalizedWaveHint > 0 && (sourceTag === "dungeon-fixed" || sourceTag === "dungeon-random")
                ? normalizedWaveHint
                : 0
          });
          return;
        }
        if (!current.startWave && normalizedWaveHint > 0) {
          current.startWave = normalizedWaveHint;
        } else if (current.startWave > 0 && normalizedWaveHint > 0) {
          current.startWave = Math.min(current.startWave, normalizedWaveHint);
        }
      }

      function collectFromSpawnList(actionHrid, actionDetail, spawnList, sourceTag, waveHint = 0) {
        for (const spawn of Array.isArray(spawnList) ? spawnList : []) {
          if (!spawn || String(spawn.combatMonsterHrid || "") !== targetMonsterHrid) {
            continue;
          }
          pushCandidate(actionHrid, actionDetail, spawn.difficultyTier, sourceTag, waveHint);
        }
      }

      for (const [actionHrid, actionDetail] of ctx.getContainerEntries(actionDetailMap)) {
        if (!actionDetail || actionDetail.type !== "/action_types/combat") {
          continue;
        }
        const zoneInfo = actionDetail.combatZoneInfo;
        if (!zoneInfo) {
          continue;
        }

        const fightInfo = zoneInfo.fightInfo || {};
        collectFromSpawnList(actionHrid, actionDetail, fightInfo.bossSpawns, "boss");
        collectFromSpawnList(actionHrid, actionDetail, fightInfo?.randomSpawnInfo?.spawns, "random");

        const dungeonInfo = zoneInfo.dungeonInfo || {};
        for (const [waveKey, fixedSpawns] of Object.entries(dungeonInfo.fixedSpawnsMap || {})) {
          collectFromSpawnList(actionHrid, actionDetail, fixedSpawns, "dungeon-fixed", Number(waveKey));
        }
        for (const [waveKey, randomInfo] of Object.entries(dungeonInfo.randomSpawnInfoMap || {})) {
          collectFromSpawnList(actionHrid, actionDetail, randomInfo?.spawns, "dungeon-random", Number(waveKey));
        }
      }

      const candidates = Array.from(candidateMap.values());
      if (!candidates.length) {
        return [];
      }

      candidates.sort((a, b) => {
        if (a.isDungeon !== b.isDungeon) {
          return a.isDungeon ? -1 : 1;
        }
        if (a.sortIndex !== b.sortIndex) {
          return a.sortIndex - b.sortIndex;
        }
        if (a.difficultyTier !== b.difficultyTier) {
          return a.difficultyTier - b.difficultyTier;
        }
        return a.actionHrid.localeCompare(b.actionHrid);
      });
      return candidates;
    };

    ctx.findSuggestedCombatZoneByMonster = function findSuggestedCombatZoneByMonster(initClientData, monsterHrid) {
      const candidates = ctx.buildCombatZoneCandidatesByMonster(initClientData, monsterHrid);
      return candidates.length ? candidates[0] : null;
    };

    ctx.buildSimulatorImportSetFromPlayerDto = function buildSimulatorImportSetFromPlayerDto(
      state,
      playerDto,
      defaultZoneHrid,
      simulationTime = "24"
    ) {
      const levels = {
        attackLevel: ctx.positiveNumber(playerDto?.attackLevel, 1),
        magicLevel: ctx.positiveNumber(playerDto?.magicLevel, 1),
        meleeLevel: ctx.positiveNumber(playerDto?.meleeLevel, 1),
        rangedLevel: ctx.positiveNumber(playerDto?.rangedLevel, 1),
        defenseLevel: ctx.positiveNumber(playerDto?.defenseLevel, 1),
        staminaLevel: ctx.positiveNumber(playerDto?.staminaLevel, 1),
        intelligenceLevel: ctx.positiveNumber(playerDto?.intelligenceLevel, 1)
      };

      const equipment = [];
      for (const [equipmentTypeHrid, entry] of Object.entries(playerDto?.equipment || {})) {
        const itemHrid = String(entry?.hrid || "");
        if (!itemHrid) {
          continue;
        }
        const itemLocationHrid = ctx.equipmentTypeToItemLocationHrid(equipmentTypeHrid);
        if (!itemLocationHrid) {
          continue;
        }
        equipment.push({
          itemLocationHrid,
          itemHrid,
          enhancementLevel: Math.max(0, Math.floor(ctx.finiteNumber(entry?.enhancementLevel, 0)))
        });
      }
      equipment.sort((a, b) => a.itemLocationHrid.localeCompare(b.itemLocationHrid));

      const food = ctx.normalizeSimulatorImportConsumableSlots(playerDto?.food, 3);
      const drinks = ctx.normalizeSimulatorImportConsumableSlots(playerDto?.drinks, 3);
      const abilities = ctx.normalizeSimulatorImportAbilitySlots(playerDto?.abilities, 5);
      const triggerMap = ctx.buildSimulatorImportTriggerMap(playerDto, {
        includeConsumables: false,
        keepEmptyAbilityTriggers: true
      });

      return {
        player: {
          ...levels,
          equipment
        },
        food: {
          "/action_types/combat": food
        },
        drinks: {
          "/action_types/combat": drinks
        },
        abilities,
        triggerMap,
        zone: String(defaultZoneHrid || "/actions/combat/fly"),
        simulationTime: String(simulationTime || "24"),
        houseRooms: ctx.buildHouseRoomLevelMap(state),
        achievements: ctx.buildAchievementCompletionMap(state),
        labyrinth: ctx.buildSimulatorLabyrinthImportLevels(playerDto?.labyrinthUpgrades),
        guildBuffs: playerDto?.guildBuffs || ctx.getActiveGuildCombatShrineLevels(state)
      };
    };

    ctx.buildEmptySimulatorImportConsumableSlots = function buildEmptySimulatorImportConsumableSlots(slotCount = 3) {
      const result = [];
      for (let i = 0; i < slotCount; i += 1) {
        result.push({ itemHrid: "" });
      }
      return result;
    };

    ctx.stripConsumablesFromSimulatorImportSet = function stripConsumablesFromSimulatorImportSet(importSet) {
      if (!importSet || typeof importSet !== "object") {
        return importSet;
      }
      const sanitizedTriggerMap = {};
      for (const [key, value] of Object.entries(importSet.triggerMap || {})) {
        const hrid = String(key || "");
        if (!hrid.startsWith("/abilities/")) {
          continue;
        }
        sanitizedTriggerMap[hrid] = ctx.deepCloneJson(value);
      }
      return {
        ...importSet,
        food: {
          "/action_types/combat": ctx.buildEmptySimulatorImportConsumableSlots(3)
        },
        drinks: {
          "/action_types/combat": ctx.buildEmptySimulatorImportConsumableSlots(3)
        },
        triggerMap: sanitizedTriggerMap
      };
    };

    ctx.buildFallbackSimulatorImportSetFromState = function buildFallbackSimulatorImportSetFromState(
      state,
      defaultZoneHrid,
      simulationTime = "24"
    ) {
      const levels = ctx.getCombatSkillLevelsFromState(state);
      const fallbackDto = {
        attackLevel: ctx.positiveNumber(levels.attack, 1),
        magicLevel: ctx.positiveNumber(levels.magic, 1),
        meleeLevel: ctx.positiveNumber(levels.melee, 1),
        rangedLevel: ctx.positiveNumber(levels.ranged, 1),
        defenseLevel: ctx.positiveNumber(levels.defense, 1),
        staminaLevel: ctx.positiveNumber(levels.stamina, 1),
        intelligenceLevel: ctx.positiveNumber(levels.intelligence, 1),
        equipment: {},
        food: [],
        drinks: [],
        abilities: [],
        labyrinthUpgrades: ctx.buildSimulatorLabyrinthUpgrades(ctx.resolveLabyrinthUpgradeLevels()),
        guildBuffs: ctx.getActiveGuildCombatShrineLevels(state)
      };
      return ctx.buildSimulatorImportSetFromPlayerDto(state, fallbackDto, defaultZoneHrid, simulationTime);
    };

    ctx.buildCombatRoomSimulatorBridgePayload = function buildCombatRoomSimulatorBridgePayload(
      state,
      initClientData,
      room,
      maxEnhancementByItem
    ) {
      if (!room || room.roomType !== ctx.LABYRINTH_COMBAT_ROOM_TYPE || !room.monsterHrid) {
        return null;
      }
      const roomLevel = Number(room.recommendedLevel);
      const characterId = Number(state?.character?.id ?? state?.characterId);
      if (!Number.isSafeInteger(characterId) || characterId <= 0 || !Number.isInteger(roomLevel) || roomLevel < 1)
        return null;
      if (!state.characterSetting) return null;
      const playerData = ctx.buildCombatPlayerDtoForRoom(state, initClientData, room, maxEnhancementByItem);
      const info = playerData?.loadoutInfo;
      if (!playerData?.playerDto || !(info.source === "room" || (info.source === "current" && !info.selectedLoadoutId)))
        return null;
      const combatCrate = ctx.getCombatCrateBuffs(state, initClientData);
      const combatCrateItemHrids = Array.isArray(combatCrate?.combatCrateItemHrids)
        ? combatCrate.combatCrateItemHrids
        : [];
      const coffeeCrateItemHrid = String(
        combatCrate?.coffeeCrateItemHrid ||
          combatCrateItemHrids.find((itemHrid) => String(itemHrid || "").includes("coffee_crate")) ||
          ""
      );
      const foodCrateItemHrid = String(
        combatCrate?.foodCrateItemHrid ||
          combatCrateItemHrids.find((itemHrid) => String(itemHrid || "").includes("food_crate")) ||
          ""
      );
      const setup = ctx.buildSimulatorImportSetFromPlayerDto(state, playerData.playerDto);
      const communityBuffs =
        typeof ctx.getActiveCombatCommunityBuffs === "function"
          ? ctx.getActiveCombatCommunityBuffs(state)
          : { mooPass: false, comExp: 0 };
      const ownerKey = (/^test[.]/.test(ctx.window.location.hostname) ? "test:" : "live:") + characterId;
      return {
        source: ctx.SIMULATOR_BRIDGE_SOURCE,
        version: ctx.SIMULATOR_BRIDGE_VERSION,
        uiLanguage: ctx.getUiLanguage(),
        ownerKey,
        monsterHrid: String(room.monsterHrid),
        roomLevel,
        coffeeCrateItemHrid,
        foodCrateItemHrid,
        communityBuffs,
        importSet: {
          player: setup.player,
          abilities: setup.abilities,
          triggerMap: setup.triggerMap,
          houseRooms: setup.houseRooms,
          guildBuffs: setup.guildBuffs,
          achievements: setup.achievements,
          labyrinth: setup.labyrinth
        }
      };
    };

    ctx.getRoomFromCell = function getRoomFromCell(state, cell) {
      const roomKey = ctx.getRoomKeyFromCell(cell);
      const point = ctx.parseRoomKey(roomKey);
      const roomRows = state?.characterLabyrinth?.roomData;
      if (!point || !Array.isArray(roomRows) || !Array.isArray(roomRows[point.y])) {
        return null;
      }
      return roomRows[point.y][point.x] || null;
    };

    ctx.openCombatRoomSimulatorFromCell = function openCombatRoomSimulatorFromCell(cell) {
      const state = ctx.getGameState();
      const initClientData = ctx.getInitClientData();
      if (!state || !initClientData) {
        ctx.window.alert(ctx.t("readGameDataFailed"));
        return;
      }
      const room = ctx.getRoomFromCell(state, cell);
      if (!room || room.roomType !== ctx.LABYRINTH_COMBAT_ROOM_TYPE || !room.monsterHrid) {
        ctx.window.alert(ctx.t("exportableCombatRoomNotFound"));
        return;
      }
      const maxEnhancementByItem = ctx.buildMaxEnhancementByItem(state);
      const payload = ctx.buildCombatRoomSimulatorBridgePayload(state, initClientData, room, maxEnhancementByItem);
      if (!payload?.importSet) {
        ctx.window.alert(ctx.t("simulatorExportNoLoadout"));
        return;
      }
      globalThis.MwiPlannerOpenRoomInOptimizer(payload);
    };

    ctx.getAutomationCombatRoomFromCell = function getAutomationCombatRoomFromCell(cell, state, initClientData) {
      if (!cell || !state || !initClientData) {
        return null;
      }
      const roomTypeKey = String(cell.getAttribute("data-mwi-labyrinth-calc-auto-room-key") || "");
      if (!roomTypeKey) {
        return null;
      }
      const panelInstance = ctx.getLabyrinthPanelInstance();
      const entry = ctx.getAutomationRoomTypeEntryByKey(roomTypeKey, panelInstance);
      if (!entry || !entry.isCombat || !entry.monsterHrid) {
        return null;
      }

      let roomLevel = NaN;
      const recommend = ctx.getAutomationRecommendFromCell(cell);
      if (recommend?.status === "ready" && recommend?.isCombat) {
        roomLevel = Math.floor(ctx.finiteNumber(recommend.roomLevel, NaN));
      }
      const estimate = ctx.getAutomationEstimateFromCell(cell);
      if (!Number.isFinite(roomLevel) && estimate?.status === "ready" && estimate?.isCombat) {
        roomLevel = Math.floor(ctx.finiteNumber(estimate.roomLevel, NaN));
      }

      if (!Number.isFinite(roomLevel)) {
        const entries = ctx.getAutomationRoomTypeEntries(panelInstance);
        const skipThresholdOverrides = ctx.buildAutomationSkipThresholdOverrideMap(entries);
        const skipThreshold = ctx.resolveAutomationSkipThreshold(
          panelInstance,
          entry.key,
          state,
          skipThresholdOverrides
        );
        const effectiveLevel = ctx.resolveAutomationEffectiveLevel(panelInstance, entry, state, initClientData, {
          includePersonalBuffs: false
        });
        roomLevel = ctx.computeAutomationTargetRoomLevel(effectiveLevel, skipThreshold);
      }

      if (!Number.isFinite(roomLevel) || roomLevel < 1) {
        return {
          skipped: true
        };
      }

      return {
        room: ctx.createAutomationRoomFromEntry(entry, roomLevel)
      };
    };

    ctx.openCombatRoomSimulatorFromAutomationCell = function openCombatRoomSimulatorFromAutomationCell(cell) {
      const state = ctx.getGameState();
      const initClientData = ctx.getInitClientData();
      if (!state || !initClientData) {
        ctx.window.alert(ctx.t("readGameDataFailed"));
        return;
      }
      const resolved = ctx.getAutomationCombatRoomFromCell(cell, state, initClientData);
      if (!resolved) {
        ctx.window.alert(ctx.t("exportableCombatRoomNotFound"));
        return;
      }
      if (resolved.skipped) {
        ctx.window.alert(ctx.t("skippedCannotExport"));
        return;
      }
      const room = resolved.room;
      if (!room || room.roomType !== ctx.LABYRINTH_COMBAT_ROOM_TYPE || !room.monsterHrid) {
        ctx.window.alert(ctx.t("exportableCombatRoomNotFound"));
        return;
      }
      const maxEnhancementByItem = ctx.buildMaxEnhancementByItem(state);
      const payload = ctx.buildCombatRoomSimulatorBridgePayload(state, initClientData, room, maxEnhancementByItem);
      if (!payload?.importSet) {
        ctx.window.alert(ctx.t("simulatorExportNoLoadout"));
        return;
      }
      globalThis.MwiPlannerOpenRoomInOptimizer(payload);
    };
  };
})(globalThis);
