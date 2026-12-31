// 纯 ESM 迷宫核心规则内核（无 DOM 依赖）：房间定义、斗篷公式、可见性、连通性与确定性计数随机流

import { gridNeighbors, matchRoomDataGrid } from "../core/utils.js";
import { BEACON_PATTERNS } from "./beacons.js";

export const ROOM_TYPE = Object.freeze({
  START: "/labyrinth_room_types/start",
  DESCEND: "/labyrinth_room_types/descend",
  COMBAT: "/labyrinth_room_types/combat",
  SKILLING: "/labyrinth_room_types/skilling",
  TREASURE: "/labyrinth_room_types/treasure"
});

export const SKILL_ROOMS = Object.freeze([
  { key: "milking", skillHrid: "/skills/milking", zh: "挤奶", gathering: true },
  { key: "foraging", skillHrid: "/skills/foraging", zh: "采摘", gathering: true },
  { key: "woodcutting", skillHrid: "/skills/woodcutting", zh: "伐木", gathering: true },
  { key: "cheesesmithing", skillHrid: "/skills/cheesesmithing", zh: "奶酪", gathering: false },
  { key: "crafting", skillHrid: "/skills/crafting", zh: "制作", gathering: false },
  { key: "tailoring", skillHrid: "/skills/tailoring", zh: "缝纫", gathering: false },
  { key: "cooking", skillHrid: "/skills/cooking", zh: "烹饪", gathering: false },
  { key: "brewing", skillHrid: "/skills/brewing", zh: "冲泡", gathering: false },
  { key: "alchemy", skillHrid: "/skills/alchemy", zh: "炼金", gathering: false },
  { key: "enhancing", skillHrid: "/skills/enhancing", zh: "强化", gathering: false, enhancing: true }
]);

export const COMBAT_ROOMS = Object.freeze([
  { key: "shadow_archer", monsterHrid: "/monsters/shadow_archer", zh: "暗影弓手", weakness: "刺/斩近战" },
  { key: "pyre_hunter", monsterHrid: "/monsters/pyre_hunter", zh: "炎焰猎手", weakness: "斩/砸近战" },
  { key: "frost_sniper", monsterHrid: "/monsters/frost_sniper", zh: "冰霜狙击", weakness: "砸/刺近战" },
  { key: "siren", monsterHrid: "/monsters/siren", zh: "海妖", weakness: "远程" },
  { key: "salamander", monsterHrid: "/monsters/salamander", zh: "火蝾螈", weakness: "远程" },
  { key: "dryad", monsterHrid: "/monsters/dryad", zh: "树妖", weakness: "远程" },
  { key: "giant_scorpion", monsterHrid: "/monsters/giant_scorpion", zh: "巨蝎", weakness: "水/自然法" },
  { key: "giant_mantis", monsterHrid: "/monsters/giant_mantis", zh: "巨螳螂", weakness: "自然/火法" },
  { key: "cyclops", monsterHrid: "/monsters/cyclops", zh: "独眼巨人", weakness: "火/水法" },
  { key: "mimic", monsterHrid: "/monsters/mimic", zh: "宝箱怪", weakness: "反伤/反击" }
]);

export const SKILL_BY_HRID = Object.freeze(Object.fromEntries(SKILL_ROOMS.map((item) => [item.skillHrid, item])));
export const COMBAT_BY_HRID = Object.freeze(Object.fromEntries(COMBAT_ROOMS.map((item) => [item.monsterHrid, item])));
export const ROOM_META_BY_KEY = Object.freeze(
  Object.fromEntries([
    ...SKILL_ROOMS.map((item) => [item.key, { ...item, isCombat: false }]),
    ...COMBAT_ROOMS.map((item) => [item.key, { ...item, isCombat: true }])
  ])
);

// 火把保留率：基础 0%、进阶 10%、专家 20%
export const TORCH_PRESERVE_RATES = Object.freeze({
  "/items/basic_torch": 0,
  "/items/advanced_torch": 0.1,
  "/items/expert_torch": 0.2
});

// 斗篷唯一权威等级上限（高于上限每级 -2% 成功率）
export const SHROUD_CAPS = Object.freeze({
  "/items/basic_shroud": 50,
  "/items/advanced_shroud": 100,
  "/items/expert_shroud": 999
});

export const ROOM_DURATION_SECONDS = 120;
export const BASE_SKILLING_ACTION_SECONDS = 10;
export const BASE_ENHANCING_ACTION_SECONDS = 8;
export const ENHANCING_TARGET_LEVEL = 5;
export const TRAVEL_SECONDS = 1;
export const INITIAL_TRAVEL_SECONDS = 3;

export const DEFAULT_VARIANTS = Object.freeze({
  shroudRevealsNeighbors: true,
  shroudFailConsumes: true,
  shroudFailReveals: false,
  shroudConsumesTorch: false,
  treasureConsumesTorch: true,
  exitConsumesTorch: true,
  revealNeighborsOn: "clear", // "clear" | "enter"
  levelDistribution: "uniform", // "uniform" | "triangular"
  skillingCombatRatio: 0.5,
  roomTypeWeights: null,
  treasurePlacement: "uniform", // "uniform" | "far_from_start" | "near_exit"
  guaranteePathWithoutShroud: false,
  treasureBoxesCoupled: true,
  refundUnusedSupplies: false,
  manualRetryCap: Infinity,
  fullAutoTieBreak: "distance_then_id" // "distance_then_id" | "id" | "lowest_level"
});

export function normalizeVariants(overrides) {
  if (!overrides || typeof overrides !== "object") return { ...DEFAULT_VARIANTS };
  const out = { ...DEFAULT_VARIANTS };
  for (const key of Object.keys(DEFAULT_VARIANTS)) {
    if (overrides[key] !== undefined) out[key] = overrides[key];
  }
  if (!["clear", "enter"].includes(out.revealNeighborsOn)) out.revealNeighborsOn = "clear";
  if (!["uniform", "triangular"].includes(out.levelDistribution)) out.levelDistribution = "uniform";
  if (!["uniform", "far_from_start", "near_exit"].includes(out.treasurePlacement)) out.treasurePlacement = "uniform";
  if (!["distance_then_id", "id", "lowest_level"].includes(out.fullAutoTieBreak)) {
    out.fullAutoTieBreak = "distance_then_id";
  }
  const ratio = Number(out.skillingCombatRatio);
  out.skillingCombatRatio = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0.5;
  if (out.manualRetryCap !== Infinity) {
    const cap = Math.floor(Number(out.manualRetryCap));
    out.manualRetryCap = Number.isFinite(cap) && cap >= 1 ? cap : Infinity;
  }
  return out;
}

export function getGridSize(floor) {
  if (!floor || floor <= 0) return 4;
  if (floor >= 5) return 8;
  return 3 + Math.floor(floor);
}

export function floorLevelRange(floor) {
  const f = Math.max(1, Math.floor(Number(floor) || 1));
  return { min: f * 20, max: f * 20 + 20 };
}

export function treasureCountForFloor(floor) {
  const f = Math.max(1, Math.floor(Number(floor) || 1));
  return Math.min(f, 6);
}

export function getTorchPreserveRate(torchItemHrid) {
  return Object.hasOwn(TORCH_PRESERVE_RATES, torchItemHrid) ? TORCH_PRESERVE_RATES[torchItemHrid] : 0;
}

// 唯一权威斗篷成功率公式（吸收原 runtime/shrouds.js）
export function shroudSuccessRate(item, level) {
  if (!Object.hasOwn(SHROUD_CAPS, item) || !Number.isFinite(level) || level < 0) return null;
  return Math.max(0, 1 - Math.max(0, level - SHROUD_CAPS[item]) * 0.02);
}

// 仅基于已可见房间等级标注为地图补充斗篷破局概率与余量，绝不读取隐藏房间
export function applyShrouds(map, state) {
  const labyrinth = state?.characterLabyrinth;
  const rows = labyrinth?.roomData;
  const matched = matchRoomDataGrid(rows, map.size);
  const item = matched ? labyrinth.shroudItemHrid : null;
  const rawCount = matched ? labyrinth.shroudCount : null;
  map.forcePlanningEnabled = true;
  map.shroudInfoKnown = Object.hasOwn(SHROUD_CAPS, item);
  map.shroudCount = Number.isInteger(rawCount) && rawCount >= 0 ? rawCount : null;
  for (const cell of map.cells) {
    const match = String(cell.label || "").match(/^(?:Lv\.?\s*)?(\d+)$/i);
    cell.forceChance =
      cell.revealed && cell.type === "challenge" && match ? shroudSuccessRate(item, Number(match[1])) : null;
  }
  return map;
}

export function getShroudSuccessRate(shroudItemHrid, roomLevel, options = {}) {
  if (options.strict) return shroudSuccessRate(shroudItemHrid, roomLevel);
  if (!shroudItemHrid || !roomLevel) return 1;
  const rate = shroudSuccessRate(shroudItemHrid, roomLevel);
  return rate === null ? 1 : rate;
}

export function resolveSize(labyrinth, size) {
  if (Number.isInteger(size) && size > 0) return size;
  if (Array.isArray(labyrinth?.roomData) && labyrinth.roomData.length > 0) return labyrinth.roomData.length;
  return getGridSize(labyrinth?.currentFloor || 1);
}

export function getRoomAt(roomData, x, y) {
  return roomData && roomData[y] && roomData[y][x] ? roomData[y][x] : null;
}

export function isRoomVisible(labyrinth, x, y) {
  if (!labyrinth) return false;
  const room = getRoomAt(labyrinth.roomData, x, y);
  if (!room || typeof room !== "object") return false;
  if (room.revealed === false) return false;
  return Object.keys(room).length > 0;
}

export function isRoomCleared(labyrinth, x, y) {
  if (!labyrinth) return false;
  const room = getRoomAt(labyrinth.roomData, x, y);
  return room?.isCleared === true;
}

export function getRoomTypeKey(room) {
  if (!room) return null;
  if (room.roomType === ROOM_TYPE.SKILLING && room.skillHrid) {
    const parts = String(room.skillHrid).split("/");
    return parts[parts.length - 1] || null;
  }
  if (room.roomType === ROOM_TYPE.COMBAT && room.monsterHrid) {
    const parts = String(room.monsterHrid).split("/");
    return parts[parts.length - 1] || null;
  }
  return null;
}

export function wouldRoomBeSkipped(room, ctx = {}) {
  if (!room) return false;
  if (room.roomType !== ROOM_TYPE.SKILLING && room.roomType !== ROOM_TYPE.COMBAT) return false;
  const key = getRoomTypeKey(room);
  if (!key) return false;

  let threshold;
  if (typeof ctx.getSkipThreshold === "function") threshold = ctx.getSkipThreshold(key, room);
  else if (ctx.skipThresholds && Object.hasOwn(ctx.skipThresholds, key)) threshold = ctx.skipThresholds[key];
  else if (ctx.profile?.rooms?.[key] && Object.hasOwn(ctx.profile.rooms[key], "skipThreshold")) {
    threshold = ctx.profile.rooms[key].skipThreshold;
  }

  let effectiveLevel = 0;
  if (typeof ctx.getEffectiveLevel === "function") effectiveLevel = Number(ctx.getEffectiveLevel(room, key)) || 0;
  else if (ctx.effectiveLevels && Object.hasOwn(ctx.effectiveLevels, key)) {
    effectiveLevel = Number(ctx.effectiveLevels[key]) || 0;
  } else if (ctx.profile?.rooms?.[key]) {
    effectiveLevel = Number(ctx.profile.rooms[key].effectiveLevel) || 0;
  }

  return (room.recommendedLevel || 0) - effectiveLevel >= threshold;
}

export function getClearedRoomSet(labyrinth, size) {
  const n = resolveSize(labyrinth, size);
  const cleared = new Set();
  const roomData = labyrinth?.roomData;
  if (!roomData) return cleared;
  for (let y = 0; y < n; y += 1) {
    for (let x = 0; x < n; x += 1) {
      const room = getRoomAt(roomData, x, y);
      if (room?.isCleared) cleared.add(y * n + x);
    }
  }
  return cleared;
}

export function getConnectedClearedRoomSet(labyrinth, size) {
  const n = resolveSize(labyrinth, size);
  const cleared = getClearedRoomSet(labyrinth, n);
  const connected = new Set();
  if (!cleared.has(0)) return connected;
  connected.add(0);
  const queue = [0];
  for (let i = 0; i < queue.length; i += 1) {
    for (const next of gridNeighbors(queue[i], n)) {
      if (!connected.has(next) && cleared.has(next)) {
        connected.add(next);
        queue.push(next);
      }
    }
  }
  return connected;
}

export function isAdjacentToSet(x, y, idSet, size) {
  if (x < 0 || x >= size || y < 0 || y >= size) return false;
  return gridNeighbors(y * size + x, size).some((n) => idSet.has(n));
}

export function isValidShroudTarget(x, y, labyrinth, options = {}) {
  if (!labyrinth || !labyrinth.roomData) return false;
  if (isRoomCleared(labyrinth, x, y)) return false;
  if (!isRoomVisible(labyrinth, x, y)) return false;
  const room = getRoomAt(labyrinth.roomData, x, y);
  if (!room) return false;
  if (room.roomType !== ROOM_TYPE.SKILLING && room.roomType !== ROOM_TYPE.COMBAT) return false;
  const rate = getShroudSuccessRate(labyrinth.shroudItemHrid, room.recommendedLevel, options);
  return Number.isFinite(rate) && rate > 0;
}

export function getBeaconPattern(beaconItemHrid, options = {}) {
  if (Object.hasOwn(BEACON_PATTERNS, beaconItemHrid)) return BEACON_PATTERNS[beaconItemHrid];
  return options.strict ? null : BEACON_PATTERNS["/items/basic_beacon"];
}

export function getBeaconPatternStrict(beaconItemHrid) {
  return getBeaconPattern(beaconItemHrid, { strict: true });
}

export function getBeaconRevealRooms(labyrinth, cx, cy, options = {}) {
  if (!labyrinth || !labyrinth.beaconItemHrid) return [];
  const n = resolveSize(labyrinth, options.size);
  const pattern = getBeaconPattern(labyrinth.beaconItemHrid, options);
  if (!pattern) return [];
  const out = [];
  for (let i = 0; i < pattern.length; i += 1) {
    const nx = cx + pattern[i][0];
    const ny = cy + pattern[i][1];
    if (nx >= 0 && nx < n && ny >= 0 && ny < n) {
      if ((nx === n - 1 && ny === n - 1) || isRoomVisible(labyrinth, nx, ny)) continue;
      out.push({ x: nx, y: ny });
    }
  }
  return out;
}

// 确定性计数器随机流：hash(seed, stream, floor, x, y, attempt, draw)
const STREAM_IDS = Object.freeze({
  mapgen: 1,
  room: 2,
  reward: 3,
  shroud: 4,
  torch: 5
});

function streamCode(stream) {
  if (typeof stream === "number") return stream >>> 0;
  if (Object.hasOwn(STREAM_IDS, stream)) return STREAM_IDS[stream];
  let h = 2166136261;
  const str = String(stream || "");
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mix32(h, v) {
  let k = v >>> 0;
  k = Math.imul(k, 0xcc9e2d51);
  k = (k << 15) | (k >>> 17);
  k = Math.imul(k, 0x1b873593);
  h ^= k;
  h = (h << 13) | (h >>> 19);
  return (Math.imul(h, 5) + 0xe6546b64) >>> 0;
}

export function hashStreamUint32(seed, stream, floor = 0, x = 0, y = 0, attempt = 0, draw = 0) {
  let h = (Number(seed) >>> 0) ^ 0x9e3779b9;
  h = mix32(h, streamCode(stream));
  h = mix32(h, Number(floor) | 0);
  h = mix32(h, Number(x) | 0);
  h = mix32(h, Number(y) | 0);
  h = mix32(h, Number(attempt) | 0);
  h = mix32(h, Number(draw) | 0);
  h ^= 28;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

export function hashStream(seed, stream, floor = 0, x = 0, y = 0, attempt = 0, draw = 0) {
  return hashStreamUint32(seed, stream, floor, x, y, attempt, draw) / 4294967296;
}

export function createCounterRng(seed, stream, floor = 0, x = 0, y = 0, attempt = 0) {
  let draw = 0;
  return {
    next() {
      return hashStream(seed, stream, floor, x, y, attempt, draw++);
    },
    int(min, max) {
      return min + Math.floor(this.next() * (max - min + 1));
    },
    pick(list) {
      return list[Math.floor(this.next() * list.length)];
    },
    weightedPick(list, weights) {
      let total = 0;
      for (let i = 0; i < list.length; i += 1) total += Math.max(0, Number(weights[i]) || 0);
      if (total <= 0) return this.pick(list);
      let r = this.next() * total;
      for (let i = 0; i < list.length; i += 1) {
        r -= Math.max(0, Number(weights[i]) || 0);
        if (r < 0) return list[i];
      }
      return list[list.length - 1];
    },
    shuffle(list) {
      const arr = [...list];
      for (let i = arr.length - 1; i > 0; i -= 1) {
        const j = Math.floor(this.next() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return arr;
    }
  };
}
