// 战斗等级曲线本地 IndexedDB 持久化（复用 src/core/idb-client.js，保持 mwi-labyrinth:curve-store:v1 兼容）
// 仅本地保存角色+怪物+配置指纹对应的紧致 ArrayBuffer 曲线，绝不存储凭据或上报数据。

import { createIdbClient } from "../core/idb-client.js";
import { STRIDE, isArrayBuffer } from "./combat-stats.js";

export const DB_NAME = "mwi-labyrinth:curve-store:v1";
export const DB_VERSION = 1;
export const SCHEMA_VERSION = 1;
export const STRIDE_BYTES = STRIDE * Float64Array.BYTES_PER_ELEMENT;

function toArrayBuffer(value) {
  if (isArrayBuffer(value)) return value.slice(0);
  if (ArrayBuffer.isView(value)) {
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  }
  return null;
}

function isValidRecord(row) {
  if (!row || typeof row !== "object" || row.schema !== SCHEMA_VERSION) return false;
  if (
    typeof row.key !== "string" ||
    !row.key ||
    typeof row.characterId !== "string" ||
    !row.characterId ||
    typeof row.monsterHrid !== "string" ||
    !row.monsterHrid ||
    typeof row.profileHash !== "string" ||
    !row.profileHash
  ) {
    return false;
  }
  if (!Number.isSafeInteger(row.maxLevel) || row.maxLevel < 1 || row.maxLevel > 10000) return false;
  const buffer = isArrayBuffer(row.buffer) ? row.buffer : null;
  return Boolean(buffer && buffer.byteLength === row.maxLevel * STRIDE_BYTES);
}

function estimateBytes(row) {
  const bufferBytes = row?.buffer?.byteLength || 0;
  return bufferBytes + 256 + 2 * String(row?.key || "").length;
}

function upgradeCurveDb(db) {
  if (!db.objectStoreNames.contains("curves")) {
    const curves = db.createObjectStore("curves", { keyPath: "key" });
    curves.createIndex("usedAt", "usedAt");
    curves.createIndex("characterId", "characterId");
  }
  if (!db.objectStoreNames.contains("meta")) {
    db.createObjectStore("meta");
  }
}

export function createCurveStore({
  indexedDB = globalThis.indexedDB,
  maxEntries = 128,
  maxBytes = 24 * 1024 * 1024,
  flushDelayMs = 4000,
  touchIntervalMs = 3600_000,
  retryCooldownMs = 5000,
  maxCooldownMs = 60000,
  txTimeoutMs = 2500,
  now = () => Date.now()
} = {}) {
  let closed = false;
  let cooldownUntil = 0;
  let failureStreak = 0;
  let flushTimer = null;
  let activeFlush = null;
  const dirtyWrites = new Map();
  const touchedKeys = new Map();
  const memTouched = new Map();

  const makeClient = () =>
    createIdbClient({
      dbName: DB_NAME,
      version: DB_VERSION,
      onUpgrade: upgradeCurveDb,
      indexedDB
    });

  let client = makeClient();

  function isUnavailable() {
    return closed || !indexedDB || now() < cooldownUntil;
  }

  function recordSuccess() {
    failureStreak = 0;
    cooldownUntil = 0;
  }

  function recordFailure(resetConnection = false) {
    failureStreak = Math.min(failureStreak + 1, 6);
    cooldownUntil = now() + Math.min(maxCooldownMs, retryCooldownMs * 2 ** (failureStreak - 1));
    if (resetConnection && !closed) {
      client.close();
      client = makeClient();
    }
  }

  function clearFlushTimer() {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  }

  async function runTransaction(stores, mode, action) {
    if (isUnavailable()) return null;
    let openTimer = null;
    const db = await Promise.race([
      client.open(),
      new Promise((resolve) => {
        openTimer = setTimeout(() => resolve(null), 1500);
      })
    ]);
    clearTimeout(openTimer);
    if (!db || isUnavailable()) {
      recordFailure();
      return null;
    }

    let activeTx = null;
    let txTimer = null;
    let timedOut = false;
    try {
      const txPromise = client.withTransaction(stores, mode, (tx, set) => {
        activeTx = tx;
        const guard = (callback) => () => {
          try {
            callback();
          } catch {
            tx.abort();
          }
        };
        action(tx, set, guard);
      });
      const timeoutPromise = new Promise((resolve) => {
        txTimer = setTimeout(() => {
          timedOut = true;
          try {
            activeTx?.abort();
          } catch {
            /* 事务已结束 */
          }
          resolve(null);
        }, txTimeoutMs);
      });
      const result = await Promise.race([txPromise, timeoutPromise]);
      clearTimeout(txTimer);
      if (timedOut) {
        recordFailure();
        return null;
      }
      recordSuccess();
      return result === undefined ? null : result;
    } catch (error) {
      clearTimeout(txTimer);
      recordFailure(error?.name === "InvalidStateError");
      return null;
    }
  }

  function sanitizeInputRecord(key, raw, { copyBuffer = true } = {}) {
    if (!key || typeof key !== "string" || !raw || typeof raw !== "object") return null;
    const buffer = copyBuffer
      ? toArrayBuffer(raw.buffer)
      : isArrayBuffer(raw.buffer)
        ? raw.buffer
        : toArrayBuffer(raw.buffer);
    if (!buffer) return null;
    const maxLevel = Math.floor(Number(raw.maxLevel) || 0);
    if (!Number.isSafeInteger(maxLevel) || maxLevel < 1 || buffer.byteLength !== maxLevel * STRIDE_BYTES) {
      return null;
    }
    const record = {
      schema: SCHEMA_VERSION,
      key,
      characterId: String(raw.characterId || ""),
      monsterHrid: String(raw.monsterHrid || ""),
      profileHash: String(raw.profileHash || ""),
      engineSignature: String(raw.engineSignature || ""),
      gameDataHash: String(raw.gameDataHash || ""),
      maxLevel,
      baseTrials: Math.max(0, Math.floor(Number(raw.baseTrials) || 0)),
      targetTrials: Math.max(0, Math.floor(Number(raw.targetTrials) || 0)),
      completedLevels: Math.max(0, Math.floor(Number(raw.completedLevels) || 0)),
      refinedComplete: Boolean(raw.refinedComplete),
      fullPrecision: Boolean(raw.fullPrecision),
      updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : now(),
      usedAt: now(),
      buffer
    };
    if (!isValidRecord(record)) return null;
    record.bytes = estimateBytes(record);
    return record;
  }

  function scheduleFlush() {
    if (closed || flushTimer !== null) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flush();
    }, flushDelayMs);
    if (typeof flushTimer?.unref === "function") flushTimer.unref();
  }

  function putBatch(records, touches) {
    if (!records.length && !touches.length) return Promise.resolve(true);
    return runTransaction(["curves", "meta"], "readwrite", (tx, set, guard) => {
      const curves = tx.objectStore("curves");
      const meta = tx.objectStore("meta");
      const totalsReq = meta.get("totals");
      const priorReqs = records.map((rec) => ({ rec, req: curves.get(rec.key) }));
      const touchReqs = touches.map(([touchKey, usedAt]) => ({ touchKey, usedAt, req: curves.get(touchKey) }));
      let ready = 0;
      const needed = 1 + priorReqs.length + touchReqs.length;

      const commit = () => {
        if (++ready !== needed) return;
        const count = { entries: 0, bytes: 0, ...totalsReq.result };
        let valid = [count.entries, count.bytes].every((n) => Number.isSafeInteger(n) && n >= 0);

        for (const { rec, req } of priorReqs) {
          const prior = req.result;
          if (prior && (!Number.isSafeInteger(prior.bytes) || prior.bytes <= 0)) {
            valid = false;
            break;
          }
          count.entries += prior ? 0 : 1;
          count.bytes += rec.bytes - (prior?.bytes || 0);
        }

        const recordKeySet = new Set();
        // 统计元数据或旧记录损坏时自动清空回退并重写当前批次，避免永久坏账。
        if (!valid) {
          curves.clear();
          count.entries = 0;
          count.bytes = 0;
          for (const { rec } of priorReqs) {
            curves.put(rec);
            recordKeySet.add(rec.key);
            count.entries += 1;
            count.bytes += rec.bytes;
          }
        } else {
          for (const { rec } of priorReqs) {
            curves.put(rec);
            recordKeySet.add(rec.key);
          }
          for (const { usedAt, req } of touchReqs) {
            const row = req.result;
            if (row && row.schema === SCHEMA_VERSION && !(row.usedAt >= usedAt)) {
              curves.put({ ...row, usedAt });
            }
          }
        }

        const finishMeta = () => {
          meta.put(count, "totals");
          set(true);
        };

        if (count.entries <= maxEntries && count.bytes <= maxBytes) {
          finishMeta();
          return;
        }

        const openEvictionCursor = () => {
          const cursor = curves.index("usedAt").openCursor();
          cursor.onsuccess = guard(() => {
            const item = cursor.result;
            if (!item || (count.entries <= maxEntries && count.bytes <= maxBytes)) {
              finishMeta();
              return;
            }
            const evictedKey = item.primaryKey;
            if (evictedKey) memTouched.delete(evictedKey);
            count.entries = Math.max(0, count.entries - 1);
            count.bytes = Math.max(0, count.bytes - (Number(item.value?.bytes) || 0));
            item.delete();
            item.continue();
          });
        };

        // 仅在真正触发 LRU 淘汰时同步短间隔内存访问时间戳，既避免只读水合写盘放大又保证 LRU 精确。
        const pendingMemTouches = [];
        for (const [k, ts] of memTouched.entries()) {
          if (!recordKeySet.has(k)) pendingMemTouches.push([k, ts]);
        }
        if (!pendingMemTouches.length) {
          openEvictionCursor();
          return;
        }
        let memReady = 0;
        const memReqs = pendingMemTouches.map(([k, ts]) => ({ k, ts, req: curves.get(k) }));
        const onMemTouchLoaded = () => {
          if (++memReady !== memReqs.length) return;
          for (const { k, ts, req } of memReqs) {
            const row = req.result;
            if (row && row.schema === SCHEMA_VERSION && !(row.usedAt >= ts)) {
              curves.put({ ...row, usedAt: ts });
            }
            if (memTouched.get(k) === ts) memTouched.delete(k);
          }
          openEvictionCursor();
        };
        for (const item of memReqs) item.req.onsuccess = guard(onMemTouchLoaded);
      };

      totalsReq.onsuccess = guard(commit);
      for (const item of priorReqs) item.req.onsuccess = guard(commit);
      for (const item of touchReqs) item.req.onsuccess = guard(commit);
    });
  }

  function flush() {
    clearFlushTimer();
    if (isUnavailable()) {
      dirtyWrites.clear();
      touchedKeys.clear();
      memTouched.clear();
      return activeFlush || Promise.resolve(null);
    }
    if (activeFlush) {
      return activeFlush.then((res) => {
        if (!closed && !isUnavailable() && (dirtyWrites.size > 0 || touchedKeys.size > 0)) {
          return flush();
        }
        return res;
      });
    }
    if (!dirtyWrites.size && !touchedKeys.size) return Promise.resolve(true);

    // 仅快照待提交内容，等 IDB 事务真正成功后再按引用精确清理，防止并发脏键覆盖或超时失败静默丢数。
    const dirtySnapshot = [];
    const records = [];
    for (const [key, rec] of dirtyWrites.entries()) {
      const cloned = toArrayBuffer(rec.buffer);
      if (cloned) {
        dirtySnapshot.push([key, rec]);
        records.push({ ...rec, buffer: cloned });
      }
    }
    const dirtyKeySet = new Set(dirtySnapshot.map(([k]) => k));
    const touchSnapshot = [];
    for (const [key, ts] of touchedKeys.entries()) {
      if (!dirtyKeySet.has(key)) touchSnapshot.push([key, ts]);
    }
    if (!records.length && !touchSnapshot.length) return Promise.resolve(true);

    const pending = putBatch(records, touchSnapshot)
      .then((ok) => {
        if (ok === true) {
          for (const [key, rec] of dirtySnapshot) {
            if (dirtyWrites.get(key) === rec) dirtyWrites.delete(key);
            if (touchedKeys.has(key) && (touchedKeys.get(key) ?? 0) <= rec.usedAt) {
              touchedKeys.delete(key);
            }
            if (memTouched.has(key) && (memTouched.get(key) ?? 0) <= rec.usedAt) {
              memTouched.delete(key);
            }
          }
          for (const [key, ts] of touchSnapshot) {
            if (touchedKeys.get(key) === ts) touchedKeys.delete(key);
            if (memTouched.has(key) && (memTouched.get(key) ?? 0) <= ts) {
              memTouched.delete(key);
            }
          }
        }
        return ok;
      })
      .finally(() => {
        if (activeFlush === pending) activeFlush = null;
        if (!closed && !isUnavailable() && (dirtyWrites.size > 0 || touchedKeys.size > 0)) {
          scheduleFlush();
        }
      });
    activeFlush = pending;
    return pending;
  }

  return Object.freeze({
    close() {
      closed = true;
      clearFlushTimer();
      dirtyWrites.clear();
      touchedKeys.clear();
      memTouched.clear();
      client.close();
    },
    flush,
    get(key) {
      if (!key || typeof key !== "string") return Promise.resolve(null);
      const queued = dirtyWrites.get(key);
      if (queued) {
        return Promise.resolve({ ...queued, buffer: queued.buffer.slice(0) });
      }
      return runTransaction(["curves"], "readonly", (tx, set, guard) => {
        const req = tx.objectStore("curves").get(key);
        req.onsuccess = guard(() => {
          const row = req.result;
          if (!isValidRecord(row)) return;
          const ts = now();
          if (ts - (row.usedAt || 0) >= touchIntervalMs) {
            touchedKeys.set(key, ts);
            memTouched.delete(key);
            scheduleFlush();
          } else {
            memTouched.delete(key);
            memTouched.set(key, ts);
            if (memTouched.size > maxEntries * 2) {
              memTouched.delete(memTouched.keys().next().value);
            }
          }
          set({ ...row, buffer: row.buffer.slice(0) });
        });
      });
    },
    put(key, raw) {
      const record = sanitizeInputRecord(key, raw);
      if (!record || record.bytes > maxBytes) return Promise.resolve(null);
      const runDirectPut = () =>
        putBatch([record], []).then((ok) => {
          if (ok === true) {
            const queued = dirtyWrites.get(key);
            if (queued && queued.usedAt <= record.usedAt) dirtyWrites.delete(key);
            if (touchedKeys.has(key) && (touchedKeys.get(key) ?? 0) <= record.usedAt) touchedKeys.delete(key);
            if (memTouched.has(key) && (memTouched.get(key) ?? 0) <= record.usedAt) memTouched.delete(key);
          }
          return ok;
        });
      return activeFlush ? activeFlush.then(runDirectPut) : runDirectPut();
    },
    schedulePut(key, raw) {
      if (closed || isUnavailable()) return false;
      const record = sanitizeInputRecord(key, raw, { copyBuffer: false });
      if (!record || record.bytes > maxBytes) return false;
      dirtyWrites.delete(key);
      dirtyWrites.set(key, record);
      let queuedBytes = 0;
      for (const item of dirtyWrites.values()) queuedBytes += item.bytes || 0;
      while (dirtyWrites.size > 1 && (dirtyWrites.size > maxEntries || queuedBytes > maxBytes)) {
        const oldestKey = dirtyWrites.keys().next().value;
        const oldest = dirtyWrites.get(oldestKey);
        dirtyWrites.delete(oldestKey);
        queuedBytes -= oldest?.bytes || 0;
      }
      touchedKeys.delete(key);
      memTouched.delete(key);
      scheduleFlush();
      return true;
    },
    clear() {
      clearFlushTimer();
      dirtyWrites.clear();
      touchedKeys.clear();
      memTouched.clear();
      return runTransaction(["curves", "meta"], "readwrite", (tx, set) => {
        tx.objectStore("curves").clear();
        tx.objectStore("meta").clear();
        set(true);
      });
    }
  });
}
