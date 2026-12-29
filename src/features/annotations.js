// 迷宫地图标记纯数据模型与撤销/重做状态管理：
// - 支持外部传入或共享探照灯模式计算（内置默认初级/高级/专家探照灯形状兜底）；
// - 保留按楼层存储与旧楼层 LRU 淘汰（最多 6 层）、撤销/重做栈、正交拖拽插值、路线双槽位与 5 种贴纸。

import { STORAGE_KEYS } from "../core/config.js";

export const STORAGE_KEY = STORAGE_KEYS.ANNOTATIONS;
const LEGACY_STORAGE_KEY = "mwi-labyrinth:map-annotations:v1";
export const MAX_FLOORS = 6;
export const DEFAULT_MAX_HISTORY = 40;
const SAVE_DEBOUNCE_MS = 200;

const storageCache = new WeakMap();
const dirtyStorageEntries = new Set();
let lifecycleFlushBound = false;

function ensureLifecycleFlushListeners() {
  if (lifecycleFlushBound) return;
  const win = globalThis.window;
  const doc = globalThis.document;
  if (!win && !doc) return;
  lifecycleFlushBound = true;
  const flushAll = () => {
    flushFloorStorage();
  };
  win?.addEventListener?.("pagehide", flushAll);
  doc?.addEventListener?.("visibilitychange", () => {
    if (doc.hidden) flushAll();
  });
}

export const TOOLS = Object.freeze([
  Object.freeze({ id: "path", label: "画路线", key: "1", tone: "teal", color: "#91d8e4" }),
  Object.freeze({ id: "star", label: "必去", key: "2", tone: "gold", color: "#efc778" }),
  Object.freeze({ id: "shroud", label: "斗篷", key: "3", tone: "orange", color: "#ffad66" }),
  Object.freeze({ id: "beacon", label: "探照灯", key: "4", tone: "sky", color: "#7dd3fc" }),
  Object.freeze({ id: "avoid", label: "避开", key: "5", tone: "rose", color: "#fb7185" }),
  Object.freeze({ id: "maybe", label: "备选", key: "6", tone: "purple", color: "#c084fc" })
]);

export const STICKER_IDS = new Set(["star", "shroud", "beacon", "avoid", "maybe"]);
export const ROUTE_SLOTS = new Set(["primary", "alt"]);

// 与客户端 getBeaconPattern 一致的默认探照灯模式（支持调用方外部注入覆盖）
export const DEFAULT_BEACON_PATTERNS = Object.freeze({
  "/items/basic_beacon": Object.freeze([
    [0, -1],
    [-1, 0],
    [0, 0],
    [1, 0],
    [0, 1]
  ]),
  "/items/advanced_beacon": Object.freeze([
    [-1, -1],
    [0, -1],
    [1, -1],
    [-1, 0],
    [0, 0],
    [1, 0],
    [-1, 1],
    [0, 1],
    [1, 1]
  ]),
  "/items/expert_beacon": Object.freeze([
    [-2, 0],
    [-1, 0],
    [0, 0],
    [1, 0],
    [2, 0],
    [-1, 1],
    [0, 1],
    [1, 1],
    [-1, -1],
    [0, -1],
    [1, -1],
    [0, 2],
    [0, -2]
  ])
});

const FALLBACK_BEACON_PATTERN = DEFAULT_BEACON_PATTERNS["/items/advanced_beacon"];

export function createEmpty() {
  return {
    routes: { primary: [], alt: [] },
    stickers: {}
  };
}

export function clone(data) {
  return {
    routes: {
      primary: Array.isArray(data?.routes?.primary) ? [...data.routes.primary] : [],
      alt: Array.isArray(data?.routes?.alt) ? [...data.routes.alt] : []
    },
    stickers: data?.stickers && typeof data.stickers === "object" ? { ...data.stickers } : {}
  };
}

function validCellId(id, maxCells) {
  return Number.isInteger(id) && id >= 0 && (maxCells == null || id < maxCells);
}

function normalizeRoute(list, maxCells) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    if (!validCellId(raw, maxCells) || seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
  }
  return out;
}

export function normalize(raw, maxCells = null) {
  const empty = createEmpty();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return empty;
  const routes = {
    primary: normalizeRoute(raw.routes?.primary, maxCells),
    alt: normalizeRoute(raw.routes?.alt, maxCells)
  };
  const stickers = {};
  if (raw.stickers && typeof raw.stickers === "object" && !Array.isArray(raw.stickers)) {
    for (const [key, value] of Object.entries(raw.stickers)) {
      if (!/^\d+$/.test(key) || !STICKER_IDS.has(value)) continue;
      const id = Number(key);
      if (!validCellId(id, maxCells)) continue;
      stickers[id] = value;
    }
  }
  return { routes, stickers };
}

export function isEmpty(data) {
  if (!data) return true;
  return !data.routes?.primary?.length && !data.routes?.alt?.length && Object.keys(data.stickers || {}).length === 0;
}

export function isAdjacent(a, b, size) {
  if (!Number.isInteger(size) || size < 1) return false;
  return Math.abs((a % size) - (b % size)) + Math.abs(Math.floor(a / size) - Math.floor(b / size)) === 1;
}

// 正交网格插值：保证快速拖拽或拐弯时不漏格
export function interpolateCells(fromId, toId, size, { preferHorizontal = true, avoid = null } = {}) {
  const maxCells = Number.isInteger(size) && size > 0 ? size * size : 0;
  if (!validCellId(fromId, maxCells) || !validCellId(toId, maxCells) || fromId === toId) return [];
  let cx = fromId % size;
  let cy = Math.floor(fromId / size);
  const tx = toId % size;
  const ty = Math.floor(toId / size);
  const totalDx = Math.abs(tx - cx);
  const totalDy = Math.abs(ty - cy);
  const out = [];
  const maxSteps = totalDx + totalDy;
  for (let step = 0; step < maxSteps; step += 1) {
    const remX = tx - cx;
    const remY = ty - cy;
    let moveX;
    if (remX === 0) moveX = false;
    else if (remY === 0) moveX = true;
    else {
      const candX = cy * size + (cx + Math.sign(remX));
      const candY = (cy + Math.sign(remY)) * size + cx;
      const avoidX = Boolean(avoid && avoid.has(candX));
      const avoidY = Boolean(avoid && avoid.has(candY));
      if (avoidX !== avoidY) {
        moveX = !avoidX;
      } else {
        const nx = Math.abs(remX) * totalDy;
        const ny = Math.abs(remY) * totalDx;
        moveX = nx === ny ? preferHorizontal : nx > ny;
      }
    }
    if (moveX) cx += Math.sign(remX);
    else cy += Math.sign(remY);
    out.push(cy * size + cx);
  }
  return out;
}

export function stepPath(data, slot, id, isStart, size, options = {}) {
  const maxCells = Number.isInteger(size) && size > 0 ? size * size : 0;
  if (!ROUTE_SLOTS.has(slot) || !validCellId(id, maxCells)) return { data, changed: false };
  const next = clone(data);
  const arr = next.routes[slot];
  if (isStart) {
    if (arr.length && arr[arr.length - 1] === id) {
      arr.pop();
      return { data: next, changed: true };
    }
    const existing = arr.indexOf(id);
    if (existing >= 0) {
      next.routes[slot] = arr.slice(0, existing + 1);
      return { data: next, changed: existing + 1 !== arr.length };
    }
    if (!arr.length) {
      arr.push(id);
      return { data: next, changed: true };
    }
    const last = arr[arr.length - 1];
    if (isAdjacent(last, id, size)) {
      arr.push(id);
      return { data: next, changed: true };
    }
    const sameAxis = last % size === id % size || Math.floor(last / size) === Math.floor(id / size);
    if (sameAxis) {
      const segment = interpolateCells(last, id, size);
      const occupied = new Set(arr);
      if (segment.length && segment.every((cellId) => !occupied.has(cellId))) {
        arr.push(...segment);
        return { data: next, changed: true };
      }
    }
    next.routes[slot] = [id];
    return { data: next, changed: true };
  }
  if (!arr.length) {
    arr.push(id);
    return { data: next, changed: true };
  }
  const last = arr[arr.length - 1];
  if (last === id) return { data, changed: false };
  const existing = arr.indexOf(id);
  if (existing >= 0) {
    next.routes[slot] = arr.slice(0, existing + 1);
    return { data: next, changed: true };
  }
  const occupied = new Set(arr);
  const segment = interpolateCells(last, id, size, {
    preferHorizontal: options.preferHorizontal !== false,
    avoid: occupied
  });
  let changed = false;
  for (const cellId of segment) {
    if (occupied.has(cellId)) break;
    arr.push(cellId);
    occupied.add(cellId);
    changed = true;
  }
  return { data: changed ? next : data, changed };
}

export function applySticker(data, id, tool, mode, maxCells = null) {
  if (!validCellId(id, maxCells)) return { data, changed: false };
  const next = clone(data);
  if (mode === "erase") {
    let changed = false;
    if (Object.prototype.hasOwnProperty.call(next.stickers, id)) {
      delete next.stickers[id];
      changed = true;
    }
    for (const slot of ROUTE_SLOTS) {
      const idx = next.routes[slot].indexOf(id);
      if (idx >= 0) {
        next.routes[slot] = next.routes[slot].slice(0, idx);
        changed = true;
      }
    }
    return { data: changed ? next : data, changed };
  }
  if (!STICKER_IDS.has(tool)) return { data, changed: false };
  const current = next.stickers[id];
  if (mode === "add") {
    if (current === tool) return { data, changed: false };
    next.stickers[id] = tool;
    return { data: next, changed: true };
  }
  if (mode === "remove") {
    if (current !== tool) return { data, changed: false };
    delete next.stickers[id];
    return { data: next, changed: true };
  }
  if (current === tool) delete next.stickers[id];
  else next.stickers[id] = tool;
  return { data: next, changed: true };
}

function parseStoreJson(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const floors =
      parsed.floors && typeof parsed.floors === "object" && !Array.isArray(parsed.floors) ? parsed.floors : {};
    const order = Array.isArray(parsed.order)
      ? parsed.order.filter((key) => typeof key === "string" && Object.prototype.hasOwnProperty.call(floors, key))
      : Object.keys(floors);
    return { order, floors };
  } catch {
    return null;
  }
}

function readStoreRaw(storage) {
  if (!storage || typeof storage.getItem !== "function") {
    return { raw: null, parsed: { order: [], floors: {} } };
  }
  try {
    const raw = storage.getItem(STORAGE_KEY);
    const current = parseStoreJson(raw);
    if (current) return { raw, parsed: current };
    if (raw) return { raw, parsed: { order: [], floors: {} } };
    const legacy = parseStoreJson(storage.getItem(LEGACY_STORAGE_KEY));
    return { raw: null, parsed: legacy || { order: [], floors: {} } };
  } catch {
    return { raw: null, parsed: { order: [], floors: {} } };
  }
}

function getCacheEntry(storage, { checkExternal = false } = {}) {
  let entry = storageCache.get(storage);
  if (!entry) {
    const { raw, parsed } = readStoreRaw(storage);
    entry = {
      storage,
      parsed,
      lastWrittenRaw: raw,
      hasWritten: false,
      lastWriteAt: 0,
      lastOk: true,
      dirty: false,
      timer: null
    };
    storageCache.set(storage, entry);
    return entry;
  }
  if (checkExternal && typeof storage.getItem === "function") {
    try {
      const currentRaw = storage.getItem(STORAGE_KEY);
      if (currentRaw !== entry.lastWrittenRaw) {
        if (entry.timer !== null) {
          clearTimeout(entry.timer);
          entry.timer = null;
        }
        entry.dirty = false;
        dirtyStorageEntries.delete(entry);
        const { raw, parsed } = readStoreRaw(storage);
        entry.parsed = parsed;
        entry.lastWrittenRaw = raw;
      }
    } catch {
      /* 保留当前内存缓存 */
    }
  }
  return entry;
}

function writeCacheEntryNow(entry) {
  if (entry.timer !== null) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  dirtyStorageEntries.delete(entry);
  const raw = JSON.stringify({ order: entry.parsed.order, floors: entry.parsed.floors });
  try {
    entry.storage.setItem(STORAGE_KEY, raw);
    entry.lastWrittenRaw = raw;
    entry.hasWritten = true;
    entry.lastWriteAt = Date.now();
    entry.lastOk = true;
    entry.dirty = false;
    return true;
  } catch {
    entry.lastOk = false;
    entry.dirty = false;
    return false;
  }
}

export function flushFloorStorage(storage = null) {
  if (storage && typeof storage === "object") {
    const entry = storageCache.get(storage);
    if (!entry) return true;
    if (!entry.dirty && entry.timer === null) return entry.lastOk;
    return writeCacheEntryNow(entry);
  }
  let allOk = true;
  for (const entry of [...dirtyStorageEntries]) {
    if (!writeCacheEntryNow(entry)) allOk = false;
  }
  return allOk;
}

export function loadFloor(storage, floorKey, maxCells = null) {
  if (!storage || typeof storage.getItem !== "function" || typeof floorKey !== "string" || !floorKey) {
    return createEmpty();
  }
  const entry = getCacheEntry(storage, { checkExternal: true });
  return normalize(entry.parsed.floors[floorKey], maxCells);
}

export function saveFloor(storage, floorKey, data, maxCells = null, options = null) {
  if (!storage || typeof storage.setItem !== "function" || typeof floorKey !== "string" || !floorKey) return false;
  ensureLifecycleFlushListeners();
  const entry = getCacheEntry(storage, { checkExternal: false });
  const cleaned = normalize(data, maxCells);
  const order = entry.parsed.order.filter((key) => key !== floorKey);
  const floors = { ...entry.parsed.floors };
  if (isEmpty(cleaned)) {
    delete floors[floorKey];
  } else {
    floors[floorKey] = cleaned;
    order.push(floorKey);
    while (order.length > MAX_FLOORS) {
      const oldest = order.shift();
      delete floors[oldest];
    }
  }
  entry.parsed = { order, floors };

  const now = Date.now();
  const immediate =
    Boolean(options?.immediate) || !entry.hasWritten || !entry.lastOk || now - entry.lastWriteAt >= SAVE_DEBOUNCE_MS;
  if (immediate) {
    return writeCacheEntryNow(entry);
  }

  entry.dirty = true;
  dirtyStorageEntries.add(entry);
  if (entry.timer === null) {
    const delay = Math.max(10, SAVE_DEBOUNCE_MS - (now - entry.lastWriteAt));
    entry.timer = setTimeout(() => {
      entry.timer = null;
      if (entry.dirty) writeCacheEntryNow(entry);
    }, delay);
    if (typeof entry.timer?.unref === "function") entry.timer.unref();
  }
  return true;
}

export function resolveBeaconPattern(itemHrid, patternsMap = DEFAULT_BEACON_PATTERNS) {
  const source = patternsMap || DEFAULT_BEACON_PATTERNS;
  if (itemHrid && Object.prototype.hasOwnProperty.call(source, itemHrid)) return source[itemHrid];
  if (itemHrid && Object.prototype.hasOwnProperty.call(DEFAULT_BEACON_PATTERNS, itemHrid)) {
    return DEFAULT_BEACON_PATTERNS[itemHrid];
  }
  return FALLBACK_BEACON_PATTERN;
}

export function beaconPreviewCells(data, map, patternsMap = DEFAULT_BEACON_PATTERNS) {
  const out = new Set();
  if (!data?.stickers || !map || !Number.isInteger(map.size) || !Array.isArray(map.cells)) return out;
  const pattern = resolveBeaconPattern(map.beaconAdvice?.item, patternsMap);
  const size = map.size;
  const exitId = map.cells.length - 1;
  for (const [idStr, kind] of Object.entries(data.stickers)) {
    if (kind !== "beacon") continue;
    const id = Number(idStr);
    if (!validCellId(id, map.cells.length)) continue;
    const cx = id % size;
    const cy = Math.floor(id / size);
    for (const [dx, dy] of pattern) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const target = ny * size + nx;
      const cell = map.cells[target];
      if (!cell || target === 0 || target === exitId || cell.revealed || cell.visited) continue;
      out.add(target);
    }
  }
  return out;
}

export function summarize(data, map, patternsMap = DEFAULT_BEACON_PATTERNS) {
  const primary = data?.routes?.primary || [];
  const alt = data?.routes?.alt || [];
  const stickers = data?.stickers || {};
  let shrouds = 0;
  let beacons = 0;
  let stars = 0;
  let avoids = 0;
  let maybes = 0;
  for (const kind of Object.values(stickers)) {
    if (kind === "shroud") shrouds += 1;
    else if (kind === "beacon") beacons += 1;
    else if (kind === "star") stars += 1;
    else if (kind === "avoid") avoids += 1;
    else if (kind === "maybe") maybes += 1;
  }
  const cells = Array.isArray(map?.cells) ? map.cells : [];
  const fogInPrimary = primary.filter((id) => {
    const cell = cells[id];
    return Boolean(cell && !cell.revealed && !cell.visited && cell.type !== "exit");
  }).length;
  const beaconCells = beaconPreviewCells(data, map, patternsMap);
  return {
    primarySteps: primary.length,
    altSteps: alt.length,
    fogInPrimary,
    shrouds,
    beacons,
    stars,
    avoids,
    maybes,
    stickerCount: shrouds + beacons + stars + avoids + maybes,
    beaconRevealCount: beaconCells.size,
    shroudRemaining: Number.isInteger(map?.shroudCount) ? map.shroudCount : null,
    beaconRemaining: Number.isInteger(map?.beaconAdvice?.remaining) ? map.beaconAdvice.remaining : null
  };
}

// 带撤销/重做栈与按楼层持久化同步的状态管理器
export function createAnnotationState({
  getStorage = () => globalThis.localStorage ?? null,
  maxHistory = DEFAULT_MAX_HISTORY,
  patternsMap = DEFAULT_BEACON_PATTERNS
} = {}) {
  let floorKey = "";
  let maxCells = null;
  let data = createEmpty();
  let undoStack = [];
  let redoStack = [];
  let storageError = false;

  function persist() {
    if (!floorKey) return true;
    const ok = saveFloor(getStorage(), floorKey, data, maxCells);
    storageError = !ok;
    return ok;
  }

  function pushSnapshot(snapshot = data) {
    undoStack.push(clone(snapshot));
    if (undoStack.length > maxHistory) undoStack.shift();
    redoStack = [];
  }

  function syncFloor(nextFloorKey, nextMaxCells = null) {
    const normalizedKey = typeof nextFloorKey === "string" ? nextFloorKey : "";
    if (normalizedKey === floorKey && nextMaxCells === maxCells) return false;
    floorKey = normalizedKey;
    maxCells = nextMaxCells;
    data = floorKey ? loadFloor(getStorage(), floorKey, maxCells) : createEmpty();
    undoStack = [];
    redoStack = [];
    storageError = false;
    return true;
  }

  function commit(nextData, { recordHistory = true } = {}) {
    if (recordHistory) pushSnapshot(data);
    data = normalize(nextData, maxCells);
    persist();
    return data;
  }

  function undo() {
    if (!undoStack.length) return false;
    redoStack.push(clone(data));
    data = undoStack.pop();
    persist();
    return true;
  }

  function redo() {
    if (!redoStack.length) return false;
    undoStack.push(clone(data));
    data = redoStack.pop();
    persist();
    return true;
  }

  function clear() {
    if (isEmpty(data)) return false;
    pushSnapshot(data);
    data = createEmpty();
    persist();
    return true;
  }

  function flush() {
    const ok = flushFloorStorage(getStorage());
    storageError = !ok;
    return ok;
  }

  return Object.freeze({
    syncFloor,
    pushSnapshot,
    commit,
    undo,
    redo,
    clear,
    flush,
    getData: () => data,
    getFloorKey: () => floorKey,
    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
    hasStorageError: () => storageError,
    getBeaconPreviewCells: (map) => beaconPreviewCells(data, map, patternsMap),
    getSummary: (map) => summarize(data, map, patternsMap)
  });
}
