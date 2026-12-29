// 迷宫挑战本地逐层档案模块（合并 archive-model + archive-store + archive）：
// - 接入统一 wsBus.onMessage 与 wsBus.onSend，严格被动观察，绝不主动发送请求或上传数据；
// - 复用 src/core/idb-client.js，保持原数据库名 "mwi-labyrinth:challenge-archive:v1" 与对象库名完全兼容已有档案；
// - 新分块与头记录在 IDB 事务外使用 gzipCompressString 压缩为 codec: "gzip-v2"；读取同时兼容历史 "lz-string-utf16" 与新 "gzip-v2"；
// - 消除 JSON.parse(JSON.stringify) 深拷贝与逐格 JSON.stringify 判等，保留 1.2s 防抖、后台采集与销毁 flush。

import { createIdbClient, idbRequest } from "../core/idb-client.js";
import { decompressFromUTF16, gzipCompressString, gzipDecompressToString } from "../core/lz-decompress.js";

export const ARCHIVE_DB_NAME = "mwi-labyrinth:challenge-archive:v1";
export const ARCHIVE_DB_VERSION = 2;
export const ARCHIVE_CHUNKS_STORE = "floor_chunks";
export const ARCHIVE_CHUNK_SIZE = 128;

const DEFAULT_BATCH_DEBOUNCE_MS = 300;
const RETRY_BASE_DELAY_MS = 2000;
const RETRY_MAX_DELAY_MS = 60000;
const MAX_PENDING_QUEUE = 2048;

const ROOM_STRING_KEYS = Object.freeze(["roomType", "skillHrid", "monsterHrid"]);
const ROOM_NUMBER_KEYS = Object.freeze(["recommendedLevel", "entryCount", "failCount"]);
const RESOURCE_KEYS = Object.freeze(["torchCount", "shroudCount", "beaconCount"]);
const PROGRESS_NUMBER_KEYS = Object.freeze([
  "actionCounter",
  "currentProgress",
  "currentWorkValue",
  "targetWorkValue",
  "currentEnhLevel",
  "targetLevel",
  "actionTimeMs"
]);

function validNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parsePoint(value) {
  return value && Number.isInteger(value.x) && Number.isInteger(value.y) && value.x >= 0 && value.y >= 0
    ? [value.x, value.y]
    : null;
}

function parsePath(value) {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return Array.isArray(parsed) ? parsed.map(parsePoint).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function extractRoom(value) {
  if (!value || typeof value !== "object") return null;
  const result = {};
  let hasAny = false;
  for (const key of ROOM_STRING_KEYS) {
    if (typeof value[key] === "string" && value[key]) {
      result[key] = value[key];
      hasAny = true;
    }
  }
  for (const key of ROOM_NUMBER_KEYS) {
    if (validNumber(value[key]) !== null) {
      result[key] = value[key];
      hasAny = true;
    }
  }
  if (typeof value.isCleared === "boolean") {
    result.isCleared = value.isCleared;
    hasAny = true;
  }
  return hasAny ? result : null;
}

// 轻量结构化拷贝与判等（替代 JSON.parse(JSON.stringify) 与逐格 JSON.stringify）
function cloneRoom(room) {
  return room ? { ...room } : null;
}

function clonePath(path) {
  return Array.isArray(path) ? path.map((pt) => [pt[0], pt[1]]) : [];
}

function cloneFlatObject(obj) {
  return obj && typeof obj === "object" ? { ...obj } : null;
}

function roomsEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.roomType === b.roomType &&
    a.skillHrid === b.skillHrid &&
    a.monsterHrid === b.monsterHrid &&
    a.recommendedLevel === b.recommendedLevel &&
    a.entryCount === b.entryCount &&
    a.failCount === b.failCount &&
    a.isCleared === b.isCleared
  );
}

function pathsEqual(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i][0] !== b[i][0] || a[i][1] !== b[i][1]) return false;
  }
  return true;
}

function shallowEqualObject(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i += 1) {
    const k = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(b, k) || a[k] !== b[k]) return false;
  }
  return true;
}

function cloneRun(run) {
  return { ...run, floors: Array.isArray(run.floors) ? run.floors.slice() : [] };
}

function cloneFloor(floor) {
  return {
    ...floor,
    baseline: Array.isArray(floor.baseline) ? floor.baseline.map(cloneRoom) : [],
    rooms: Array.isArray(floor.rooms) ? floor.rooms.map(cloneRoom) : [],
    path: clonePath(floor.path),
    resources: cloneFlatObject(floor.resources) || {},
    events: Array.isArray(floor.events) ? floor.events.slice() : [],
    lastProgress: cloneFlatObject(floor.lastProgress)
  };
}

function buildSnapshotSignature(obs) {
  let sig = `${obs.identity}|${obs.startedAt}|${obs.floor}|${obs.width}x${obs.height}|${obs.isActive === null ? "n" : obs.isActive ? "1" : "0"}|r:`;
  sig += `${obs.resources.torchCount ?? ""},${obs.resources.shroudCount ?? ""},${obs.resources.beaconCount ?? ""}|p:`;
  for (let i = 0; i < obs.path.length; i += 1) {
    if (i > 0) sig += ";";
    sig += `${obs.path[i][0]},${obs.path[i][1]}`;
  }
  sig += "|m:";
  for (let i = 0; i < obs.rooms.length; i += 1) {
    const r = obs.rooms[i];
    if (!r) {
      sig += ".";
      continue;
    }
    sig += `[${i}:${r.roomType || ""}:${r.skillHrid || ""}:${r.monsterHrid || ""}:${r.recommendedLevel ?? ""}:${r.entryCount ?? ""}:${r.failCount ?? ""}:${r.isCleared === true ? 1 : r.isCleared === false ? 0 : ""}]`;
  }
  return sig;
}

// ---------- 纯归约模型 ----------

export function createArchiveSnapshot(labyrinth, identity, at = Date.now(), source = "state") {
  if (!identity || !labyrinth?.startedAt || !Number.isInteger(labyrinth.currentFloor)) return null;
  const rows = labyrinth.roomData;
  if (!Array.isArray(rows) || !rows.length || rows.length > 64) return null;
  const width = rows[0]?.length;
  if (!width || width > 64 || rows.some((row) => !Array.isArray(row) || row.length !== width)) return null;
  const resources = {};
  for (const key of RESOURCE_KEYS) {
    if (validNumber(labyrinth[key]) !== null) resources[key] = labyrinth[key];
  }
  const rooms = new Array(rows.length * width);
  for (let y = 0; y < rows.length; y += 1) {
    const row = rows[y];
    for (let x = 0; x < width; x += 1) {
      rooms[y * width + x] = extractRoom(row[x]);
    }
  }
  return {
    identity: String(identity),
    startedAt: String(labyrinth.startedAt),
    floor: labyrinth.currentFloor,
    at,
    source,
    kind: "snapshot",
    width,
    height: rows.length,
    rooms,
    path: parsePath(labyrinth.pathData),
    resources,
    isActive: typeof labyrinth.isActive === "boolean" ? labyrinth.isActive : null
  };
}

export function parseArchiveCommand(msg, state) {
  switch (msg?.type) {
    case "new_character_action":
      return msg.newCharacterActionData?.actionHrid === "/actions/labyrinth/explore"
        ? { type: "start_labyrinth_action", isStartNow: msg.newCharacterActionData.isStartNow === true }
        : null;
    case "update_labyrinth_path":
      return {
        type: msg.type,
        coords: parsePath(msg.updateLabyrinthPathData?.coords),
        isUnqueue: msg.updateLabyrinthPathData?.isUnqueue === true
      };
    case "use_labyrinth_beacon":
    case "labyrinth_use_beacon": {
      const coords = parsePoint(msg.useLabyrinthBeaconData || msg.data || msg);
      return coords ? { type: "use_labyrinth_beacon", coords } : null;
    }
    case "use_labyrinth_shroud":
    case "labyrinth_use_shroud": {
      const coords = parsePoint(msg.useLabyrinthShroudData || msg.data || msg);
      return coords ? { type: "use_labyrinth_shroud", coords } : null;
    }
    case "advance_labyrinth_floor":
    case "labyrinth_descend":
      return { type: "advance_labyrinth_floor" };
    case "escape_labyrinth":
    case "labyrinth_flee":
    case "labyrinth_abandon":
      return { type: "escape_labyrinth" };
    case "cancel_character_action": {
      const id = msg.cancelCharacterActionData?.characterActionId;
      const action = state?.characterActions?.find((entry) => entry.id === id);
      return action?.actionHrid === "/actions/labyrinth/explore"
        ? { type: "stop_labyrinth_action", actionId: id }
        : null;
    }
    default:
      return null;
  }
}

export function parseArchiveProgress(msg) {
  if (!msg || typeof msg !== "object") return null;
  const result = {};
  for (const key of PROGRESS_NUMBER_KEYS) {
    if (validNumber(msg[key]) !== null) result[key] = msg[key];
  }
  if (typeof msg.timeoutAt === "string") result.timeoutAt = msg.timeoutAt;
  return Number.isInteger(result.actionCounter) ? result : null;
}

export function reduceArchive(run, floor, observation, mutable = false) {
  const o = observation;
  if (!run) {
    run = {
      schemaVersion: 1,
      identity: o.identity,
      startedAt: o.startedAt,
      firstObservedAt: o.at,
      lastObservedAt: o.at,
      nextSeq: 1,
      floors: []
    };
  } else if (!mutable) {
    run = cloneRun(run);
  }
  if (!floor && o.kind !== "snapshot") return null;
  if (floor && o.kind !== "command" && o.at < floor.lastObservedAt) return null;

  const events = [];
  const add = (type, data) => events.push({ seq: run.nextSeq++, at: o.at, source: o.source, type, ...data });

  if (!floor) {
    floor = {
      schemaVersion: 1,
      floor: o.floor,
      width: o.width,
      height: o.height,
      firstObservedAt: o.at,
      lastObservedAt: o.at,
      baseline: o.rooms.map(cloneRoom),
      rooms: o.rooms.map(cloneRoom),
      path: clonePath(o.path),
      resources: cloneFlatObject(o.resources) || {},
      isActive: o.isActive,
      events: [],
      lastProgress: null,
      lastCommandId: null
    };
    run.floors.push(o.floor);
    add("floor_observed", { baselineOnly: true });
  } else {
    if (!mutable) floor = cloneFloor(floor);
    if (o.kind === "snapshot") {
      if (o.width !== floor.width || o.height !== floor.height) {
        throw new Error("同一楼层的地图尺寸发生变化，未覆盖原记录");
      }
      const changes = [];
      const entered = [];
      const failed = [];
      const cleared = [];
      for (let index = 0; index < o.rooms.length; index += 1) {
        const incoming = o.rooms[index];
        if (!incoming) continue;
        const previous = floor.rooms[index];
        const next = previous ? { ...previous, ...incoming } : { ...incoming };
        if (previous?.isCleared) next.isCleared = true;
        if (validNumber(previous?.entryCount) !== null) {
          next.entryCount = Math.max(previous.entryCount, next.entryCount ?? 0);
        }
        if (validNumber(previous?.failCount) !== null) {
          next.failCount = Math.max(previous.failCount, next.failCount ?? 0);
        }
        if (roomsEqual(previous, next)) continue;
        changes.push([index, next]);
        const coords = [index % floor.width, Math.floor(index / floor.width)];
        if ((next.entryCount ?? 0) > (previous?.entryCount ?? 0)) {
          entered.push({ coords, from: previous?.entryCount ?? null, to: next.entryCount });
        }
        if ((next.failCount ?? 0) > (previous?.failCount ?? 0)) {
          failed.push({ coords, from: previous?.failCount ?? null, to: next.failCount });
        }
        if (next.isCleared && !previous?.isCleared) cleared.push(coords);
        floor.rooms[index] = next;
      }
      if (changes.length) add("rooms_updated", { changes });
      if (entered.length) {
        add("entries_observed", {
          rooms: entered,
          orderKnown: entered.length === 1 && entered[0].from !== null && entered[0].to - entered[0].from === 1
        });
      }
      if (failed.length) add("failures_observed", { rooms: failed });
      if (cleared.length) add("clears_observed", { rooms: cleared, orderKnown: cleared.length === 1 });
      if (!pathsEqual(floor.path, o.path)) {
        add("path_observed", { path: clonePath(o.path) });
        floor.path = clonePath(o.path);
        floor.lastProgress = null;
      }
      if (!shallowEqualObject(floor.resources, o.resources)) {
        add("resources_observed", { resources: cloneFlatObject(o.resources) || {} });
        floor.resources = cloneFlatObject(o.resources) || {};
      }
      if (floor.isActive !== o.isActive) {
        add("activity_observed", { isActive: o.isActive });
        floor.isActive = o.isActive;
      }
    } else if (o.kind === "command" && floor.lastCommandId !== o.id) {
      add("command_sent", { command: o.data, room: o.room });
      floor.lastCommandId = o.id;
    } else if (o.kind === "progress" && !shallowEqualObject(floor.lastProgress, o.data)) {
      add("room_progress", { room: o.room, progress: cloneFlatObject(o.data) });
      floor.lastProgress = cloneFlatObject(o.data);
    } else if (o.kind === "removed" && !run.removedObservedAt) {
      add("run_removed", {});
      run.removedObservedAt = o.at;
    }
  }

  if (!events.length) return null;
  floor.events.push(...events);
  floor.lastObservedAt = Math.max(floor.lastObservedAt, o.at);
  run.lastObservedAt = Math.max(run.lastObservedAt, o.at);
  return { run, floor };
}

// ---------- 异步压缩编解码（新写 gzip-v2，读取双兼容 lz-string-utf16 与 gzip-v2） ----------

function checksumText(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  }
  return (hash >>> 0).toString(16);
}

function checksumBytes(metaPrefix, bytes) {
  let hash = 2166136261;
  for (let i = 0; i < metaPrefix.length; i += 1) {
    hash = Math.imul(hash ^ metaPrefix.charCodeAt(i), 16777619);
  }
  for (let i = 0; i < bytes.length; i += 1) {
    hash = Math.imul(hash ^ bytes[i], 16777619);
  }
  return (hash >>> 0).toString(16);
}

function toUint8Array(data) {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return null;
}

function computePackedChecksum(block) {
  if (block?.codec === "lz-string-utf16") {
    return checksumText(JSON.stringify([block.codec, block.version, block.length, block.checksum, block.data]));
  }
  const bytes = toUint8Array(block?.data);
  if (!bytes) return "";
  return checksumBytes(`${block.codec}|${block.version}|${block.length}|${block.checksum}|`, bytes);
}

export async function encodeArchiveBlock(value) {
  const text = JSON.stringify(value);
  const { codec, bytes } = await gzipCompressString(text);
  return {
    codec,
    version: 2,
    length: text.length,
    checksum: checksumText(text),
    data: bytes
  };
}

export async function decodeArchiveBlock(record) {
  if (!record || typeof record !== "object") throw new Error("不支持的迷宫档案格式");
  let text;
  if (record.codec === "lz-string-utf16" && record.version === 1) {
    text = decompressFromUTF16(record.data);
  } else if (record.codec === "gzip-v2" && record.version === 2) {
    const bytes = toUint8Array(record.data);
    if (!bytes) throw new Error("迷宫档案校验失败，原记录已保留");
    text = await gzipDecompressToString(bytes);
  } else if (record.codec === "utf8-raw" && record.version === 2) {
    const bytes = toUint8Array(record.data);
    if (!bytes) throw new Error("迷宫档案校验失败，原记录已保留");
    text = new TextDecoder().decode(bytes);
  } else {
    throw new Error("不支持的迷宫档案格式");
  }

  if (typeof text !== "string" || text.length !== record.length || checksumText(text) !== record.checksum) {
    throw new Error("迷宫档案校验失败，原记录已保留");
  }
  return JSON.parse(text);
}

const EMPTY_ROLLING_MANIFEST = checksumText("v3:0");

function advanceRollingManifest(prevManifest, packedChecksum) {
  return checksumText(`${prevManifest || EMPTY_ROLLING_MANIFEST}|${packedChecksum}`);
}

function validateSingleChunkBlock(block) {
  const isLegacy = block?.codec === "lz-string-utf16" && typeof block.data === "string";
  const isBinary = (block?.codec === "gzip-v2" || block?.codec === "utf8-raw") && Boolean(toUint8Array(block.data));
  if ((!isLegacy && !isBinary) || computePackedChecksum(block) !== block.packedChecksum) {
    throw new Error("迷宫档案校验失败，原记录已保留");
  }
}

function validateSealedChunks(record) {
  if (!Array.isArray(record.chunks)) throw new Error("不支持的迷宫档案格式");
  if (checksumText(JSON.stringify(record.chunks.map((block) => block?.packedChecksum))) !== record.manifest) {
    throw new Error("迷宫档案校验失败，原记录已保留");
  }
  for (const block of record.chunks) {
    validateSingleChunkBlock(block);
  }
}

export async function readArchiveAppend(record) {
  if (!record) {
    return {
      floor: null,
      chunks: [],
      sealedChunkCount: 0,
      manifest: EMPTY_ROLLING_MANIFEST,
      isSplit: false
    };
  }
  if (record.codec === "gzip-chunks-v3" && record.version === 3) {
    const inlineChunks = Array.isArray(record.chunks) ? record.chunks : [];
    const sealedChunkCount =
      Number.isInteger(record.sealedChunkCount) && record.sealedChunkCount >= 0
        ? record.sealedChunkCount
        : inlineChunks.length;
    return {
      floor: await decodeArchiveFloor(record.head),
      chunks: inlineChunks,
      sealedChunkCount,
      manifest: typeof record.manifest === "string" && record.manifest ? record.manifest : EMPTY_ROLLING_MANIFEST,
      isSplit: true
    };
  }
  if (record.codec === "lz-string-chunks" && record.version === 1) {
    validateSealedChunks(record);
    return {
      floor: await decodeArchiveFloor(record.head),
      chunks: record.chunks,
      sealedChunkCount: record.chunks.length,
      manifest: "",
      isSplit: false
    };
  }
  if (record.codec === "gzip-chunks-v2" && record.version === 2) {
    validateSealedChunks(record);
    return {
      floor: await decodeArchiveFloor(record.head),
      chunks: record.chunks,
      sealedChunkCount: record.chunks.length,
      manifest: "",
      isSplit: false
    };
  }
  return {
    floor: await decodeArchiveFloor(record),
    chunks: [],
    sealedChunkCount: 0,
    manifest: EMPTY_ROLLING_MANIFEST,
    isSplit: false
  };
}

export async function encodeArchiveAppend(floor, priorChunks = []) {
  const chunks = priorChunks.slice();
  let offset = 0;
  while (floor.events.length - offset >= ARCHIVE_CHUNK_SIZE) {
    const block = await encodeArchiveBlock(floor.events.slice(offset, offset + ARCHIVE_CHUNK_SIZE));
    chunks.push({ ...block, packedChecksum: computePackedChecksum(block) });
    offset += ARCHIVE_CHUNK_SIZE;
  }
  const head = await encodeArchiveBlock({ ...floor, events: floor.events.slice(offset) });
  return {
    codec: "gzip-chunks-v2",
    version: 2,
    chunks,
    manifest: checksumText(JSON.stringify(chunks.map((block) => block.packedChecksum))),
    head
  };
}

async function encodeArchiveSplitAppend(floor, prior) {
  const chunksToWrite = [];
  let sealedChunkCount = 0;
  let manifest = EMPTY_ROLLING_MANIFEST;

  if (prior?.isSplit) {
    sealedChunkCount = prior.sealedChunkCount || 0;
    manifest = prior.manifest || EMPTY_ROLLING_MANIFEST;
  } else if (Array.isArray(prior?.chunks) && prior.chunks.length > 0) {
    // 历史内嵌分块仅首次迁移时原样写入独立 floor_chunks 表，之后不再重写
    for (const block of prior.chunks) {
      chunksToWrite.push({ idx: sealedChunkCount, block });
      manifest = advanceRollingManifest(manifest, block.packedChecksum);
      sealedChunkCount += 1;
    }
  }

  let offset = 0;
  while (floor.events.length - offset >= ARCHIVE_CHUNK_SIZE) {
    const rawBlock = await encodeArchiveBlock(floor.events.slice(offset, offset + ARCHIVE_CHUNK_SIZE));
    const packedBlock = { ...rawBlock, packedChecksum: computePackedChecksum(rawBlock) };
    chunksToWrite.push({ idx: sealedChunkCount, block: packedBlock });
    manifest = advanceRollingManifest(manifest, packedBlock.packedChecksum);
    sealedChunkCount += 1;
    offset += ARCHIVE_CHUNK_SIZE;
  }

  const head = await encodeArchiveBlock({ ...floor, events: floor.events.slice(offset) });
  const record = {
    codec: "gzip-chunks-v3",
    version: 3,
    sealedChunkCount,
    manifest,
    head
  };
  if (prior?.isSplit && Array.isArray(prior.chunks) && prior.chunks.length > 0) {
    record.chunks = prior.chunks;
  }
  return { record, chunksToWrite };
}

export async function decodeArchiveFloor(record, externalChunks = null) {
  if (record?.codec === "gzip-chunks-v3" && record.version === 3) {
    const inlineChunks = Array.isArray(record.chunks) ? record.chunks : [];
    const extChunks = Array.isArray(externalChunks) ? externalChunks : [];
    const allChunks =
      inlineChunks.length && extChunks.length
        ? inlineChunks.concat(extChunks)
        : inlineChunks.length
          ? inlineChunks
          : extChunks;
    const expectedCount = Number.isInteger(record.sealedChunkCount) ? record.sealedChunkCount : allChunks.length;
    if (allChunks.length !== expectedCount) {
      throw new Error("迷宫档案校验失败，原记录已保留");
    }
    let rolling = EMPTY_ROLLING_MANIFEST;
    for (const block of allChunks) {
      validateSingleChunkBlock(block);
      rolling = advanceRollingManifest(rolling, block.packedChecksum);
    }
    if (record.manifest && rolling !== record.manifest) {
      throw new Error("迷宫档案校验失败，原记录已保留");
    }
    const floor = await decodeArchiveFloor(record.head);
    if (allChunks.length > 0) {
      const decodedChunks = [];
      for (const block of allChunks) {
        const events = await decodeArchiveBlock(block);
        if (!Array.isArray(events) || events.length !== ARCHIVE_CHUNK_SIZE) throw new Error("迷宫档案结构无效");
        decodedChunks.push(...events);
      }
      floor.events = decodedChunks.concat(floor.events);
    }
    return floor;
  }
  if (
    (record?.codec === "lz-string-chunks" && record.version === 1) ||
    (record?.codec === "gzip-chunks-v2" && record.version === 2)
  ) {
    const { floor, chunks } = await readArchiveAppend(record);
    const decodedChunks = [];
    for (const block of chunks) {
      const events = await decodeArchiveBlock(block);
      if (!Array.isArray(events) || events.length !== ARCHIVE_CHUNK_SIZE) throw new Error("迷宫档案结构无效");
      decodedChunks.push(...events);
    }
    floor.events = decodedChunks.concat(floor.events);
    return floor;
  }
  const value = await decodeArchiveBlock(record);
  if (value.schemaVersion !== 1 || !Array.isArray(value.events) || !Array.isArray(value.rooms)) {
    throw new Error("迷宫档案结构无效");
  }
  return value;
}

// ---------- IndexedDB 持久化存储（在事务外异步压缩，独立 floor_chunks 只追加写入） ----------

export function createArchiveStore({
  indexedDB = globalThis.indexedDB,
  onStatus = () => {},
  progressDebounceMs = 1200,
  batchDebounceMs = DEFAULT_BATCH_DEBOUNCE_MS,
  timers = globalThis
} = {}) {
  const client = createIdbClient({
    dbName: ARCHIVE_DB_NAME,
    version: ARCHIVE_DB_VERSION,
    indexedDB,
    onUpgrade(db) {
      if (!db.objectStoreNames.contains("runs")) db.createObjectStore("runs");
      if (!db.objectStoreNames.contains("floors")) db.createObjectStore("floors");
      if (!db.objectStoreNames.contains(ARCHIVE_CHUNKS_STORE)) db.createObjectStore(ARCHIVE_CHUNKS_STORE);
    }
  });

  const queue = [];
  const status = { pending: 0, lastSavedAt: null, error: "" };
  let draining = null;
  let flushTimer = null;
  let flushTimerDueAt = 0;
  let retryTimer = null;
  let consecutiveFailures = 0;
  let retryAfterMs = 0;
  let closed = false;

  function clearFlushTimer() {
    if (flushTimer !== null) {
      timers.clearTimeout(flushTimer);
      flushTimer = null;
      flushTimerDueAt = 0;
    }
  }

  function clearRetryTimer() {
    if (retryTimer !== null) {
      timers.clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  function report(error = "") {
    status.pending = queue.length;
    status.error = error;
    onStatus({ ...status });
  }

  function scheduleFlush(delayMs) {
    if (closed) return;
    const safeDelay = Math.max(0, Number(delayMs) || 0);
    const dueAt = Date.now() + safeDelay;
    if (flushTimer !== null) {
      if (dueAt >= flushTimerDueAt) return;
      timers.clearTimeout(flushTimer);
      flushTimer = null;
    }
    flushTimerDueAt = dueAt;
    flushTimer = timers.setTimeout(() => {
      flushTimer = null;
      flushTimerDueAt = 0;
      if (!closed && !status.error && queue.length) void flush();
    }, safeDelay);
    if (typeof flushTimer?.unref === "function") flushTimer.unref();
  }

  function scheduleRetryBackoff() {
    if (closed || retryTimer !== null || !queue.length) return;
    const delayMs = Math.min(
      RETRY_MAX_DELAY_MS,
      RETRY_BASE_DELAY_MS * Math.pow(2, Math.max(0, consecutiveFailures - 1))
    );
    retryAfterMs = Date.now() + delayMs;
    retryTimer = timers.setTimeout(() => {
      retryTimer = null;
      if (closed || draining || !queue.length) return;
      if (Date.now() < retryAfterMs) return;
      void flush();
    }, delayMs);
    if (typeof retryTimer?.unref === "function") retryTimer.unref();
  }

  function compactPendingQueueIfNeeded() {
    if (queue.length < MAX_PENDING_QUEUE) return;
    // 仅在持久化连续故障导致内存待写队列逼近上限时，合并相邻同层 progress（绝不删已持久化档案）
    const compacted = [];
    for (let i = 0; i < queue.length; i += 1) {
      const cur = queue[i];
      const prev = compacted.length > 0 ? compacted[compacted.length - 1] : null;
      if (
        prev &&
        cur?.kind === "progress" &&
        prev.kind === "progress" &&
        cur.identity === prev.identity &&
        cur.startedAt === prev.startedAt &&
        cur.floor === prev.floor
      ) {
        compacted[compacted.length - 1] = cur;
      } else {
        compacted.push(cur);
      }
    }
    queue.length = 0;
    for (const item of compacted) queue.push(item);
  }

  function getBatchVersionToken(run, floorRecord) {
    const runToken = run
      ? `${run.nextSeq ?? ""}|${run.lastObservedAt ?? ""}|${run.removedObservedAt ?? ""}|${Array.isArray(run.floors) ? run.floors.length : ""}`
      : "none";
    const floorToken = floorRecord
      ? `${floorRecord.codec ?? ""}|${floorRecord.version ?? ""}|${floorRecord.sealedChunkCount ?? ""}|${floorRecord.manifest ?? ""}|${floorRecord.checksum ?? ""}|${floorRecord.length ?? ""}|${floorRecord.head?.checksum ?? ""}|${floorRecord.head?.length ?? ""}`
      : "none";
    return `${runToken}::${floorToken}`;
  }

  async function writeBatch(batch) {
    const first = batch[0];
    const runKey = [first.identity, first.startedAt];
    const floorKey = [first.identity, first.startedAt, first.floor];
    const db = await client.open();
    if (!db) throw new Error("档案数据库不可用");
    const hasChunkStore = db.objectStoreNames.contains(ARCHIVE_CHUNKS_STORE);

    // 阶段 1：只读事务读取当前基线记录（绝不读历史 floor_chunks）
    let current = await client.withTransaction(["runs", "floors"], "readonly", (tx, setResult) => {
      const runs = tx.objectStore("runs");
      const floors = tx.objectStore("floors");
      const runReq = runs.get(runKey);
      const floorReq = floors.get(floorKey);
      let ready = 0;
      const done = () => {
        if (++ready === 2) {
          setResult({ run: runReq.result || null, floorRecord: floorReq.result || null });
        }
      };
      runReq.onsuccess = floorReq.onsuccess = done;
    });
    if (!current) throw new Error("档案数据库不可用");

    // 阶段 2 + 3：事务外异步编解码 + 读写事务内 CAS 版本校验，仅增量写入新增分块与 head
    const MAX_CAS_ATTEMPTS = 32;
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
      const expectedToken = getBatchVersionToken(current.run, current.floorRecord);
      const prior = await readArchiveAppend(current.floorRecord);
      let run = current.run ? cloneRun(current.run) : null;
      let floor = prior.floor;
      let changed = false;
      for (const item of batch) {
        const next = reduceArchive(run, floor, item, true);
        if (next) {
          ({ run, floor } = next);
          changed = true;
        }
      }
      if (!changed) return;

      let encodedFloor;
      let chunksToWrite = [];
      if (hasChunkStore) {
        ({ record: encodedFloor, chunksToWrite } = await encodeArchiveSplitAppend(floor, prior));
      } else {
        encodedFloor = await encodeArchiveAppend(floor, prior.chunks);
      }

      const txStores = chunksToWrite.length > 0 ? ["runs", "floors", ARCHIVE_CHUNKS_STORE] : ["runs", "floors"];
      let txFailure = null;
      let outcome;
      try {
        outcome = await client.withTransaction(txStores, "readwrite", (tx, setResult) => {
          const runs = tx.objectStore("runs");
          const floors = tx.objectStore("floors");
          const floorChunks = chunksToWrite.length > 0 ? tx.objectStore(ARCHIVE_CHUNKS_STORE) : null;
          const runReq = runs.get(runKey);
          const floorReq = floors.get(floorKey);
          let ready = 0;
          const onLoaded = () => {
            if (++ready !== 2) return;
            try {
              const latestRun = runReq.result || null;
              const latestFloor = floorReq.result || null;
              if (getBatchVersionToken(latestRun, latestFloor) !== expectedToken) {
                setResult({ conflict: true, run: latestRun, floorRecord: latestFloor });
                return;
              }
              if (floorChunks) {
                for (const item of chunksToWrite) {
                  floorChunks.put(item.block, [first.identity, first.startedAt, first.floor, item.idx]);
                }
              }
              floors.put(encodedFloor, floorKey);
              runs.put(run, runKey);
              setResult({ conflict: false });
            } catch (error) {
              txFailure = error;
              try {
                tx.abort();
              } catch {
                /* 忽略二次 abort */
              }
            }
          };
          runReq.onsuccess = floorReq.onsuccess = onLoaded;
        });
      } catch (error) {
        throw txFailure || error;
      }
      if (!outcome) throw new Error("档案写入失败");
      if (!outcome.conflict) return;
      current = { run: outcome.run, floorRecord: outcome.floorRecord };
    }
    throw new Error("档案并发写入冲突重试次数超限");
  }

  function flush() {
    clearFlushTimer();
    clearRetryTimer();
    if (draining) return draining;
    if (closed) return Promise.resolve(false);
    draining = (async () => {
      while (queue.length) {
        const first = queue[0];
        let count = 1;
        while (count < Math.min(queue.length, 64)) {
          const item = queue[count];
          if (item.identity !== first.identity || item.startedAt !== first.startedAt || item.floor !== first.floor) {
            break;
          }
          count += 1;
        }
        try {
          await writeBatch(queue.slice(0, count));
        } catch (error) {
          consecutiveFailures += 1;
          report(error?.message || "档案写入失败");
          scheduleRetryBackoff();
          return false;
        }
        queue.splice(0, count);
        consecutiveFailures = 0;
        retryAfterMs = 0;
        status.lastSavedAt = Date.now();
        report("");
      }
      return true;
    })().finally(() => {
      draining = null;
    });
    return draining;
  }

  async function readFloor(identity, startedAt, floorNumber) {
    const db = await client.open();
    if (!db) return null;
    const idStr = String(identity);
    const startStr = String(startedAt);
    const hasChunkStore = db.objectStoreNames.contains(ARCHIVE_CHUNKS_STORE);
    const tx = db.transaction("floors", "readonly");
    const record = await idbRequest(tx.objectStore("floors").get([idStr, startStr, floorNumber]));
    if (!record) return null;
    if (record.codec !== "gzip-chunks-v3" || record.version !== 3) {
      return decodeArchiveFloor(record);
    }
    const inlineCount = Array.isArray(record.chunks) ? record.chunks.length : 0;
    const totalCount = Number.isInteger(record.sealedChunkCount) ? record.sealedChunkCount : inlineCount;
    const externalCount = Math.max(0, totalCount - inlineCount);
    if (externalCount === 0) {
      return decodeArchiveFloor(record, []);
    }
    if (!hasChunkStore) {
      throw new Error("迷宫档案分块存储不可用，原记录已保留");
    }
    const chunkTx = db.transaction(ARCHIVE_CHUNKS_STORE, "readonly");
    const chunksStore = chunkTx.objectStore(ARCHIVE_CHUNKS_STORE);
    let externalChunks;
    if (typeof chunksStore.getAll === "function" && typeof globalThis.IDBKeyRange?.bound === "function") {
      const range = globalThis.IDBKeyRange.bound(
        [idStr, startStr, floorNumber, inlineCount],
        [idStr, startStr, floorNumber, totalCount - 1]
      );
      externalChunks = await idbRequest(chunksStore.getAll(range));
    } else {
      externalChunks = [];
      for (let idx = inlineCount; idx < totalCount; idx += 1) {
        externalChunks.push(await idbRequest(chunksStore.get([idStr, startStr, floorNumber, idx])));
      }
    }
    return decodeArchiveFloor(record, externalChunks);
  }

  return Object.freeze({
    append(observation) {
      if (closed) return false;
      compactPendingQueueIfNeeded();
      if (queue.length >= MAX_PENDING_QUEUE) {
        if (observation?.kind === "progress") return false;
        const last = queue[queue.length - 1];
        if (
          last &&
          last.kind === "snapshot" &&
          observation?.kind === "snapshot" &&
          last.identity === observation.identity &&
          last.startedAt === observation.startedAt &&
          last.floor === observation.floor
        ) {
          queue[queue.length - 1] = observation;
          report(status.error || "档案待写队列已达上限，等待存储恢复");
          return true;
        }
        report(status.error || "档案待写队列已达上限，等待存储恢复");
        return false;
      }

      const prev = queue.length > 0 ? queue[queue.length - 1] : null;
      const sameFloor =
        !prev ||
        (prev.identity === observation?.identity &&
          prev.startedAt === observation?.startedAt &&
          prev.floor === observation?.floor);
      queue.push(observation);
      report(status.error);
      if (!status.error) {
        if (queue.length >= 32 || !sameFloor) {
          void flush();
        } else if (observation?.kind === "progress") {
          scheduleFlush(progressDebounceMs);
        } else {
          scheduleFlush(batchDebounceMs);
        }
      } else {
        scheduleRetryBackoff();
      }
      return true;
    },
    flush,
    readFloor,
    status: () => ({ ...status, pending: queue.length, retryAfterMs }),
    async close() {
      clearFlushTimer();
      clearRetryTimer();
      const saved = await flush();
      closed = true;
      client.close();
      return saved;
    }
  });
}

// ---------- 被动观察采集控制器 ----------

export function createArchiveController({
  wsBus = null,
  getGameState = () => null,
  onStatus = () => {},
  indexedDB = globalThis.indexedDB,
  progressDebounceMs = 1200,
  batchDebounceMs = DEFAULT_BATCH_DEBOUNCE_MS,
  pollIntervalMs = 1000,
  idlePollIntervalMs = Math.max(5000, pollIntervalMs),
  useExternalTick = false,
  win = globalThis.window || null,
  doc = win?.document || globalThis.document || null,
  timers = globalThis
} = {}) {
  const clientId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let store = null;
  let active = null;
  let lastSnapshotSignature = "";
  let lastObservedReact = null;
  let lastObservedWs = null;
  let commandCounter = 0;
  let pollTimerId = 0;
  let currentPollIntervalMs = 0;
  let destroyed = false;
  const unsubscribers = [];

  function resetObservedCache() {
    lastObservedReact = null;
    lastObservedWs = null;
  }

  function matchesObservedCache(cache, owner, labyrinth) {
    return Boolean(
      cache &&
      cache.owner === owner &&
      cache.lab === labyrinth &&
      cache.floor === labyrinth.currentFloor &&
      cache.path === labyrinth.pathData &&
      cache.torch === labyrinth.torchCount &&
      cache.shroud === labyrinth.shroudCount &&
      cache.beacon === labyrinth.beaconCount &&
      cache.rooms === labyrinth.roomData
    );
  }

  function captureObservedCache(owner, labyrinth) {
    return {
      owner,
      lab: labyrinth,
      floor: labyrinth.currentFloor,
      path: labyrinth.pathData,
      torch: labyrinth.torchCount,
      shroud: labyrinth.shroudCount,
      beacon: labyrinth.beaconCount,
      rooms: labyrinth.roomData
    };
  }

  function syncPollCadence() {
    if (destroyed || !store || useExternalTick) return;
    const desired = active ? pollIntervalMs : idlePollIntervalMs;
    if (pollTimerId && currentPollIntervalMs === desired) return;
    if (pollTimerId) {
      timers.clearInterval(pollTimerId);
      pollTimerId = 0;
    }
    currentPollIntervalMs = desired;
    pollTimerId = timers.setInterval(() => {
      if (destroyed || !store) return;
      if (doc?.hidden) return;
      observeState(getGameState());
    }, desired);
  }

  function resolveIdentity(state) {
    return String(state?.character?.id || state?.characterId || "");
  }

  function observeState(state, source = "state", override) {
    if (!store || destroyed) return;
    const owner = resolveIdentity(state);
    if (!owner) {
      active = null;
      lastSnapshotSignature = "";
      resetObservedCache();
      syncPollCadence();
      return;
    }
    if (active && active.identity !== owner) {
      active = null;
      lastSnapshotSignature = "";
      resetObservedCache();
    }
    const labyrinth = override === undefined ? state?.characterLabyrinth : override;
    if (!labyrinth) {
      active = null;
      lastSnapshotSignature = "";
      resetObservedCache();
      syncPollCadence();
      return;
    }
    const isWsSource = source === "server";
    const prevCache = isWsSource ? lastObservedWs : lastObservedReact;
    if (matchesObservedCache(prevCache, owner, labyrinth)) {
      return;
    }
    const observation = createArchiveSnapshot(labyrinth, owner, Date.now(), source);
    if (!observation) return;
    active = observation;
    const nextCache = captureObservedCache(owner, labyrinth);
    if (isWsSource) lastObservedWs = nextCache;
    else lastObservedReact = nextCache;
    syncPollCadence();

    const signature = buildSnapshotSignature(observation);
    if (signature === lastSnapshotSignature) return;
    lastSnapshotSignature = signature;
    store.append(observation);
  }

  function appendEvent(kind, data, source, id) {
    if (!active || !store || destroyed) return;
    store.append({
      identity: active.identity,
      startedAt: active.startedAt,
      floor: active.floor,
      at: Date.now(),
      source,
      kind,
      data,
      room: active.path[0] || null,
      id
    });
  }

  function handleInbound(packet) {
    if (!store || destroyed || !packet?.msg) return;
    const msg = packet.msg;
    const state = packet.getState ? packet.getState() : getGameState();
    const owner = resolveIdentity(state);
    if (!owner) return;
    if ([msg.characterId, msg.labyrinth?.characterId].some((id) => id != null && String(id) !== owner)) return;

    if (msg.type === "labyrinth_updated") {
      if (msg.labyrinth === null) {
        if (active?.identity === owner) appendEvent("removed", null, "server");
        active = null;
        lastSnapshotSignature = "";
        resetObservedCache();
        syncPollCadence();
      } else {
        observeState(state, "server", msg.labyrinth);
      }
    } else if (msg.type === "labyrinth_room_progress") {
      if (!active || active.identity !== owner) observeState(state);
      const data = parseArchiveProgress(msg);
      if (data) appendEvent("progress", data, "server");
    }
  }

  function handleOutbound(packet) {
    if (!store || destroyed || !packet?.msg) return;
    const isCancel = packet.msg.type === "cancel_character_action";
    const queueState = isCancel
      ? (packet.peekState?.() ?? (active ? (packet.getState ? packet.getState() : getGameState()) : null))
      : null;
    const command = parseArchiveCommand(packet.msg, queueState);
    if (!command) return;
    const state = queueState || (packet.getState ? packet.getState() : getGameState());
    observeState(state);
    if (active?.identity === resolveIdentity(state)) {
      appendEvent("command", command, "client", `${clientId}:${++commandCounter}`);
    }
  }

  const onPageHide = () => {
    void store?.flush();
  };

  const onVisibilityChange = () => {
    if (destroyed || !store) return;
    if (doc?.hidden) {
      void store.flush();
    } else {
      observeState(getGameState());
    }
  };

  function start() {
    if (store || destroyed) return;
    store = createArchiveStore({ indexedDB, onStatus, progressDebounceMs, batchDebounceMs, timers });
    observeState(getGameState());

    if (wsBus) {
      if (typeof wsBus.onMessage === "function") {
        unsubscribers.push(wsBus.onMessage(["labyrinth_updated", "labyrinth_room_progress"], handleInbound));
      }
      if (typeof wsBus.onSend === "function") {
        unsubscribers.push(wsBus.onSend(handleOutbound));
      }
    }

    syncPollCadence();
    win?.addEventListener?.("pagehide", onPageHide);
    doc?.addEventListener?.("visibilitychange", onVisibilityChange);
  }

  async function destroy() {
    if (destroyed) return true;
    destroyed = true;
    if (pollTimerId) {
      timers.clearInterval(pollTimerId);
      pollTimerId = 0;
    }
    currentPollIntervalMs = 0;
    for (const off of unsubscribers) {
      try {
        off();
      } catch {
        /* 忽略 */
      }
    }
    unsubscribers.length = 0;
    win?.removeEventListener?.("pagehide", onPageHide);
    doc?.removeEventListener?.("visibilitychange", onVisibilityChange);
    const saved = store ? await store.close() : true;
    store = null;
    active = null;
    return saved;
  }

  return Object.freeze({
    start,
    observeState,
    handleInbound,
    handleOutbound,
    flush: () => store?.flush() ?? Promise.resolve(true),
    status: () => store?.status() ?? { pending: 0, lastSavedAt: null, error: "" },
    getStore: () => store,
    destroy
  });
}
