// Shared pure labyrinth rules kernel (no DOM). Used by both the runtime planner and the local sandbox.
(function (root, factory) {
  const api = factory(
    typeof module === "object" && module.exports ? require("../core.js") : root.MwiLabyrinthCore,
    typeof module === "object" && module.exports ? require("../runtime/beacons.js") : root.MwiLabyrinthBeacons,
    typeof module === "object" && module.exports ? require("../runtime/shrouds.js") : root.MwiLabyrinthShrouds
  );
  api.__factory = factory;
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MwiLabyrinthRules = api;
})(globalThis, function (core, beacons, shrouds) {
  "use strict";

  const ROOM_TYPE = Object.freeze({
    START: "/labyrinth_room_types/start",
    DESCEND: "/labyrinth_room_types/descend",
    COMBAT: "/labyrinth_room_types/combat",
    SKILLING: "/labyrinth_room_types/skilling",
    TREASURE: "/labyrinth_room_types/treasure"
  });

  const SKILL_ROOMS = Object.freeze([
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

  const COMBAT_ROOMS = Object.freeze([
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

  const SKILL_BY_HRID = Object.freeze(Object.fromEntries(SKILL_ROOMS.map((item) => [item.skillHrid, item])));
  const COMBAT_BY_HRID = Object.freeze(Object.fromEntries(COMBAT_ROOMS.map((item) => [item.monsterHrid, item])));
  const ROOM_META_BY_KEY = Object.freeze(
    Object.fromEntries([
      ...SKILL_ROOMS.map((item) => [item.key, { ...item, isCombat: false }]),
      ...COMBAT_ROOMS.map((item) => [item.key, { ...item, isCombat: true }])
    ])
  );

  // Official guide (game-readable.js L15032): Basic 0%, Advanced 10%, Expert 20%.
  const TORCH_PRESERVE_RATES = Object.freeze({
    "/items/basic_torch": 0,
    "/items/advanced_torch": 0.1,
    "/items/expert_torch": 0.2
  });

  // Client ue.getShroudSuccessRate caps (game-readable.js L4470).
  const SHROUD_CAPS = Object.freeze({
    "/items/basic_shroud": 50,
    "/items/advanced_shroud": 100,
    "/items/expert_shroud": 999
  });

  const ROOM_DURATION_SECONDS = 120;
  const BASE_SKILLING_ACTION_SECONDS = 10;
  const BASE_ENHANCING_ACTION_SECONDS = 8;
  const ENHANCING_TARGET_LEVEL = 5;
  const TRAVEL_SECONDS = 1;
  const INITIAL_TRAVEL_SECONDS = 3;

  // Unpublished server rules parameterized as explicit switches (defaults follow plan §2.2).
  const DEFAULT_VARIANTS = Object.freeze({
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

  function normalizeVariants(overrides) {
    if (!overrides || typeof overrides !== "object") return { ...DEFAULT_VARIANTS };
    const out = { ...DEFAULT_VARIANTS };
    for (const key of Object.keys(DEFAULT_VARIANTS)) {
      if (overrides[key] !== undefined) out[key] = overrides[key];
    }
    if (!["clear", "enter"].includes(out.revealNeighborsOn)) out.revealNeighborsOn = "clear";
    if (!["uniform", "triangular"].includes(out.levelDistribution)) out.levelDistribution = "uniform";
    if (!["uniform", "far_from_start", "near_exit"].includes(out.treasurePlacement)) out.treasurePlacement = "uniform";
    if (!["distance_then_id", "id", "lowest_level"].includes(out.fullAutoTieBreak))
      out.fullAutoTieBreak = "distance_then_id";
    const ratio = Number(out.skillingCombatRatio);
    out.skillingCombatRatio = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0.5;
    if (out.manualRetryCap !== Infinity) {
      const cap = Math.floor(Number(out.manualRetryCap));
      out.manualRetryCap = Number.isFinite(cap) && cap >= 1 ? cap : Infinity;
    }
    return out;
  }

  // Client ue.getGridSize (game-readable.js L4540).
  function getGridSize(floor) {
    if (!floor || floor <= 0) return 4;
    if (floor >= 5) return 8;
    return 3 + Math.floor(floor);
  }

  // Official guide: floor 1 is 20-40, +20 per floor.
  function floorLevelRange(floor) {
    const f = Math.max(1, Math.floor(Number(floor) || 1));
    return { min: f * 20, max: f * 20 + 20 };
  }

  // Official guide: number of treasure rooms equals floor number (capped at 6).
  function treasureCountForFloor(floor) {
    const f = Math.max(1, Math.floor(Number(floor) || 1));
    return Math.min(f, 6);
  }

  function getTorchPreserveRate(torchItemHrid) {
    return Object.hasOwn(TORCH_PRESERVE_RATES, torchItemHrid) ? TORCH_PRESERVE_RATES[torchItemHrid] : 0;
  }

  // Client ue.getRoomAt (game-readable.js L4673).
  function getRoomAt(roomData, x, y) {
    return roomData && roomData[y] && roomData[y][x] ? roomData[y][x] : null;
  }

  // Client ue.isRoomVisible (game-readable.js L4541-4545), also respecting sandbox's revealed flag.
  function isRoomVisible(labyrinth, x, y) {
    if (!labyrinth) return false;
    const room = getRoomAt(labyrinth.roomData, x, y);
    if (!room || typeof room !== "object") return false;
    if (room.revealed === false) return false;
    return Object.keys(room).length > 0;
  }

  // Client ue.isRoomCleared (game-readable.js L4546-4550).
  function isRoomCleared(labyrinth, x, y) {
    if (!labyrinth) return false;
    const room = getRoomAt(labyrinth.roomData, x, y);
    return room?.isCleared === true;
  }

  // Client getRoomTypeKeyFromRoom (game-readable.js L47829-47840).
  function getRoomTypeKey(room) {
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

  // Client wouldRoomBeSkipped (game-readable.js L47869-47877).
  function wouldRoomBeSkipped(room, ctx = {}) {
    if (!room) return false;
    if (room.roomType !== ROOM_TYPE.SKILLING && room.roomType !== ROOM_TYPE.COMBAT) return false;
    const key = getRoomTypeKey(room);
    if (!key) return false;
    let threshold;
    if (typeof ctx.getSkipThreshold === "function") threshold = ctx.getSkipThreshold(key, room);
    else if (ctx.skipThresholds && Object.hasOwn(ctx.skipThresholds, key)) threshold = ctx.skipThresholds[key];
    else if (ctx.profile?.rooms?.[key] && Object.hasOwn(ctx.profile.rooms[key], "skipThreshold"))
      threshold = ctx.profile.rooms[key].skipThreshold;

    let effectiveLevel = 0;
    if (typeof ctx.getEffectiveLevel === "function") effectiveLevel = Number(ctx.getEffectiveLevel(room, key)) || 0;
    else if (ctx.effectiveLevels && Object.hasOwn(ctx.effectiveLevels, key))
      effectiveLevel = Number(ctx.effectiveLevels[key]) || 0;
    else if (ctx.profile?.rooms?.[key]) effectiveLevel = Number(ctx.profile.rooms[key].effectiveLevel) || 0;

    return (room.recommendedLevel || 0) - effectiveLevel >= threshold;
  }

  function resolveSize(labyrinth, size) {
    if (Number.isInteger(size) && size > 0) return size;
    if (Array.isArray(labyrinth?.roomData) && labyrinth.roomData.length > 0) return labyrinth.roomData.length;
    return getGridSize(labyrinth?.currentFloor || 1);
  }

  // Client getClearedRoomSet (game-readable.js L46941-46951) using compact integer IDs (y * size + x).
  function getClearedRoomSet(labyrinth, size) {
    const n = resolveSize(labyrinth, size);
    const cleared = new Set();
    const roomData = labyrinth?.roomData;
    if (!roomData) return cleared;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const room = getRoomAt(roomData, x, y);
        if (room?.isCleared) cleared.add(y * n + x);
      }
    }
    return cleared;
  }

  // Client getConnectedClearedRoomSet (game-readable.js L46952-46975), reusing core.neighbors.
  function getConnectedClearedRoomSet(labyrinth, size) {
    const n = resolveSize(labyrinth, size);
    const cleared = getClearedRoomSet(labyrinth, n);
    const connected = new Set();
    if (!cleared.has(0)) return connected;
    connected.add(0);
    const queue = [0];
    for (let i = 0; i < queue.length; i++) {
      for (const next of core.neighbors(queue[i], n)) {
        if (!connected.has(next) && cleared.has(next)) {
          connected.add(next);
          queue.push(next);
        }
      }
    }
    return connected;
  }

  function isAdjacentToSet(x, y, idSet, size) {
    if (x < 0 || x >= size || y < 0 || y >= size) return false;
    return core.neighbors(y * size + x, size).some((n) => idSet.has(n));
  }

  function pathEntryToId(entry, size) {
    if (Number.isInteger(entry)) return entry >= 0 && entry < size * size ? entry : -1;
    if (entry && Number.isInteger(entry.x) && Number.isInteger(entry.y)) {
      if (entry.x < 0 || entry.x >= size || entry.y < 0 || entry.y >= size) return -1;
      return entry.y * size + entry.x;
    }
    return -1;
  }

  // Client isRoomPathable (game-readable.js L46904-46940), including BFS cleared-island absorption.
  function isRoomPathable(x, y, labyrinth, path, size, options = {}) {
    const roomData = labyrinth?.roomData;
    if (!roomData) return false;
    const n = resolveSize(labyrinth, size);
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= n || y < 0 || y >= n) return false;

    const room = getRoomAt(roomData, x, y);
    if (room) {
      if (room.roomType === ROOM_TYPE.START) return false;
      if (room.isCleared) return false;
      // Only consult skip rule on visible rooms (never leak hidden truth in sandbox).
      if (isRoomVisible(labyrinth, x, y) && !options.manualPathIgnoreSkip && wouldRoomBeSkipped(room, options)) {
        return false;
      }
    }

    const cleared = getClearedRoomSet(labyrinth, n);
    const connected = getConnectedClearedRoomSet(labyrinth, n);
    if (isAdjacentToSet(x, y, connected, n)) return true;

    const expanded = new Set(connected);
    for (const entry of path || []) {
      const hid = pathEntryToId(entry, n);
      if (hid < 0) continue;
      expanded.add(hid);
      const bfs = [hid];
      for (let i = 0; i < bfs.length; i++) {
        for (const next of core.neighbors(bfs[i], n)) {
          if (cleared.has(next) && !expanded.has(next)) {
            expanded.add(next);
            bfs.push(next);
          }
        }
      }
      if (isAdjacentToSet(x, y, expanded, n)) return true;
    }
    return false;
  }

  // Client ue.getShroudSuccessRate (game-readable.js L4649-4655), reusing shrouds.success.
  function getShroudSuccessRate(shroudItemHrid, roomLevel, options = {}) {
    if (options.strict) return shrouds.success(shroudItemHrid, roomLevel);
    if (!shroudItemHrid || !roomLevel) return 1;
    if (!Object.hasOwn(SHROUD_CAPS, shroudItemHrid)) return 1;
    const rate = shrouds.success(shroudItemHrid, roomLevel);
    return rate === null ? 1 : rate;
  }

  // Client isValidShroudTarget (game-readable.js L46990-46998).
  function isValidShroudTarget(x, y, labyrinth, options = {}) {
    if (!labyrinth || !labyrinth.roomData) return false;
    if (isRoomCleared(labyrinth, x, y)) return false;
    if (!isRoomVisible(labyrinth, x, y)) return false;
    const room = getRoomAt(labyrinth.roomData, x, y);
    if (!room) return false;
    if (room.roomType !== ROOM_TYPE.SKILLING && room.roomType !== ROOM_TYPE.COMBAT) return false;
    const rate = getShroudSuccessRate(labyrinth.shroudItemHrid, room.recommendedLevel, options);
    return Number.isFinite(rate) && rate > 0;
  }

  // Client ue.getBeaconPattern (game-readable.js L4791-4801), reusing beacons.patterns.
  function getBeaconPattern(beaconItemHrid, options = {}) {
    const patterns = beacons.patterns;
    if (Object.hasOwn(patterns, beaconItemHrid)) return patterns[beaconItemHrid];
    return options.strict ? null : patterns["/items/basic_beacon"];
  }

  // Client ue.getBeaconRevealRooms (game-readable.js L4802-4815).
  function getBeaconRevealRooms(labyrinth, cx, cy, options = {}) {
    if (!labyrinth || !labyrinth.beaconItemHrid) return [];
    const n = resolveSize(labyrinth, options.size);
    const pattern = getBeaconPattern(labyrinth.beaconItemHrid, options);
    if (!pattern) return [];
    const out = [];
    for (const [dx, dy] of pattern) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx >= 0 && nx < n && ny >= 0 && ny < n) {
        if ((nx === n - 1 && ny === n - 1) || isRoomVisible(labyrinth, nx, ny)) continue;
        out.push({ x: nx, y: ny });
      }
    }
    return out;
  }

  // Client isValidBeaconTarget (game-readable.js L46999-47002).
  function isValidBeaconTarget(x, y, labyrinth, size) {
    const n = resolveSize(labyrinth, size);
    return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < n && y >= 0 && y < n;
  }

  // Client canPathProceedWithoutTorches (game-readable.js L47047-47052).
  function canPathProceedWithoutTorches(labyrinth, path) {
    if (!labyrinth?.roomData || !Array.isArray(path) || path.length === 0) return false;
    const first = path[0];
    const room =
      typeof first === "number"
        ? getRoomAt(labyrinth.roomData, first % resolveSize(labyrinth), Math.floor(first / resolveSize(labyrinth)))
        : getRoomAt(labyrinth.roomData, first?.x, first?.y);
    return Boolean(room && room.entryCount > 0);
  }

  // Client canMakeAdditionalProgress (game-readable.js L47053-47073).
  function canMakeAdditionalProgress(labyrinth, options = {}) {
    if (!labyrinth) return false;
    if ((labyrinth.torchCount || 0) <= 0) return false;
    const n = resolveSize(labyrinth, options.size);
    const roomData = labyrinth.roomData;
    if (!roomData) return false;
    if (isRoomCleared(labyrinth, n - 1, n - 1)) return true;
    if ((labyrinth.shroudCount || 0) > 0) return true;
    const connected = getConnectedClearedRoomSet(labyrinth, n);
    const maxAttempts = Number.isFinite(Number(options.maxAttemptsPerRoom))
      ? Number(options.maxAttemptsPerRoom)
      : Number.isFinite(Number(options.profile?.maxAttemptsPerRoom))
        ? Number(options.profile.maxAttemptsPerRoom)
        : 1;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const room = getRoomAt(roomData, x, y);
        if (!room || room.isCleared) continue;
        const visible = isRoomVisible(labyrinth, x, y);
        if (visible && room.roomType === ROOM_TYPE.START) continue;
        if (!isAdjacentToSet(x, y, connected, n)) continue;
        if (!visible) return true; // Fog room `{}` is neither skipped nor failed in client.
        if (room.roomType === ROOM_TYPE.TREASURE || room.roomType === ROOM_TYPE.DESCEND) return true;
        if (!wouldRoomBeSkipped(room, options) && !((room.failCount || 0) >= maxAttempts)) return true;
      }
    }
    return false;
  }

  // Counter-based deterministic PRNG streams: hash(seed, stream, floor, x, y, attempt, draw).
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
    for (let i = 0; i < str.length; i++) {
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

  function hashStreamUint32(seed, stream, floor = 0, x = 0, y = 0, attempt = 0, draw = 0) {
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

  function hashStream(seed, stream, floor = 0, x = 0, y = 0, attempt = 0, draw = 0) {
    return hashStreamUint32(seed, stream, floor, x, y, attempt, draw) / 4294967296;
  }

  function createCounterRng(seed, stream, floor = 0, x = 0, y = 0, attempt = 0) {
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
        for (let i = 0; i < list.length; i++) total += Math.max(0, Number(weights[i]) || 0);
        if (total <= 0) return this.pick(list);
        let r = this.next() * total;
        for (let i = 0; i < list.length; i++) {
          r -= Math.max(0, Number(weights[i]) || 0);
          if (r < 0) return list[i];
        }
        return list[list.length - 1];
      },
      shuffle(list) {
        const arr = [...list];
        for (let i = arr.length - 1; i > 0; i--) {
          const j = Math.floor(this.next() * (i + 1));
          [arr[i], arr[j]] = [arr[j], arr[i]];
        }
        return arr;
      }
    };
  }

  return {
    ROOM_TYPE,
    SKILL_ROOMS,
    COMBAT_ROOMS,
    SKILL_BY_HRID,
    COMBAT_BY_HRID,
    ROOM_META_BY_KEY,
    TORCH_PRESERVE_RATES,
    SHROUD_CAPS,
    ROOM_DURATION_SECONDS,
    BASE_SKILLING_ACTION_SECONDS,
    BASE_ENHANCING_ACTION_SECONDS,
    ENHANCING_TARGET_LEVEL,
    TRAVEL_SECONDS,
    INITIAL_TRAVEL_SECONDS,
    DEFAULT_VARIANTS,
    normalizeVariants,
    getGridSize,
    floorLevelRange,
    treasureCountForFloor,
    getTorchPreserveRate,
    getRoomAt,
    isRoomVisible,
    isRoomCleared,
    getRoomTypeKey,
    wouldRoomBeSkipped,
    getClearedRoomSet,
    getConnectedClearedRoomSet,
    isAdjacentToSet,
    isRoomPathable,
    getShroudSuccessRate,
    isValidShroudTarget,
    getBeaconPattern,
    getBeaconRevealRooms,
    isValidBeaconTarget,
    canPathProceedWithoutTorches,
    canMakeAdditionalProgress,
    hashStreamUint32,
    hashStream,
    createCounterRng
  };
});
