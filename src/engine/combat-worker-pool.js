// 战斗 WASM Web Worker 池：
// - 直接运行原生 labyrinth-worker.js（含原生 Transferable Float64Array runBatch 与 100ms 进度节流，移除旧 5.7 KB shim）
// - Worker init 仅传递 buildCombatGameDataSubset() 裁剪字典，消除多核克隆数 MB initClientData 内存浪费
// - postMessage 派发前不再重复 deepCloneJson(playerDto)
// - 彻底移除旧 simulation-cache.js 单次模拟缓存胶水（曲线存储为唯一缓存真相源）

import { DEFAULT_COMBAT_SIM_SEED, STORAGE_KEYS } from "../core/config.js";
import { gunzipBase64ToArrayBuffer } from "../core/lz-decompress.js";
import { finiteNumber, sha256Hex } from "../core/utils.js";
import { buildCombatGameDataSubset } from "../game/state-reader.js";
import {
  MWISIM_DATA_GZ_BASE64,
  MWISIM_WASM_GZ_BASE64,
  MWISIM_WASM_SHA256,
  MWISIM_WORKER_GZ_BASE64
} from "./combat-assets.js";
import {
  DEFAULT_CHUNK_TRIALS,
  buildChunkPlan,
  isArrayBuffer,
  mergeStats,
  normalizeStats,
  readLevel
} from "./combat-stats.js";

function tagError(error, retryable) {
  const err = error instanceof Error ? error : new Error(String(error || "战斗引擎运行失败"));
  if (err.combatRetryable === undefined) err.combatRetryable = retryable;
  return err;
}

function makeCancelError(reason = "任务已取消") {
  const err = reason instanceof Error ? reason : new Error(String(reason || "任务已取消"));
  err.cancelled = true;
  err.combatRetryable = false;
  return err;
}

export async function unpackEmbeddedAsset(base64) {
  return gunzipBase64ToArrayBuffer(base64);
}

export async function prepareMwisimWorkerAssets({
  cryptoObj = globalThis.crypto,
  workerBase64 = MWISIM_WORKER_GZ_BASE64,
  wasmBase64 = MWISIM_WASM_GZ_BASE64,
  dataBase64 = MWISIM_DATA_GZ_BASE64,
  wasmSha256 = MWISIM_WASM_SHA256
} = {}) {
  const [workerBuffer, wasmBuffer, dataBuffer] = await Promise.all([
    unpackEmbeddedAsset(workerBase64),
    unpackEmbeddedAsset(wasmBase64),
    unpackEmbeddedAsset(dataBase64)
  ]);
  const hash = await sha256Hex(wasmBuffer, cryptoObj);
  if (!hash || hash !== wasmSha256) {
    throw tagError(new Error("内置战斗引擎校验失败"), false);
  }
  const wasmModule =
    typeof WebAssembly?.compile === "function" ? await WebAssembly.compile(wasmBuffer).catch(() => null) : null;
  return {
    workerBuffer,
    wasmBuffer,
    wasmModule,
    data: await new Response(dataBuffer).json()
  };
}

export function createCombatWorkerPool({
  win = globalThis.window || globalThis,
  storage = null,
  stateReader = null,
  scheduler = null,
  getIdentity = null,
  hasExternalForegroundWork = null,
  workerFactory = null,
  prepareAssets = null,
  timeoutMs = 180000,
  maxRetries = 1,
  idleReleaseMs = 60000
} = {}) {
  const slots = [];
  const queue = [];
  const pendingRequests = new Map();
  const tagCancelGeneration = new Map();
  const overrideGameDataCache = new WeakMap();
  const subsetKeyCache = new WeakMap();
  let requestSeq = 0;
  let jobSeq = 0;
  let generation = 0;
  let destroyed = false;
  let assetsPromise = null;
  let sharedWorkerUrl = "";
  let sharedWorkerBuffer = null;

  let adaptiveLimit = null;
  let monitor = null;
  let healthyCompletions = 0;
  let lastChange = 0;
  let backoffs = 0;
  let healthyTicks = 0;
  let lastObservedDelay = null;
  let profileKey = "";
  let learnedLimit = null;
  let idleReleaseTimer = null;

  const scheduleTimeout = (fn, ms) =>
    typeof win?.setTimeout === "function" ? win.setTimeout(fn, ms) : setTimeout(fn, ms);
  const cancelTimeout = (id) => {
    if (typeof win?.clearTimeout === "function") win.clearTimeout(id);
    else clearTimeout(id);
  };
  const now = () => win?.performance?.now?.() ?? Date.now();

  const readDevicePref = (key) => {
    try {
      if (typeof storage?.rawGet === "function") return storage.rawGet(key);
      return win?.localStorage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  };
  const writeDevicePref = (key, value) => {
    try {
      if (typeof storage?.rawSet === "function") storage.rawSet(key, value);
      else win?.localStorage?.setItem(key, value);
    } catch {
      /* 存储不可用时保持当前会话有效 */
    }
  };

  function getParallelism() {
    const cores = Number(win?.navigator?.hardwareConcurrency);
    const memory = Number(win?.navigator?.deviceMemory);
    const limit = Number.isFinite(cores) && cores >= 1 ? Math.max(1, Math.floor(cores) - 1) : 1;
    return Math.min(16, limit, memory > 0 && memory <= 2 ? 1 : memory > 0 && memory <= 4 ? 2 : 16);
  }

  function restoreConcurrency() {
    const nav = win?.navigator;
    const positive = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
    const nextProfile = JSON.stringify([positive(nav?.hardwareConcurrency), positive(nav?.deviceMemory)]);
    if (nextProfile === profileKey) return;
    profileKey = nextProfile;
    learnedLimit = null;
    adaptiveLimit = null;
    healthyCompletions = 0;
    healthyTicks = 0;
    lastObservedDelay = null;
    try {
      const stored = JSON.parse(readDevicePref(STORAGE_KEYS.COMBAT_CONCURRENCY) || "null");
      if (
        stored?.schema === 1 &&
        stored.profile === profileKey &&
        Number.isInteger(stored.limit) &&
        stored.limit >= 1 &&
        stored.limit <= 16
      ) {
        learnedLimit = Math.min(stored.limit, getParallelism());
      }
    } catch {
      /* 忽略损坏的并发偏好 */
    }
  }

  function saveConcurrency(limit) {
    restoreConcurrency();
    const next = Math.max(1, Math.min(limit, getParallelism()));
    if (learnedLimit === next) return;
    learnedLimit = next;
    writeDevicePref(STORAGE_KEYS.COMBAT_CONCURRENCY, JSON.stringify({ schema: 1, profile: profileKey, limit: next }));
  }

  const currentLimit = () => {
    restoreConcurrency();
    return Math.min(getParallelism(), adaptiveLimit ?? learnedLimit ?? 4);
  };

  function getConcurrencyState() {
    return {
      limit: currentLimit(),
      ceiling: getParallelism(),
      active: slots.filter((slot) => slot?.busy).length,
      queued: queue.length,
      backoffs
    };
  }

  function observeResponsiveness(delay, hidden = false) {
    if (hidden || !Number.isFinite(delay)) return;
    restoreConcurrency();
    lastObservedDelay = delay;
    if (delay > 120) healthyTicks = 0;
    if (delay > 120 && currentLimit() > 1) {
      adaptiveLimit = Math.max(1, Math.floor(currentLimit() / 2));
      healthyCompletions = 0;
      lastChange = now();
      backoffs += 1;
      saveConcurrency(adaptiveLimit);
    }
  }

  function growConcurrency() {
    adaptiveLimit = Math.min(getParallelism(), Math.ceil(currentLimit() * 1.5));
    healthyTicks = 0;
    healthyCompletions = 0;
    lastChange = now();
  }

  function startMonitor() {
    if (monitor !== null || destroyed) return;
    const expected = now() + 100;
    monitor = scheduleTimeout(() => {
      monitor = null;
      if (destroyed) return;
      const delay = now() - expected;
      const hidden = Boolean(win?.document?.hidden);
      observeResponsiveness(delay, hidden);
      const hasForegroundQueued = queue.some((job) => job.priority <= 1);
      if (!hidden && delay <= 40 && hasForegroundQueued) healthyTicks += 1;
      else healthyTicks = 0;
      if (hasForegroundQueued && healthyTicks >= (backoffs ? 10 : 3) && currentLimit() < getParallelism()) {
        growConcurrency();
        pump();
      }
      if (queue.length || slots.some((slot) => slot?.busy)) startMonitor();
    }, 100);
    if (typeof monitor?.unref === "function") monitor.unref();
  }

  function completedJob(jobPriority = 0) {
    if (jobPriority > 1) return;
    healthyCompletions += 1;
    if (
      !win?.document?.hidden &&
      lastObservedDelay !== null &&
      lastObservedDelay <= 40 &&
      healthyCompletions >= currentLimit() &&
      slots.filter((slot) => slot?.busy).length >= currentLimit() &&
      now() - lastChange >= 150
    ) {
      saveConcurrency(currentLimit());
    }
    if (
      queue.some((job) => job.priority <= 1) &&
      healthyCompletions >= currentLimit() &&
      now() - lastChange >= (backoffs ? 600 : 150)
    ) {
      growConcurrency();
    }
  }

  function backoffOnFailure() {
    const nextLimit = Math.max(1, Math.floor(currentLimit() / 2));
    adaptiveLimit = nextLimit;
    healthyCompletions = 0;
    healthyTicks = 0;
    backoffs += 1;
    lastChange = now();
    saveConcurrency(nextLimit);
  }

  function revokeSharedWorkerUrl() {
    if (sharedWorkerUrl) {
      try {
        URL.revokeObjectURL(sharedWorkerUrl);
      } catch {
        /* 忽略撤销异常 */
      }
      sharedWorkerUrl = "";
      sharedWorkerBuffer = null;
    }
  }

  function teardownSlotWorker(slot) {
    if (slot.worker) {
      if (slot.onMessage) slot.worker.removeEventListener?.("message", slot.onMessage);
      if (slot.onError) slot.worker.removeEventListener?.("error", slot.onError);
      slot.onMessage = null;
      slot.onError = null;
      slot.worker.terminate?.();
      slot.worker = null;
    }
    slot.initialization = null;
    slot.gameKey = null;
    slot.capabilities = {};
  }

  function failSlot(index, worker, error) {
    const slot = slots[index];
    if (!slot || (worker && slot.worker !== worker)) return;
    const targetWorker = worker || slot.worker;
    backoffOnFailure();
    if (targetWorker) {
      for (const [id, pending] of pendingRequests.entries()) {
        if (pending.worker !== targetWorker) continue;
        cancelTimeout(pending.timeout);
        pendingRequests.delete(id);
        pending.reject(error);
      }
    }
    teardownSlotWorker(slot);
  }

  function cancelIdleRelease() {
    if (idleReleaseTimer !== null) {
      cancelTimeout(idleReleaseTimer);
      idleReleaseTimer = null;
    }
  }

  function releaseIdleWorkers({ includePrimary = false } = {}) {
    cancelIdleRelease();
    if (!queue.length && !slots.some((slot) => slot?.busy)) {
      if (monitor !== null) cancelTimeout(monitor);
      monitor = null;
      adaptiveLimit = null;
      healthyCompletions = 0;
      healthyTicks = 0;
      lastObservedDelay = null;
      lastChange = now();
    }
    const startIndex = includePrimary ? 0 : 1;
    for (let i = startIndex; i < slots.length; i += 1) {
      const slot = slots[i];
      if (!slot || slot.busy) continue;
      teardownSlotWorker(slot);
      slots[i] = null;
    }
  }

  function scheduleIdleRelease(delayMs = idleReleaseMs, { includePrimary = false } = {}) {
    cancelIdleRelease();
    if (destroyed) return;
    const hasExtraSlots = slots.slice(1).some(Boolean);
    const hasPrimarySlot = Boolean(slots[0]);
    if (!hasExtraSlots && !hasPrimarySlot) return;
    const ms = Math.max(0, Math.floor(finiteNumber(delayMs, idleReleaseMs)));
    if (ms === 0) {
      releaseIdleWorkers({ includePrimary });
      return;
    }
    const longIdleMs = Math.max(ms * 3, 180000);
    const firstDelay = hasExtraSlots || includePrimary ? ms : longIdleMs;
    const firstIncludePrimary = !hasExtraSlots || includePrimary;
    idleReleaseTimer = scheduleTimeout(() => {
      idleReleaseTimer = null;
      if (destroyed || queue.length || slots.some((slot) => slot?.busy)) return;
      releaseIdleWorkers({ includePrimary: firstIncludePrimary });
      if (!firstIncludePrimary && slots[0] && !slots[0].busy) {
        idleReleaseTimer = scheduleTimeout(() => {
          idleReleaseTimer = null;
          if (!destroyed && !queue.length && !slots.some((slot) => slot?.busy)) {
            releaseIdleWorkers({ includePrimary: true });
          }
        }, longIdleMs);
        if (typeof idleReleaseTimer?.unref === "function") idleReleaseTimer.unref();
      }
    }, firstDelay);
    if (typeof idleReleaseTimer?.unref === "function") idleReleaseTimer.unref();
  }

  function slotAt(index) {
    return (slots[index] ||= {
      worker: null,
      initialization: null,
      busy: false,
      gameKey: null,
      capabilities: {},
      onMessage: null,
      onError: null
    });
  }

  function resolveGameData(overrideGameData = null) {
    if (overrideGameData && typeof overrideGameData === "object") {
      const cached = overrideGameDataCache.get(overrideGameData);
      if (cached) return cached;
      const subset = buildCombatGameDataSubset(overrideGameData);
      const resolved = { gameData: subset, gameKey: subset ? JSON.stringify(subset) : "" };
      overrideGameDataCache.set(overrideGameData, resolved);
      return resolved;
    }
    const subset =
      typeof stateReader?.getCombatGameDataSubset === "function"
        ? stateReader.getCombatGameDataSubset()
        : buildCombatGameDataSubset(stateReader?.getInitClientData?.());
    if (!subset) return { gameData: null, gameKey: "" };
    const rawKey = stateReader?.getCachedInitClientDataRaw?.() || "";
    if (rawKey) return { gameData: subset, gameKey: rawKey };
    let gameKey = subsetKeyCache.get(subset);
    if (gameKey === undefined) {
      gameKey = JSON.stringify(subset);
      subsetKeyCache.set(subset, gameKey);
    }
    return { gameData: subset, gameKey };
  }

  function request(worker, index, type, data, trials = 0, progressTracker = null) {
    const id = ++requestSeq;
    return new Promise((resolve, reject) => {
      const timeout = scheduleTimeout(
        () => failSlot(index, worker, tagError(new Error("战斗计算超时，请重试"), true)),
        timeoutMs
      );
      pendingRequests.set(id, {
        type,
        worker,
        index,
        resolve,
        reject,
        timeout,
        trials,
        progressTracker,
        completed: 0
      });
      try {
        worker.postMessage({ type, id, ...data });
      } catch (error) {
        failSlot(index, worker, tagError(error, true));
      }
    });
  }

  function receive(worker, index, { data: message = {} }) {
    const pending = pendingRequests.get(message.id);
    if (!pending || pending.worker !== worker) return;
    try {
      if (message.type === "progress") {
        if (
          pending.type !== "run" ||
          message.target !== pending.trials ||
          !Number.isSafeInteger(message.completed) ||
          message.completed < pending.completed ||
          message.completed > pending.trials
        ) {
          throw tagError(new Error("战斗模拟场数进度无效"), false);
        }
        const delta = message.completed - pending.completed;
        pending.completed = message.completed;
        if (delta > 0) pending.progressTracker?.add(delta);
        return;
      }
      if (message.type === "batchProgress") {
        if (pending.type !== "runBatch") return;
        const completedUnits = Math.max(pending.completed, Math.min(pending.trials, Number(message.completed) || 0));
        const delta = completedUnits - pending.completed;
        pending.completed = completedUnits;
        if (delta > 0) pending.progressTracker?.add(delta);
        return;
      }
      if (message.type === "error") {
        throw tagError(new Error(String(message.error || "战斗引擎运行失败")), true);
      }
      if (pending.type === "init") {
        if (message.type !== "ready") throw tagError(new Error("战斗引擎初始化响应无效"), false);
        slotAt(index).capabilities = message.capabilities || {};
      } else if (pending.type === "runBatch") {
        if (message.type !== "batchResult" || !isArrayBuffer(message.buffer)) {
          throw tagError(new Error("战斗引擎批次结果无效"), false);
        }
        const remaining = Math.max(0, pending.trials - pending.completed);
        if (remaining > 0) {
          pending.completed = pending.trials;
          pending.progressTracker?.add(remaining);
        }
      } else if (pending.type === "runResume") {
        const r = message.result;
        if (
          message.type !== "resumeResult" ||
          !r ||
          r.trials !== pending.trials ||
          r.completedTrials !== pending.trials
        ) {
          throw tagError(new Error("战斗引擎未完成续算场数"), false);
        }
        if (
          ![r.successes, r.failedByDeath, r.failedByTimeout].every((n) => Number.isSafeInteger(n) && n >= 0) ||
          r.successes + r.failedByDeath + r.failedByTimeout !== pending.trials
        ) {
          throw tagError(new Error("战斗续算结果计数不一致"), false);
        }
        if (!Number.isFinite(r.totalRemainingSpentSeconds) || r.totalRemainingSpentSeconds < 0) {
          throw tagError(new Error("战斗续算剩余耗时无效"), false);
        }
      } else {
        const r = message.result;
        if (
          message.type !== "result" ||
          !r ||
          r.trials !== pending.trials ||
          r.completedTrials !== pending.trials ||
          pending.completed !== pending.trials
        ) {
          throw tagError(new Error("战斗引擎未完成请求场数"), false);
        }
        if (
          ![r.successes, r.failedByDeath, r.failedByTimeout].every((n) => Number.isSafeInteger(n) && n >= 0) ||
          r.successes + r.failedByDeath + r.failedByTimeout !== pending.trials
        ) {
          throw tagError(new Error("战斗模拟结果计数不一致"), false);
        }
        if (
          !Number.isFinite(r.totalSpentSeconds) ||
          r.totalSpentSeconds < 0 ||
          r.totalSpentSeconds > pending.trials * 120 + 1e-6
        ) {
          throw tagError(new Error("战斗模拟累计耗时无效"), false);
        }
      }
      cancelTimeout(pending.timeout);
      pendingRequests.delete(message.id);
      pending.resolve(message.result || message);
    } catch (error) {
      failSlot(index, worker, error);
    }
  }

  function ensureSlot(index, gameData = null, gameKey = "") {
    if (destroyed) return Promise.reject(tagError(new Error("计算已停止"), false));
    const resolved = gameData ? { gameData, gameKey } : resolveGameData();
    const slot = slotAt(index);
    if (slot.initialization && slot.gameKey !== resolved.gameKey) {
      teardownSlotWorker(slot);
    }
    slot.gameKey = resolved.gameKey;
    if (slot.initialization) return slot.initialization;

    const token = generation;
    let worker = null;
    let assetsReady = false;
    const initPromise = (async () => {
      assetsPromise ||= (prepareAssets || prepareMwisimWorkerAssets)({ cryptoObj: win?.crypto || globalThis.crypto });
      const assets = await assetsPromise;
      assetsReady = true;
      if (destroyed) throw tagError(new Error("计算已停止"), false);
      if (token !== generation) throw tagError(new Error("战斗引擎初始化已取消"), false);
      if (!resolved.gameData) throw tagError(new Error("游戏数据尚未就绪"), false);

      if (typeof workerFactory === "function") {
        worker = workerFactory(assets.workerBuffer, index);
      } else {
        if (!sharedWorkerUrl || sharedWorkerBuffer !== assets.workerBuffer) {
          revokeSharedWorkerUrl();
          sharedWorkerBuffer = assets.workerBuffer;
          sharedWorkerUrl = URL.createObjectURL(new Blob([assets.workerBuffer], { type: "text/javascript" }));
        }
        worker = new Worker(sharedWorkerUrl);
      }
      slot.worker = worker;
      slot.onMessage = (event) => {
        if (!destroyed) receive(worker, index, event);
      };
      slot.onError = (event) => {
        if (!destroyed && token === generation) {
          failSlot(index, worker, tagError(new Error(event?.message || "战斗引擎崩溃"), true));
        }
      };
      worker.addEventListener("message", slot.onMessage);
      worker.addEventListener("error", slot.onError);

      await request(worker, index, "init", {
        wasm: assets.wasmModule || assets.wasmBuffer.slice(0),
        gameData: resolved.gameData,
        originalMaps: assets.data?.originalMaps
      });
      if (destroyed || token !== generation) throw tagError(new Error("战斗引擎初始化已取消"), false);
      return worker;
    })().catch((error) => {
      if (token === generation) {
        if (worker && slot.worker === worker) {
          failSlot(index, worker, error);
        } else if (slot.initialization === initPromise) {
          if (assetsReady && !destroyed) backoffOnFailure();
          teardownSlotWorker(slot);
          if (!assetsReady) assetsPromise = null;
        }
      }
      throw error;
    });
    slot.initialization = initPromise;
    return initPromise;
  }

  function insertJobByPriority(job) {
    let pos = queue.length;
    while (pos > 0) {
      const prev = queue[pos - 1];
      if (prev.priority < job.priority || (prev.priority === job.priority && prev.seq <= job.seq)) break;
      pos -= 1;
    }
    queue.splice(pos, 0, job);
  }

  function cancelQueuedByPriority(minPriority = 2, error = new Error("后台预计算已取消")) {
    const err = makeCancelError(error);
    let removed = 0;
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      if (queue[i].priority >= minPriority) {
        const [job] = queue.splice(i, 1);
        job.reject(err);
        removed += 1;
      }
    }
    return removed;
  }

  function cancelByTag(tag, reason = new Error("任务已取消")) {
    const targetTag = tag ? String(tag) : "";
    if (!targetTag) return 0;
    const nextSeq = (tagCancelGeneration.get(targetTag) || 0) + 1;
    tagCancelGeneration.delete(targetTag);
    tagCancelGeneration.set(targetTag, nextSeq);
    if (tagCancelGeneration.size > 512) {
      tagCancelGeneration.delete(tagCancelGeneration.keys().next().value);
    }
    const err = makeCancelError(reason);
    let removed = 0;
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      if (queue[i].tag === targetTag) {
        const [job] = queue.splice(i, 1);
        job.reject(err);
        removed += 1;
      }
    }
    return removed;
  }

  function hasForegroundWork() {
    return queue.some((job) => job.priority < 2) || Boolean(hasExternalForegroundWork?.());
  }

  function effectiveJobLimit(job) {
    const cap = currentLimit();
    if (job.priority >= 2) {
      if (queue.some((queued) => queued.priority < 2)) return 0;
      const bgCap = Math.max(1, Math.min(2, Math.floor(cap / 2)));
      return Math.min(job.limit, bgCap);
    }
    return Math.min(job.limit, cap);
  }

  let unsubscribeScheduler =
    typeof scheduler?.onResume === "function"
      ? scheduler.onResume(() => {
          if (!destroyed && queue.length > 0) pump();
        })
      : null;

  function pump() {
    if (scheduler?.isGainPlannerActive?.()) return;
    for (let j = 0; j < queue.length;) {
      const job = queue[j];
      if (job.isCancelled?.()) {
        queue.splice(j, 1);
        job.reject(makeCancelError("任务已取消"));
        continue;
      }
      const activeCount = slots.filter((slot) => slot?.busy).length;
      if (activeCount >= currentLimit()) break;
      const limit = effectiveJobLimit(job);
      if (activeCount >= limit) {
        j += 1;
        continue;
      }
      let index = 0;
      while (index < limit && slotAt(index).busy) index += 1;
      if (index === limit) {
        j += 1;
        continue;
      }
      queue.splice(j, 1);
      cancelIdleRelease();
      const slot = slotAt(index);
      const token = generation;
      slot.busy = true;

      (async () => {
        if (job.isCancelled?.()) throw makeCancelError("任务已取消");
        const worker = await ensureSlot(index, job.gameData, job.gameKey);
        if (token !== generation || destroyed || job.isCancelled?.()) throw makeCancelError("战斗计算已取消");
        const attemptTracker = job.createAttemptTracker?.() || null;

        if (job.kind === "batch") {
          const totalTrials = job.jobs.reduce((sum, item) => sum + item.trials, 0);
          if (slot.capabilities?.batch) {
            const resp = await request(
              worker,
              index,
              "runBatch",
              { baseParams: job.baseParams, jobs: job.jobs },
              totalTrials,
              attemptTracker
            );
            const view = new Float64Array(resp.buffer);
            const results = [];
            for (let i = 0; i < job.jobs.length; i += 1) {
              const stats = readLevel(view, i + 1);
              if (!stats || stats.trials !== job.jobs[i].trials) {
                throw tagError(new Error("战斗批次统计不完整"), true);
              }
              results.push({ level: job.jobs[i].level, stats });
            }
            return results;
          }
          // 兼容无 batch 能力的测试替身 Worker
          const results = [];
          for (const sub of job.jobs) {
            if (token !== generation || destroyed || job.isCancelled?.()) throw makeCancelError("战斗计算已取消");
            const single = await request(
              worker,
              index,
              "run",
              {
                params: {
                  playerDto: job.baseParams.playerDto,
                  monsterHrid: job.baseParams.monsterHrid,
                  mazeCrateItemHrids: job.baseParams.mazeCrateItemHrids || [],
                  mazeDifficulty: sub.level,
                  trials: sub.trials,
                  seed: sub.seed,
                  startIndex: sub.startIndex || 0
                }
              },
              sub.trials,
              attemptTracker
            );
            results.push({ level: sub.level, stats: normalizeStats(single) });
          }
          return results;
        }
        if (job.kind === "resume") {
          return request(worker, index, "runResume", { params: job.payload }, job.payload.trials, null);
        }
        return request(worker, index, "run", { params: job.payload }, job.payload.trials, attemptTracker);
      })()
        .then(
          (value) => {
            completedJob(job.priority);
            job.resolve(value);
          },
          (error) => {
            if (
              token === generation &&
              !destroyed &&
              !error?.cancelled &&
              !job.isCancelled?.() &&
              error?.combatRetryable &&
              job.retriesLeft > 0
            ) {
              job.retriesLeft -= 1;
              insertJobByPriority(job);
              return;
            }
            job.reject(error);
          }
        )
        .finally(() => {
          slot.busy = false;
          if (token === generation && !destroyed) {
            pump();
            if (queue.length || slots.some((entry) => entry?.busy)) startMonitor();
          }
        });
    }
    if (!queue.length && !slots.some((slot) => slot?.busy)) {
      if (monitor !== null) {
        cancelTimeout(monitor);
        monitor = null;
      }
      scheduleIdleRelease(idleReleaseMs);
    }
  }

  function createRetrySafeTracker(progressTracker) {
    if (!progressTracker) return null;
    let reportedProgress = 0;
    return () => {
      let attemptProgress = 0;
      return {
        add(units = 1, message) {
          const n = Math.max(0, Math.floor(finiteNumber(units, 0)));
          attemptProgress += n;
          if (attemptProgress > reportedProgress) {
            const delta = attemptProgress - reportedProgress;
            reportedProgress = attemptProgress;
            progressTracker.add(delta, message);
          }
        }
      };
    };
  }

  function enqueue(
    kind,
    data,
    { progressTracker = null, parallel = true, priority = 0, gameData = null, tag = "", isCancelled = null } = {}
  ) {
    if (destroyed) return Promise.reject(makeCancelError("战斗计算已取消"));
    if (typeof isCancelled === "function" && isCancelled()) return Promise.reject(makeCancelError("任务已取消"));
    const resolved = resolveGameData(gameData);
    if (!resolved.gameData) return Promise.reject(new Error("游戏数据尚未就绪"));
    const createAttemptTracker = createRetrySafeTracker(progressTracker);
    const normalizedTag = tag ? String(tag) : "";
    const tagSeqAtEnqueue = normalizedTag ? tagCancelGeneration.get(normalizedTag) || 0 : 0;
    const jobCancelled =
      typeof isCancelled === "function" || normalizedTag
        ? () =>
            Boolean(
              (normalizedTag && (tagCancelGeneration.get(normalizedTag) || 0) !== tagSeqAtEnqueue) ||
              (typeof isCancelled === "function" && isCancelled())
            )
        : null;
    return new Promise((resolve, reject) => {
      insertJobByPriority({
        kind,
        priority: Math.max(0, Math.min(2, Math.floor(finiteNumber(priority, 0)))),
        seq: ++jobSeq,
        tag: normalizedTag,
        isCancelled: jobCancelled,
        ...data,
        createAttemptTracker,
        resolve,
        reject,
        gameData: resolved.gameData,
        gameKey: resolved.gameKey,
        retriesLeft: Math.max(0, Math.floor(finiteNumber(maxRetries, 1))),
        limit: parallel ? getParallelism() : 1
      });
      pump();
      startMonitor();
    });
  }

  function createCallCancelCheck(params) {
    const token = generation;
    const owner = getIdentity ? String(getIdentity() || "") : "";
    const tagKey = params?.tag ? String(params.tag) : "";
    const tagGen = tagKey ? tagCancelGeneration.get(tagKey) || 0 : 0;
    const userCancelled = typeof params?.isCancelled === "function" ? params.isCancelled : null;
    return {
      tagKey,
      isCancelled: () =>
        destroyed ||
        token !== generation ||
        (getIdentity ? String(getIdentity() || "") !== owner : false) ||
        Boolean(tagKey && (tagCancelGeneration.get(tagKey) || 0) !== tagGen) ||
        Boolean(userCancelled?.())
    };
  }

  async function runSingle(params, progressTracker = null) {
    const { tagKey, isCancelled } = createCallCancelCheck(params);
    if (isCancelled()) throw makeCancelError("战斗计算已取消");
    const trials = Math.max(1, Math.floor(finiteNumber(params?.trials, 1)));
    const startIndex = Math.max(0, Math.floor(finiteNumber(params?.startIndex, 0)));
    // postMessage 本身执行结构化克隆，避免重复 deepCloneJson。
    const payload = {
      playerDto: params.playerDto,
      monsterHrid: params.monsterHrid,
      mazeDifficulty: params.mazeDifficulty,
      trials,
      mazeCrateItemHrids: Array.isArray(params.mazeCrateItemHrids) ? params.mazeCrateItemHrids : [],
      ...(params.seed === undefined ? {} : { seed: params.seed }),
      ...(startIndex > 0 ? { startIndex } : {})
    };
    const result = await enqueue(
      "run",
      { payload },
      {
        progressTracker,
        parallel: params.parallel !== false,
        priority: params.priority ?? 0,
        gameData: params.gameData || null,
        tag: tagKey,
        isCancelled
      }
    );
    if (isCancelled()) throw makeCancelError("战斗计算已取消");
    return result;
  }

  async function runBatch(params, progressTracker = null) {
    const { tagKey, isCancelled } = createCallCancelCheck(params);
    if (isCancelled()) throw makeCancelError("战斗计算已取消");
    const defaultSeed = Number(DEFAULT_COMBAT_SIM_SEED) >>> 0;
    const jobs = Array.isArray(params?.jobs)
      ? params.jobs
          .map((j) => ({
            level: Math.max(1, Math.floor(finiteNumber(j.level, 1))),
            trials: Math.max(1, Math.min(3000, Math.floor(finiteNumber(j.trials, 1)))),
            seed: Number(j.seed ?? defaultSeed) >>> 0,
            startIndex: Math.max(0, Math.floor(finiteNumber(j.startIndex, 0)))
          }))
          .filter((j) => j.trials > 0)
      : [];
    if (!jobs.length) return [];
    const baseParams = {
      playerDto: params.playerDto,
      monsterHrid: params.monsterHrid,
      mazeCrateItemHrids: Array.isArray(params.mazeCrateItemHrids) ? params.mazeCrateItemHrids : []
    };
    const rows = await enqueue(
      "batch",
      { baseParams, jobs },
      {
        progressTracker,
        parallel: params.parallel !== false,
        priority: params.priority ?? 1,
        gameData: params.gameData || null,
        tag: tagKey,
        isCancelled
      }
    );
    if (isCancelled()) throw makeCancelError("战斗计算已取消");
    return rows;
  }

  async function runChunked(params, progressTracker = null) {
    const { tagKey, isCancelled } = createCallCancelCheck(params);
    if (isCancelled()) throw makeCancelError("战斗计算已取消");
    const existingTrials = Math.max(0, Math.floor(finiteNumber(params?.existingTrials, 0)));
    const targetTrials = Math.max(1, Math.floor(finiteNumber(params?.trials, 1)));
    const baseSeed = Number.isSafeInteger(params?.seed) ? params.seed : DEFAULT_COMBAT_SIM_SEED;
    const chunkSize = Math.max(1, Math.floor(finiteNumber(params?.chunkSize, DEFAULT_CHUNK_TRIALS)));
    const plan = buildChunkPlan(existingTrials, targetTrials, { baseSeed, chunkSize });
    if (!plan.length) return null;

    if (plan.length === 1) {
      const rows = await runBatch(
        {
          playerDto: params.playerDto,
          monsterHrid: params.monsterHrid,
          mazeCrateItemHrids: params.mazeCrateItemHrids,
          jobs: [
            {
              level: params.mazeDifficulty,
              trials: plan[0].trials,
              seed: plan[0].seed,
              startIndex: plan[0].startIndex
            }
          ],
          parallel: params.parallel !== false,
          priority: params.priority ?? 0,
          gameData: params.gameData || null,
          tag: tagKey,
          isCancelled
        },
        progressTracker
      );
      return rows[0]?.stats || null;
    }

    // 受控滑窗派发：限制单房同时在队列中的分片数，每片发前检查取消状态，消灭僵尸任务雪崩
    const activeLimit = currentLimit();
    const windowSize = params.parallel === false ? 1 : Math.min(plan.length, Math.max(2, Math.min(4, activeLimit)));
    const chunkResults = new Array(plan.length);
    let cursor = 0;
    let firstError = null;

    const runLane = async () => {
      while (!firstError) {
        if (isCancelled()) {
          firstError = makeCancelError("战斗计算已取消");
          return;
        }
        const idx = cursor++;
        if (idx >= plan.length) return;
        const chunk = plan[idx];
        try {
          const rows = await runBatch(
            {
              playerDto: params.playerDto,
              monsterHrid: params.monsterHrid,
              mazeCrateItemHrids: params.mazeCrateItemHrids,
              jobs: [
                {
                  level: params.mazeDifficulty,
                  trials: chunk.trials,
                  seed: chunk.seed,
                  startIndex: chunk.startIndex
                }
              ],
              parallel: params.parallel !== false,
              priority: params.priority ?? 0,
              gameData: params.gameData || null,
              tag: tagKey,
              isCancelled
            },
            progressTracker
          );
          chunkResults[idx] = rows[0]?.stats || null;
        } catch (err) {
          if (!firstError) firstError = err;
          return;
        }
      }
    };

    await Promise.all(Array.from({ length: windowSize }, runLane));
    if (firstError) throw firstError;
    if (isCancelled()) throw makeCancelError("战斗计算已取消");

    let merged = null;
    for (const chunkStats of chunkResults) {
      if (chunkStats) merged = mergeStats(merged, chunkStats);
    }
    return merged;
  }

  async function runResume(params) {
    const { tagKey, isCancelled } = createCallCancelCheck(params);
    if (isCancelled()) throw makeCancelError("战斗计算已取消");
    const trials = Math.max(1, Math.min(10000, Math.floor(finiteNumber(params?.trials, 4000))));
    const seed = Number.isSafeInteger(params?.seed) ? params.seed : Number(DEFAULT_COMBAT_SIM_SEED) >>> 0;
    const payload = {
      playerDto: params.playerDto,
      monsterHrid: String(params.monsterHrid || ""),
      mazeDifficulty: Math.max(1, Math.floor(finiteNumber(params.mazeDifficulty ?? params.roomLevel, 1))),
      trials,
      seed,
      mazeCrateItemHrids: Array.isArray(params.mazeCrateItemHrids) ? params.mazeCrateItemHrids : [],
      resumeState: params.resumeState && typeof params.resumeState === "object" ? params.resumeState : {}
    };
    const result = await enqueue(
      "resume",
      { payload },
      {
        progressTracker: null,
        parallel: true,
        priority: params.priority ?? 0,
        gameData: params.gameData || null,
        tag: tagKey,
        isCancelled
      }
    );
    if (isCancelled()) throw makeCancelError("战斗计算已取消");
    return result;
  }

  function reset(error = new Error("战斗计算已取消"), { failed = false } = {}) {
    cancelIdleRelease();
    if (failed) saveConcurrency(Math.max(1, Math.floor(currentLimit() / 2)));
    generation += 1;
    if (monitor !== null) cancelTimeout(monitor);
    monitor = null;
    adaptiveLimit = null;
    healthyCompletions = 0;
    lastChange = now();
    backoffs = 0;
    healthyTicks = 0;
    lastObservedDelay = null;

    for (const slot of slots) {
      if (slot) teardownSlotWorker(slot);
    }
    slots.length = 0;
    for (const job of queue.splice(0)) job.reject(error);
    for (const pending of pendingRequests.values()) {
      cancelTimeout(pending.timeout);
      pending.reject(error);
    }
    pendingRequests.clear();
  }

  function dispose() {
    if (destroyed) return;
    destroyed = true;
    reset(new Error("计算已停止"));
    revokeSharedWorkerUrl();
    tagCancelGeneration.clear();
    unsubscribeScheduler?.();
    unsubscribeScheduler = null;
    assetsPromise = null;
  }

  return Object.freeze({
    getParallelism,
    getConcurrencyState,
    observeResponsiveness,
    ensureWorker: () => ensureSlot(0),
    runSingle,
    runBatch,
    runChunked,
    runResume,
    cancelQueuedByPriority,
    cancelByTag,
    hasForegroundWork,
    releaseIdleWorkers,
    scheduleIdleRelease,
    cancelIdleRelease,
    reset,
    dispose,
    isDestroyed: () => destroyed
  });
}
