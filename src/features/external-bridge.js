// 外部配装规划与模拟器桥接模块（合并 simulator-bridge + planner-sidebar-link + companion-tools + 只读已查看队友读取）：
// - 严格遵守 AGENTS.md：仅被动读取当前页面状态与已打开的队友弹窗，绝不发起角色列表网络请求、绝不读取公会邀请库或外部公会桥接、绝不含硬编码物品表；
// - 直接复用 src/game/character-snapshot.js 的 buildExternalCharacterSnapshot；
// - 删除 simulator-bridge.js 5 个零调用死函数，合并 4 组重复入口为统一 openRoomInOptimizer(roomSpec)；
// - 统一 layu.love / layu.shapez.ltd 主备域探活，供侧栏入口、右键优化与配套工具共享；
// - 保留 window.open("about:blank") + postMessage 握手、Electron 剪贴板兜底与同系列插件侧栏去重。

import {
  LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES,
  LABYRINTH_COMBAT_ROOM_TYPE,
  LABYRINTH_SKILLING_ROOM_TYPE,
  SIMULATOR_BRIDGE_SOURCE,
  SIMULATOR_BRIDGE_VERSION,
  STORAGE_KEYS,
  t
} from "../core/config.js";
import {
  deepCloneJson,
  finiteNumber,
  getContainerEntries,
  getContainerValue,
  hasAnyContainerEntries,
  hash128,
  isMapObject,
  positiveNumber,
  skillHridToSkillId,
  skillIdToActionTypeHrid
} from "../core/utils.js";
import {
  buildAchievementCompletionMap,
  buildCombatPlayerDtoForRoom,
  buildExternalCharacterSnapshot,
  buildHouseRoomLevelMap,
  buildMaxEnhancementByItem,
  buildSimulatorLabyrinthImportLevels,
  getActiveCombatCommunityBuffs,
  getActiveGuildCombatShrineLevels,
  getCombatCrateBuffs,
  getCurrentEquippedItemForLocation,
  getLabyrinthCrateSelection,
  getLabyrinthRoomLoadout,
  getSkillLevel,
  getToolSlotForActionType,
  normalizeTriggerList,
  parseWearableReference,
  resolveLoadoutWearableMap,
  resolveRoomTalismans,
  resolveUpgradeLevelsWithStorage,
  resolveWearableEnhancement
} from "../game/character-snapshot.js";

export const PLANNER_PRIMARY_ORIGIN = "https://layu.love";
export const PLANNER_BACKUP_ORIGIN = "https://layu.shapez.ltd";
export const SIDEBAR_OWNER_ATTR = "data-layu-planner-sidebar-owner";
export const SIDEBAR_LINK_ATTR = "data-layu-planner-sidebar-link";
export const SIDEBAR_HANDOFF_ATTR = "data-layu-planner-sidebar-handoff";
export const SIDEBAR_CLIP_FALLBACK_ATTR = "data-layu-planner-sidebar-clip-fallback";
export const SIDEBAR_ARRIVAL_ATTR = "data-layu-planner-sidebar-arrival";

const LEGACY_COMPANION_STORAGE_KEY = "mwi-labyrinth:companion-planner:v1";
const GREASYFORK_PROBE_STORAGE_KEY = "mwi-labyrinth:greasyfork-probe:v1";
const GREASYFORK_PROBE_URL = "https://greasyfork.org/favicon.ico";
export const GREASYFORK_PROBE_TTL_MS = 20 * 60 * 1000;
const GREASYFORK_PROBE_TIMEOUT_MS = 2500;
const DEFAULT_GREASYFORK_CACHE_KEY = {};
const greasyForkMemCache = new WeakMap();
const greasyForkInFlight = new WeakMap();
const companionPrefsCache = new WeakMap();
const activePlannerHandoffs = new Set();
let companionStorageListenerBound = false;

function ensureCompanionStorageListener() {
  if (companionStorageListenerBound) return;
  const win = globalThis.window;
  if (!win || typeof win.addEventListener !== "function") return;
  companionStorageListenerBound = true;
  win.addEventListener("storage", (event) => {
    if (
      !event ||
      !event.key ||
      event.key === STORAGE_KEYS.COMPANION_HOST_PREF ||
      event.key === LEGACY_COMPANION_STORAGE_KEY
    ) {
      try {
        if (globalThis.localStorage) companionPrefsCache.delete(globalThis.localStorage);
      } catch {
        /* 忽略 */
      }
    }
  });
}

export function cancelActivePlannerHandoffs() {
  for (const stop of [...activePlannerHandoffs]) {
    try {
      stop();
    } catch {
      /* 忽略 */
    }
  }
  activePlannerHandoffs.clear();
}

export const LOADOUT_ASSISTANT_TOOL = Object.freeze({
  nameZh: "配装助手",
  nameEn: "Loadout Assistant",
  installUrl:
    "https://js.nainai.eu.org/proxy/https://update.greasyfork.org/scripts/602254/%E9%85%8D%E8%A3%85%E5%8A%A9%E6%89%8B.user.js",
  resourceCenterUrl: "https://js.nainai.eu.org/",
  homepageUrl: "https://greasyfork.org/zh-CN/scripts/602254"
});

export const LOADOUT_TITLE_PROXY =
  "当前已自动切换为免翻墙代理安装（后续更新同步走代理）；需先安装 Tampermonkey 或脚本猫扩展";
export const LOADOUT_TITLE_GREASYFORK = "前往 Greasy Fork 安装配装助手；需先安装 Tampermonkey 或脚本猫扩展";

const SKILLING_FALLBACK_SLOTS = Object.freeze([
  "/item_locations/body",
  "/item_locations/legs",
  "/item_locations/back",
  "/item_locations/feet",
  "/item_locations/off_hand",
  "/item_locations/head",
  "/item_locations/hands",
  "/item_locations/neck",
  "/item_locations/earrings",
  "/item_locations/ring",
  "/item_locations/charm",
  "/item_locations/belt"
]);

const COMBAT_SKILL_SET = new Set(["stamina", "intelligence", "attack", "melee", "defense", "ranged", "magic"]);

// ---------- 统一主备域探活（layu.love / layu.shapez.ltd） ----------

export function createPlannerHostNetwork(
  win = globalThis.window || globalThis,
  {
    primary = PLANNER_PRIMARY_ORIGIN,
    backup = PLANNER_BACKUP_ORIGIN,
    preferred = PLANNER_PRIMARY_ORIGIN,
    probeTimeoutMs = 2500
  } = {}
) {
  const requested = String(preferred || primary).replace(/\/+$/, "");
  const custom = requested !== primary && requested !== backup;
  let selected = custom ? requested : primary;
  let hasResolved = custom;
  let expiresAt = 0;
  let pending = null;
  const listeners = new Set();

  function probePrimary() {
    return new Promise((resolve) => {
      if (!win || typeof win.Image !== "function") {
        resolve(true);
        return;
      }
      let image = null;
      let timer = 0;
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        win.clearTimeout?.(timer);
        if (image) {
          image.onload = null;
          image.onerror = null;
          try {
            image.removeAttribute?.("src");
          } catch {
            /* 忽略 */
          }
        }
        resolve(Boolean(ok));
      };
      try {
        image = new win.Image();
        image.referrerPolicy = "no-referrer";
        image.onload = () => finish(image.naturalWidth > 0);
        image.onerror = () => finish(false);
        timer = win.setTimeout(() => finish(false), probeTimeoutMs);
        image.src = `${primary}/favicon.ico?mwi_net=${Date.now()}`;
      } catch {
        finish(false);
      }
    });
  }

  function startProbe() {
    if (pending) return pending;
    pending = probePrimary().then((ok) => {
      selected = ok ? primary : backup;
      hasResolved = true;
      expiresAt = Date.now() + (ok ? 180000 : 120000);
      pending = null;
      for (const listener of listeners) {
        try {
          listener(selected);
        } catch {
          /* 隔离监听错误 */
        }
      }
      return selected;
    });
    return pending;
  }

  function resolve({ allowStale = false } = {}) {
    if (custom || Date.now() < expiresAt) return Promise.resolve(selected);
    if (allowStale && hasResolved) {
      void startProbe();
      return Promise.resolve(selected);
    }
    return startProbe();
  }

  return Object.freeze({
    primary,
    backup,
    resolve,
    watch(listener) {
      if (typeof listener !== "function") return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    current: () => selected,
    isFresh: () => custom || Date.now() < expiresAt,
    invalidate: () => {
      expiresAt = 0;
    }
  });
}

// ---------- 房间优化载荷构建（已删 5 个零调用死函数） ----------

function equipmentTypeToItemLocationHrid(equipmentTypeHrid) {
  const raw = String(equipmentTypeHrid || "");
  return raw.startsWith("/equipment_types/") ? raw.replace("/equipment_types/", "/item_locations/") : "";
}

function normalizeImportAbilitySlots(entries, slotCount = 5) {
  const source = Array.isArray(entries) ? entries : [];
  const result = [];
  for (let i = 0; i < slotCount; i += 1) {
    const ability = source[i];
    const abilityHrid = String(ability?.hrid || ability?.abilityHrid || "");
    const level = Math.max(1, Math.floor(finiteNumber(ability?.level, 1)));
    result.push({ abilityHrid, level: String(level) });
  }
  return result;
}

function buildImportTriggerMap(playerDto) {
  const triggerMap = {};
  for (const entry of Array.isArray(playerDto?.abilities) ? playerDto.abilities : []) {
    const hrid = String(entry?.hrid || "");
    if (!hrid) continue;
    triggerMap[hrid] = deepCloneJson(normalizeTriggerList(entry?.triggers || []));
  }
  return triggerMap;
}

export function buildSimulatorImportSetFromPlayerDto(state, playerDto) {
  const levels = {
    attackLevel: positiveNumber(playerDto?.attackLevel, 1),
    magicLevel: positiveNumber(playerDto?.magicLevel, 1),
    meleeLevel: positiveNumber(playerDto?.meleeLevel, 1),
    rangedLevel: positiveNumber(playerDto?.rangedLevel, 1),
    defenseLevel: positiveNumber(playerDto?.defenseLevel, 1),
    staminaLevel: positiveNumber(playerDto?.staminaLevel, 1),
    intelligenceLevel: positiveNumber(playerDto?.intelligenceLevel, 1)
  };
  const equipment = [];
  for (const [eqType, entry] of Object.entries(playerDto?.equipment || {})) {
    const itemHrid = String(entry?.hrid || "");
    const itemLocationHrid = equipmentTypeToItemLocationHrid(eqType);
    if (!itemHrid || !itemLocationHrid) continue;
    equipment.push({
      itemLocationHrid,
      itemHrid,
      enhancementLevel: Math.max(0, Math.floor(finiteNumber(entry?.enhancementLevel, 0)))
    });
  }
  equipment.sort((a, b) => a.itemLocationHrid.localeCompare(b.itemLocationHrid));

  return {
    player: { ...levels, equipment },
    abilities: normalizeImportAbilitySlots(playerDto?.abilities, 5),
    triggerMap: buildImportTriggerMap(playerDto),
    houseRooms: buildHouseRoomLevelMap(state),
    achievements: buildAchievementCompletionMap(state),
    labyrinth: buildSimulatorLabyrinthImportLevels(playerDto?.labyrinthUpgrades),
    guildBuffs: playerDto?.guildBuffs || getActiveGuildCombatShrineLevels(state),
    ...(Array.isArray(playerDto?.slottedTalismans) && playerDto.slottedTalismans.length
      ? { slottedTalismans: deepCloneJson(playerDto.slottedTalismans) }
      : {})
  };
}

export function buildCombatRoomBridgePayload(
  state,
  initClientData,
  room,
  maxEnhancementByItem = null,
  { hostname = globalThis.window?.location?.hostname || "", storage = null, uiLanguage = "zh" } = {}
) {
  if (!room || room.roomType !== LABYRINTH_COMBAT_ROOM_TYPE || !room.monsterHrid) return null;
  const roomLevel = Number(room.recommendedLevel);
  const characterId = Number(state?.character?.id ?? state?.characterId);
  if (!Number.isSafeInteger(characterId) || characterId <= 0 || !Number.isInteger(roomLevel) || roomLevel < 1) {
    return null;
  }
  if (!state?.characterSetting) return null;
  const maxEnh = maxEnhancementByItem || buildMaxEnhancementByItem(state);
  const playerData = buildCombatPlayerDtoForRoom(state, initClientData, room, maxEnh, { storage });
  const info = playerData?.loadoutInfo;
  if (!playerData?.playerDto || !(info.source === "room" || (info.source === "current" && !info.selectedLoadoutId))) {
    return null;
  }

  const combatCrate = getCombatCrateBuffs(state, initClientData);
  const hrids = Array.isArray(combatCrate?.combatCrateItemHrids) ? combatCrate.combatCrateItemHrids : [];
  const coffeeCrateItemHrid = String(
    combatCrate?.coffeeCrateItemHrid || hrids.find((id) => String(id).includes("coffee_crate")) || ""
  );
  const foodCrateItemHrid = String(
    combatCrate?.foodCrateItemHrid || hrids.find((id) => String(id).includes("food_crate")) || ""
  );
  const ownerKey = (/^test\./i.test(hostname) ? "test:" : "live:") + characterId;

  return {
    source: SIMULATOR_BRIDGE_SOURCE,
    version: SIMULATOR_BRIDGE_VERSION,
    uiLanguage,
    ownerKey,
    monsterHrid: String(room.monsterHrid),
    roomLevel,
    coffeeCrateItemHrid,
    foodCrateItemHrid,
    communityBuffs: getActiveCombatCommunityBuffs(state),
    importSet: buildSimulatorImportSetFromPlayerDto(state, playerData.playerDto)
  };
}

function buildSkillingRoomEquipmentList(state, room, actionTypeHrid, maxEnhancementByItem) {
  const requiredToolSlot = getToolSlotForActionType(actionTypeHrid);
  const loadout = getLabyrinthRoomLoadout(state, room)?.loadout || null;
  const byLocation = new Map();
  const record = (slotKey, itemHrid, enh) => {
    if (!slotKey || !itemHrid) return;
    byLocation.set(slotKey, {
      itemLocationHrid: String(slotKey),
      itemHrid: String(itemHrid),
      enhancementLevel: Math.max(0, Math.floor(finiteNumber(enh, 0)))
    });
  };

  if (loadout) {
    const resolvedSlots = resolveLoadoutWearableMap(state, loadout, maxEnhancementByItem);
    let sawRequiredTool = false;
    for (const [slotKey, entry] of resolvedSlots.entries()) {
      if (slotKey.endsWith("_tool") && (!requiredToolSlot || slotKey !== requiredToolSlot)) continue;
      if (requiredToolSlot && slotKey === requiredToolSlot) sawRequiredTool = true;
      if (!entry?.itemHrid) continue;
      const enh = resolveWearableEnhancement({ ...entry, fromCurrentEquipment: true }, loadout, maxEnhancementByItem);
      record(slotKey, entry.itemHrid, enh);
    }
    if (
      requiredToolSlot &&
      !sawRequiredTool &&
      !parseWearableReference(loadout.wearableMap?.[requiredToolSlot])?.itemHrid
    ) {
      const curTool = getCurrentEquippedItemForLocation(state, requiredToolSlot);
      if (curTool?.itemHrid) {
        record(requiredToolSlot, curTool.itemHrid, resolveWearableEnhancement(curTool, loadout, maxEnhancementByItem));
      }
    }
  } else {
    const slots = requiredToolSlot ? [requiredToolSlot, ...SKILLING_FALLBACK_SLOTS] : SKILLING_FALLBACK_SLOTS;
    for (const slotKey of slots) {
      const cur = getCurrentEquippedItemForLocation(state, slotKey);
      if (cur?.itemHrid) record(slotKey, cur.itemHrid, cur.enhancementLevel);
    }
  }

  return Array.from(byLocation.values()).sort((a, b) => a.itemLocationHrid.localeCompare(b.itemLocationHrid));
}

export function buildSkillingRoomBridgePayload(
  state,
  initClientData,
  room,
  maxEnhancementByItem = null,
  { hostname = globalThis.window?.location?.hostname || "", storage = null, uiLanguage = "zh" } = {}
) {
  if (!room || room.roomType !== LABYRINTH_SKILLING_ROOM_TYPE || !room.skillHrid) return null;
  const skillHrid = String(room.skillHrid);
  const skillId = skillHridToSkillId(skillHrid);
  const actionTypeHrid = skillIdToActionTypeHrid(skillId);
  if (!skillId || !actionTypeHrid) return null;

  const maxEnh = maxEnhancementByItem || buildMaxEnhancementByItem(state);
  const roomLevel = Math.max(1, Math.floor(finiteNumber(room.recommendedLevel, 1)));
  const characterId = Number(state?.character?.id ?? state?.characterId);
  const ownerKey =
    Number.isSafeInteger(characterId) && characterId > 0
      ? (/^test\./i.test(hostname) ? "test:" : "live:") + characterId
      : "";
  const loadout = getLabyrinthRoomLoadout(state, room)?.loadout || null;
  const skillingTalismans = resolveRoomTalismans(state, initClientData, loadout, maxEnh, "skilling");

  return {
    source: SIMULATOR_BRIDGE_SOURCE,
    version: SIMULATOR_BRIDGE_VERSION,
    roomType: "skilling",
    uiLanguage,
    ownerKey,
    skillHrid,
    skill: skillId,
    roomLevel,
    skillLevel: Math.max(1, Math.floor(finiteNumber(getSkillLevel(state?.characterSkillMap, skillHrid), 1))),
    teaCrateItemHrid: String(getLabyrinthCrateSelection(state)?.teaCrateItemHrid || ""),
    labyrinthUpgrades: resolveUpgradeLevelsWithStorage(state, storage),
    houseRooms: buildHouseRoomLevelMap(state),
    equipment: buildSkillingRoomEquipmentList(state, room, actionTypeHrid, maxEnh),
    ...(skillingTalismans.slots.length ? { slottedTalismans: skillingTalismans.slots } : {})
  };
}

// ---------- 只读已查看队友与当前队伍读取（严格无 fetch / 无公会邀请 IDB / 无硬编码物品表） ----------

function getElementFibers(element) {
  const node = element?.wrappedJSObject || element;
  return node
    ? Object.getOwnPropertyNames(node)
        .filter((key) => /^__react(?:Fiber|Container|InternalInstance)\$/.test(key))
        .map((key) => node[key])
    : [];
}

function readCharacterName(character) {
  return (
    [
      character?.characterName,
      character?.name,
      character?.displayName,
      character?.playerName,
      character?.character?.name,
      character?.character?.characterName,
      character?.player?.name
    ]
      .find((name) => typeof name === "string" && name.trim())
      ?.trim()
      .slice(0, 64) || ""
  );
}

function isValidItemHrid(value) {
  return typeof value === "string" && /^\/items\/[a-z0-9_]+$/.test(value);
}

function readPartyInfoFromStateOrDom(state, characterId, doc) {
  if (state && Object.prototype.hasOwnProperty.call(state, "partyInfo")) return state.partyInfo;
  const panel = doc?.querySelector?.('[class^="Party_party__"], [class*=" Party_party__"]');
  for (const root of getElementFibers(panel)) {
    for (let f = root; f; f = f.return) {
      const props = f.stateNode?.props || f.memoizedProps;
      if (props?.partyInfo?.partySlotMap && Number(props.character?.id) === Number(characterId)) {
        return props.partyInfo;
      }
    }
  }
  return undefined;
}

export function readCurrentParty(state, doc = globalThis.document) {
  const ownerId = Number(state?.character?.id ?? state?.characterId);
  if (!Number.isSafeInteger(ownerId) || ownerId <= 0) return { id: 0, members: [] };
  const info = readPartyInfoFromStateOrDom(state, ownerId, doc);
  const id = Number(info?.party?.id);
  const slotEntries = getContainerEntries(info?.partySlotMap);
  const ownerSlot = slotEntries
    .map(([, slot]) => slot)
    .find((slot) => Number(slot?.characterID ?? slot?.characterId) === ownerId);
  if (!Number.isSafeInteger(id) || id <= 0 || !ownerSlot) return { id: 0, members: [] };

  const ownerLoadoutId = Number(ownerSlot.characterLoadoutID ?? ownerSlot.characterLoadoutId) || 0;
  const members = new Map();
  for (const [slotKey, slot] of slotEntries) {
    const characterId = Number(slot?.characterID ?? slot?.characterId);
    if (!Number.isSafeInteger(characterId) || characterId <= 0 || characterId === ownerId) continue;
    const peer = getContainerValue(info.sharableCharacterMap, characterId);
    const name = readCharacterName(peer) || readCharacterName(slot);
    members.set(characterId, {
      characterId,
      name,
      slotId: Number(slot.id ?? slot.slotId ?? slot.slotID ?? slotKey) || 0,
      loadoutId: Number(slot.characterLoadoutID ?? slot.characterLoadoutId) || 0
    });
  }
  const rawAction = [
    info?.party?.actionHrid,
    info?.party?.actionHRID,
    info?.party?.combatActionHrid,
    info?.actionHrid
  ].find((v) => typeof v === "string" && /^\/actions\/combat\/[a-z0-9_]+$/.test(v));
  const rawTierCand = info?.party?.difficultyTier ?? info?.party?.tier ?? info?.difficultyTier;
  const rawTier = rawTierCand == null || rawTierCand === "" ? NaN : Number(rawTierCand);
  const difficultyTier = Number.isInteger(rawTier) && rawTier >= 0 && rawTier <= 5 ? rawTier : undefined;

  return {
    id,
    members: [...members.values()].slice(0, 4),
    ...(rawAction ? { actionHrid: rawAction } : {}),
    ...(difficultyTier !== undefined ? { difficultyTier } : {}),
    ...(ownerLoadoutId > 0 ? { ownerLoadoutId } : {})
  };
}

function cleanViewedTalismans(rows) {
  if (!Array.isArray(rows)) return undefined;
  const bySlot = new Map();
  for (const row of rows.slice(0, 12)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const slotIndex = Number(row.slotIndex);
    if (!Number.isInteger(slotIndex) || slotIndex < 1 || slotIndex > 6 || bySlot.has(slotIndex)) continue;
    const rawType = typeof row.talismanTypeHrid === "string" ? row.talismanTypeHrid.trim() : "";
    const talismanTypeHrid = /^\/talisman_types\/[a-z0-9_]+$/.test(rawType) ? rawType : "/talisman_types/combat";
    const modifiers = [];
    for (const m of Array.isArray(row.modifiers) ? row.modifiers : []) {
      if (modifiers.length >= 8) break;
      const hrid = typeof m?.hrid === "string" ? m.hrid.trim() : "";
      if (!/^\/talisman_modifiers\/[a-z0-9_]+$/.test(hrid)) continue;
      const g = Number(m.grade ?? 1);
      modifiers.push({ hrid, grade: Number.isFinite(g) ? Math.max(1, Math.min(6, Math.floor(g))) : 1 });
    }
    bySlot.set(slotIndex, { talismanTypeHrid, slotIndex, modifiers });
  }
  return [...bySlot.values()].sort((a, b) => a.slotIndex - b.slotIndex);
}

export function parseViewedTeammateFragment(
  state,
  initClientData,
  raw,
  {
    isLoadout = false,
    observedAt = Date.now(),
    hostname = globalThis.window?.location?.hostname || "",
    doc = globalThis.document
  } = {}
) {
  if (!raw?.sharableCharacter || !state) return null;
  const selfId = Number(state.character?.id ?? state.characterId);
  if (!Number.isSafeInteger(selfId) || selfId <= 0) return null;

  const char = raw.sharableCharacter;
  const skillRows = getContainerEntries(raw.characterSkills).map(([, row]) => row);
  const wearables = getContainerEntries(raw.wearableItemMap).map(([, row]) => row);
  const ids = new Set(
    [
      char.id,
      char.characterID,
      char.characterId,
      raw.characterId,
      ...[...skillRows, ...wearables].map((row) => row?.characterID ?? row?.characterId)
    ]
      .filter((id) => id != null && Number(id) > 0)
      .map(Number)
  );
  if (ids.size !== 1) return null;
  const [characterId] = ids;
  const name =
    readCharacterName(char) ||
    readCurrentParty(state, doc).members.find((row) => row.characterId === characterId)?.name;
  if (!Number.isSafeInteger(characterId) || characterId <= 0 || characterId === selfId || !name) return null;

  const env = /^test\./i.test(hostname) ? "test" : "live";
  const meta = { ownerKey: `${env}:${selfId}`, characterId, name, observedAt };
  const detailMap = state.itemDetailDict ?? state.itemDetailMap ?? initClientData?.itemDetailMap ?? null;
  const isEquipItem = (id) => {
    const detail = getContainerValue(detailMap, id);
    return detail ? Boolean(detail.equipmentDetail || detail.categoryHrid === "/item_categories/equipment") : true;
  };

  const equipment = {};
  for (const item of wearables) {
    if (!isValidItemHrid(item?.itemHrid) || !isEquipItem(item.itemHrid)) continue;
    if (isLoadout && getContainerValue(raw.missingItemLocationHridMap, item.itemLocationHrid)) continue;
    const loc = String(item.itemLocationHrid || "");
    if (!loc.startsWith("/item_locations/")) continue;
    let slot = loc.slice("/item_locations/".length);
    if (slot === "two_hand" || slot === "main_hand") slot = "weapon";
    equipment[slot] = {
      hrid: item.itemHrid,
      enhancementLevel: Math.max(0, Math.min(20, Math.floor(finiteNumber(item.enhancementLevel, 0))))
    };
  }

  const bySlot = new Map(
    (Array.isArray(raw.equippedAbilities) ? raw.equippedAbilities : [])
      .filter((a) => Number.isInteger(a?.level) && a.level > 0)
      .map((a) => [Number(a.slotNumber), { abilityHrid: a.abilityHrid, level: a.level }])
  );
  const combatAction = "/action_types/combat";
  const supplyCategory = (id) => {
    if (!isValidItemHrid(id)) return null;
    const detail = getContainerValue(detailMap, id);
    if (!detail || !getContainerValue(detail.consumableDetail?.usableInActionTypeMap, combatAction)) return null;
    const cat = String(detail.categoryHrid || "")
      .split("/")
      .pop();
    return cat === "food" ? "food" : cat === "drinks" || cat === "drink" ? "drinks" : null;
  };

  const readSupplySlots = (rows, expected) => {
    if (!rows || typeof rows !== "object") return null;
    const slots = [null, null, null];
    const pending = [];
    if (Array.isArray(rows)) {
      for (const row of rows) {
        const id = typeof row === "string" ? row : row?.itemHrid;
        if (supplyCategory(id) !== expected) continue;
        if (Number.isInteger(row?.slotIndex) && row.slotIndex >= 0 && row.slotIndex < 3) slots[row.slotIndex] = id;
        else pending.push(id);
      }
      for (const id of pending) {
        const idx = slots.indexOf(null);
        if (idx >= 0) slots[idx] = id;
      }
      return slots;
    }
    if (!isMapObject(rows) && !Object.keys(rows).some((k) => /^[0-2]$/.test(k))) return null;
    for (let i = 0; i < 3; i += 1) {
      const row = getContainerValue(rows, i) ?? getContainerValue(rows, String(i));
      const id = typeof row === "string" ? row : row?.itemHrid;
      slots[i] = supplyCategory(id) === expected ? id : null;
    }
    return slots;
  };

  const pickSlots = (candidates, expected) => {
    let first = null;
    for (const cand of candidates) {
      const parsed = readSupplySlots(cand, expected);
      if (!parsed) continue;
      if (parsed.some(Boolean)) return parsed;
      if (!first) first = parsed;
    }
    return first;
  };
  const actionSlot = (map, dict) => {
    const src = hasAnyContainerEntries(map) ? map : (dict ?? map);
    return src && typeof src === "object" ? getContainerValue(src, combatAction) : null;
  };

  const food = pickSlots(
    [
      raw.foodItemHrids,
      raw.combatConsumables?.foodItemHrids,
      raw.foodHrids,
      actionSlot(raw.actionTypeFoodSlotsMap, raw.actionTypeFoodSlotsDict),
      Array.isArray(raw.food) ? raw.food : raw.food?.[combatAction]
    ],
    "food"
  );
  const drinks = pickSlots(
    [
      raw.drinkItemHrids,
      raw.combatConsumables?.drinkItemHrids,
      raw.drinkHrids,
      actionSlot(raw.actionTypeDrinkSlotsMap, raw.actionTypeDrinkSlotsDict),
      Array.isArray(raw.drinks) ? raw.drinks : raw.drinks?.[combatAction]
    ],
    "drinks"
  );

  const actionType = raw.actionTypeHrid == null ? "" : raw.actionTypeHrid;
  const generalLoadout = isLoadout && actionType !== combatAction;
  const abilityRules =
    !generalLoadout &&
    (raw.abilityCombatTriggersMap ??
      raw.abilityCombatTriggersDict ??
      raw.combatAbilities?.abilityCombatTriggersMap ??
      raw.triggerMap);
  const supplyRules =
    !generalLoadout &&
    (raw.consumableCombatTriggersMap ??
      raw.consumableCombatTriggersDict ??
      raw.combatConsumables?.consumableCombatTriggersMap ??
      raw.triggerMap);

  const setup = {};
  const triggerMap = {};
  if (Array.isArray(raw.equippedAbilities) && (!generalLoadout || bySlot.size > 0)) {
    setup.abilities = Array.from({ length: 5 }, (_, i) => {
      const ab = bySlot.get(i + 1);
      if (!ab || !/^\/abilities\/[a-z0-9_]+$/.test(ab.abilityHrid)) return null;
      if (abilityRules)
        triggerMap[ab.abilityHrid] = normalizeTriggerList(getContainerValue(abilityRules, ab.abilityHrid));
      return ab;
    });
  }
  if (food && (!generalLoadout || food.some(Boolean))) {
    setup.food = food;
    if (supplyRules)
      for (const id of food) if (id) triggerMap[id] = normalizeTriggerList(getContainerValue(supplyRules, id));
  }
  if (drinks && (!generalLoadout || drinks.some(Boolean))) {
    setup.drinks = drinks;
    if (supplyRules)
      for (const id of drinks) if (id) triggerMap[id] = normalizeTriggerList(getContainerValue(supplyRules, id));
  }
  if (Object.keys(triggerMap).length) setup.triggerMap = triggerMap;

  const slottedTalismans = cleanViewedTalismans(raw.slottedTalismans);
  if (isLoadout) {
    if (!raw.hasLoadout || (actionType !== combatAction && actionType !== "")) return null;
    const config = {
      ...(raw.wearableItemMap ? { equipment } : {}),
      ...setup,
      ...(slottedTalismans !== undefined ? { slottedTalismans } : {})
    };
    if (!Object.keys(config).length) return null;
    const id = String(
      raw.characterLoadoutId ||
        raw.characterLoadoutID ||
        raw.id ||
        raw.name ||
        hash128(JSON.stringify(config)).slice(0, 12)
    );
    return {
      ...meta,
      preset: { ...config, id, characterName: name, name: String(raw.name || raw.loadoutName || "").slice(0, 80) }
    };
  }

  const levels = {};
  for (const row of skillRows) {
    const skill = String(row?.skillHrid || "")
      .split("/")
      .pop();
    if (COMBAT_SKILL_SET.has(skill) && Number.isInteger(row?.level) && row.level > 0) levels[skill] = row.level;
  }
  const mapLevels = (map, prefix) =>
    Object.fromEntries(
      getContainerEntries(map)
        .filter(([key]) => String(key).startsWith(prefix))
        .map(([key, row]) => [key, Number(row?.level ?? row) || 0])
    );

  const player = { ...setup, name };
  if (raw.wearableItemMap) player.equipment = equipment;
  if (slottedTalismans !== undefined) player.slottedTalismans = slottedTalismans;
  if (raw.characterSkills) player.levels = levels;
  if (raw.characterHouseRoomMap) player.houseRooms = mapLevels(raw.characterHouseRoomMap, "/house_rooms/");
  if (raw.guildBuffLevelMap) player.guildBuffs = mapLevels(raw.guildBuffLevelMap, "/guild_buffs/");
  if (Array.isArray(raw.characterAchievements)) {
    player.achievements = Object.fromEntries(
      raw.characterAchievements
        .filter((a) => a?.isCompleted && String(a.achievementHrid || "").startsWith("/achievements/"))
        .map((a) => [a.achievementHrid, true])
    );
  }
  return { ...meta, player };
}

export function captureViewedTeammate(state, initClientData, { doc = globalThis.document, hostname } = {}) {
  if (!state || !doc) return null;
  const modal = doc.querySelector?.('[class*="SharableProfile_modalContainer"]');
  if (!modal) return null;
  for (const fiber of getElementFibers(modal)) {
    for (let f = fiber; f; f = f.return) {
      const props = f.stateNode?.props ?? f.memoizedProps;
      const raw = props?.profile || props?.loadout;
      if (!raw?.sharableCharacter) continue;
      const visible = state.sharableProfile || state.sharableLoadout;
      if (visible && visible !== raw) continue;
      return parseViewedTeammateFragment(state, initClientData, raw, {
        isLoadout: Boolean(props.loadout),
        observedAt: Date.now(),
        hostname,
        doc
      });
    }
  }
  return null;
}

function normalizeExternalWireSnapshot(state, snapshot) {
  if (!snapshot) return null;
  const rawId = state?.character?.id ?? state?.characterId ?? snapshot.characterId;
  const numericId = Number(rawId);
  return Number.isSafeInteger(numericId) && numericId > 0 ? { ...snapshot, characterId: numericId } : snapshot;
}

export function captureExternalLinkBundle(
  state,
  initClientData,
  { doc = globalThis.document, hostname = globalThis.window?.location?.hostname || "" } = {}
) {
  const snapshot = normalizeExternalWireSnapshot(state, buildExternalCharacterSnapshot(state, initClientData));
  if (!snapshot) return { schema: "mwi-planner-sync-v2", snapshots: [], teammates: [] };

  let teammate = null;
  try {
    teammate = captureViewedTeammate(state, initClientData, { doc, hostname });
  } catch {
    /* 弹窗关闭时静默忽略 */
  }
  const teammates = teammate ? [teammate] : [];
  let party;
  const currentParty = readCurrentParty(state, doc);
  if (currentParty.id > 0) {
    const ownerKey = (/^test\./i.test(hostname) ? "test:" : "live:") + snapshot.characterId;
    const members = currentParty.members.map((row) => {
      const member = {
        characterId: row.characterId,
        name: row.name,
        loadoutId: row.loadoutId,
        expectsSelectedLoadout: row.loadoutId > 0
      };
      if (teammate?.characterId === row.characterId && (!row.name || row.name === teammate.name)) {
        if (teammate.player) member.profile = teammate;
        if (teammate.preset) {
          member.loadout = {
            ...teammate,
            selected: row.loadoutId > 0 && Number(teammate.preset.id) === row.loadoutId
          };
        }
      }
      return member;
    });
    party = {
      ownerKey,
      id: currentParty.id,
      observedAt: Date.now(),
      members,
      ...(currentParty.actionHrid ? { actionHrid: currentParty.actionHrid } : {}),
      ...(currentParty.difficultyTier !== undefined ? { difficultyTier: currentParty.difficultyTier } : {})
    };
  }
  return {
    schema: "mwi-planner-sync-v2",
    snapshots: [snapshot],
    teammates,
    ...(party ? { party } : {})
  };
}

// ---------- postMessage 握手跳转 + Electron 剪贴板兜底 ----------

export function isDesktopClient(win = globalThis.window || globalThis) {
  return (
    /\b(?:Electron|Valve Steam)\b/i.test(win?.navigator?.userAgent || "") || Boolean(win?.process?.versions?.electron)
  );
}

export function copyTextSync(text, { doc = globalThis.document, win = globalThis.window || globalThis } = {}) {
  try {
    if (typeof globalThis.GM_setClipboard === "function") {
      globalThis.GM_setClipboard(text, "text");
      return true;
    }
  } catch {
    /* 降级到 DOM 复制 */
  }
  let copied = false;
  const prevActive = doc?.activeElement || null;
  if (doc) {
    try {
      const ta = doc.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0";
      (doc.body || doc.documentElement)?.appendChild(ta);
      try {
        ta.focus({ preventScroll: true });
      } catch {
        ta.focus();
      }
      ta.select();
      copied = Boolean(doc.execCommand?.("copy"));
      ta.remove();
    } catch {
      /* 降级到 Clipboard API */
    } finally {
      try {
        if (prevActive && prevActive.isConnected !== false && typeof prevActive.focus === "function") {
          prevActive.focus({ preventScroll: true });
        }
      } catch {
        /* 忽略焦点恢复错误 */
      }
    }
  }
  if (!copied && typeof win?.navigator?.clipboard?.writeText === "function") {
    try {
      win.navigator.clipboard.writeText(text).catch(() => {});
      return true;
    } catch {
      /* 忽略 */
    }
  }
  return copied;
}

export function openPlannerTab(
  route,
  kind,
  readPayload,
  { hostNetwork, roomType = "", win = globalThis.window || globalThis, cleanupSet = null } = {}
) {
  if (!win || typeof win.open !== "function") return false;
  const id =
    typeof win.crypto?.randomUUID === "function"
      ? win.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const tab = win.open("about:blank", "_blank");
  if (!tab) return false;
  try {
    tab.opener = null;
  } catch {
    /* 忽略 */
  }

  const scheduleTimeout =
    typeof win.setTimeout === "function"
      ? (fn, ms) => win.setTimeout(fn, ms)
      : (fn, ms) => globalThis.setTimeout(fn, ms);
  const cancelTimeout =
    typeof win.clearTimeout === "function" ? (tId) => win.clearTimeout(tId) : (tId) => globalThis.clearTimeout(tId);

  let target = null;
  let timer = null;
  let stopped = false;
  let deadline = 0;
  let offerAttempts = 0;
  const payloadPromise = Promise.resolve()
    .then(readPayload)
    .catch(() => null);

  function stop() {
    if (stopped) return;
    stopped = true;
    if (timer !== null) {
      cancelTimeout(timer);
      timer = null;
    }
    win.removeEventListener?.("message", onReady);
    win.removeEventListener?.("pagehide", stop);
    activePlannerHandoffs.delete(stop);
    cleanupSet?.delete?.(stop);
  }

  function nextOfferDelayMs(attempts) {
    if (attempts < 10) return 120;
    if (attempts < 20) return 500;
    return 1000;
  }

  function scheduleNextOffer() {
    if (stopped || tab.closed || Date.now() >= deadline) {
      stop();
      return;
    }
    const remaining = Math.max(0, deadline - Date.now());
    const delay = Math.min(nextOfferDelayMs(offerAttempts), remaining);
    timer = scheduleTimeout(() => {
      timer = null;
      sendOffer();
    }, delay);
    if (typeof timer?.unref === "function") timer.unref();
  }

  function sendOffer() {
    if (stopped || tab.closed || Date.now() > deadline) return stop();
    if (!target) return;
    offerAttempts += 1;
    try {
      tab.postMessage({ type: "mwi-planner-offer", id }, target.origin);
    } catch {
      stop();
      return;
    }
    scheduleNextOffer();
  }

  async function onReady(event) {
    if (
      stopped ||
      !target ||
      event.origin !== target.origin ||
      event.source !== tab ||
      event.data?.type !== "mwi-planner-ready" ||
      event.data.id !== id
    ) {
      return;
    }
    stop();
    const data = await payloadPromise;
    if (data && !tab.closed) {
      try {
        tab.postMessage({ type: "mwi-planner-delivery", id, kind, payload: data }, target.origin);
      } catch {
        /* 目标页已关闭 */
      }
    }
  }

  activePlannerHandoffs.add(stop);
  cleanupSet?.add?.(stop);
  win.addEventListener?.("message", onReady);
  win.addEventListener?.("pagehide", stop);
  const resolveOrigin = hostNetwork
    ? hostNetwork.resolve({ allowStale: true })
    : Promise.resolve(PLANNER_PRIMARY_ORIGIN);
  resolveOrigin
    .then((origin) => {
      if (stopped || tab.closed) return stop();
      target = new URL(origin);
      target.hash = route;
      if (kind === "bundle") target.searchParams.set("mwi_entry", route);
      if (roomType === "combat" || roomType === "skilling") target.searchParams.set("roomType", roomType);
      target.searchParams.set("handoff", id);
      deadline = Date.now() + 25000;
      tab.location.replace(target.href);
      sendOffer();
    })
    .catch(() => stop());
  return true;
}

// 统一房间右键优化入口（合并原 4 组 open*From*Cell 重复函数）
export function openRoomInOptimizer(roomSpec, deps = {}) {
  const {
    getGameState = () => null,
    getInitClientData = () => null,
    hostNetwork = null,
    storage = null,
    win = globalThis.window || globalThis,
    route = "labyrinth",
    notifyError = (msg) => win?.alert?.(msg)
  } = deps;

  if (!roomSpec || typeof roomSpec !== "object") return false;
  if (roomSpec.source === SIMULATOR_BRIDGE_SOURCE && (roomSpec.importSet || roomSpec.roomType === "skilling")) {
    const prebuiltType =
      roomSpec.roomType === "skilling" || (Boolean(roomSpec.skillHrid) && !roomSpec.monsterHrid)
        ? "skilling"
        : "combat";
    return openPlannerTab(route, "room", () => roomSpec, { hostNetwork, roomType: prebuiltType, win });
  }
  if (roomSpec.skipped) {
    notifyError(t("skippedCannotExport"));
    return false;
  }

  const state = roomSpec.state || getGameState();
  const initClientData = roomSpec.initClientData || getInitClientData();
  if (!state || !initClientData) {
    notifyError(t("readGameDataFailed"));
    return false;
  }

  const room = roomSpec.room || roomSpec;
  const maxEnh = buildMaxEnhancementByItem(state);
  const opts = { hostname: win?.location?.hostname || "", storage };

  let payload = null;
  let roomType = "";
  if (room.roomType === LABYRINTH_COMBAT_ROOM_TYPE && room.monsterHrid) {
    payload = buildCombatRoomBridgePayload(state, initClientData, room, maxEnh, opts);
    if (!payload?.importSet) {
      notifyError(t("simulatorExportNoLoadout"));
      return false;
    }
    roomType = "combat";
  } else if (room.roomType === LABYRINTH_SKILLING_ROOM_TYPE && room.skillHrid) {
    payload = buildSkillingRoomBridgePayload(state, initClientData, room, maxEnh, opts);
    roomType = "skilling";
  } else {
    notifyError(t("exportableCombatRoomNotFound"));
    return false;
  }

  if (!payload) return false;
  return openPlannerTab(route, "room", () => payload, { hostNetwork, roomType, win });
}

// ---------- 配套工具设置、GreasyFork 探活与自动化场景提示 ----------

function isLocalhostHost(hostname) {
  const h = String(hostname || "").toLowerCase();
  return h === "localhost" || h === "[::1]" || h === "127.0.0.1";
}

export function validateCompanionUrl(raw, { allowLocalhost = true } = {}) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return "";
    if (parsed.protocol === "https:") return parsed.toString();
    if (allowLocalhost && parsed.protocol === "http:" && isLocalhostHost(parsed.hostname)) return parsed.toString();
    return "";
  } catch {
    return "";
  }
}

export function loadCompanionPrefs(storage = globalThis.localStorage) {
  const fallback = { schema: 1, bannerDismissed: false, customUrl: "" };
  if (!storage || typeof storage.getItem !== "function") return fallback;
  ensureCompanionStorageListener();
  const cached = companionPrefsCache.get(storage);
  if (cached) return { ...cached };
  try {
    const raw = storage.getItem(STORAGE_KEYS.COMPANION_HOST_PREF) ?? storage.getItem(LEGACY_COMPANION_STORAGE_KEY);
    if (!raw) {
      companionPrefsCache.set(storage, fallback);
      return { ...fallback };
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      companionPrefsCache.set(storage, fallback);
      return { ...fallback };
    }
    const resolved = {
      schema: 1,
      bannerDismissed: parsed.bannerDismissed === true,
      customUrl: validateCompanionUrl(parsed.customUrl, { allowLocalhost: true })
    };
    companionPrefsCache.set(storage, resolved);
    return { ...resolved };
  } catch {
    return fallback;
  }
}

export function saveCompanionPrefs(patch, storage = globalThis.localStorage) {
  const current = loadCompanionPrefs(storage);
  const next = {
    schema: 1,
    bannerDismissed: typeof patch?.bannerDismissed === "boolean" ? patch.bannerDismissed : current.bannerDismissed,
    customUrl:
      typeof patch?.customUrl === "string"
        ? validateCompanionUrl(patch.customUrl, { allowLocalhost: true })
        : current.customUrl
  };
  let ok = true;
  if (storage && typeof storage.setItem === "function") {
    try {
      storage.setItem(STORAGE_KEYS.COMPANION_HOST_PREF, JSON.stringify(next));
      companionPrefsCache.set(storage, { ...next });
    } catch {
      companionPrefsCache.delete(storage);
      ok = false;
    }
  }
  return { ok, prefs: next };
}

export function resolveCompanionUrl({
  storage = globalThis.localStorage,
  hostNetwork = null,
  hash = "#labyrinth"
} = {}) {
  const prefs = loadCompanionPrefs(storage);
  if (prefs.customUrl) return prefs.customUrl;
  const origin = hostNetwork?.current?.() || PLANNER_PRIMARY_ORIGIN;
  return `${origin}/${hash}`;
}

export function resolveLoadoutToolLink(loadoutTool = LOADOUT_ASSISTANT_TOOL, { probeState = "pending" } = {}) {
  const label = `${loadoutTool?.nameZh || "配装助手"} ↗`;
  const installUrl = validateCompanionUrl(loadoutTool?.installUrl, { allowLocalhost: false });
  const resourceCenterUrl = validateCompanionUrl(loadoutTool?.resourceCenterUrl, { allowLocalhost: false });
  const homepageUrl = validateCompanionUrl(loadoutTool?.homepageUrl, { allowLocalhost: false });
  if (probeState === "reachable" && homepageUrl) {
    return { href: homepageUrl, text: label, title: LOADOUT_TITLE_GREASYFORK, source: "greasyfork" };
  }
  const proxyHref = installUrl || resourceCenterUrl;
  if (proxyHref) return { href: proxyHref, text: label, title: LOADOUT_TITLE_PROXY, source: "proxy" };
  if (homepageUrl) return { href: homepageUrl, text: label, title: LOADOUT_TITLE_GREASYFORK, source: "greasyfork" };
  return { href: "", text: label, title: "", source: "none" };
}

export function probeGreasyForkReachable({
  sessionStorage = globalThis.sessionStorage,
  timeoutMs = GREASYFORK_PROBE_TIMEOUT_MS,
  probeFn = null,
  now = Date.now
} = {}) {
  const current = now();
  const cacheKey = sessionStorage && typeof sessionStorage === "object" ? sessionStorage : DEFAULT_GREASYFORK_CACHE_KEY;

  const isFreshEntry = (parsed) =>
    Boolean(
      parsed &&
      typeof parsed.reachable === "boolean" &&
      typeof parsed.checkedAt === "number" &&
      current - parsed.checkedAt >= 0 &&
      current - parsed.checkedAt < GREASYFORK_PROBE_TTL_MS
    );

  try {
    const raw = sessionStorage?.getItem?.(GREASYFORK_PROBE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (isFreshEntry(parsed)) return Promise.resolve(parsed.reachable);
    }
  } catch {
    /* 忽略 sessionStorage 受限，回退内存缓存 */
  }

  const memEntry = greasyForkMemCache.get(cacheKey);
  if (isFreshEntry(memEntry)) return Promise.resolve(memEntry.reachable);

  const inFlight = greasyForkInFlight.get(cacheKey);
  if (inFlight) return inFlight;

  const task = (async () => {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    let timer = null;
    let reachable = false;
    try {
      const runProbe = async () => {
        if (typeof probeFn === "function") {
          const res = await probeFn({ url: GREASYFORK_PROBE_URL, signal: controller?.signal, timeoutMs });
          return typeof res === "boolean" ? res : Boolean(res?.ok === true);
        }
        if (typeof fetch === "function") {
          const res = await fetch(GREASYFORK_PROBE_URL, {
            method: "GET",
            mode: "no-cors",
            credentials: "omit",
            cache: "no-store",
            signal: controller?.signal
          });
          return Boolean(res && (res.ok === true || res.type === "opaque"));
        }
        return false;
      };
      const timeoutPromise = new Promise((resolve) => {
        timer = setTimeout(() => {
          controller?.abort();
          resolve(false);
        }, timeoutMs);
      });
      reachable = await Promise.race([runProbe().catch(() => false), timeoutPromise]);
    } catch {
      reachable = false;
    } finally {
      clearTimeout(timer);
    }
    const entry = { reachable, checkedAt: now() };
    greasyForkMemCache.set(cacheKey, entry);
    try {
      sessionStorage?.setItem?.(GREASYFORK_PROBE_STORAGE_KEY, JSON.stringify(entry));
    } catch {
      /* 忽略 */
    }
    return reachable;
  })().finally(() => {
    if (greasyForkInFlight.get(cacheKey) === task) greasyForkInFlight.delete(cacheKey);
  });

  greasyForkInFlight.set(cacheKey, task);
  return task;
}

export function evaluateCompanionAutomationContext({
  recommendationMap = null,
  estimateMap = null,
  showRecommend = false,
  showEstimate = false,
  resolveLoadoutId = null
} = {}) {
  let missedCount = 0;
  if (showRecommend && recommendationMap instanceof Map) {
    for (const entry of LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES) {
      const rec = recommendationMap.get(entry.key);
      if (!rec) continue;
      if (
        rec.status === "error" ||
        (rec.status === "ready" && Number.isFinite(rec.clearChance) && rec.clearChance < 0.5)
      ) {
        missedCount += 1;
      }
    }
  } else if (showEstimate && estimateMap instanceof Map) {
    for (const entry of LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES) {
      const est = estimateMap.get(entry.key);
      if (!est) continue;
      if (
        est.status === "error" ||
        (est.status === "ready" && (est.clearChance < 0.5 || est.expectedSeconds === Infinity))
      ) {
        missedCount += 1;
      }
    }
  }
  if (missedCount >= 2) return { scenario: "missed-target", missedCount };

  if (typeof resolveLoadoutId === "function") {
    let noneCount = 0;
    const countsById = new Map();
    for (const entry of LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES) {
      const id = resolveLoadoutId(entry.key);
      if (!id) noneCount += 1;
      else countsById.set(id, (countsById.get(id) || 0) + 1);
    }
    let maxSame = 0;
    for (const count of countsById.values()) if (count > maxSame) maxSame = count;
    if (noneCount >= 7 || maxSame >= 7) return { scenario: "unconfigured-loadouts", noneCount, maxSameCount: maxSame };
  }
  return { scenario: "default" };
}

export function formatCompanionAutomationCopy(evaluation) {
  if (evaluation?.scenario === "missed-target") {
    return `配套工具 · 有 ${evaluation.missedCount} 个战斗房未达预期，可用「规划助手」按当前装备与预算优化 10 怪配装`;
  }
  if (evaluation?.scenario === "unconfigured-loadouts") {
    return "配套工具 · 多数战斗房尚未分配独立配装，可用「规划助手」一键生成迷宫多怪配装方案";
  }
  return "配套工具 · 需要规划 10 怪迷宫配装或预算优化？可搭配「规划助手」使用";
}

// ---------- 游戏左侧导航栏主动入口（同系列插件自动去重） ----------

export function createPlannerSidebarController({
  hostNetwork = null,
  getGameState = () => null,
  getInitClientData = () => null,
  doc = globalThis.document,
  win = globalThis.window || globalThis
} = {}) {
  const network = hostNetwork || createPlannerHostNetwork(win);
  const sidebarSelector = '[class*="NavigationBar_minorNavigationLinks__"]';
  const rowPrefix = "NavigationBar_minorNavigationLink__";
  let destroyed = false;
  let sidebar = null;
  let observingRoot = false;
  let sidebarObserver = null;
  let localeObserver = null;
  let mountThrottleTimer = 0;
  let cachedLocale = "";
  let cachedDocLang = "";
  let lastLocaleReadAt = 0;
  const controllerHandoffs = new Set();
  let unwatchNetwork = null;
  let entries = [];
  let ownsSidebar = false;
  let ownsClickHandler = false;
  let ownsNetListeners = false;

  const onLocaleStorage = (event) => {
    if (!event || !event.key || event.key === "i18nextLng") {
      cachedLocale = "";
      lastLocaleReadAt = 0;
    }
  };

  function readLocale({ force = false } = {}) {
    const docLang = doc?.documentElement?.lang || "";
    const now = Date.now();
    if (!force && cachedLocale && docLang === cachedDocLang && now - lastLocaleReadAt < 1000) {
      return cachedLocale;
    }
    cachedDocLang = docLang;
    lastLocaleReadAt = now;
    try {
      cachedLocale = win?.localStorage?.getItem("i18nextLng") || win?.navigator?.language || docLang || "zh-CN";
    } catch {
      cachedLocale = win?.navigator?.language || docLang || "zh-CN";
    }
    return cachedLocale;
  }

  function flashCopiedHint(link) {
    if (!link) return;
    const locale = readLocale();
    const hint = /^zh-(?:tw|hk|mo|hant)(?:-|$)/i.test(locale)
      ? "已複製，去瀏覽器貼上"
      : /^zh(?:-|$)/i.test(locale)
        ? "已复制，去浏览器粘贴"
        : "Copied, paste in browser";
    const original = link.dataset?.layuOrigText || link.textContent;
    if (link.dataset) link.dataset.layuOrigText = original;
    link.textContent = `${original} (${hint})`;
    win.clearTimeout?.(Number(link.dataset?.layuHintTimer || 0));
    const timer = win.setTimeout(() => {
      if (link.textContent.includes(hint)) link.textContent = link.dataset?.layuOrigText || original;
      if (link.dataset) delete link.dataset.layuHintTimer;
    }, 4500);
    if (link.dataset) link.dataset.layuHintTimer = String(timer);
  }

  function prepareClipboardFallback(link, route) {
    let copied = false;
    try {
      const state = getGameState();
      const snap = normalizeExternalWireSnapshot(state, buildExternalCharacterSnapshot(state, getInitClientData()));
      if (snap && Number(snap.characterId) > 0 && snap.characterName) {
        copied = copyTextSync(JSON.stringify(snap), { doc, win });
      }
    } catch {
      copied = false;
    }
    if (copied && link) {
      link.href = `${network.current()}/?mwi_entry=${route}&mwi_clip=1#${route}`;
      flashCopiedHint(link);
      win.clearTimeout?.(Number(link.dataset?.layuClipTimer || 0));
      const clipTimer = win.setTimeout(() => {
        if (link.dataset) delete link.dataset.layuClipTimer;
        if (link.href.includes("mwi_clip=1")) {
          try {
            const target = new URL(link.href);
            target.searchParams.delete("mwi_clip");
            link.href = target.href;
          } catch {
            /* 忽略 */
          }
        }
      }, 5000);
      if (link.dataset) link.dataset.layuClipTimer = String(clipTimer);
    }
    return copied;
  }

  function updateLinkOrigins(origin) {
    if (!doc) return;
    for (const link of doc.querySelectorAll(`a[${SIDEBAR_LINK_ATTR}]`)) {
      try {
        const target = new URL(link.href);
        if (target.origin !== PLANNER_PRIMARY_ORIGIN && target.origin !== PLANNER_BACKUP_ORIGIN) continue;
        const next = origin + target.pathname + target.search + target.hash;
        if (link.href !== next) link.href = next;
      } catch {
        /* 忽略 */
      }
    }
  }

  const onOnline = () => {
    network.invalidate();
    void network.resolve();
  };
  const onFocus = () => void network.resolve();

  const onLinkClick = (event) => {
    if (!event.isTrusted || event.defaultPrevented || event.button !== (event.type === "auxclick" ? 1 : 0)) return;
    const link = event.target?.closest?.(`a[${SIDEBAR_LINK_ATTR}]`);
    const route = link?.getAttribute(SIDEBAR_LINK_ATTR);
    if (route !== "labyrinth" && route !== "simulator") return;

    const followNativeLink = () => {
      if (network.isFresh()) return;
      event.preventDefault();
      network.resolve().then((origin) => {
        try {
          const target = new URL(link.href);
          link.href = origin + target.pathname + target.search + target.hash;
        } catch {
          /* 保留现有 href */
        }
        link.click();
      });
    };

    if (isDesktopClient(win)) {
      if (event.type === "click") {
        prepareClipboardFallback(link, route);
        event.stopImmediatePropagation?.();
      }
      followNativeLink();
      return;
    }

    if (
      openPlannerTab(
        route,
        "bundle",
        () =>
          captureExternalLinkBundle(getGameState(), getInitClientData(), {
            doc,
            hostname: win?.location?.hostname || ""
          }),
        { hostNetwork: network, win, cleanupSet: controllerHandoffs }
      )
    ) {
      event.preventDefault();
    } else if (event.type === "click") {
      prepareClipboardFallback(link, route);
      followNativeLink();
    }
  };

  function start() {
    if (destroyed || !doc?.documentElement || !win) return;
    if (
      win.top !== win.self ||
      win.location?.protocol !== "https:" ||
      !/^(?:(?:www|test)\.)?milkywayidle(?:cn)?\.com$/i.test(win.location?.hostname || "")
    ) {
      return;
    }

    const rootEl = doc.documentElement;
    unwatchNetwork = network.watch(updateLinkOrigins);
    // Always pre-warm hostNetwork (even when another companion plugin owns the sidebar click handler)
    // so right-clicking a labyrinth room resolves the active origin immediately without a 2.5s stall.
    void network.resolve();
    if (!ownsNetListeners) {
      ownsNetListeners = true;
      win.addEventListener?.("online", onOnline);
      win.addEventListener?.("focus", onFocus);
      win.addEventListener?.("storage", onLocaleStorage);
    }

    if (!rootEl.hasAttribute(SIDEBAR_CLIP_FALLBACK_ATTR)) {
      rootEl.setAttribute(SIDEBAR_CLIP_FALLBACK_ATTR, "");
      if (!rootEl.hasAttribute(SIDEBAR_HANDOFF_ATTR)) rootEl.setAttribute(SIDEBAR_HANDOFF_ATTR, "");
      ownsClickHandler = true;
      doc.addEventListener("click", onLinkClick, true);
      doc.addEventListener("auxclick", onLinkClick, true);
    }

    if (rootEl.hasAttribute(SIDEBAR_OWNER_ATTR)) return;
    rootEl.setAttribute(SIDEBAR_ARRIVAL_ATTR, "");
    rootEl.setAttribute(SIDEBAR_OWNER_ATTR, "");
    ownsSidebar = true;

    entries = ["labyrinth", "simulator"].map((route) => {
      const link = doc.createElement("a");
      link.setAttribute(SIDEBAR_LINK_ATTR, route);
      link.href = `${network.current()}/?mwi_entry=${route}#${route}`;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.style.cssText = "color:#ffadc9;text-decoration:none;overflow-wrap:anywhere";
      return link;
    });
    const [labyrinth, simulator] = entries;

    let lastLocale = "";
    const localize = () => {
      const locale = readLocale();
      if (locale === lastLocale) return;
      lastLocale = locale;
      const [hint, ...names] = /^zh-(?:tw|hk|mo|hant)(?:-|$)/i.test(locale)
        ? ["在新分頁開啟", "迷宮配裝優化 LAYU", "超級戰鬥模擬器 LAYU"]
        : /^zh(?:-|$)/i.test(locale)
          ? ["在新标签页打开", "迷宫配装优化 LAYU", "超级战斗模拟器 LAYU"]
          : ["opens in a new tab", "Labyrinth Gear Optimizer LAYU", "Super Combat Simulator LAYU"];
      entries.forEach((link, index) => {
        const name = names[index];
        if (link.dataset) link.dataset.layuOrigText = name;
        if (!link.dataset?.layuHintTimer && link.textContent !== name) link.textContent = name;
        const ariaLabel = `${name} (${hint})`;
        if (link.getAttribute("aria-label") !== ariaLabel) link.setAttribute("aria-label", ariaLabel);
      });
    };

    const isOwnEntry = (node) => {
      const el = node?.nodeType === 1 ? node : node?.parentElement;
      return Boolean(el && entries.some((entry) => entry === el || entry.contains?.(el)));
    };

    const scheduleRootMount = () => {
      if (destroyed || mountThrottleTimer) return;
      const setT = typeof win.setTimeout === "function" ? win.setTimeout.bind(win) : globalThis.setTimeout;
      mountThrottleTimer = setT(() => {
        mountThrottleTimer = 0;
        if (!destroyed) mount();
      }, 250);
    };

    const clearRootMountTimer = () => {
      if (!mountThrottleTimer) return;
      const clearT = typeof win.clearTimeout === "function" ? win.clearTimeout.bind(win) : globalThis.clearTimeout;
      clearT(mountThrottleTimer);
      mountThrottleTimer = 0;
    };

    if (typeof MutationObserver === "function") {
      localeObserver = new MutationObserver((records) => {
        if (!records.every((r) => isOwnEntry(r.target))) localize();
      });
      sidebarObserver = new MutationObserver((records) => {
        if (destroyed) return;
        if (!sidebar?.isConnected) {
          if (observingRoot) {
            scheduleRootMount();
            return;
          }
          mount();
          return;
        }
        if (records.some((r) => r.target === sidebar)) mount();
      });
    }

    const watchSidebar = () => {
      if (!sidebarObserver) return;
      if (sidebar?.isConnected) {
        clearRootMountTimer();
        sidebarObserver.disconnect();
        observingRoot = false;
        sidebarObserver.observe(sidebar, { childList: true });
        for (let ancestor = sidebar.parentElement; ancestor; ancestor = ancestor.parentElement) {
          sidebarObserver.observe(ancestor, { childList: true });
        }
      } else if (!observingRoot) {
        sidebarObserver.disconnect();
        sidebarObserver.observe(rootEl, { childList: true, subtree: true });
        observingRoot = true;
      }
    };

    const mount = () => {
      if (destroyed) return;
      const nextSidebar = sidebar?.isConnected ? sidebar : doc.querySelector(sidebarSelector);
      if (nextSidebar !== sidebar) {
        localeObserver?.disconnect();
        if (nextSidebar) localeObserver?.observe(nextSidebar, { characterData: true, childList: true, subtree: true });
        sidebar = nextSidebar;
        watchSidebar();
      }
      if (!sidebar) return;

      for (const row of sidebar.children) {
        if (row.hasAttribute(SIDEBAR_LINK_ATTR)) continue;
        const rowClass = [...row.classList].find((name) => name.startsWith(rowPrefix));
        if (!rowClass) continue;
        localize();
        for (const link of entries) {
          if (link.className !== rowClass) link.className = rowClass;
        }
        if (sidebar.firstElementChild !== labyrinth) sidebar.prepend(labyrinth);
        if (labyrinth.nextElementSibling !== simulator) labyrinth.after(simulator);
        return;
      }
    };

    watchSidebar();
    mount();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (mountThrottleTimer) {
      const clearT = typeof win?.clearTimeout === "function" ? win.clearTimeout.bind(win) : globalThis.clearTimeout;
      clearT(mountThrottleTimer);
      mountThrottleTimer = 0;
    }
    for (const stopHandoff of [...controllerHandoffs]) {
      try {
        stopHandoff();
      } catch {
        /* 忽略 */
      }
    }
    controllerHandoffs.clear();
    unwatchNetwork?.();
    unwatchNetwork = null;
    sidebarObserver?.disconnect();
    localeObserver?.disconnect();
    sidebarObserver = null;
    localeObserver = null;
    for (const el of entries) el.remove();
    entries = [];
    if (ownsNetListeners) {
      ownsNetListeners = false;
      win?.removeEventListener?.("online", onOnline);
      win?.removeEventListener?.("focus", onFocus);
      win?.removeEventListener?.("storage", onLocaleStorage);
    }
    if (ownsClickHandler) {
      doc?.removeEventListener?.("click", onLinkClick, true);
      doc?.removeEventListener?.("auxclick", onLinkClick, true);
      doc?.documentElement?.removeAttribute?.(SIDEBAR_CLIP_FALLBACK_ATTR);
      doc?.documentElement?.removeAttribute?.(SIDEBAR_HANDOFF_ATTR);
    }
    if (ownsSidebar) {
      doc?.documentElement?.removeAttribute?.(SIDEBAR_OWNER_ATTR);
      doc?.documentElement?.removeAttribute?.(SIDEBAR_ARRIVAL_ATTR);
    }
  }

  return Object.freeze({ start, destroy, hostNetwork: network });
}
