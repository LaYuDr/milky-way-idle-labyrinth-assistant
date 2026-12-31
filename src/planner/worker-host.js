// 收益规划多核 Worker 池宿主（纯 ESM）：prepareContext 下沉 Worker、软中断 cancel、固定规范分片 Chan 合并与 60s 空闲释放

import {
  CHUNK_STAT_STRIDE,
  mergeChanMoments,
  finalizeChanMoments,
  selectSuccessiveHalvingSurvivors,
  formatActionLabel,
  buildComparisonRows,
  buildBeaconAdvice,
  serializeSkipContext
} from "./plan-helpers.js";
import DEFAULT_WORKER_SOURCE from "./worker-source.js";

export const DEFAULT_IDLE_RELEASE_MS = 60000;
export const DEFAULT_TIME_BUDGET_MS = 1000;
export const DEFAULT_CHUNK_SIZE = 4;
export const DEFAULT_MAX_WORKERS = 6;

// 跨模块共享调度器：收益规划运行时优先级最高，战斗模拟暂停新派发直至释放
export function createSharedScheduler() {
  let gainActive = false;
  const resumeListeners = new Set();
  return {
    isGainPlannerActive() {
      return gainActive;
    },
    setGainPlannerActive(active) {
      const next = Boolean(active);
      if (next === gainActive) return;
      gainActive = next;
      if (!gainActive) {
        for (const fn of [...resumeListeners]) {
          try {
            fn();
          } catch {
            /* 单个监听异常不得阻塞调度释放 */
          }
        }
      }
    },
    onResume(fn) {
      if (typeof fn !== "function") return () => {};
      resumeListeners.add(fn);
      return () => resumeListeners.delete(fn);
    }
  };
}

export const defaultScheduler = createSharedScheduler();

// 线程池并发上限策略：默认 Math.min(6, Math.max(1, cores - 1))，按内存档位与主线程卡顿退避限流
export function resolvePoolSize({
  hardwareConcurrency,
  deviceMemory,
  maxWorkers = DEFAULT_MAX_WORKERS,
  backoffs = 0
} = {}) {
  const hw = Math.max(1, Math.floor(Number(hardwareConcurrency) || 1));
  const cap = Math.max(1, Math.floor(Number(maxWorkers) || DEFAULT_MAX_WORKERS));
  const base = Math.min(cap, Math.max(1, hw - 1));
  const mem = Number(deviceMemory);
  const memCapped = mem > 0 && mem <= 2 ? Math.min(base, 2) : mem > 0 && mem <= 4 ? Math.min(base, 4) : base;
  const penalty = Math.max(0, Math.floor(Number(backoffs) || 0));
  return Math.max(1, memCapped - penalty);
}

function actionKey(action) {
  return `${action.type}:${action.id ?? ""}`;
}

function compareRankedCandidates(a, b) {
  const ma = a.stats?.mean ?? -Infinity;
  const mb = b.stats?.mean ?? -Infinity;
  if (mb !== ma) return mb - ma;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

function yieldToEventLoop() {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

export function createDeepPlannerHost(options = {}) {
  const win = options.window || globalThis;
  const scheduler = options.scheduler || defaultScheduler;
  const WorkerCtor = options.Worker || (typeof win.Worker === "function" ? win.Worker : null);
  const workerSource = typeof options.workerSource === "string" ? options.workerSource : DEFAULT_WORKER_SOURCE;
  const workerType = options.workerType === "module" ? "module" : "classic";
  const forceInline = Boolean(options.forceInline);
  const idleReleaseMs = Number.isFinite(options.idleReleaseMs)
    ? Math.max(0, options.idleReleaseMs)
    : DEFAULT_IDLE_RELEASE_MS;
  const maxWorkers =
    Number.isInteger(options.maxWorkers) && options.maxWorkers > 0 ? options.maxWorkers : DEFAULT_MAX_WORKERS;
  const explicitWorkerCount =
    Number.isInteger(options.workerCount) && options.workerCount > 0 ? options.workerCount : null;

  const localKernel = options.inlineKernel || null;

  let backoffs = 0;
  let hadStallInRun = false;
  let pool = [];
  let blobUrl = null;
  let generation = 0;
  let taskSeq = 0;
  let destroyed = false;
  let running = false;
  let idleTimer = null;
  let monitorTimer = null;
  let scheduleTimer = null;

  function getPoolTargetSize() {
    if (explicitWorkerCount !== null) return Math.max(1, explicitWorkerCount - backoffs);
    return resolvePoolSize({
      hardwareConcurrency: win.navigator?.hardwareConcurrency,
      deviceMemory: win.navigator?.deviceMemory,
      maxWorkers,
      backoffs
    });
  }

  function observeResponsiveness(delayMs, hidden = false) {
    if (hidden || !Number.isFinite(delayMs)) return getPoolTargetSize();
    if (delayMs > 120 && getPoolTargetSize() > 1) {
      backoffs += 1;
      hadStallInRun = true;
    }
    return getPoolTargetSize();
  }

  function stopMonitor() {
    if (monitorTimer !== null) {
      clearTimeout(monitorTimer);
      monitorTimer = null;
    }
  }

  function startMonitor() {
    if (monitorTimer !== null || destroyed || !running) return;
    const nowFn = () => win.performance?.now?.() ?? Date.now();
    const expected = nowFn() + 100;
    monitorTimer = setTimeout(() => {
      monitorTimer = null;
      if (destroyed || !running) return;
      const delay = nowFn() - expected;
      observeResponsiveness(delay, Boolean(win.document?.hidden));
      if (running && !destroyed) startMonitor();
    }, 100);
    if (typeof monitorTimer?.unref === "function") monitorTimer.unref();
  }

  function cancelIdleRelease() {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function rejectSlotPending(slot, err) {
    for (const pending of slot.pending.values()) pending.reject(err);
    slot.pending.clear();
  }

  function resolveSlotPendingCancelled(slot) {
    for (const pending of slot.pending.values()) pending.resolve({ ok: true, cancelled: true });
    slot.pending.clear();
  }

  function disposePool() {
    cancelIdleRelease();
    localKernel?.trimMemory({ clearJob: true });
    for (const slot of pool) {
      rejectSlotPending(slot, new Error("收益规划线程池已释放"));
      try {
        slot.worker?.terminate?.();
      } catch {
        /* 忽略销毁阶段异常 */
      }
    }
    pool = [];
    if (blobUrl && typeof win.URL?.revokeObjectURL === "function") {
      try {
        win.URL.revokeObjectURL(blobUrl);
      } catch {
        /* 忽略撤销异常 */
      }
      blobUrl = null;
    }
  }

  function scheduleIdleRelease(delayMs = idleReleaseMs) {
    cancelIdleRelease();
    if (destroyed) return;
    if (pool.length === 0) {
      if (!running) localKernel?.trimMemory({ clearJob: false });
      return;
    }
    if (delayMs <= 0) {
      if (!running) disposePool();
      return;
    }
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (!destroyed && !running) disposePool();
    }, delayMs);
    if (typeof idleTimer?.unref === "function") idleTimer.unref();
  }

  function trimMemory(trimOptions = {}) {
    const clearJobOpt = typeof trimOptions?.clearJob === "boolean" ? trimOptions.clearJob : null;
    localKernel?.trimMemory({ clearJob: clearJobOpt ?? !running });
    for (const slot of pool) {
      try {
        slot.worker.postMessage({
          type: "trimMemory",
          clearJob: clearJobOpt ?? slot.inFlightCount === 0
        });
      } catch {
        /* 忽略单槽通信异常 */
      }
    }
  }

  function canUseRealWorkers() {
    if (forceInline || !WorkerCtor) return false;
    if (options.Worker) return true;
    return workerSource.length > 0 && typeof win.Blob === "function" && typeof win.URL?.createObjectURL === "function";
  }

  function ensurePool(targetCount) {
    if (!canUseRealWorkers()) return [];
    cancelIdleRelease();
    const count = Math.max(1, targetCount);
    if (!blobUrl && !options.Worker) {
      const blob = new win.Blob([workerSource], { type: "application/javascript" });
      blobUrl = win.URL.createObjectURL(blob);
    }
    while (pool.length < count) {
      const worker = options.Worker
        ? new WorkerCtor(workerSource)
        : workerType === "module"
          ? new WorkerCtor(blobUrl, { type: "module" })
          : new WorkerCtor(blobUrl);
      const slot = {
        index: pool.length,
        worker,
        inFlightCount: 0,
        initedGen: -1,
        pending: new Map()
      };
      const onMessage = (event) => {
        const data = event?.data ?? event;
        if (!data || !Number.isInteger(data.taskId)) return;
        slot.inFlightCount = Math.max(0, slot.inFlightCount - 1);
        const pending = slot.pending.get(data.taskId);
        if (!pending) return;
        slot.pending.delete(data.taskId);
        if (!data.ok) pending.reject(new Error(data.error || "收益规划计算失败"));
        else pending.resolve(data);
      };
      const onError = (err) => {
        const error = err instanceof Error ? err : new Error(String(err?.message || err || "Worker 异常"));
        rejectSlotPending(slot, error);
        slot.inFlightCount = 0;
        slot.initedGen = -1;
        const pos = pool.indexOf(slot);
        if (pos >= 0) {
          pool.splice(pos, 1);
          for (let i = 0; i < pool.length; i += 1) pool[i].index = i;
        }
        try {
          slot.worker?.terminate?.();
        } catch {
          /* 忽略清理异常 */
        }
      };
      if (typeof worker.addEventListener === "function") {
        worker.addEventListener("message", onMessage);
        worker.addEventListener("error", onError);
      } else {
        worker.onmessage = onMessage;
        worker.onerror = onError;
      }
      pool.push(slot);
    }
    return pool.slice(0, count);
  }

  function sendToSlot(slot, message) {
    const taskId = ++taskSeq;
    slot.inFlightCount += 1;
    return new Promise((resolve, reject) => {
      slot.pending.set(taskId, { resolve, reject });
      try {
        slot.worker.postMessage({ ...message, taskId });
      } catch (err) {
        slot.inFlightCount = Math.max(0, slot.inFlightCount - 1);
        slot.pending.delete(taskId);
        reject(err);
      }
    });
  }

  // 软中断：仅向 Worker 发送 cancel 消息并让宿主退出旧代等待，绝不暴力 terminate 保留热线程
  function softCancelWorkers(cancelledGen) {
    localKernel?.cancel(cancelledGen);
    for (const slot of pool) {
      resolveSlotPendingCancelled(slot);
      try {
        slot.worker.postMessage({ type: "cancel", generation: cancelledGen });
      } catch {
        /* 忽略软中断发送异常 */
      }
    }
  }

  async function runPrepareContext(preparePayload, myGen) {
    const workers = ensurePool(1);
    if (workers.length === 0) {
      if (!localKernel) return null;
      await yieldToEventLoop();
      if (destroyed || myGen !== generation) return null;
      const context = localKernel.prepareContext(preparePayload);
      return context?.cancelled ? null : context;
    }

    // 优先选择当前无在途任务的空闲热 Worker 执行 prepareContext
    const primarySlot = pool.find((s) => s.inFlightCount === 0) || workers[0];
    const res = await sendToSlot(primarySlot, {
      type: "prepareContext",
      generation: myGen,
      payload: preparePayload
    });
    if (!res || res.cancelled || res.context?.cancelled || destroyed || myGen !== generation) {
      return null;
    }
    primarySlot.initedGen = myGen;
    return res.context;
  }

  async function dispatchTasks(tasks, myGen, initPayload) {
    if (tasks.length === 0) return [];
    const activeTarget = Math.min(tasks.length, getPoolTargetSize());
    const workers = ensurePool(activeTarget);

    if (workers.length === 0) {
      if (!localKernel) return null;
      if (!localKernel.hasJob(myGen)) {
        const initRes = localKernel.initJob(initPayload);
        if (initRes?.cancelled || destroyed || myGen !== generation) return null;
      }
      const results = new Array(tasks.length);
      for (let i = 0; i < tasks.length; i += 1) {
        await yieldToEventLoop();
        if (destroyed || myGen !== generation) return null;
        const t = tasks[i];
        if (t.type === "beaconVoiChunk") {
          const out = localKernel.runBeaconVoiChunk(t);
          if (out.cancelled) return null;
          results[i] = { results: out.results };
        } else if (t.type === "rolloutChunk") {
          const out = localKernel.runRolloutChunk(t);
          if (out.cancelled) return null;
          results[i] = {
            chunkIndex: t.chunkIndex,
            particleStart: out.particleStart,
            particleCount: out.particleCount,
            statsBuffer: out.stats.buffer,
            valuesBuffer: out.values.buffer
          };
        }
      }
      return results;
    }

    const orderedSlots = workers.slice().sort((a, b) => a.inFlightCount - b.inFlightCount || a.index - b.index);
    const results = new Array(tasks.length);
    let cursor = 0;

    const runWorkerLane = async (slot) => {
      if (destroyed || myGen !== generation) return;
      if (slot.initedGen !== myGen) {
        const initRes = await sendToSlot(slot, { type: "initJob", generation: myGen, payload: initPayload });
        if (!initRes || initRes.cancelled || destroyed || myGen !== generation) return;
        slot.initedGen = myGen;
      }
      while (cursor < tasks.length && !destroyed && myGen === generation) {
        if (slot.index >= getPoolTargetSize()) return;
        const idx = cursor++;
        const res = await sendToSlot(slot, tasks[idx]);
        if (!res || res.cancelled || destroyed || myGen !== generation) return;
        results[idx] = res;
      }
    };

    await Promise.all(orderedSlots.map((slot) => runWorkerLane(slot)));
    if (destroyed || myGen !== generation) return null;
    for (let i = 0; i < results.length; i += 1) {
      if (!results[i]) return null;
    }
    return results;
  }

  async function executePlanAsync(req, myGen, callbacks) {
    const t0 = Date.now();
    running = true;
    hadStallInRun = false;
    scheduler.setGainPlannerActive(true);
    startMonitor();

    try {
      const useWorkers = canUseRealWorkers();
      const preparePayload = {
        ...req,
        generation: myGen,
        skipContext: useWorkers ? serializeSkipContext(req.skipContext) : req.skipContext || null
      };

      // Stage 0：在 Worker 内执行 prepareContext，主线程零 Steiner DP 阻塞
      const prep = await runPrepareContext(preparePayload, myGen);
      if (!prep || destroyed || myGen !== generation) return;

      const {
        size,
        seed,
        shroudPreference,
        strictRedRule,
        knownOnly,
        manualPathIgnoreSkip,
        maxBeacons,
        variants,
        coarseParticles,
        maxBeaconScreen,
        queueCap,
        vpSummary,
        mixture,
        calibratedSkipContext,
        rootIds,
        mandatoryQueueIds,
        lowWinWhiteRooms,
        exitDiagnostic,
        treasureLedger,
        plans,
        baseComparisonRows,
        unknownStats,
        beaconGuide,
        dominance,
        fallbackNext,
        baseCandidates,
        screenedBeacons,
        baseCoarseVal,
        deterministicDone
      } = prep;

      const initPayload = {
        generation: myGen,
        obs: req.obs,
        roomEvalById: req.roomEvalById,
        roomTypePriors: req.roomTypePriors,
        skipContext: useWorkers ? calibratedSkipContext : calibratedSkipContext || req.skipContext || null,
        skipCalibration: true,
        shroudPreference,
        strictRedRule,
        knownOnly,
        pricing: req.pricing,
        variants: req.variants,
        mixture,
        manualPathIgnoreSkip,
        maxBeacons,
        seed,
        maxBeaconScreen,
        coarseParticles,
        baseCoarseVal
      };

      // Stage 1：探照灯粗 VOI 并行分片
      let coarseBeacons = [];
      if (!dominance && screenedBeacons.length > 0) {
        const coarseTasks = screenedBeacons.map((cand) => ({
          type: "beaconVoiChunk",
          generation: myGen,
          candidates: [cand],
          particleStart: 0,
          particleCount: coarseParticles,
          seed,
          baseCoarseVal
        }));
        const coarseRes = await dispatchTasks(coarseTasks, myGen, initPayload);
        if (!coarseRes || destroyed || myGen !== generation) return;
        for (const entry of coarseRes) {
          for (const b of entry?.results || []) coarseBeacons.push(b);
        }
        coarseBeacons.sort((a, b) => b.coarseVoi - a.coarseVoi || b.screenScore - a.screenScore || a.id - b.id);
      }

      const topBeacons = coarseBeacons.slice(0, Number(req.maxBeaconRefine) || 3);
      let coarseBestAction;
      let coarseSecondAction = null;
      let coarseGap = 0;
      if (dominance) {
        coarseBestAction = dominance.action;
      } else if (topBeacons[0] && topBeacons[0].coarseNetVoi > 0) {
        coarseBestAction = { type: "beacon", id: topBeacons[0].id, x: topBeacons[0].x, y: topBeacons[0].y };
        coarseSecondAction = fallbackNext?.action || null;
        coarseGap = topBeacons[0].coarseNetVoi;
      } else {
        coarseBestAction = fallbackNext?.action || baseCandidates[0]?.action || { type: "stop" };
      }

      const primaryPlan = plans[0];
      const coarseBeaconAdvice = buildBeaconAdvice(
        coarseBestAction,
        coarseBeacons,
        maxBeacons,
        size,
        vpSummary.shroudUnitCost,
        req.obs,
        beaconGuide,
        { vp: vpSummary }
      );
      const topBeacon = coarseBeaconAdvice.recommended ? coarseBeaconAdvice.centers[0] : null;
      const treasureCells = treasureLedger.map((m) => ({
        id: m.id,
        included: m.included,
        marginalCost: m.marginalCost,
        marginalNet: m.marginalNet,
        prize: m.prize,
        extraShrouds: m.extraShrouds || 0
      }));

      const coarseMsg = {
        generation: myGen,
        size,
        stage: deterministicDone ? "refined" : "coarse",
        elapsedMs: Date.now() - t0,
        poolSize: getPoolTargetSize(),
        rootIds,
        mandatoryQueueIds,
        orderedSteps: primaryPlan.orderedSteps,
        segments: primaryPlan.segments,
        firstBatchEnd: primaryPlan.firstBatchEnd,
        queueCap,
        plans,
        defaultPlanId: primaryPlan.id,
        treasureLedger,
        unknownStats,
        torchSafety: primaryPlan.torchSafety,
        exitDiagnostic,
        lowWinWhiteRooms,
        nextAction: coarseBestAction,
        nextActionLabel: formatActionLabel(coarseBestAction, size),
        secondAction: coarseSecondAction,
        secondActionLabel: coarseSecondAction ? formatActionLabel(coarseSecondAction, size) : null,
        expectedGap: coarseGap,
        bestMean: primaryPlan.expectedValue,
        bestSe: 0,
        bestCiLow: primaryPlan.expectedValue,
        bestCiHigh: primaryPlan.expectedValue,
        beaconAdvice: coarseBeaconAdvice,
        overlay: {
          clearCells: primaryPlan.clearCells,
          shroudCells: primaryPlan.shroudCells,
          beaconCenter: topBeacon ? topBeacon.id : null,
          beaconTargets: topBeacon ? topBeacon.targets : [],
          treasureCells,
          branchCells: []
        },
        comparisonRows: baseComparisonRows,
        meta: {
          pricingMode: vpSummary.pricingMode,
          shroudPreference,
          shadowSource: vpSummary.shadowSource,
          shadowEstimated: vpSummary.shadowEstimated,
          lambdaTime: vpSummary.lambdaTime,
          refundUnusedSupplies: vpSummary.refundUnusedSupplies,
          variants,
          rawRewards: vpSummary.rawRewards,
          needsRoomCalculation: Boolean(req.needsRoomCalculation)
        }
      };

      if (destroyed || myGen !== generation) return;
      callbacks.onResult?.(coarseMsg);

      if (req.coarseOnly || dominance || deterministicDone) return;

      // Stage 2：固定规范分片并行 Rollout + 规范序 Chan 合并（1/4/多核逐位一致）
      const allCandidates = [...baseCandidates];
      const seenKeys = new Set(allCandidates.map((c) => actionKey(c.action)));
      for (const b of topBeacons) {
        const act = { type: "beacon", id: b.id, x: b.x, y: b.y, revealCount: b.revealCount };
        const k = actionKey(act);
        if (!seenKeys.has(k)) {
          seenKeys.add(k);
          allCandidates.push({ action: act, priority: 8 + Math.max(0, b.coarseVoi) });
        }
      }
      allCandidates.sort((a, b) => b.priority - a.priority || (actionKey(a.action) < actionKey(b.action) ? -1 : 1));
      const maxCandidates = Math.max(4, Math.floor(Number(req.maxCandidates) || 10));
      let active = allCandidates.slice(0, maxCandidates).map((c) => ({
        action: c.action,
        key: actionKey(c.action),
        priority: c.priority,
        chan: { n: 0, mean: 0, m2: 0 },
        sumShrouds: 0,
        sumTreasures: 0,
        sumExits: 0,
        sumSeconds: 0,
        sumBeacons: 0,
        values: [],
        stats: null
      }));
      if (active.length === 0) return;

      const allEvaluated = [...active];
      const explicitChunkSize =
        Number.isFinite(Number(req.chunkSize)) && Number(req.chunkSize) > 0
          ? Math.max(1, Math.floor(Number(req.chunkSize)))
          : 0;
      const hasFixedParticles = Number.isInteger(req.particles) && req.particles > 0;
      const timeBudgetMs = Number.isFinite(req.timeBudgetMs)
        ? req.timeBudgetMs
        : hasFixedParticles
          ? Infinity
          : DEFAULT_TIME_BUDGET_MS;

      let roundSchedule;
      if (Array.isArray(req.rounds) && req.rounds.length > 0) {
        roundSchedule = req.rounds.filter((v, idx, arr) => v > 0 && (idx === 0 || v > arr[idx - 1]));
      } else if (hasFixedParticles) {
        const p = req.particles;
        roundSchedule = [Math.min(32, p), Math.min(64, p), p].filter(
          (v, idx, arr) => v > 0 && (idx === 0 || v > arr[idx - 1])
        );
      } else {
        roundSchedule = [32, 64, 128, 256, 512, 1024];
      }

      let offset = 0;
      let latestRefinedMsg = null;

      for (let rIdx = 0; rIdx < roundSchedule.length; rIdx += 1) {
        if (destroyed || myGen !== generation) return;
        if (rIdx > 0 && Date.now() - t0 >= timeBudgetMs) break;

        const targetN = roundSchedule[rIdx];
        if (targetN <= offset) continue;

        const roundParticles = targetN - offset;
        // 分片尺寸仅由本轮粒子数决定，与核心数无关，确保 Chan 归约树跨核心数逐位一致
        const chunkSize = explicitChunkSize || (roundParticles >= 128 ? 8 : DEFAULT_CHUNK_SIZE);

        const actionsPayload = active.map((c) => c.action);
        const chunkTasks = [];
        for (let pStart = offset; pStart < targetN; pStart += chunkSize) {
          const pCount = Math.min(chunkSize, targetN - pStart);
          chunkTasks.push({
            type: "rolloutChunk",
            generation: myGen,
            chunkIndex: chunkTasks.length,
            actions: actionsPayload,
            particleStart: pStart,
            particleCount: pCount,
            seed
          });
        }

        const chunkResults = await dispatchTasks(chunkTasks, myGen, initPayload);
        if (!chunkResults || destroyed || myGen !== generation) return;

        chunkResults.sort((a, b) => a.chunkIndex - b.chunkIndex);
        for (const res of chunkResults) {
          const statsView = new Float64Array(res.statsBuffer);
          const valsView = new Float64Array(res.valuesBuffer);
          const pStart = res.particleStart;
          const pCount = res.particleCount;
          for (let aIdx = 0; aIdx < active.length; aIdx += 1) {
            const cand = active[aIdx];
            const off = aIdx * CHUNK_STAT_STRIDE;
            const cn = statsView[off + 0];
            if (cn > 0) {
              cand.chan = mergeChanMoments(cand.chan, {
                n: cn,
                mean: statsView[off + 1],
                m2: statsView[off + 2]
              });
              cand.sumShrouds += statsView[off + 3];
              cand.sumTreasures += statsView[off + 4];
              cand.sumExits += statsView[off + 5];
              cand.sumSeconds += statsView[off + 6];
              cand.sumBeacons += statsView[off + 7] || 0;
            }
            const vBase = aIdx * pCount;
            for (let k = 0; k < pCount; k += 1) {
              cand.values[pStart + k] = valsView[vBase + k];
            }
          }
        }

        offset = targetN;
        for (const cand of active) {
          cand.stats = finalizeChanMoments(cand.chan);
          const nS = cand.chan.n || 1;
          cand.avgShrouds = cand.sumShrouds / nS;
          cand.avgTreasures = cand.sumTreasures / nS;
          cand.exitRate = cand.sumExits / nS;
          cand.avgSeconds = cand.sumSeconds / nS;
          cand.avgBeacons = cand.sumBeacons / nS;
        }

        active.sort(compareRankedCandidates);

        const maxN = Math.max(...allEvaluated.map((c) => c.chan.n), 0);
        const finalists = allEvaluated.filter((c) => c.chan.n === maxN && c.stats).sort(compareRankedCandidates);
        const ranked = [
          ...finalists,
          ...allEvaluated.filter((c) => c.chan.n < maxN && c.stats).sort(compareRankedCandidates)
        ];
        const best = ranked[0];
        const second = ranked[1] || null;
        const expectedGap = best && second ? best.stats.mean - second.stats.mean : 0;

        const bestNonBeacon = ranked.find((c) => c.action.type !== "beacon") || null;
        const refinedBeaconVoi = coarseBeacons.map((b) => {
          const evalEntry = ranked.find((c) => c.action.type === "beacon" && c.action.id === b.id);
          if (!evalEntry || !bestNonBeacon) return b;
          const m = Math.min(evalEntry.values.length, bestNonBeacon.values.length);
          let acc = { n: 0, mean: 0, m2: 0 };
          for (let i = 0; i < m; i += 1) {
            const vb = evalEntry.values[i];
            const vn = bestNonBeacon.values[i];
            if (!Number.isFinite(vb) || !Number.isFinite(vn)) continue;
            acc = mergeChanMoments(acc, { n: 1, mean: vb - vn, m2: 0 });
          }
          const diffStats = finalizeChanMoments(acc);
          // 仅对真实净多消耗的灯数折算总信息价值，避免 bestNonBeacon 后续步同样点灯时重复加收单灯成本
          const extraBeacons = Math.max(0, (evalEntry.avgBeacons || 0) - (bestNonBeacon.avgBeacons || 0));
          return {
            ...b,
            refinedNetVoi: diffStats.mean,
            refinedVoi: diffStats.mean + extraBeacons * vpSummary.beaconUnitCost,
            ciLow: diffStats.ciLow,
            ciHigh: diffStats.ciHigh,
            shroudsSaved: bestNonBeacon.avgShrouds - evalEntry.avgShrouds
          };
        });

        const bestAction = best ? best.action : { type: "stop" };
        const refBeaconAdvice = buildBeaconAdvice(
          bestAction,
          refinedBeaconVoi,
          maxBeacons,
          size,
          vpSummary.shroudUnitCost,
          req.obs,
          beaconGuide,
          { vp: vpSummary, expectedBeacons: best?.avgBeacons ?? null }
        );
        const refBeacon = refBeaconAdvice.recommended ? refBeaconAdvice.centers[0] : null;
        const rows = buildComparisonRows(plans);
        const recRow = rows.find((row) => row.id === "recommended");
        if (best && recRow && bestAction?.type === "beacon") {
          recRow.note = `推荐先照灯 (${bestAction.x},${bestAction.y})`;
        }

        latestRefinedMsg = {
          ...coarseMsg,
          stage: "refined",
          elapsedMs: Date.now() - t0,
          poolSize: getPoolTargetSize(),
          particlesEvaluated: maxN,
          nextAction: bestAction,
          nextActionLabel: formatActionLabel(bestAction, size),
          secondAction: second ? second.action : null,
          secondActionLabel: second ? formatActionLabel(second.action, size) : null,
          expectedGap,
          bestMean: best?.stats.mean ?? coarseMsg.bestMean,
          bestSe: best?.stats.se ?? 0,
          bestCiLow: best?.stats.ciLow ?? coarseMsg.bestCiLow,
          bestCiHigh: best?.stats.ciHigh ?? coarseMsg.bestCiHigh,
          candidates: ranked.map((c) => ({
            action: c.action,
            mean: c.stats.mean,
            se: c.stats.se,
            ciLow: c.stats.ciLow,
            ciHigh: c.stats.ciHigh,
            n: c.stats.n,
            avgShrouds: c.avgShrouds,
            avgTreasures: c.avgTreasures,
            exitRate: c.exitRate,
            avgSeconds: c.avgSeconds
          })),
          beaconAdvice: refBeaconAdvice,
          overlay: {
            ...coarseMsg.overlay,
            beaconCenter: refBeacon ? refBeacon.id : null,
            beaconTargets: refBeacon ? refBeacon.targets : []
          },
          comparisonRows: rows
        };

        active = selectSuccessiveHalvingSurvivors(active, rIdx, roundSchedule.length);
        if (Date.now() - t0 >= timeBudgetMs) break;
      }

      if (latestRefinedMsg && !destroyed && myGen === generation) {
        callbacks.onResult?.(latestRefinedMsg);
      }
      if (!hadStallInRun && backoffs > 0 && !destroyed && myGen === generation) {
        backoffs = 0;
      }
    } catch (err) {
      if (!destroyed && myGen === generation) {
        callbacks.onError?.(err instanceof Error ? err : new Error(String(err?.message || err)));
      }
    } finally {
      if (myGen === generation) {
        running = false;
        stopMonitor();
        scheduler.setGainPlannerActive(false);
        if (!destroyed) {
          trimMemory({ clearJob: false });
          scheduleIdleRelease(idleReleaseMs);
        }
      }
    }
  }

  function plan(payload, callbacks = {}) {
    if (destroyed) return -1;
    cancelIdleRelease();
    const prevGen = generation;
    generation += 1;
    const myGen = generation;
    if (running) softCancelWorkers(prevGen);
    if (scheduleTimer !== null) {
      clearTimeout(scheduleTimer);
      scheduleTimer = null;
    }
    const req = { ...payload, generation: myGen };
    scheduleTimer = setTimeout(() => {
      scheduleTimer = null;
      if (destroyed || myGen !== generation) return;
      void executePlanAsync(req, myGen, callbacks);
    }, 0);
    return myGen;
  }

  function cancel() {
    const prevGen = generation;
    generation += 1;
    const wasRunning = running;
    running = false;
    stopMonitor();
    scheduler.setGainPlannerActive(false);
    if (wasRunning) softCancelWorkers(prevGen);
    if (scheduleTimer !== null) {
      clearTimeout(scheduleTimer);
      scheduleTimer = null;
    }
  }

  function setPanelActive(active) {
    if (active) {
      cancelIdleRelease();
    } else {
      cancel();
      trimMemory();
      scheduleIdleRelease(idleReleaseMs);
    }
  }

  function destroy() {
    destroyed = true;
    cancel();
    localKernel?.trimMemory({ clearJob: true });
    disposePool();
  }

  return {
    plan,
    cancel,
    destroy,
    trimMemory,
    setPanelActive,
    scheduleIdleRelease,
    getGeneration: () => generation,
    getPoolSize: () => getPoolTargetSize(),
    getActiveWorkerCount: () => pool.length,
    observeResponsiveness,
    getBackoffs: () => backoffs
  };
}
