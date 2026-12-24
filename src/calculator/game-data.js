// Adapted from 迷宫胜率计算器 1.6.0, dakonglong, MIT. See docs/THIRD_PARTY.md.
(function (root) {
  "use strict";
  root.MwiLabyrinthCalculatorModules ||= {};
  root.MwiLabyrinthCalculatorModules["game-data"] = function (ctx) {
    ctx.SPECIAL_TALISMAN_MODIFIER_GROUP_HRID = "/talisman_modifier_groups/special";

    ctx.isLabyrinthTestRulesActive = function isLabyrinthTestRulesActive(initClientData, state = null) {
      if (initClientData && typeof initClientData.testRules === "boolean") {
        return initClientData.testRules;
      }
      if (initClientData?.testServer === true) {
        return true;
      }
      if (initClientData?.talismanInfo && typeof initClientData.talismanInfo === "object") {
        return true;
      }
      const modMap = initClientData?.talismanModifierDetailMap;
      if (modMap && typeof modMap === "object" && Object.keys(modMap).length > 0) {
        return true;
      }
      if (state && state.characterTalismanMap !== undefined && state.characterTalismanMap !== null) {
        return true;
      }
      if (/^test\./i.test(String(ctx.window?.location?.hostname || ""))) {
        return true;
      }
      // Live v1.20261223.0 defaults to 0.7; preserve legacy 0.8 only when an explicit pre-talisman catalog is passed.
      const hasExplicitPreTalismanCatalog = Boolean(
        initClientData &&
        typeof initClientData === "object" &&
        ((initClientData.itemDetailMap && Object.keys(initClientData.itemDetailMap).length > 0) ||
          (initClientData.abilityDetailMap && Object.keys(initClientData.abilityDetailMap).length > 0) ||
          (initClientData.combatMonsterDetailMap && Object.keys(initClientData.combatMonsterDetailMap).length > 0))
      );
      return !hasExplicitPreTalismanCatalog;
    };

    ctx.getLabyrinthSkillingBaseSuccessRate = function getLabyrinthSkillingBaseSuccessRate(
      initClientData,
      state = null
    ) {
      return ctx.isLabyrinthTestRulesActive(initClientData, state) ? 0.7 : 0.8;
    };

    ctx.getTalismanModifierDetailMap = function getTalismanModifierDetailMap(state, initClientData) {
      const fromState = state?.talismanModifierDetailDict;
      if (fromState && typeof fromState === "object") {
        return fromState;
      }
      const fromClient = initClientData?.talismanModifierDetailMap;
      return fromClient && typeof fromClient === "object" ? fromClient : {};
    };

    ctx.getTalismanMaxSlotCount = function getTalismanMaxSlotCount(initClientData) {
      return Math.max(1, Math.min(6, Math.floor(ctx.finiteNumber(initClientData?.talismanInfo?.maxSlotCount, 3))));
    };

    ctx.computeTalismanStats = function computeTalismanStats(
      slottedTalismans,
      talismanSlots = 0,
      talismanPower = 0,
      modifierMap = {},
      options = {}
    ) {
      const talismanTypeHrid = options.talismanTypeHrid || "/talisman_types/combat";
      const targetHrid = options.targetHrid || "/talisman_modifier_targets/combat_stat";
      const slotCap = Math.max(0, Math.floor(ctx.finiteNumber(talismanSlots, 0)));
      const power = ctx.finiteNumber(talismanPower, 0);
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
          if (!detail || detail.groupHrid !== ctx.SPECIAL_TALISMAN_MODIFIER_GROUP_HRID) {
            activePositions.add(positionKey);
            return;
          }
          const grade = ctx.finiteNumber(modifier.grade, 1);
          const best = bestSpecialPositions.get(modifier.hrid);
          if (!best || grade > best.grade) {
            bestSpecialPositions.set(modifier.hrid, { positionKey, grade });
          }
        });
      });

      for (const best of bestSpecialPositions.values()) {
        activePositions.add(best.positionKey);
      }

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
          const grade = Math.min(Math.max(Math.floor(ctx.finiteNumber(modifier.grade, 1)), 1), gradeValues.length);
          const value = ctx.finiteNumber(gradeValues[grade - 1], 0) * (1 + power);
          activeCount += 1;
          for (const key of Array.isArray(detail.keys) ? detail.keys : []) {
            if (!key) continue;
            const stat = key.charAt(0).toLowerCase() + key.slice(1);
            stats[stat] = ctx.finiteNumber(stats[stat], 0) + value;
          }
        });
      });

      return { stats, activeCount };
    };

    ctx.computeSkillingRoomTiming = function computeSkillingRoomTiming(
      isEnhancing,
      actionSpeedBonus = 0,
      levelDelta = 0
    ) {
      const baseActionSeconds = isEnhancing ? ctx.BASE_ENHANCING_ACTION_SECONDS : ctx.BASE_ACTION_SECONDS;
      const roomSpeed =
        ctx.finiteNumber(actionSpeedBonus, 0) + (isEnhancing ? Math.max(0, ctx.finiteNumber(levelDelta, 0)) * 0.01 : 0);
      const actionMs = Math.max(1, Math.floor((1000 * baseActionSeconds) / Math.max(0.05, 1 + roomSpeed) + 1e-9));
      const actionSeconds = actionMs / 1000;
      const attempts = Math.max(1, Math.floor((ctx.ROOM_DURATION_SECONDS * 1000) / actionMs));
      return { baseActionSeconds, roomSpeed, actionMs, actionSeconds, attempts };
    };

    ctx.clamp01 = function clamp01(value) {
      if (!Number.isFinite(value)) {
        return 0;
      }
      if (value < 0) {
        return 0;
      }
      if (value > 1) {
        return 1;
      }
      return value;
    };

    ctx.finiteNumber = function finiteNumber(value, fallback = 0) {
      return Number.isFinite(value) ? Number(value) : fallback;
    };

    ctx.positiveNumber = function positiveNumber(value, fallback = 0) {
      const n = ctx.finiteNumber(value, fallback);
      return n > 0 ? n : fallback;
    };

    ctx.createEmptyLabyrinthUpgradeLevels = function createEmptyLabyrinthUpgradeLevels() {
      const result = {};
      for (const key of ctx.LABYRINTH_UPGRADE_KEYS) {
        result[key] = 0;
      }
      return result;
    };

    function clampLabyrinthUpgradeLevel(value, fallback = 0) {
      const maxLevel = Math.max(1, Math.floor(ctx.finiteNumber(ctx.LABYRINTH_STAT_UPGRADE_MAX_LEVEL, 12)));
      return Math.min(maxLevel, Math.max(0, Math.floor(ctx.finiteNumber(value, fallback))));
    }

    ctx.normalizeLabyrinthUpgradeLevels = function normalizeLabyrinthUpgradeLevels(raw) {
      const result = ctx.createEmptyLabyrinthUpgradeLevels();
      if (!raw || typeof raw !== "object") {
        return result;
      }
      for (const key of ctx.LABYRINTH_UPGRADE_KEYS) {
        result[key] = clampLabyrinthUpgradeLevel(raw[key], 0);
      }
      return result;
    };

    ctx.mergeLabyrinthUpgradeLevels = function mergeLabyrinthUpgradeLevels(base, override) {
      const result = ctx.normalizeLabyrinthUpgradeLevels(base);
      if (!override || typeof override !== "object") {
        return result;
      }
      for (const key of ctx.LABYRINTH_UPGRADE_KEYS) {
        if (Object.prototype.hasOwnProperty.call(override, key)) {
          result[key] = clampLabyrinthUpgradeLevel(override[key], result[key]);
        }
      }
      return result;
    };

    ctx.loadStoredLabyrinthUpgradeLevels = function loadStoredLabyrinthUpgradeLevels() {
      try {
        return ctx.normalizeLabyrinthUpgradeLevels(
          JSON.parse(ctx.storage.getItem(ctx.LABYRINTH_UPGRADE_LEVELS_STORAGE_KEY) || "null")
        );
      } catch (_error) {
        return ctx.createEmptyLabyrinthUpgradeLevels();
      }
    };

    ctx.saveLabyrinthUpgradeLevels = function saveLabyrinthUpgradeLevels(levels) {
      const normalized = ctx.normalizeLabyrinthUpgradeLevels(levels);
      try {
        ctx.storage.setItem(ctx.LABYRINTH_UPGRADE_LEVELS_STORAGE_KEY, JSON.stringify(normalized));
      } catch (_error) {
        // Ignore storage errors.
      }
      ctx.latestLabyrinthUpgradeLevels = normalized;
      return normalized;
    };

    ctx.readLabyrinthUpgradeLevelsFromState = function readLabyrinthUpgradeLevelsFromState(state) {
      const info = state?.characterInfo;
      if (!info || typeof info !== "object") {
        return null;
      }
      const result = {};
      let matched = 0;
      const assign = (key, value) => {
        if (!Number.isFinite(Number(value))) {
          return;
        }
        result[key] = clampLabyrinthUpgradeLevel(Number(value), 0);
        matched += 1;
      };
      assign(ctx.LABYRINTH_UPGRADE_KEY_SKILL_ACTION_SPEED, info.labyrinthSkillActionSpeedLevel);
      assign(ctx.LABYRINTH_UPGRADE_KEY_SKILLING_EFFICIENCY, info.labyrinthSkillingEfficiencyLevel);
      assign(ctx.LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS, info.labyrinthSkillingSuccessLevel);
      assign(ctx.LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS, info.labyrinthSkillingDoubleProgressLevel);
      assign(ctx.LABYRINTH_UPGRADE_KEY_COMBAT_DAMAGE, info.labyrinthCombatDamageLevel);
      assign(ctx.LABYRINTH_UPGRADE_KEY_ATTACK_SPEED, info.labyrinthAttackSpeedLevel);
      assign(ctx.LABYRINTH_UPGRADE_KEY_CAST_SPEED, info.labyrinthCastSpeedLevel);
      assign(ctx.LABYRINTH_UPGRADE_KEY_CRITICAL_RATE, info.labyrinthCriticalRateLevel);
      assign(ctx.LABYRINTH_UPGRADE_KEY_LABYRINTH_EXPERIENCE, info.labyrinthExperienceLevel);
      return matched > 0 ? result : null;
    };

    ctx.areLabyrinthUpgradeLevelsEqual = function areLabyrinthUpgradeLevelsEqual(left, right) {
      for (const key of ctx.LABYRINTH_UPGRADE_KEYS) {
        if (
          Math.max(0, Math.floor(ctx.finiteNumber(left?.[key], 0))) !==
          Math.max(0, Math.floor(ctx.finiteNumber(right?.[key], 0)))
        ) {
          return false;
        }
      }
      return true;
    };

    ctx.getLabyrinthUpgradeLevels = function getLabyrinthUpgradeLevels(_forceRefresh = false) {
      if (!ctx.latestLabyrinthUpgradeLevels) {
        ctx.latestLabyrinthUpgradeLevels = ctx.loadStoredLabyrinthUpgradeLevels();
      }
      const fromState = ctx.readLabyrinthUpgradeLevelsFromState(ctx.getGameState());
      const resolved = fromState
        ? ctx.mergeLabyrinthUpgradeLevels(ctx.latestLabyrinthUpgradeLevels, fromState)
        : ctx.latestLabyrinthUpgradeLevels;
      return ctx.areLabyrinthUpgradeLevelsEqual(resolved, ctx.latestLabyrinthUpgradeLevels)
        ? ctx.latestLabyrinthUpgradeLevels
        : ctx.saveLabyrinthUpgradeLevels(resolved);
    };

    ctx.syncVisibleLabyrinthUpgradeLevelsCache = function syncVisibleLabyrinthUpgradeLevelsCache() {
      if (!ctx.latestLabyrinthUpgradeLevels) {
        ctx.latestLabyrinthUpgradeLevels = ctx.loadStoredLabyrinthUpgradeLevels();
      }
      const fromState = ctx.readLabyrinthUpgradeLevelsFromState(ctx.getGameState());
      const resolved = fromState
        ? ctx.mergeLabyrinthUpgradeLevels(ctx.latestLabyrinthUpgradeLevels, fromState)
        : ctx.latestLabyrinthUpgradeLevels;
      if (!ctx.areLabyrinthUpgradeLevelsEqual(resolved, ctx.latestLabyrinthUpgradeLevels)) {
        return ctx.saveLabyrinthUpgradeLevels(resolved);
      }
      ctx.latestLabyrinthUpgradeLevels = ctx.normalizeLabyrinthUpgradeLevels(resolved);
      return ctx.latestLabyrinthUpgradeLevels;
    };

    ctx.getLabyrinthUpgradeLevel = function getLabyrinthUpgradeLevel(levels, upgradeKey) {
      return clampLabyrinthUpgradeLevel(levels?.[upgradeKey], 0);
    };

    // Local game client getUpgradeCost: skilling and combat stat upgrades use labyrinth tokens.
    // Each next level costs 40 × its level; maxed upgrades have no next purchase.
    ctx.getLabyrinthStatUpgradeTokenCost = function getLabyrinthStatUpgradeTokenCost(currentLevel) {
      if (
        !Number.isSafeInteger(currentLevel) ||
        currentLevel < 0 ||
        currentLevel >= ctx.LABYRINTH_STAT_UPGRADE_MAX_LEVEL
      )
        return null;
      return 40 * (currentLevel + 1);
    };

    ctx.getCombatUpgradeOptions = (labyrinthUpgradeLevels) =>
      ctx.COMBAT_STAT_UPGRADES.map(({ key, buff }) => {
        const level = ctx.getLabyrinthUpgradeLevel(labyrinthUpgradeLevels, key);
        return { key, buff, level, cost: ctx.getLabyrinthStatUpgradeTokenCost(level) };
      });

    ctx.resolveLabyrinthUpgradeLevels = function resolveLabyrinthUpgradeLevels(options = null) {
      if (options?.labyrinthUpgradeLevels && typeof options.labyrinthUpgradeLevels === "object") {
        return ctx.normalizeLabyrinthUpgradeLevels(options.labyrinthUpgradeLevels);
      }
      return ctx.getLabyrinthUpgradeLevels();
    };

    ctx.normalizeChance = function normalizeChance(value) {
      const n = ctx.finiteNumber(value, 0);
      if (n > 1 && n <= 100) {
        return ctx.clamp01(n / 100);
      }
      return ctx.clamp01(n);
    };

    ctx.nowIsoString = function nowIsoString(timestamp = Date.now()) {
      try {
        return new Date(timestamp).toISOString();
      } catch (_error) {
        return "";
      }
    };

    ctx.isLikelyGameState = function isLikelyGameState(state) {
      return Boolean(
        state &&
        typeof state === "object" &&
        (Object.prototype.hasOwnProperty.call(state, "characterLabyrinth") ||
          Object.prototype.hasOwnProperty.call(state, "combatUnit") ||
          Object.prototype.hasOwnProperty.call(state, "gameConn"))
      );
    };

    let cachedGamePage = null;
    let cachedGamePageFiberKey = "";
    let cachedInitClientDataCheckedAt = 0;
    const INIT_CLIENT_DATA_TTL_MS = 5000;

    if (typeof ctx.window?.addEventListener === "function" && typeof ctx.listen === "function") {
      ctx.listen(ctx.window, "storage", (event) => {
        if (!event || !event.key || event.key === "initClientData") {
          cachedInitClientDataCheckedAt = 0;
        }
      });
    }

    ctx.findGamePageInstanceFromFiber = function findGamePageInstanceFromFiber(rootFiber) {
      if (!rootFiber || typeof rootFiber !== "object") {
        return null;
      }
      const queue = [rootFiber];
      const visited = new Set();
      let steps = 0;
      for (let head = 0; head < queue.length && steps < 20000; head++) {
        const fiber = queue[head];
        if (!fiber || typeof fiber !== "object" || visited.has(fiber)) {
          continue;
        }
        visited.add(fiber);
        steps += 1;

        const stateNode = fiber.stateNode;
        if (ctx.isLikelyGameState(stateNode?.state)) {
          return stateNode;
        }

        if (fiber.child) {
          queue.push(fiber.child);
        }
        if (fiber.sibling) {
          queue.push(fiber.sibling);
        }
      }
      return null;
    };

    ctx.findGameStateFromFiber = function findGameStateFromFiber(rootFiber) {
      return ctx.findGamePageInstanceFromFiber(rootFiber)?.state || null;
    };

    ctx.getGamePageInstance = function getGamePageInstance() {
      let gamePage = cachedGamePage && cachedGamePage.isConnected ? cachedGamePage : null;
      if (!gamePage) {
        gamePage = document.querySelector('[class^="GamePage"]');
        cachedGamePage = gamePage || null;
        cachedGamePageFiberKey = "";
      }
      if (gamePage) {
        let reactKey = cachedGamePageFiberKey;
        if (!reactKey || !(reactKey in gamePage)) {
          reactKey = Object.keys(gamePage).find((key) => key.startsWith("__reactFiber$")) || "";
          cachedGamePageFiberKey = reactKey;
        }
        if (reactKey) {
          const fiberNode = gamePage[reactKey];
          const directInstance = fiberNode?.return?.stateNode || null;
          if (ctx.isLikelyGameState(directInstance?.state)) {
            return directInstance;
          }
        }
      }

      const rootElement = document.getElementById("root");
      let rootContainer = rootElement?._reactRootContainer || null;
      if (!rootContainer) {
        const fallbackRoot = Array.from(document.querySelectorAll("div")).find((el) =>
          Object.prototype.hasOwnProperty.call(el, "_reactRootContainer")
        );
        rootContainer = fallbackRoot?._reactRootContainer || null;
      }
      return ctx.findGamePageInstanceFromFiber(rootContainer?.current || null);
    };

    ctx.getGameState = function getGameState() {
      return ctx.getGamePageInstance()?.state || null;
    };

    ctx.getInitClientData = function getInitClientData() {
      const now = Date.now();
      if (ctx.cachedInitClientData && now - cachedInitClientDataCheckedAt < INIT_CLIENT_DATA_TTL_MS) {
        return ctx.cachedInitClientData;
      }
      const raw = ctx.storage.getItem("initClientData");
      if (!raw) {
        return null;
      }

      if (ctx.cachedInitClientData && ctx.cachedInitClientDataRaw === raw) {
        cachedInitClientDataCheckedAt = now;
        return ctx.cachedInitClientData;
      }

      const lz = typeof globalThis.MwiLabyrinthCompression !== "undefined" ? globalThis.MwiLabyrinthCompression : null;
      const parsers = [
        () => JSON.parse(raw),
        () => {
          if (!lz || typeof lz.decompressFromUTF16 !== "function") {
            return null;
          }
          const decompressed = lz.decompressFromUTF16(raw);
          return decompressed ? JSON.parse(decompressed) : null;
        },
        () => {
          if (!lz || typeof lz.decompressFromBase64 !== "function") {
            return null;
          }
          const decompressed = lz.decompressFromBase64(raw);
          return decompressed ? JSON.parse(decompressed) : null;
        }
      ];

      for (const parser of parsers) {
        try {
          const parsed = parser();
          if (parsed && typeof parsed === "object") {
            ctx.cachedInitClientData = parsed;
            ctx.cachedInitClientDataRaw = raw;
            cachedInitClientDataCheckedAt = now;
            return ctx.cachedInitClientData;
          }
        } catch (_error) {
          // Try next parser.
        }
      }

      console.error("[Lab Clear Rate] Failed to parse initClientData with all parsers.");
      return null;
    };

    ctx.isMapObject = function isMapObject(value) {
      return Boolean(value && (value instanceof Map || Object.prototype.toString.call(value) === "[object Map]"));
    };

    ctx.getContainerValue = function getContainerValue(container, key) {
      if (!container || key === undefined || key === null) {
        return undefined;
      }
      if (ctx.isMapObject(container)) {
        return container.get(key);
      }
      return container[key];
    };

    ctx.getContainerEntries = function getContainerEntries(container) {
      if (!container) {
        return [];
      }
      if (ctx.isMapObject(container)) {
        return Array.from(container.entries());
      }
      if (typeof container === "object") {
        return Object.entries(container);
      }
      return [];
    };

    ctx.deepCloneJson = function deepCloneJson(value) {
      if (value === null || value === undefined) {
        return value;
      }
      if (typeof structuredClone === "function") {
        return structuredClone(value);
      }
      try {
        return JSON.parse(JSON.stringify(value));
      } catch (_error) {
        return value;
      }
    };

    ctx.stableStringify = function stableStringify(value) {
      if (value === null || value === undefined) {
        return String(value);
      }
      const type = typeof value;
      if (type === "number" || type === "boolean") {
        return JSON.stringify(value);
      }
      if (type === "string") {
        return JSON.stringify(value);
      }
      if (Array.isArray(value)) {
        return `[${value.map((item) => ctx.stableStringify(item)).join(",")}]`;
      }
      if (ctx.isMapObject(value)) {
        const entries = Array.from(value.entries()).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
        return ctx.stableStringify(entries);
      }
      if (type === "object") {
        const keys = Object.keys(value).sort();
        const body = keys.map((key) => `${JSON.stringify(key)}:${ctx.stableStringify(value[key])}`).join(",");
        return `{${body}}`;
      }
      return JSON.stringify(String(value));
    };

    ctx.hashString = function hashString(text) {
      const source = String(text || "");
      let hash = 2166136261;
      for (let i = 0; i < source.length; i += 1) {
        hash ^= source.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      return (hash >>> 0).toString(36);
    };

    ctx.normalizeTriggerList = function normalizeTriggerList(rawList) {
      if (!Array.isArray(rawList)) {
        return [];
      }
      return rawList
        .slice(0, 4)
        .map((trigger) => ({
          dependencyHrid: String(trigger?.dependencyHrid || ""),
          conditionHrid: String(trigger?.conditionHrid || ""),
          comparatorHrid: String(trigger?.comparatorHrid || ""),
          value: ctx.finiteNumber(trigger?.value, 0)
        }))
        .filter((trigger) => trigger.dependencyHrid && trigger.conditionHrid && trigger.comparatorHrid);
    };

    ctx.skillHridToSkillId = function skillHridToSkillId(skillHrid) {
      if (!skillHrid || typeof skillHrid !== "string") {
        return "";
      }
      const parts = skillHrid.split("/");
      return parts[parts.length - 1] || "";
    };

    ctx.skillIdToActionTypeHrid = function skillIdToActionTypeHrid(skillId) {
      return skillId ? `/action_types/${skillId}` : "";
    };

    ctx.isGatheringSkillId = function isGatheringSkillId(skillId) {
      return skillId === "milking" || skillId === "foraging" || skillId === "woodcutting";
    };

    ctx.isGourmetSkillId = function isGourmetSkillId(skillId) {
      return skillId === "cooking" || skillId === "brewing";
    };

    ctx.isDoubleProgressBuffApplicable = function isDoubleProgressBuffApplicable(skillId, buffTypeHrid) {
      if (buffTypeHrid === "/buff_types/gathering") {
        return ctx.isGatheringSkillId(skillId);
      }
      return false;
    };

    ctx.sumBuffValue = function sumBuffValue(buffs, predicate) {
      let total = 0;
      for (const buff of buffs) {
        if (!buff || !predicate(buff)) {
          continue;
        }
        total += Number(buff.flatBoost || 0);
        total += Number(buff.flatBoostLevelBonus || 0);
        total += Number(buff.ratioBoost || 0);
        total += Number(buff.ratioBoostLevelBonus || 0);
      }
      return total;
    };

    ctx.getBuffAmount = function getBuffAmount(buff) {
      if (!buff) {
        return 0;
      }
      return (
        ctx.finiteNumber(buff.flatBoost, 0) +
        ctx.finiteNumber(buff.flatBoostLevelBonus, 0) +
        ctx.finiteNumber(buff.ratioBoost, 0) +
        ctx.finiteNumber(buff.ratioBoostLevelBonus, 0)
      );
    };

    ctx.createEmptySkillingMetrics = function createEmptySkillingMetrics() {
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
    };

    ctx.cloneSkillingMetrics = function cloneSkillingMetrics(metrics) {
      return {
        skillLevelBonus: ctx.finiteNumber(metrics?.skillLevelBonus, 0),
        efficiencyBonus: ctx.finiteNumber(metrics?.efficiencyBonus, 0),
        actionSpeedBonus: ctx.finiteNumber(metrics?.actionSpeedBonus, 0),
        successBonus: ctx.finiteNumber(metrics?.successBonus, 0),
        experienceBonus: ctx.finiteNumber(metrics?.experienceBonus, 0),
        genericExperienceBonus: ctx.finiteNumber(metrics?.genericExperienceBonus, 0),
        actionExperienceBonus: ctx.finiteNumber(metrics?.actionExperienceBonus, 0),
        skillingExperienceBonus: ctx.finiteNumber(metrics?.skillingExperienceBonus, 0),
        skillExperienceBonus: ctx.finiteNumber(metrics?.skillExperienceBonus, 0),
        crateDoubleProgressBonus: ctx.finiteNumber(metrics?.crateDoubleProgressBonus, 0),
        gatheringBonus: ctx.finiteNumber(metrics?.gatheringBonus, 0)
      };
    };

    ctx.addSkillingMetrics = function addSkillingMetrics(target, source) {
      if (!target || !source) {
        return target;
      }
      target.skillLevelBonus += ctx.finiteNumber(source.skillLevelBonus, 0);
      target.efficiencyBonus += ctx.finiteNumber(source.efficiencyBonus, 0);
      target.actionSpeedBonus += ctx.finiteNumber(source.actionSpeedBonus, 0);
      target.successBonus += ctx.finiteNumber(source.successBonus, 0);
      target.experienceBonus += ctx.finiteNumber(source.experienceBonus, 0);
      target.genericExperienceBonus += ctx.finiteNumber(source.genericExperienceBonus, 0);
      target.actionExperienceBonus += ctx.finiteNumber(source.actionExperienceBonus, 0);
      target.skillingExperienceBonus += ctx.finiteNumber(source.skillingExperienceBonus, 0);
      target.skillExperienceBonus += ctx.finiteNumber(source.skillExperienceBonus, 0);
      target.crateDoubleProgressBonus += ctx.finiteNumber(source.crateDoubleProgressBonus, 0);
      target.gatheringBonus += ctx.finiteNumber(source.gatheringBonus, 0);
      return target;
    };

    ctx.buildLabyrinthUpgradeSkillingMetrics = function buildLabyrinthUpgradeSkillingMetrics(levels) {
      const metrics = ctx.createEmptySkillingMetrics();
      metrics.actionSpeedBonus +=
        ctx.getLabyrinthUpgradeLevel(levels, ctx.LABYRINTH_UPGRADE_KEY_SKILL_ACTION_SPEED) *
        ctx.LABYRINTH_UPGRADE_STEP_RATIO;
      metrics.efficiencyBonus +=
        ctx.getLabyrinthUpgradeLevel(levels, ctx.LABYRINTH_UPGRADE_KEY_SKILLING_EFFICIENCY) *
        ctx.LABYRINTH_UPGRADE_STEP_RATIO;
      metrics.successBonus +=
        ctx.getLabyrinthUpgradeLevel(levels, ctx.LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS) *
        ctx.LABYRINTH_UPGRADE_SKILLING_SUCCESS_STEP_RATIO;
      metrics.crateDoubleProgressBonus +=
        ctx.getLabyrinthUpgradeLevel(levels, ctx.LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS) *
        ctx.LABYRINTH_UPGRADE_STEP_RATIO;
      return metrics;
    };

    ctx.getLabyrinthUpgradeExperienceBonus = function getLabyrinthUpgradeExperienceBonus(levels) {
      return (
        ctx.getLabyrinthUpgradeLevel(levels, ctx.LABYRINTH_UPGRADE_KEY_LABYRINTH_EXPERIENCE) *
        ctx.LABYRINTH_UPGRADE_STEP_RATIO
      );
    };

    ctx.subtractSkillingMetrics = function subtractSkillingMetrics(target, source) {
      if (!target || !source) {
        return target;
      }
      target.skillLevelBonus -= ctx.finiteNumber(source.skillLevelBonus, 0);
      target.efficiencyBonus -= ctx.finiteNumber(source.efficiencyBonus, 0);
      target.actionSpeedBonus -= ctx.finiteNumber(source.actionSpeedBonus, 0);
      target.successBonus -= ctx.finiteNumber(source.successBonus, 0);
      target.experienceBonus -= ctx.finiteNumber(source.experienceBonus, 0);
      target.genericExperienceBonus -= ctx.finiteNumber(source.genericExperienceBonus, 0);
      target.actionExperienceBonus -= ctx.finiteNumber(source.actionExperienceBonus, 0);
      target.skillingExperienceBonus -= ctx.finiteNumber(source.skillingExperienceBonus, 0);
      target.skillExperienceBonus -= ctx.finiteNumber(source.skillExperienceBonus, 0);
      target.crateDoubleProgressBonus -= ctx.finiteNumber(source.crateDoubleProgressBonus, 0);
      target.gatheringBonus -= ctx.finiteNumber(source.gatheringBonus, 0);
      return target;
    };

    ctx.getSkillingBuffMetrics = function getSkillingBuffMetrics(skillId, buffs) {
      const metrics = ctx.createEmptySkillingMetrics();
      const skillLevelType = `/buff_types/${skillId}_level`;
      const skillSuccessType = `/buff_types/${skillId}_success`;
      const skillExperienceType = `/buff_types/${skillId}_experience`;
      for (const buff of Array.isArray(buffs) ? buffs : []) {
        if (!buff?.typeHrid) {
          continue;
        }
        const amount = ctx.getBuffAmount(buff);
        if (!Number.isFinite(amount) || amount === 0) {
          continue;
        }

        if (buff.typeHrid === skillLevelType) {
          metrics.skillLevelBonus += amount;
        } else if (buff.typeHrid === "/buff_types/efficiency") {
          metrics.efficiencyBonus += amount;
        } else if (buff.typeHrid === "/buff_types/action_speed") {
          metrics.actionSpeedBonus += amount;
        } else if (buff.typeHrid === "/buff_types/labyrinth_double_progress") {
          metrics.crateDoubleProgressBonus += amount;
        } else if (buff.typeHrid === "/buff_types/experience" || buff.typeHrid === "/buff_types/wisdom") {
          metrics.experienceBonus += amount;
          metrics.genericExperienceBonus += amount;
        } else if (buff.typeHrid === "/buff_types/action_experience") {
          metrics.experienceBonus += amount;
          metrics.actionExperienceBonus += amount;
        } else if (buff.typeHrid === "/buff_types/skilling_experience") {
          metrics.experienceBonus += amount;
          metrics.skillingExperienceBonus += amount;
        } else if (buff.typeHrid === skillExperienceType) {
          metrics.experienceBonus += amount;
          metrics.skillExperienceBonus += amount;
        } else if (ctx.isDoubleProgressBuffApplicable(skillId, buff.typeHrid)) {
          metrics.gatheringBonus += amount;
        } else if (buff.typeHrid === "/buff_types/success_rate" || buff.typeHrid === skillSuccessType) {
          metrics.successBonus += amount;
        }
      }

      return metrics;
    };

    ctx.getSkillingActionMetricsFromState = function getSkillingActionMetricsFromState(
      state,
      skillId,
      actionTypeHrid,
      stateKey
    ) {
      const actionTypeBuffs = state?.[stateKey];
      const buffs = actionTypeBuffs?.[actionTypeHrid];
      return ctx.getSkillingBuffMetrics(skillId, Array.isArray(buffs) ? buffs : []);
    };

    ctx.getSkillingGlobalMetrics = function getSkillingGlobalMetrics(state, skillId, actionTypeHrid, options = {}) {
      const includePersonalBuffs = !(options && options.includePersonalBuffs === false);
      const equipmentMetrics = ctx.getSkillingActionMetricsFromState(
        state,
        skillId,
        actionTypeHrid,
        "equipmentActionTypeBuffsDict"
      );
      const hasTotalBuffs = Array.isArray(state?.skillingActionTypeBuffsDict?.[actionTypeHrid]);
      if (!hasTotalBuffs) {
        const fallbackGlobalMetrics = ctx.createEmptySkillingMetrics();
        const fallbackGlobalStateKeys = [
          "communityActionTypeBuffsDict",
          "houseActionTypeBuffsDict",
          "guildActionTypeBuffsDict",
          "achievementActionTypeBuffsDict",
          "mooPassActionTypeBuffsDict"
        ];
        if (includePersonalBuffs) {
          fallbackGlobalStateKeys.unshift("personalActionTypeBuffsDict");
        }
        for (const stateKey of fallbackGlobalStateKeys) {
          ctx.addSkillingMetrics(
            fallbackGlobalMetrics,
            ctx.getSkillingActionMetricsFromState(state, skillId, actionTypeHrid, stateKey)
          );
        }
        return {
          equipmentMetrics,
          globalMetrics: fallbackGlobalMetrics
        };
      }

      const totalMetrics = ctx.getSkillingActionMetricsFromState(
        state,
        skillId,
        actionTypeHrid,
        "skillingActionTypeBuffsDict"
      );
      const consumableMetrics = ctx.getSkillingActionMetricsFromState(
        state,
        skillId,
        actionTypeHrid,
        "consumableActionTypeBuffsDict"
      );
      const globalMetrics = ctx.cloneSkillingMetrics(totalMetrics);
      ctx.subtractSkillingMetrics(globalMetrics, equipmentMetrics);
      ctx.subtractSkillingMetrics(globalMetrics, consumableMetrics);
      if (!includePersonalBuffs) {
        const personalMetrics = ctx.getSkillingActionMetricsFromState(
          state,
          skillId,
          actionTypeHrid,
          "personalActionTypeBuffsDict"
        );
        ctx.subtractSkillingMetrics(globalMetrics, personalMetrics);
      }

      return {
        equipmentMetrics,
        globalMetrics
      };
    };

    ctx.hasMeaningfulSkillingMetrics = function hasMeaningfulSkillingMetrics(metrics) {
      const epsilon = 1e-9;
      return (
        Math.abs(ctx.finiteNumber(metrics?.skillLevelBonus, 0)) > epsilon ||
        Math.abs(ctx.finiteNumber(metrics?.efficiencyBonus, 0)) > epsilon ||
        Math.abs(ctx.finiteNumber(metrics?.actionSpeedBonus, 0)) > epsilon ||
        Math.abs(ctx.finiteNumber(metrics?.successBonus, 0)) > epsilon ||
        Math.abs(ctx.finiteNumber(metrics?.experienceBonus, 0)) > epsilon ||
        Math.abs(ctx.finiteNumber(metrics?.genericExperienceBonus, 0)) > epsilon ||
        Math.abs(ctx.finiteNumber(metrics?.actionExperienceBonus, 0)) > epsilon ||
        Math.abs(ctx.finiteNumber(metrics?.skillingExperienceBonus, 0)) > epsilon ||
        Math.abs(ctx.finiteNumber(metrics?.skillExperienceBonus, 0)) > epsilon ||
        Math.abs(ctx.finiteNumber(metrics?.crateDoubleProgressBonus, 0)) > epsilon ||
        Math.abs(ctx.finiteNumber(metrics?.gatheringBonus, 0)) > epsilon
      );
    };

    ctx.buildLabyrinthCalcDoneMessage = function buildLabyrinthCalcDoneMessage(_state, _flatRooms, _targetIndexes) {
      return ctx.t("calcDone");
    };

    ctx.getSkillLevel = function getSkillLevel(skillMap, skillHrid) {
      if (!skillMap) {
        return 0;
      }
      if (ctx.isMapObject(skillMap)) {
        return Number(skillMap.get(skillHrid)?.level || 0);
      }
      return Number(skillMap[skillHrid]?.level || 0);
    };

    ctx.getCrateBuffs = function getCrateBuffs(initClientData, teaCrateItemHrid) {
      if (!initClientData || !teaCrateItemHrid) {
        return [];
      }
      const map = initClientData.labyrinthCrateDetailMap || {};
      const buffs = map[teaCrateItemHrid];
      return Array.isArray(buffs) ? buffs : [];
    };

    ctx.normalizeCombatBuffEntry = function normalizeCombatBuffEntry(buff) {
      if (!buff?.typeHrid) {
        return null;
      }
      return {
        uniqueHrid: String(buff.uniqueHrid || ""),
        typeHrid: String(buff.typeHrid || ""),
        ratioBoost: ctx.finiteNumber(buff.ratioBoost, 0),
        ratioBoostLevelBonus: ctx.finiteNumber(buff.ratioBoostLevelBonus, 0),
        flatBoost: ctx.finiteNumber(buff.flatBoost, 0),
        flatBoostLevelBonus: ctx.finiteNumber(buff.flatBoostLevelBonus, 0),
        startTime: String(buff.startTime || "0001-01-01T00:00:00Z"),
        duration: Math.max(0, ctx.finiteNumber(buff.duration, 0))
      };
    };

    ctx.buildSimulatorLabyrinthUpgrades = function buildSimulatorLabyrinthUpgrades(levels) {
      return {
        ...Object.fromEntries(
          ctx.COMBAT_STAT_UPGRADES.map(({ key, buff }) => [buff, ctx.getLabyrinthUpgradeLevel(levels, key)])
        ),
        "/buff_uniques/labyrinth_upgrade_experience": ctx.getLabyrinthUpgradeLevel(
          levels,
          ctx.LABYRINTH_UPGRADE_KEY_LABYRINTH_EXPERIENCE
        )
      };
    };

    ctx.buildSimulatorLabyrinthImportLevels = function buildSimulatorLabyrinthImportLevels(upgrades) {
      const result = {};
      for (const [hrid, key] of [
        ["/buff_uniques/labyrinth_upgrade_attack_speed", "labyrinthAttackSpeedLevel"],
        ["/buff_uniques/labyrinth_upgrade_cast_speed", "labyrinthCastSpeedLevel"],
        ["/buff_uniques/labyrinth_upgrade_combat_damage", "labyrinthCombatDamageLevel"],
        ["/buff_uniques/labyrinth_upgrade_critical_rate", "labyrinthCriticalRateLevel"],
        ["/buff_uniques/labyrinth_upgrade_experience", "labyrinthExperienceLevel"]
      ]) {
        result[key] = upgrades?.[hrid] || 0;
      }
      return result;
    };

    ctx.appendNormalizedCombatBuffs = function appendNormalizedCombatBuffs(target, seen, rawBuffs) {
      if (!Array.isArray(rawBuffs)) {
        return target;
      }
      const dedupeSet = seen instanceof Set ? seen : new Set();
      for (const buff of rawBuffs) {
        const normalized = ctx.normalizeCombatBuffEntry(buff);
        if (!normalized || !normalized.typeHrid) {
          continue;
        }
        const dedupeKey = [
          normalized.typeHrid,
          normalized.ratioBoost,
          normalized.ratioBoostLevelBonus,
          normalized.flatBoost,
          normalized.flatBoostLevelBonus,
          normalized.duration
        ].join("|");
        if (dedupeSet.has(dedupeKey)) {
          continue;
        }
        dedupeSet.add(dedupeKey);
        target.push(normalized);
      }
      return target;
    };

    ctx.getActiveGuildCombatShrineLevels = function getActiveGuildCombatShrineLevels(state) {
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
        const owned = Math.max(0, Math.floor(ctx.finiteNumber(activeBuffs?.[hrid]?.level, 0)));
        if (!buildingDict) return owned;
        const cap = Math.max(0, Math.floor(ctx.finiteNumber(buildingDict[shrineHrid], 0)));
        return Math.min(owned, cap);
      };
      return {
        "/guild_buffs/force_combat": readLevel("/guild_buffs/force_combat", "/guild_shrines/force"),
        "/guild_buffs/rarity_combat": readLevel("/guild_buffs/rarity_combat", "/guild_shrines/rarity"),
        "/guild_buffs/scholar_combat": readLevel("/guild_buffs/scholar_combat", "/guild_shrines/scholar"),
        "/guild_buffs/spirit_combat": readLevel("/guild_buffs/spirit_combat", "/guild_shrines/spirit"),
        "/guild_buffs/tempo_combat": readLevel("/guild_buffs/tempo_combat", "/guild_shrines/tempo")
      };
    };

    ctx.getActiveCombatCommunityBuffs = function getActiveCombatCommunityBuffs(state) {
      let comExp = 0;
      const recordComExp = (lv) => {
        const n = Math.round(ctx.finiteNumber(lv, 0));
        if (n > comExp) comExp = Math.min(20, Math.max(0, n));
      };
      const now = Date.now();
      const rawBuffs = state?.communityBuffs;
      if (rawBuffs) {
        const entries = Array.isArray(rawBuffs)
          ? rawBuffs.map((v) => [v?.hrid || v?.typeHrid || "", v])
          : ctx.getContainerEntries(rawBuffs);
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
      if (
        comExp === 0 &&
        state?.communityActionTypeBuffsDict &&
        typeof state.communityActionTypeBuffsDict === "object"
      ) {
        const combatBuffs = state.communityActionTypeBuffsDict["/action_types/combat"];
        const lists = Array.isArray(combatBuffs)
          ? [combatBuffs]
          : Object.values(state.communityActionTypeBuffsDict).filter(Array.isArray);
        for (const list of lists) {
          for (const b of list) {
            if (!b || typeof b !== "object") continue;
            if (b.uniqueHrid !== "/buff_uniques/experience_community_buff" && b.typeHrid !== "/buff_types/wisdom") {
              continue;
            }
            if (Number(b.level) > 0) {
              recordComExp(b.level);
            } else {
              const boost = ctx.finiteNumber(b.flatBoost, 0) + ctx.finiteNumber(b.ratioBoost, 0);
              if (boost >= 0.2 - 1e-4) {
                recordComExp(Math.round((boost - 0.2) / 0.005) + 1);
              }
            }
          }
        }
      }

      let mooPass = null;
      const mpDict = state?.mooPassActionTypeBuffsDict;
      if (mpDict && typeof mpDict === "object") {
        const vals = Object.values(mpDict);
        mooPass = vals.some((list) => Array.isArray(list) && list.length > 0);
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
      return {
        mooPass: Boolean(mooPass),
        comExp
      };
    };

    ctx.isLabyrinthRunActiveForCrateSelection = function isLabyrinthRunActiveForCrateSelection(state) {
      if (!state?.characterLabyrinth) {
        return false;
      }
      const labyrinth = state.characterLabyrinth;
      if (Array.isArray(labyrinth.roomData) && labyrinth.roomData.length > 0) {
        return true;
      }
      const path = ctx.parseLabyrinthPathData(labyrinth.pathData);
      if (Array.isArray(path) && path.length > 0) {
        return true;
      }
      if (state.labyrinthRoomProgress) {
        return true;
      }
      return Array.isArray(state.labyrinthBattleMonsters) && state.labyrinthBattleMonsters.length > 0;
    };

    ctx.getLabyrinthCrateSelection = function getLabyrinthCrateSelection(state) {
      const labyrinth = state?.characterLabyrinth || {};
      const setting = state?.characterSetting || {};
      const fromLabyrinth = {
        teaCrateItemHrid: String(labyrinth?.teaCrateItemHrid || ""),
        coffeeCrateItemHrid: String(labyrinth?.coffeeCrateItemHrid || ""),
        foodCrateItemHrid: String(labyrinth?.foodCrateItemHrid || ""),
        source: "labyrinth"
      };
      const runActive = ctx.isLabyrinthRunActiveForCrateSelection(state);
      const hasSettingCrateKeys =
        Object.prototype.hasOwnProperty.call(setting, "labyrinthTeaCrateHrid") ||
        Object.prototype.hasOwnProperty.call(setting, "labyrinthCoffeeCrateHrid") ||
        Object.prototype.hasOwnProperty.call(setting, "labyrinthFoodCrateHrid");
      if (!runActive && hasSettingCrateKeys) {
        return {
          teaCrateItemHrid: String(setting?.labyrinthTeaCrateHrid || ""),
          coffeeCrateItemHrid: String(setting?.labyrinthCoffeeCrateHrid || ""),
          foodCrateItemHrid: String(setting?.labyrinthFoodCrateHrid || ""),
          source: "setting"
        };
      }
      return fromLabyrinth;
    };

    ctx.getCombatCrateBuffs = function getCombatCrateBuffs(state, initClientData) {
      const crateSelection = ctx.getLabyrinthCrateSelection(state);
      const teaCrateItemHrid = String(crateSelection?.teaCrateItemHrid || "");
      const coffeeCrateItemHrid = String(crateSelection?.coffeeCrateItemHrid || "");
      const foodCrateItemHrid = String(crateSelection?.foodCrateItemHrid || "");
      const combatCrateItemHrids = [];
      if (coffeeCrateItemHrid) {
        combatCrateItemHrids.push(coffeeCrateItemHrid);
      }
      if (foodCrateItemHrid) {
        combatCrateItemHrids.push(foodCrateItemHrid);
      }
      // Compatibility fallback: old states may only expose one crate field.
      if (!combatCrateItemHrids.length && teaCrateItemHrid) {
        if (teaCrateItemHrid.includes("coffee_crate") || teaCrateItemHrid.includes("food_crate")) {
          combatCrateItemHrids.push(teaCrateItemHrid);
        }
      }

      const combatBuffs = [];
      const seen = new Set();
      for (const itemHrid of combatCrateItemHrids) {
        const crateBuffs = ctx.getCrateBuffs(initClientData, itemHrid);
        ctx.appendNormalizedCombatBuffs(combatBuffs, seen, crateBuffs);
      }
      const combatCrateSignature = combatCrateItemHrids.join("+");
      return {
        teaCrateItemHrid,
        coffeeCrateItemHrid,
        foodCrateItemHrid,
        combatCrateItemHrids,
        combatCrateSignature,
        combatBuffs
      };
    };
  };
})(globalThis);
