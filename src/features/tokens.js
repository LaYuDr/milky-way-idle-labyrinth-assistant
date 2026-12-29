// 迷宫代币商店规划模块（合并 tokens/model + tokens/store + calculator/tokens）：
// - 复用 src/core/idb-client.js，保持原库名 "mwi-labyrinth:tokens:v1" 与方案键兼容；
// - 移除旧大面板死代码（preferences/forecast/summary/planText/planCsv/historyCsv/reserve/futureRuns/steps/cutoff/eta 及 runs WS 写入）；
// - 商店目录脏检改为轻量摘要（商品数 + 关键价格/升级签名），不再全量 JSON.stringify(labyrinthShopItemDetailMap)；
// - 完整保留成本/预算计算、方案持久化与商店卡片图标 slug 提取工具。

import { createIdbClient } from "../core/idb-client.js";
import { isMapObject } from "../core/utils.js";

export const TOKEN_DB_NAME = "mwi-labyrinth:tokens:v1";
export const TOKEN_HRID = "/items/labyrinth_token";

// 与客户端 getUpgradeCost / getUpgradeMaxLevel / getUpgradeLevelFromCharacterInfo 一致
export const UPGRADE_DEFINITIONS = Object.freeze([
  ["cooldown", "入场冷却", "labyrinthCooldownHours", 6, [800, 1200, 1800, 2600, 3600, 4800], 72, -4, "每级减少 4 小时"],
  ["torch_cap", "火把容量", "labyrinthTorchCap", 15, 100, 100, 20, "每级增加 20 支"],
  ["shroud_cap", "迷雾容量", "labyrinthShroudCap", 8, 80, 4, 1, "每级增加 1 个"],
  ["beacon_cap", "探照灯容量", "labyrinthBeaconCap", 10, 60, 5, 1, "每级增加 1 个"],
  ["full_auto", "完全自动化", "labyrinthFullAutoLevel", 15, 30, 0, 1, "每级增加 1 层"],
  ["skill_action_speed", "生活行动速度", "labyrinthSkillActionSpeedLevel", 12, 40, 0, 1, "每级增加 1%"],
  ["skilling_efficiency", "生活效率", "labyrinthSkillingEfficiencyLevel", 12, 40, 0, 1, "每级增加 1%"],
  ["skilling_success", "生活成功率", "labyrinthSkillingSuccessLevel", 12, 40, 0, 1, "每级增加 0.5%"],
  ["skilling_double_progress", "生活双倍进度", "labyrinthSkillingDoubleProgressLevel", 12, 40, 0, 1, "每级增加 1%"],
  ["combat_damage", "战斗伤害", "labyrinthCombatDamageLevel", 12, 40, 0, 1, "每级增加 1%"],
  ["attack_speed", "攻击速度", "labyrinthAttackSpeedLevel", 12, 40, 0, 1, "每级增加 1%"],
  ["cast_speed", "施法速度", "labyrinthCastSpeedLevel", 12, 40, 0, 1, "每级增加 1%"],
  ["critical_rate", "暴击率", "labyrinthCriticalRateLevel", 12, 40, 0, 1, "每级增加 1%"],
  ["labyrinth_experience", "迷宫经验", "labyrinthExperienceLevel", 12, 80, 0, 1, "每级增加 1%"]
]);

export const UPGRADE_SYMBOLS = Object.freeze({
  labyrinth_cooldown: "/labyrinth_upgrades/cooldown",
  torch_capacity: "/labyrinth_upgrades/torch_cap",
  shroud_capacity: "/labyrinth_upgrades/shroud_cap",
  beacon_capacity: "/labyrinth_upgrades/beacon_cap",
  floor_automation: "/labyrinth_upgrades/full_auto",
  labyrinth_skilling_speed: "/labyrinth_upgrades/skill_action_speed",
  labyrinth_skilling_efficiency: "/labyrinth_upgrades/skilling_efficiency",
  labyrinth_skilling_success: "/labyrinth_upgrades/skilling_success",
  labyrinth_double_progress: "/labyrinth_upgrades/skilling_double_progress",
  labyrinth_combat_damage: "/labyrinth_upgrades/combat_damage",
  labyrinth_attack_speed: "/labyrinth_upgrades/attack_speed",
  labyrinth_cast_speed: "/labyrinth_upgrades/cast_speed",
  labyrinth_critical_rate: "/labyrinth_upgrades/critical_rate",
  labyrinth_experience: "/labyrinth_upgrades/labyrinth_experience"
});

const isNonNegInt = (value) => Number.isSafeInteger(value) && value >= 0;
const TOKEN_PLAN_SAVE_DEBOUNCE_MS = 250;
const EMPTY_NATIVE_NAME_MAP = new Map();
const tokenBalanceCache = new WeakMap();
const shopOutputCountCache = new WeakMap();
const nativeShopNamesCache = new WeakMap();

function iterateContainerValues(container) {
  if (!container) return null;
  if (isMapObject(container) || (typeof container.values === "function" && typeof container.get === "function")) {
    return container.values();
  }
  return typeof container === "object" ? Object.values(container) : null;
}

function containerValues(container) {
  if (!container) return null;
  if (isMapObject(container) || (typeof container.values === "function" && typeof container.get === "function")) {
    return [...container.values()];
  }
  return typeof container === "object" ? Object.values(container) : null;
}

// ---------- 目录、余额与预算方案纯模型 ----------

export function buildTokenCatalog(state, initClientData, resolveItemName = (hrid) => hrid) {
  const upgrades = UPGRADE_DEFINITIONS.map(([key, label, field, max, price, base, step, effect]) => {
    const raw = state?.characterInfo?.[field];
    const level = typeof raw === "number" ? (raw - base) / step : NaN;
    const category = [
      "skill_action_speed",
      "skilling_efficiency",
      "skilling_success",
      "skilling_double_progress"
    ].includes(key)
      ? "life"
      : ["combat_damage", "attack_speed", "cast_speed", "critical_rate"].includes(key)
        ? "combat"
        : "basic";
    return {
      id: `/labyrinth_upgrades/${key}`,
      kind: "upgrade",
      name: label,
      effect,
      category,
      max,
      current: isNonNegInt(level) && level <= max ? Math.max(0, level) : null,
      costs: Array.from({ length: max }, (_, i) => (Array.isArray(price) ? price[i] : price * (i + 1)))
    };
  });

  const items = [];
  for (const item of containerValues(initClientData?.labyrinthShopItemDetailMap) || []) {
    const output = item?.outputCount ?? 1;
    if (
      typeof item?.hrid !== "string" ||
      typeof item.itemHrid !== "string" ||
      item.cost?.itemHrid !== TOKEN_HRID ||
      !isNonNegInt(item.cost.count) ||
      item.cost.count <= 0 ||
      !isNonNegInt(output) ||
      output < 1
    ) {
      continue;
    }
    items.push({
      id: item.hrid,
      kind: "item",
      category: "exchange",
      itemHrid: item.itemHrid,
      name: resolveItemName(item.itemHrid),
      output,
      cost: item.cost.count,
      max: 1000000,
      current: 0,
      effect: `每次兑换 ${output} 个`
    });
  }
  return [...upgrades, ...items];
}

export function readTokenBalance(state) {
  const container = state?.characterItemMap;
  if (!container || typeof container !== "object") return null;
  const owner = state?.character?.id ?? state?.characterId;
  const ownerStr = owner != null ? String(owner) : null;
  const isMap =
    isMapObject(container) || (typeof container.values === "function" && typeof container.get === "function");
  const size = isMap && typeof container.size === "number" ? container.size : -1;

  const cached = tokenBalanceCache.get(container);
  if (cached && cached.ownerStr === ownerStr && (!isMap || cached.size === size)) {
    if (!cached.valid) return null;
    if (cached.tokenEntries.length === 0) return 0;
    let sum = 0;
    let stillValid = true;
    for (let i = 0; i < cached.tokenEntries.length; i += 1) {
      const entry = cached.tokenEntries[i];
      if (
        entry?.itemHrid !== TOKEN_HRID ||
        entry.itemLocationHrid !== "/item_locations/inventory" ||
        !isNonNegInt(entry.count)
      ) {
        stillValid = false;
        break;
      }
      sum += entry.count;
    }
    if (stillValid && isNonNegInt(sum)) return sum;
    if (!stillValid) return null;
  }

  const iter = iterateContainerValues(container);
  if (!iter) return null;
  let sum = 0;
  const tokenEntries = [];
  for (const item of iter) {
    if (ownerStr !== null && item?.characterId != null && String(item.characterId) !== ownerStr) {
      tokenBalanceCache.set(container, { ownerStr, size, valid: false, tokenEntries: [] });
      return null;
    }
    if (item?.itemHrid === TOKEN_HRID && item.itemLocationHrid === "/item_locations/inventory") {
      if (!isNonNegInt(item.count)) {
        tokenBalanceCache.set(container, { ownerStr, size, valid: false, tokenEntries: [] });
        return null;
      }
      tokenEntries.push(item);
      sum += item.count;
    }
  }
  const ok = isNonNegInt(sum);
  tokenBalanceCache.set(container, { ownerStr, size, valid: ok, tokenEntries });
  return ok ? sum : null;
}

export function createEmptyTokenPlan() {
  return { entries: [], budget: null };
}

export function validateTokenPlan(plan) {
  if (
    !plan ||
    typeof plan !== "object" ||
    !Array.isArray(plan.entries) ||
    plan.entries.length > 100 ||
    !(plan.budget === null || plan.budget === undefined || isNonNegInt(plan.budget)) ||
    new Set(plan.entries.map((p) => p?.id)).size !== plan.entries.length ||
    plan.entries.some(
      (p) =>
        !p ||
        typeof p.id !== "string" ||
        !/^\/[a-z_]+\/[a-z0-9_]+$/.test(p.id) ||
        !isNonNegInt(p.target) ||
        p.target > 1000000
    )
  ) {
    throw new Error("代币方案数据无效");
  }
  return {
    entries: plan.entries.map((p) => ({ id: p.id, target: p.target })),
    budget: plan.budget ?? null
  };
}

export function evaluateTokenPlan(rawPlan, catalog, liveBalance) {
  const plan = validateTokenPlan(rawPlan);
  const byId = new Map((Array.isArray(catalog) ? catalog : []).map((item) => [item.id, item]));
  const budget = plan.budget ?? liveBalance;
  const available = isNonNegInt(budget) ? budget : null;

  let total = 0;
  let prefix = 0;
  const groups = plan.entries.map((entry) => {
    const item = byId.get(entry.id) || null;
    let cost = null;
    if (item && isNonNegInt(entry.target) && entry.target <= item.max && item.current !== null) {
      cost =
        item.kind === "item"
          ? entry.target * item.cost
          : item.costs.slice(item.current, Math.max(item.current, entry.target)).reduce((sum, n) => sum + n, 0);
      if (!isNonNegInt(cost)) cost = null;
    }
    total = cost === null || total === null || !isNonNegInt(total + cost) ? null : total + cost;
    const units = cost === null ? null : item.kind === "item" ? entry.target : Math.max(0, entry.target - item.current);

    let covered = null;
    if (units !== null && prefix !== null && available !== null) {
      if (item.kind === "item") {
        covered = Math.min(units, Math.max(0, Math.floor((available - prefix) / item.cost)));
      } else {
        let running = prefix;
        let hit = 0;
        for (let lv = item.current; lv < entry.target; lv += 1) {
          running += item.costs[lv];
          if (running <= available) hit += 1;
          else break;
        }
        covered = hit;
      }
    }
    prefix = total;

    const budgetState =
      units === 0
        ? "complete"
        : units === null || covered === null
          ? "unknown"
          : covered === units
            ? "within"
            : covered > 0
              ? "partial"
              : "outside";

    return {
      ...entry,
      item,
      cost,
      cumulative: total,
      units,
      covered,
      affordableTarget: item?.kind === "upgrade" && covered !== null ? item.current + covered : covered,
      budgetState
    };
  });

  const remaining = total === null || available === null ? null : available - total;
  return {
    groups,
    total,
    available,
    remaining
  };
}

// 轻量商店目录摘要（替代全量 JSON.stringify(labyrinthShopItemDetailMap)）
export function computeShopCatalogDigest(state, initClientData, nativeNames = null, owner = "", lang = "") {
  const upgradeSig = UPGRADE_DEFINITIONS.map((def) => state?.characterInfo?.[def[2]] ?? "").join(",");
  const shopEntries = containerValues(initClientData?.labyrinthShopItemDetailMap) || [];
  let shopSig = `${shopEntries.length}`;
  for (let i = 0; i < shopEntries.length; i += 1) {
    const item = shopEntries[i];
    if (!item?.hrid) continue;
    shopSig += `|${item.hrid}:${item.cost?.count ?? ""}:${item.outputCount ?? 1}`;
  }
  let nameSig = "";
  if (nativeNames instanceof Map && nativeNames.size > 0) {
    for (const [k, v] of nativeNames.entries()) nameSig += `|${k}=${v}`;
  }
  return `${owner}#${lang}#${upgradeSig}#${shopSig}#${nameSig}`;
}

// ---------- 商店 DOM 图标 slug 与卡片识别工具 ----------

export function extractShopCardSlug(
  card,
  excludeSelector = '[class*="LabyrinthPanel_price"], .mwi-labyrinth-calc-token-ctrl'
) {
  if (!card) return "";
  const scope = card.querySelector?.('[class*="LabyrinthPanel_iconContainer"]') || card;
  for (const node of scope.querySelectorAll?.("use, img, image") || []) {
    if (excludeSelector && node.closest?.(excludeSelector)) continue;
    const url = node.getAttribute("href") || node.getAttribute("xlink:href") || node.getAttribute("src") || "";
    const match = url.match(/(?:#|\/)([a-z0-9_]+)(?:\.[a-z]+)?$/i);
    if (match) return match[1];
  }
  return "";
}

function getShopOutputByItemMap(initClientData) {
  const shopMap = initClientData?.labyrinthShopItemDetailMap;
  if (!shopMap || typeof shopMap !== "object") return EMPTY_NATIVE_NAME_MAP;
  const cached = shopOutputCountCache.get(shopMap);
  if (cached) return cached;
  const outputByItem = new Map();
  const iter = iterateContainerValues(shopMap);
  if (iter) {
    for (const entry of iter) {
      if (entry?.itemHrid && Number.isSafeInteger(entry.outputCount) && entry.outputCount > 1) {
        outputByItem.set(entry.itemHrid, entry.outputCount);
      }
    }
  }
  shopOutputCountCache.set(shopMap, outputByItem);
  return outputByItem;
}

export function readNativeShopItemNames(
  doc,
  initClientData,
  shopSelector = '[class*="LabyrinthPanel_labyrinthShopTab"]'
) {
  if (!doc?.querySelectorAll) return EMPTY_NATIVE_NAME_MAP;
  const shopDetailMap = initClientData?.labyrinthShopItemDetailMap || null;
  const lang = doc.documentElement?.lang || "";
  let itemNodes = null;
  let shopContainer = null;

  if (typeof doc.querySelector === "function") {
    shopContainer = doc.querySelector(shopSelector);
    if (!shopContainer) return EMPTY_NATIVE_NAME_MAP;
    itemNodes = shopContainer.querySelectorAll('[class*="LabyrinthPanel_item"]');
    const firstNode = itemNodes[0] || null;
    const lastNode = itemNodes.length > 0 ? itemNodes[itemNodes.length - 1] : null;
    const cached = nativeShopNamesCache.get(shopContainer);
    if (
      cached &&
      cached.lang === lang &&
      cached.shopDetailMap === shopDetailMap &&
      cached.count === itemNodes.length &&
      cached.firstNode === firstNode &&
      cached.lastNode === lastNode
    ) {
      return cached.names;
    }
  } else {
    itemNodes = doc.querySelectorAll(`${shopSelector} [class*="LabyrinthPanel_item"]`);
  }

  const native = new Map();
  if (itemNodes && itemNodes.length > 0) {
    const outputByItem = getShopOutputByItemMap(initClientData);
    for (const item of itemNodes) {
      let name = item.querySelector('[class*="LabyrinthPanel_name"]')?.textContent.trim();
      if (!name) continue;
      const slug = extractShopCardSlug(item);
      if (!slug) continue;
      const itemHrid = `/items/${slug}`;
      const output = outputByItem.get(itemHrid);
      if (output && name.startsWith(`${output} `)) name = name.slice(String(output).length + 1).trim();
      native.set(itemHrid, name);
    }
  }
  if (shopContainer) {
    nativeShopNamesCache.set(shopContainer, {
      lang,
      shopDetailMap,
      count: itemNodes.length,
      firstNode: itemNodes[0] || null,
      lastNode: itemNodes.length > 0 ? itemNodes[itemNodes.length - 1] : null,
      names: native
    });
  }
  return native;
}

function readReactKey(node) {
  for (const key of Object.keys(node || {})) {
    if (key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$")) {
      const fiber = node[key];
      if (typeof fiber?.key === "string") return fiber.key;
    }
  }
  return "";
}

function parsePriceInteger(text) {
  const match = String(text || "")
    .replace(/[\s,]/g, "")
    .match(/\d+/);
  return match ? Number(match[0]) : null;
}

export function identifyShopCard(card, catalog, byId = null) {
  if (!card || !Array.isArray(catalog)) return null;
  const map = byId || new Map(catalog.map((item) => [item.id, item]));
  const reactKey = readReactKey(card);
  if (reactKey && map.has(reactKey)) return reactKey;

  const className = String(card.className || "");
  const isUpgrade = className.includes("LabyrinthPanel_upgrade");
  const isItem = className.includes("LabyrinthPanel_item");
  const slug = extractShopCardSlug(card);
  if (isUpgrade && slug) {
    const id = UPGRADE_SYMBOLS[slug];
    if (id && map.has(id)) return id;
  }
  if (isItem && slug) {
    let candidates = catalog.filter((item) => item.kind === "item" && item.itemHrid === `/items/${slug}`);
    if (candidates.length === 1) return candidates[0].id;
    if (candidates.length > 1) {
      const price = parsePriceInteger(card.querySelector?.('[class*="LabyrinthPanel_price"]')?.textContent);
      if (price !== null) {
        const byPrice = candidates.filter((item) => item.cost === price);
        if (byPrice.length) candidates = byPrice;
      }
      if (candidates.length === 1) return candidates[0].id;
      const nameText = card.querySelector?.('[class*="LabyrinthPanel_name"]')?.textContent.trim() || "";
      const leading = nameText.match(/^(\d+)\s+/);
      const output = leading ? Number(leading[1]) : 1;
      const byOutput = candidates.filter((item) => item.output === output);
      if (byOutput.length === 1) return byOutput[0].id;
    }
  }

  const nameText = card.querySelector?.('[class*="LabyrinthPanel_name"]')?.textContent.trim() || "";
  const kind = isUpgrade ? "upgrade" : isItem ? "item" : "";
  if (!nameText || !kind) return null;
  const matched = catalog.filter((item) => {
    if (item.kind !== kind) return false;
    if (item.name === nameText) return true;
    return kind === "item" && item.output > 1 && `${item.output} ${item.name}` === nameText;
  });
  return matched.length === 1 ? matched[0].id : null;
}

export function getCardDisplayName(card, item) {
  const raw = card?.querySelector?.('[class*="LabyrinthPanel_name"]')?.textContent.trim();
  if (!raw) return item?.name || "";
  if (item?.kind === "item" && item.output > 1 && raw.startsWith(`${item.output} `)) {
    return raw.slice(String(item.output).length + 1).trim() || item.name;
  }
  return raw;
}

// ---------- IndexedDB 方案存储（复用 idb-client，兼容旧库与旧结构） ----------

function extractStoredPlan(record) {
  if (!record || typeof record !== "object") return createEmptyTokenPlan();
  if (record.schema !== 1) throw new Error("代币记录格式不兼容，原数据已保留");
  return validateTokenPlan(record.plan || createEmptyTokenPlan());
}

export function createTokenStore({ indexedDB = globalThis.indexedDB } = {}) {
  const client = createIdbClient({
    dbName: TOKEN_DB_NAME,
    version: 1,
    indexedDB,
    onUpgrade(db) {
      if (!db.objectStoreNames.contains("characters")) {
        db.createObjectStore("characters");
      }
    }
  });

  async function load(owner) {
    const key = String(owner || "");
    if (!key) throw new Error("尚未识别角色");
    const box = await client.withTransaction("characters", "readonly", (tx, setResult) => {
      const req = tx.objectStore("characters").get(key);
      req.onsuccess = () => {
        setResult({ record: req.result });
      };
    });
    if (!box) throw new Error("无法打开代币记录");
    return extractStoredPlan(box.record);
  }

  async function savePlan(owner, plan) {
    const key = String(owner || "");
    if (!key) throw new Error("尚未识别角色");
    const normalized = validateTokenPlan(plan);
    let incompatibleError = null;
    let writeError = null;
    let result;
    try {
      result = await client.withTransaction("characters", "readwrite", (tx, setResult) => {
        const store = tx.objectStore("characters");
        const req = store.get(key);
        req.onsuccess = () => {
          try {
            const existing = req.result;
            if (existing && existing.schema !== 1) {
              incompatibleError = new Error("代币记录格式不兼容，原数据已保留");
              setResult(null);
              return;
            }
            // 保留既有 runs 字段（兼容旧版结构），仅更新精简后的 plan
            const nextRecord = {
              schema: 1,
              plan: { entries: normalized.entries, budget: normalized.budget },
              runs: Array.isArray(existing?.runs) ? existing.runs : []
            };
            store.put(nextRecord, key);
            setResult(normalized);
          } catch (error) {
            writeError = error;
            try {
              tx.abort();
            } catch {
              /* 忽略 */
            }
          }
        };
      });
    } catch (error) {
      throw incompatibleError || writeError || error;
    }
    if (incompatibleError) throw incompatibleError;
    if (writeError) throw writeError;
    if (!result) throw new Error("未能保存代币记录");
    return result;
  }

  return Object.freeze({
    load,
    savePlan,
    close: () => client.close()
  });
}

// ---------- 代币规划控制器（无 WS runs 监听与无用写入） ----------

export function createTokenController({
  getGameState = () => null,
  getInitClientData = () => null,
  getItemDetailByHrid = null,
  indexedDB = globalThis.indexedDB,
  doc = globalThis.document || null,
  onUpdate = null,
  saveDebounceMs = TOKEN_PLAN_SAVE_DEBOUNCE_MS,
  timers = globalThis
} = {}) {
  const store = createTokenStore({ indexedDB });
  const sessions = new Map();
  let currentOwner = "";
  let catalogCache = [];
  let lastCatalogDigest = "";
  let catalogRevision = 0;
  let lastEmitSignature = "";
  let destroyed = false;

  const getIdentity = (state) => String(state?.character?.id ?? state?.characterId ?? "");

  function getSession(owner) {
    if (!sessions.has(owner)) {
      sessions.set(owner, {
        owner,
        plan: createEmptyTokenPlan(),
        loaded: false,
        loading: false,
        saving: false,
        error: "",
        revision: 0,
        savedRevision: 0,
        retryAt: 0,
        saveTimer: null
      });
    }
    return sessions.get(owner);
  }

  function clearSessionSaveTimer(s) {
    if (s?.saveTimer !== null && s?.saveTimer !== undefined) {
      timers.clearTimeout(s.saveTimer);
      s.saveTimer = null;
    }
  }

  function scheduleFlushSession(s) {
    if (destroyed || !s?.loaded) return;
    clearSessionSaveTimer(s);
    s.saveTimer = timers.setTimeout(() => {
      s.saveTimer = null;
      if (!destroyed && s.loaded && s.revision !== s.savedRevision) {
        void flushSession(s);
      }
    }, saveDebounceMs);
    if (typeof s.saveTimer?.unref === "function") s.saveTimer.unref();
  }

  function emit(state, force = false) {
    if (destroyed) return;
    const owner = getIdentity(state);
    currentOwner = owner;
    if (!owner) {
      if (force || lastEmitSignature !== "empty") {
        lastEmitSignature = "empty";
        onUpdate?.({
          owner: "",
          loaded: false,
          saving: false,
          saveError: "",
          plan: createEmptyTokenPlan(),
          balance: null,
          catalog: []
        });
      }
      return;
    }

    const s = getSession(owner);
    const init = getInitClientData();
    const lang = doc?.documentElement?.lang || "";
    const nativeNames = readNativeShopItemNames(doc, init);
    const digest = computeShopCatalogDigest(state, init, nativeNames, owner, lang);
    if (digest !== lastCatalogDigest) {
      lastCatalogDigest = digest;
      const resolveName = (id) =>
        nativeNames.get(id) ||
        getItemDetailByHrid?.(state, init, id)?.name ||
        init?.itemDetailMap?.[id]?.name ||
        id.split("/").pop().replaceAll("_", " ");
      catalogCache = buildTokenCatalog(state, init, resolveName);
      catalogRevision += 1;
    }

    const balance = readTokenBalance(state);
    const saving = s.saving || s.revision !== s.savedRevision;
    const sig = `${owner}|${s.revision}|${s.loaded ? 1 : 0}|${saving ? 1 : 0}|${s.error}|${balance ?? ""}|${catalogRevision}`;
    if (!force && sig === lastEmitSignature) return;
    lastEmitSignature = sig;

    onUpdate?.({
      owner,
      plan: s.plan,
      loaded: s.loaded,
      saving,
      saveError: s.error,
      balance,
      catalog: catalogCache
    });
  }

  async function loadSession(s) {
    if (destroyed || s.loaded || s.loading || Date.now() < s.retryAt) return;
    s.loading = true;
    try {
      const loadedPlan = await store.load(s.owner);
      if (destroyed) return;
      if (s.revision === s.savedRevision) {
        s.plan = loadedPlan;
      }
      s.loaded = true;
      s.error = "";
    } catch (error) {
      s.error = `未能读取代币记录：${error?.message || error}。原数据不会被覆盖。`;
      s.retryAt = Date.now() + 5000;
    } finally {
      s.loading = false;
      emit(getGameState(), true);
    }
    if (s.loaded && s.revision !== s.savedRevision) void flushSession(s);
  }

  async function flushSession(s) {
    if (destroyed || !s.loaded || s.saving || Date.now() < s.retryAt) return;
    s.saving = true;
    try {
      while (!destroyed && s.revision !== s.savedRevision) {
        const rev = s.revision;
        const planCopy = validateTokenPlan(s.plan);
        const saved = await store.savePlan(s.owner, planCopy);
        s.savedRevision = rev;
        if (s.revision === rev) s.plan = saved;
      }
      s.error = "";
    } catch (error) {
      s.error = `未能保存：${error?.message || error}。本次修改仍在，请重试并暂勿关闭页面。`;
      s.retryAt = Date.now() + 5000;
    } finally {
      s.saving = false;
      emit(getGameState(), true);
    }
  }

  function refresh(force = false) {
    if (destroyed) return;
    const state = getGameState();
    const owner = getIdentity(state);
    currentOwner = owner;
    if (owner) {
      const s = getSession(owner);
      if (!s.loaded) void loadSession(s);
      else if (s.revision !== s.savedRevision && s.saveTimer === null) void flushSession(s);
    }
    emit(state, force);
  }

  function setPlan(nextPlan) {
    if (destroyed || !currentOwner) return false;
    const s = getSession(currentOwner);
    if (!s.loaded) return false;
    s.plan = validateTokenPlan(nextPlan);
    s.revision += 1;
    s.retryAt = 0;
    scheduleFlushSession(s);
    emit(getGameState(), true);
    return true;
  }

  function retry() {
    if (destroyed || !currentOwner) return;
    const s = getSession(currentOwner);
    clearSessionSaveTimer(s);
    s.retryAt = 0;
    s.error = "";
    if (!s.loaded) void loadSession(s);
    else void flushSession(s);
  }

  function reloadCurrentOwner() {
    if (destroyed || !currentOwner) return;
    const s = getSession(currentOwner);
    clearSessionSaveTimer(s);
    s.loaded = false;
    s.retryAt = 0;
    void loadSession(s);
  }

  function flushAll() {
    for (const s of sessions.values()) {
      clearSessionSaveTimer(s);
      if (s.loaded && s.revision !== s.savedRevision) void flushSession(s);
    }
  }

  function destroy() {
    if (destroyed) return;
    flushAll();
    destroyed = true;
    for (const s of sessions.values()) clearSessionSaveTimer(s);
    store.close();
  }

  return Object.freeze({
    refresh,
    setPlan,
    retry,
    reloadCurrentOwner,
    flushAll,
    getCatalog: () => catalogCache,
    getOwner: () => currentOwner,
    destroy
  });
}
