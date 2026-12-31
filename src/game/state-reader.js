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

function isLiveGamePageInstance(instance) {
  return Boolean(instance && instance._isMounted !== false && isLikelyGameState(instance.state));
}

function findGamePageInstanceFromAncestor(fiber, maxDepth = 16) {
  let cursor = fiber;
  for (let depth = 0; cursor && typeof cursor === "object" && depth < maxDepth; depth += 1) {
    if (isLiveGamePageInstance(cursor.stateNode)) return cursor.stateNode;
    cursor = cursor.return;
  }
  return null;
}

function findConnectedHostNode(componentFiber, maxSteps = 256) {
  if (!componentFiber?.child || typeof componentFiber.child !== "object") return null;
  const queue = [componentFiber.child];
  const visited = new Set();
  let steps = 0;
  for (let head = 0; head < queue.length && steps < maxSteps; head += 1) {
    const fiber = queue[head];
    if (!fiber || typeof fiber !== "object" || visited.has(fiber)) continue;
    visited.add(fiber);
    steps += 1;
    const node = fiber.stateNode;
    if (node && node.nodeType === 1 && node.isConnected === true) return node;
    if (fiber.child) queue.push(fiber.child);
    if (fiber.sibling) queue.push(fiber.sibling);
  }
  return null;
}

function findGamePageEntryFromFiber(rootFiber, maxSteps = 25000) {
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
    if (isLiveGamePageInstance(stateNode)) {
      return { instance: stateNode, hostNode: findConnectedHostNode(fiber) };
    }
    if (fiber.child) queue.push(fiber.child);
    if (fiber.sibling) queue.push(fiber.sibling);
  }
  return null;
}

export function findGamePageInstanceFromFiber(rootFiber, maxSteps = 25000) {
  return findGamePageEntryFromFiber(rootFiber, maxSteps)?.instance || null;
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
  let cachedFallbackHostNode = null;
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

  function resolveDirectGamePage(el) {
    if (!el || !el.isConnected) return null;
    let reactKey = el === cachedGamePage ? cachedGamePageFiberKey : "";
    if (!reactKey || !(reactKey in el)) {
      reactKey = Object.keys(el).find((key) => key.startsWith("__reactFiber$")) || "";
    }
    if (!reactKey) return null;
    const directInstance = findGamePageInstanceFromAncestor(el[reactKey]);
    if (!directInstance) return null;
    cachedGamePage = el;
    cachedGamePageFiberKey = reactKey;
    cachedFallbackInstance = null;
    cachedFallbackHostNode = null;
    return directInstance;
  }

  function getGamePageInstance() {
    if (!doc) return null;
    if (cachedGamePage) {
      const direct = resolveDirectGamePage(cachedGamePage);
      if (direct) {
        lastNegativeAt = 0;
        return direct;
      }
      cachedGamePage = null;
      cachedGamePageFiberKey = "";
    }

    const gamePage =
      doc.querySelector?.('[class*="GamePage_gamePage"]') || doc.querySelector?.('[class^="GamePage"]') || null;
    if (gamePage) {
      const direct = resolveDirectGamePage(gamePage);
      if (direct) {
        lastNegativeAt = 0;
        return direct;
      }
    }

    // 仅当回退实例仍处于已挂载状态且其自身渲染出的宿主 DOM 节点仍在文档中时才允许复用（禁止凭永不断开的 #root 粘滞旧角色）
    if (isLiveGamePageInstance(cachedFallbackInstance) && cachedFallbackHostNode?.isConnected === true) {
      lastNegativeAt = 0;
      return cachedFallbackInstance;
    }
    cachedFallbackInstance = null;
    cachedFallbackHostNode = null;

    const now = Date.now();
    if (lastNegativeAt && now - lastNegativeAt < NEGATIVE_FIBER_TTL_MS) {
      return null;
    }

    const rootElement = doc.getElementById?.("root");
    let rootContainer = rootElement?._reactRootContainer || null;
    if (!rootContainer && typeof doc.querySelectorAll === "function") {
      const divs = doc.querySelectorAll("div");
      for (let i = 0; i < divs.length; i += 1) {
        if (Object.prototype.hasOwnProperty.call(divs[i], "_reactRootContainer")) {
          rootContainer = divs[i]._reactRootContainer;
          break;
        }
      }
    }
    const found = findGamePageEntryFromFiber(rootContainer?.current || null);
    if (!found) {
      lastNegativeAt = now;
      return null;
    }
    lastNegativeAt = 0;
    if (found.hostNode?.isConnected === true) {
      cachedFallbackInstance = found.instance;
      cachedFallbackHostNode = found.hostNode;
    }
    return found.instance;
  }

  function peekGameState() {
    if (cachedGamePage && cachedGamePage.isConnected) {
      const direct = resolveDirectGamePage(cachedGamePage);
      if (direct) return direct.state;
      cachedGamePage = null;
      cachedGamePageFiberKey = "";
    }
    if (isLiveGamePageInstance(cachedFallbackInstance) && cachedFallbackHostNode?.isConnected === true) {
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
    cachedFallbackHostNode = null;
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
