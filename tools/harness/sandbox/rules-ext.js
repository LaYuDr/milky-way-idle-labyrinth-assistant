// 离线沙盒与跨层价值表 CLI 专属辅助模块（纯 ESM）：承接从运行时剥离的沙盒判定与 3D 单调价值表构建/导出

import { gridNeighbors } from "../../../src/core/utils.js";
import {
  ROOM_TYPE,
  DEFAULT_VARIANTS,
  normalizeVariants,
  resolveSize,
  getRoomAt,
  isRoomVisible,
  isRoomCleared,
  wouldRoomBeSkipped,
  getClearedRoomSet,
  getConnectedClearedRoomSet,
  isAdjacentToSet
} from "../../../src/planner/rules.js";
import { PRICING_MODE } from "../../../src/planner/route-plan.js";

export const DEFAULT_TORCH_BUCKETS = Object.freeze([0, 1, 6, 11, 21, 41]);

export function pathEntryToId(entry, size) {
  if (Number.isInteger(entry)) return entry >= 0 && entry < size * size ? entry : -1;
  if (entry && Number.isInteger(entry.x) && Number.isInteger(entry.y)) {
    if (entry.x < 0 || entry.x >= size || entry.y < 0 || entry.y >= size) return -1;
    return entry.y * size + entry.x;
  }
  return -1;
}

// 沙盒规则：客户端 isRoomPathable（含已清孤岛 BFS 吸收）
export function isRoomPathable(x, y, labyrinth, path, size, options = {}) {
  const roomData = labyrinth?.roomData;
  if (!roomData) return false;
  const n = resolveSize(labyrinth, size);
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= n || y < 0 || y >= n) return false;

  const room = getRoomAt(roomData, x, y);
  if (room) {
    if (room.roomType === ROOM_TYPE.START) return false;
    if (room.isCleared) return false;
    // 仅在可见格上应用跳过规则，避免沙盒泄漏隐藏真值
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
    for (let i = 0; i < bfs.length; i += 1) {
      for (const next of gridNeighbors(bfs[i], n)) {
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

// 沙盒规则：客户端 isValidBeaconTarget
export function isValidBeaconTarget(x, y, labyrinth, size) {
  const n = resolveSize(labyrinth, size);
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < n && y >= 0 && y < n;
}

// 沙盒规则：客户端 canPathProceedWithoutTorches
export function canPathProceedWithoutTorches(labyrinth, path) {
  if (!labyrinth?.roomData || !Array.isArray(path) || path.length === 0) return false;
  const first = path[0];
  const n = resolveSize(labyrinth);
  const room =
    typeof first === "number"
      ? getRoomAt(labyrinth.roomData, first % n, (first / n) | 0)
      : getRoomAt(labyrinth.roomData, first?.x, first?.y);
  return Boolean(room && room.entryCount > 0);
}

// 沙盒规则：客户端 canMakeAdditionalProgress
export function canMakeAdditionalProgress(labyrinth, options = {}) {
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
  for (let y = 0; y < n; y += 1) {
    for (let x = 0; x < n; x += 1) {
      const room = getRoomAt(roomData, x, y);
      if (!room || room.isCleared) continue;
      const visible = isRoomVisible(labyrinth, x, y);
      if (visible && room.roomType === ROOM_TYPE.START) continue;
      if (!isAdjacentToSet(x, y, connected, n)) continue;
      if (!visible) return true;
      if (room.roomType === ROOM_TYPE.TREASURE || room.roomType === ROOM_TYPE.DESCEND) return true;
      if (!wouldRoomBeSkipped(room, options) && !((room.failCount || 0) >= maxAttempts)) return true;
    }
  }
  return false;
}

// 一维 Pool-Adjacent-Violators (PAV) 单调非减回归
export function pavNonDecreasing(arr) {
  const n = arr.length;
  const blocks = [];
  for (let i = 0; i < n; i += 1) {
    let sum = Number(arr[i]) || 0;
    let count = 1;
    while (blocks.length > 0 && blocks[blocks.length - 1].mean > sum / count) {
      const prev = blocks.pop();
      sum += prev.sum;
      count += prev.count;
    }
    blocks.push({ sum, count, mean: sum / count });
  }
  const out = new Float64Array(n);
  let idx = 0;
  for (const b of blocks) {
    for (let k = 0; k < b.count; k += 1) out[idx++] = Math.max(0, b.mean);
  }
  return out;
}

// 三维库存轴 (s, b, t) 交替 PAV 投影 + 累计最大值确保严格单调非减
export function enforceMonotone3D(values, nS, nB, nT, iterations = 4) {
  const arr = Float64Array.from(values);
  const idx = (s, b, t) => (s * nB + b) * nT + t;

  for (let iter = 0; iter < iterations; iter += 1) {
    for (let b = 0; b < nB; b += 1) {
      for (let t = 0; t < nT; t += 1) {
        const line = new Float64Array(nS);
        for (let s = 0; s < nS; s += 1) line[s] = arr[idx(s, b, t)];
        const iso = pavNonDecreasing(line);
        for (let s = 0; s < nS; s += 1) arr[idx(s, b, t)] = iso[s];
      }
    }
    for (let s = 0; s < nS; s += 1) {
      for (let t = 0; t < nT; t += 1) {
        const line = new Float64Array(nB);
        for (let b = 0; b < nB; b += 1) line[b] = arr[idx(s, b, t)];
        const iso = pavNonDecreasing(line);
        for (let b = 0; b < nB; b += 1) arr[idx(s, b, t)] = iso[b];
      }
    }
    for (let s = 0; s < nS; s += 1) {
      for (let b = 0; b < nB; b += 1) {
        const line = new Float64Array(nT);
        for (let t = 0; t < nT; t += 1) line[t] = arr[idx(s, b, t)];
        const iso = pavNonDecreasing(line);
        for (let t = 0; t < nT; t += 1) arr[idx(s, b, t)] = iso[t];
      }
    }
  }

  for (let s = 0; s < nS; s += 1) {
    for (let b = 0; b < nB; b += 1) {
      for (let t = 0; t < nT; t += 1) {
        let v = Math.max(0, arr[idx(s, b, t)]);
        if (s > 0) v = Math.max(v, arr[idx(s - 1, b, t)]);
        if (b > 0) v = Math.max(v, arr[idx(s, b - 1, t)]);
        if (t > 0) v = Math.max(v, arr[idx(s, b, t - 1)]);
        arr[idx(s, b, t)] = v;
      }
    }
  }
  return arr;
}

export function lookupFloorValue(table, floor, s, b, t) {
  if (!table || !table.floors || !table.floors[String(floor)]) return null;
  const grid = table.floors[String(floor)];
  const nS = table.maxShrouds + 1;
  const nB = table.maxBeacons + 1;
  const buckets = table.torchBuckets || DEFAULT_TORCH_BUCKETS;
  const nT = buckets.length;
  if (!grid || grid.length !== nS * nB * nT) return null;

  const cs = Math.max(0, Math.min(table.maxShrouds, Math.round(Number(s) || 0)));
  const cb = Math.max(0, Math.min(table.maxBeacons, Math.round(Number(b) || 0)));
  const ct = Math.max(0, Number(t) || 0);

  const getAt = (ti) => Number(grid[(cs * nB + cb) * nT + ti]) || 0;
  if (ct <= buckets[0]) return getAt(0);
  if (ct >= buckets[nT - 1]) return getAt(nT - 1);

  for (let i = 1; i < nT; i += 1) {
    if (ct <= buckets[i]) {
      const lo = buckets[i - 1];
      const hi = buckets[i];
      const alpha = hi > lo ? (ct - lo) / (hi - lo) : 0;
      return getAt(i - 1) * (1 - alpha) + getAt(i) * alpha;
    }
  }
  return getAt(nT - 1);
}

export function exportValueTable(table) {
  if (!table || typeof table !== "object") throw new Error("跨层价值表对象无效");
  const floors = {};
  for (const [f, arr] of Object.entries(table.floors || {})) {
    floors[f] = Array.from(arr, (v) => Math.round((Number(v) || 0) * 1000) / 1000);
  }
  return {
    schemaVersion: 1,
    generatedAt: table.generatedAt || new Date().toISOString(),
    characterFingerprint: table.characterFingerprint || "default",
    pricingMode: table.pricingMode || PRICING_MODE.TOKEN_EQUIVALENT,
    maxShrouds: Number(table.maxShrouds) || 0,
    maxBeacons: Number(table.maxBeacons) || 0,
    torchBuckets: Array.from(table.torchBuckets || DEFAULT_TORCH_BUCKETS),
    variants: table.variants || DEFAULT_VARIANTS,
    floors
  };
}

export function importValueTable(raw) {
  const obj = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!obj || obj.schemaVersion !== 1 || !obj.floors || typeof obj.floors !== "object") {
    throw new Error("跨层价值表 JSON 格式无效");
  }
  const maxShrouds = Math.floor(Number(obj.maxShrouds));
  const maxBeacons = Math.floor(Number(obj.maxBeacons));
  const torchBuckets = Array.isArray(obj.torchBuckets) ? obj.torchBuckets.map(Number) : [...DEFAULT_TORCH_BUCKETS];
  if (!Number.isInteger(maxShrouds) || maxShrouds < 0 || !Number.isInteger(maxBeacons) || maxBeacons < 0) {
    throw new Error("跨层价值表维度无效");
  }
  const expectedLen = (maxShrouds + 1) * (maxBeacons + 1) * torchBuckets.length;
  const floors = {};
  for (const [f, arr] of Object.entries(obj.floors)) {
    const isTyped = arr instanceof Float64Array;
    if ((!Array.isArray(arr) && !isTyped) || arr.length !== expectedLen) {
      throw new Error(`第 ${f} 层价值表长度不匹配`);
    }
    floors[String(f)] = isTyped ? arr : Float64Array.from(arr, (v) => (Number.isFinite(Number(v)) ? Number(v) : 0));
  }
  return {
    schemaVersion: 1,
    generatedAt: obj.generatedAt || null,
    characterFingerprint: String(obj.characterFingerprint || "default"),
    pricingMode: PRICING_MODE.TOKEN_EQUIVALENT,
    maxShrouds,
    maxBeacons,
    torchBuckets,
    variants: normalizeVariants(obj.variants),
    floors
  };
}
