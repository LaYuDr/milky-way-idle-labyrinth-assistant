// 唯一权威 React 状态读取器与 initClientData 解压/裁剪服务：
// - 取代原先 planner-game-reader.js + game-data.js 双份 Fiber 遍历；
// - 具备 DOM 引用缓存 + 非游戏态短时负缓存，消除频繁全文档 querySelectorAll("div")；
// - 提供 buildCombatGameDataSubset() 将数 MB initClientData 精准裁剪为战斗 Worker 必需表，降内存 70%+。

import { decompressFromUTF16, decompressFromBase64 } from "../core/lz-decompress.js";

const INIT_CLIENT_DATA_TTL_MS = 60000;
const NEGATIVE_FIBER_TTL_MS = 1000;

export function isLikelyGameState(state) {
  return Boolean(
    state &&
    typeof state === "object" &&
    (Object.prototype.hasOwnProperty.call(state, "characterLabyrinth") ||
      Object.prototype.hasOwnProperty.call(state, "combatUnit") ||
      Object.prototype.hasOwnProperty.call(state, "gameConn"))
  );
}

export function findGamePageInstanceFromFiber(rootFiber, maxSteps = 25000) {
  if (!rootFiber || typeof rootFiber !== "object") return null;
  const queue = [rootFiber];
  const visited = new Set();
  let steps = 0;
  for (let head = 0; head < queue.length && steps < maxSteps; head += 1) {
    const fiber = queue[head];
    if (!fiber || typeof fiber !== "object" || visited.has(fiber)) continue;
    visited.add(fiber);
    steps += 1;
    const stateNode = fiber.stateNode;
    if (isLikelyGameState(stateNode?.state)) return stateNode;
    if (fiber.child) queue.push(fiber.child);
    if (fiber.sibling) queue.push(fiber.sibling);
  }
  return null;
}

export function parseInitClientDataRaw(raw) {
  if (!raw || typeof raw !== "string") return null;
  if (raw.charCodeAt(0) === 123) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      /* 尝试下一种解码方式 */
    }
  }
  const decompressors = [decompressFromUTF16, decompressFromBase64];
  for (let i = 0; i < decompressors.length; i += 1) {
    try {
      const text = decompressors[i](raw);
      const parsed = text ? JSON.parse(text) : null;
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      /* 尝试下一种解码方式 */
    }
  }
  return null;
}

// 将完整游戏 initClientData 裁剪为战斗模拟 Worker 所需的最小字典（大幅降低多核结构化克隆与内存占用）
const LAB_MONSTER_HRIDS = new Set([
  "/monsters/shadow_archer",
  "/monsters/pyre_hunter",
  "/monsters/frost_sniper",
  "/monsters/siren",
  "/monsters/salamander",
  "/monsters/dryad",
  "/monsters/giant_scorpion",
  "/monsters/giant_mantis",
  "/monsters/cyclops",
  "/monsters/mimic"
]);

export function buildCombatGameDataSubset(initClientData) {
  if (!initClientData || typeof initClientData !== "object") return null;
  const src = initClientData.maps || initClientData;
  const equipmentItems = {};
  if (src.itemDetailMap && typeof src.itemDetailMap === "object") {
    for (const [hrid, item] of Object.entries(src.itemDetailMap)) {
      if (item && item.equipmentDetail) {
        equipmentItems[hrid] = { hrid: item.hrid || hrid, equipmentDetail: item.equipmentDetail };
      }
    }
  }
  const combatMonsterDetailMap = {};
  if (src.combatMonsterDetailMap && typeof src.combatMonsterDetailMap === "object") {
    for (const hrid of LAB_MONSTER_HRIDS) {
      if (src.combatMonsterDetailMap[hrid]) {
        combatMonsterDetailMap[hrid] = src.combatMonsterDetailMap[hrid];
      }
    }
  }
  const subset = {
    itemDetailMap: equipmentItems,
    abilityDetailMap: src.abilityDetailMap || {},
    combatMonsterDetailMap,
    enhancementLevelTotalBonusMultiplierTable: src.enhancementLevelTotalBonusMultiplierTable || [],
    abilitySlotsLevelRequirementList: src.abilitySlotsLevelRequirementList || [0, 1, 1, 20, 50, 90],
    talismanInfo: src.talismanInfo || null,
    talismanModifierDetailMap: src.talismanModifierDetailMap || {},
    combatTriggerConditionDetailMap: src.combatTriggerConditionDetailMap || {},
    achievementDetailMap: src.achievementDetailMap || null,
    achievementTierDetailMap: src.achievementTierDetailMap || null
  };
  if (typeof src.testRules === "boolean") subset.testRules = src.testRules;
  if (src.testServer === true) subset.testServer = true;
  return subset;
}

export function createStateReader({
  doc = globalThis.document,
  win = globalThis.window || globalThis,
  storage = null
} = {}) {
  let cachedGamePage = null;
  let cachedGamePageFiberKey = "";
  let cachedFallbackInstance = null;
  let cachedFallbackRoot = null;
  let lastNegativeAt = 0;

  let cachedInitRaw = "";
  let cachedInitData = null;
  let cachedCombatSubset = null;
  let cachedInitCheckedAt = 0;

  const onStorage = (event) => {
    if (!event || !event.key || event.key === "initClientData") {
      cachedInitCheckedAt = 0;
    }
  };
  win?.addEventListener?.("storage", onStorage);

  function getGamePageInstance() {
    if (!doc) return null;
    if (cachedGamePage && cachedGamePage.isConnected) {
      let reactKey = cachedGamePageFiberKey;
      if (!reactKey || !(reactKey in cachedGamePage)) {
        reactKey = Object.keys(cachedGamePage).find((key) => key.startsWith("__reactFiber$")) || "";
        cachedGamePageFiberKey = reactKey;
      }
      if (reactKey) {
        const directInstance = cachedGamePage[reactKey]?.return?.stateNode || null;
        if (isLikelyGameState(directInstance?.state)) {
          lastNegativeAt = 0;
          return directInstance;
        }
      }
    } else {
      cachedGamePage = null;
      cachedGamePageFiberKey = "";
    }

    if (
      cachedFallbackInstance &&
      isLikelyGameState(cachedFallbackInstance.state) &&
      (!cachedFallbackRoot || cachedFallbackRoot.isConnected !== false)
    ) {
      lastNegativeAt = 0;
      return cachedFallbackInstance;
    }
    cachedFallbackInstance = null;
    cachedFallbackRoot = null;

    if (!cachedGamePage) {
      const gamePage = doc.querySelector?.('[class^="GamePage"]') || null;
      if (gamePage) {
        cachedGamePage = gamePage;
        const reactKey = Object.keys(gamePage).find((key) => key.startsWith("__reactFiber$")) || "";
        cachedGamePageFiberKey = reactKey;
        if (reactKey) {
          const directInstance = gamePage[reactKey]?.return?.stateNode || null;
          if (isLikelyGameState(directInstance?.state)) {
            lastNegativeAt = 0;
            return directInstance;
          }
        }
      }
    }

    const now = Date.now();
    if (lastNegativeAt && now - lastNegativeAt < NEGATIVE_FIBER_TTL_MS) {
      return null;
    }

    const rootElement = doc.getElementById?.("root");
    let rootNode = rootElement || null;
    let rootContainer = rootElement?._reactRootContainer || null;
    if (!rootContainer && typeof doc.querySelectorAll === "function") {
      const divs = doc.querySelectorAll("div");
      for (let i = 0; i < divs.length; i += 1) {
        if (Object.prototype.hasOwnProperty.call(divs[i], "_reactRootContainer")) {
          rootNode = divs[i];
          rootContainer = divs[i]._reactRootContainer;
          break;
        }
      }
    }
    const found = findGamePageInstanceFromFiber(rootContainer?.current || null);
    if (!found) {
      lastNegativeAt = now;
    } else {
      lastNegativeAt = 0;
      cachedFallbackInstance = found;
      cachedFallbackRoot = rootNode;
    }
    return found;
  }

  function peekGameState() {
    if (cachedGamePage && cachedGamePage.isConnected && cachedGamePageFiberKey) {
      const directInstance = cachedGamePage[cachedGamePageFiberKey]?.return?.stateNode || null;
      if (isLikelyGameState(directInstance?.state)) return directInstance.state;
    }
    if (
      cachedFallbackInstance &&
      isLikelyGameState(cachedFallbackInstance.state) &&
      (!cachedFallbackRoot || cachedFallbackRoot.isConnected !== false)
    ) {
      return cachedFallbackInstance.state;
    }
    return null;
  }

  function getGameState() {
    return getGamePageInstance()?.state || null;
  }

  function getInitClientDataRaw() {
    try {
      if (storage?.rawGet) return storage.rawGet("initClientData");
      return win?.localStorage?.getItem("initClientData") ?? null;
    } catch {
      return null;
    }
  }

  function getInitClientData() {
    const now = Date.now();
    if (cachedInitData && now - cachedInitCheckedAt < INIT_CLIENT_DATA_TTL_MS) {
      return cachedInitData;
    }
    const raw = getInitClientDataRaw();
    if (!raw) return null;
    if (cachedInitData && cachedInitRaw === raw) {
      cachedInitCheckedAt = now;
      return cachedInitData;
    }
    const parsed = parseInitClientDataRaw(raw);
    if (parsed) {
      cachedInitData = parsed;
      cachedInitRaw = raw;
      cachedCombatSubset = null;
      cachedInitCheckedAt = now;
      return cachedInitData;
    }
    return null;
  }

  function getCombatGameDataSubset(overrideInitData = null) {
    if (overrideInitData && overrideInitData !== cachedInitData) {
      return buildCombatGameDataSubset(overrideInitData);
    }
    const data = getInitClientData();
    if (!data) return null;
    if (!cachedCombatSubset) {
      cachedCombatSubset = buildCombatGameDataSubset(data);
    }
    return cachedCombatSubset;
  }

  function getCachedInitClientDataRaw() {
    return cachedInitRaw;
  }

  function setOverrideInitClientData(data, raw = "") {
    cachedInitData = data;
    cachedInitRaw = raw;
    cachedCombatSubset = null;
    cachedInitCheckedAt = Date.now();
  }

  function invalidate() {
    cachedGamePage = null;
    cachedGamePageFiberKey = "";
    cachedFallbackInstance = null;
    cachedFallbackRoot = null;
    lastNegativeAt = 0;
    cachedInitCheckedAt = 0;
  }

  function destroy() {
    win?.removeEventListener?.("storage", onStorage);
    invalidate();
    cachedInitData = null;
    cachedInitRaw = "";
    cachedCombatSubset = null;
  }

  return Object.freeze({
    getGamePageInstance,
    getGameState,
    peekGameState,
    getInitClientData,
    getCombatGameDataSubset,
    getCachedInitClientDataRaw,
    setOverrideInitClientData,
    invalidate,
    destroy
  });
}
