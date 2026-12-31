// 标准 ESM Web Worker 入口：直接 import 纯规划模块，支持软中断 cancel 与内存收缩 trimMemory

import { isRoomCleared, getRoomTypeKey, wouldRoomBeSkipped, normalizeVariants } from "./rules.js";
import { pickNextActionFromSteiner, trimSteinerScratch } from "./steiner.js";
import {
  calibrateSkipContextFromVisibleRooms,
  evaluateTorchSafety,
  buildFloorMixture,
  createBeliefState,
  evaluateRouteOpportunity
} from "./belief.js";
import { evaluateBeaconVoiChunk, evaluateRolloutChunk, prepareDecisionContext } from "./rollout.js";
import { buildTacticalContextFromObs, computeTacticalField } from "./beacon-tactics.js";
import { normalizeShroudPreference, buildPlannerValueParams, deriveGainExecutionOrder } from "./route-plan.js";
import { serializeSkipContext, formatActionLabel, buildComparisonRows, buildBeaconAdvice } from "./plan-helpers.js";

export { serializeSkipContext, formatActionLabel, buildComparisonRows, buildBeaconAdvice };

const DEFAULT_CHUNK_SIZE = 4;
const MIXTURE_CACHE_MAX = 16;

function canonicalizeForKey(value) {
  if (!value || typeof value !== "object") return value ?? null;
  if (Array.isArray(value)) return value.map(canonicalizeForKey);
  const out = {};
  for (const k of Object.keys(value).sort()) {
    out[k] = canonicalizeForKey(value[k]);
  }
  return out;
}

function buildMixtureCacheKey(obs, vp, variants, skipContext, roomTypePriors) {
  const skipSig = serializeSkipContext(skipContext);
  return JSON.stringify([
    obs?.currentFloor || 1,
    obs?.shroudItemHrid || "/items/expert_shroud",
    variants.skillingCombatRatio,
    Boolean(variants.shroudConsumesTorch),
    canonicalizeForKey(variants.roomTypeWeights),
    vp.challengeValue,
    vp.torchUnitCost,
    vp.shroudUnitCost,
    vp.lambdaTime,
    canonicalizeForKey(skipSig),
    canonicalizeForKey(roomTypePriors)
  ]);
}

function estimatePlanSeconds(cellsList, builtCells) {
  let sec = 0;
  for (const id of cellsList || []) {
    const info = builtCells[id];
    if (!info || info.cleared) continue;
    if (Number.isFinite(info.expectedSeconds) && info.expectedSeconds < 3600) sec += info.expectedSeconds;
    else sec += 1;
  }
  return sec;
}

export function buildTreasureLedger(obs, stRes) {
  const size = obs.size;
  const ledger = [];
  for (const m of Object.values(stRes.terminalMarginals || {})) {
    if (m.kind !== "treasure") continue;
    const x = m.id % size;
    const y = (m.id / size) | 0;
    const extraShrouds = Math.max(0, Math.round(Number(m.extraShrouds) || 0));
    const marginalNet = Number(m.marginalNet);
    let reason;
    if (m.included && extraShrouds === 0) {
      reason = "顺路 +0 篷（必拿）";
    } else if (m.included) {
      reason = `+${extraShrouds} 篷，净收益 ${marginalNet >= 0 ? "+" : ""}${marginalNet.toFixed(1)}`;
    } else if (Number.isFinite(marginalNet)) {
      reason = `+${extraShrouds} 篷，净收益 ${marginalNet >= 0 ? "+" : ""}${marginalNet.toFixed(1)}（不划算）`;
    } else {
      reason = "斗篷不足或未连通";
    }
    ledger.push({
      id: m.id,
      x,
      y,
      included: Boolean(m.included),
      extraShrouds,
      marginalCost: m.marginalCost,
      marginalNet,
      prize: m.prize,
      reason
    });
  }
  ledger.sort((a, b) => Number(b.included) - Number(a.included) || a.extraShrouds - b.extraShrouds || a.id - b.id);
  return ledger;
}

export function buildPlanPresets(obs, belief, built, stRes, vp, queueCap) {
  const size = obs.size;
  const exitId = size * size - 1;
  const exitAlreadyCleared = isRoomCleared(obs, size - 1, size - 1);
  const presets = stRes.presets || null;
  const knownTreasureTotal = (stRes.terminals || []).filter((t) => t.kind === "treasure").length;

  const makePlanEntry = (id, label, sol, extra = {}) => {
    if (!sol || sol.reachable === false) {
      return {
        id,
        label,
        reachable: false,
        expectedValue: 0,
        baseNetValue: 0,
        opportunityValue: 0,
        knownTreasures: extra.knownTreasures ?? 0,
        expectedFoundTreasures: 0,
        expectedTreasures: 0,
        expectedShrouds: extra.shroudsNeeded ?? 0,
        shroudsUsed: extra.shroudsNeeded ?? 0,
        revealUnknownCount: 0,
        exitProb: 0,
        exitIncluded: false,
        expectedSeconds: 0,
        torchSafety: null,
        orderedSteps: [],
        segments: [],
        firstBatchEnd: 0,
        clearCells: [],
        shroudCells: [],
        isRecommended: Boolean(extra.isRecommended),
        note: extra.note || ""
      };
    }

    const clearCells = sol.clearCells || [];
    const shroudCells = sol.shroudCells || [];
    const routeCells = [...new Set([...clearCells, ...shroudCells])];
    const opp = evaluateRouteOpportunity(obs, belief, routeCells, {
      treasureValue: vp.treasureValue,
      torchUnitCost: vp.torchUnitCost
    });
    const torchSafety = evaluateTorchSafety(obs, clearCells, shroudCells, { variants: vp.variants });
    const ordered = deriveGainExecutionOrder({
      size,
      rootIds: built.rootIds,
      clearCells,
      shroudCells,
      cells: built.problem.cells,
      terminals: stRes.terminals || [],
      selectedTerminals: sol.selectedTerminals || [],
      queueCap,
      prioritizeExitForTorch: torchSafety.insufficient
    });
    const knownTreasures = (sol.selectedTerminals || []).filter((t) => t.kind === "treasure").length;
    const exitIncluded = exitAlreadyCleared || (sol.selectedTerminals || []).some((t) => t.id === exitId);

    return {
      id,
      label,
      reachable: true,
      expectedValue: sol.netValue + opp.totalOpportunityValue,
      baseNetValue: sol.netValue,
      opportunityValue: opp.totalOpportunityValue,
      knownTreasures,
      expectedFoundTreasures: opp.expectedFoundTreasures,
      expectedTreasures: knownTreasures + opp.expectedFoundTreasures,
      expectedShrouds: sol.shroudsUsed || 0,
      shroudsUsed: sol.shroudsUsed || 0,
      revealUnknownCount: opp.revealUnknownCount,
      exitProb: exitIncluded ? 1 : 0,
      exitIncluded,
      expectedSeconds: estimatePlanSeconds(clearCells, built.problem.cells),
      torchSafety,
      orderedSteps: ordered.steps,
      segments: ordered.segments,
      firstBatchEnd: ordered.firstBatchEnd,
      clearCells,
      shroudCells,
      isRecommended: Boolean(extra.isRecommended),
      note: extra.note || ""
    };
  };

  const plans = [];
  const seenSignature = new Set();
  const sigOf = (sol) =>
    sol && sol.reachable !== false
      ? `${sol.selectedMask}|${sol.shroudsUsed}|${(sol.shroudCells || []).join(",")}`
      : null;

  const recLabel = built.exitStatus === "shroud_shortage" ? "止损推荐" : "收益推荐";
  const recSol = presets?.recommended || stRes;
  plans.push(makePlanEntry("recommended", recLabel, recSol, { isRecommended: true }));
  if (sigOf(recSol)) seenSignature.add(sigOf(recSol));

  if (presets?.minShroudExit && presets.minShroudExit.reachable) {
    const msSig = sigOf(presets.minShroudExit);
    if (msSig && !seenSignature.has(msSig)) {
      seenSignature.add(msSig);
      plans.push(
        makePlanEntry("min_shroud_exit", `最少斗篷(${presets.minShroudExit.shroudsUsed}篷)`, presets.minShroudExit)
      );
    }
  }

  let addedTiers = 0;
  for (const tier of presets?.paretoByShrouds || []) {
    if (addedTiers >= 2) break;
    const tSig = sigOf(tier);
    if (!tSig || seenSignature.has(tSig)) continue;
    seenSignature.add(tSig);
    plans.push(
      makePlanEntry(`shroud_tier_${tier.shroudsUsed}`, `${tier.treasureCount}宝(${tier.shroudsUsed}篷)`, tier)
    );
    addedTiers += 1;
  }

  if (knownTreasureTotal > 0 && presets?.allKnownTreasures) {
    const allSol = presets.allKnownTreasures;
    const allSig = sigOf(allSol);
    if (!allSol.reachable) {
      plans.push(
        makePlanEntry("all_known_treasures", `全宝箱(${knownTreasureTotal})`, allSol, {
          knownTreasures: knownTreasureTotal,
          note: "斗篷不足"
        })
      );
    } else if (allSig && !seenSignature.has(allSig)) {
      seenSignature.add(allSig);
      plans.push(makePlanEntry("all_known_treasures", `全宝箱(${knownTreasureTotal})`, allSol));
    }
  }

  return plans;
}

function makeRoomEvaluator(payload, skipContext) {
  const roomEvalById = payload.roomEvalById || {};
  const roomTypePriors = payload.roomTypePriors || {};

  return function evaluateRoom(room) {
    if (!room) return { winRate: 0, avgClearSeconds: 120, avgFailSeconds: 120, wouldSkip: true };
    if (Number.isInteger(room.id) && roomEvalById[room.id]) {
      return roomEvalById[room.id];
    }
    const key = getRoomTypeKey(room);
    if (key && roomTypePriors[key]) {
      return roomTypePriors[key];
    }
    if (room.passable === false) {
      return { winRate: 0, avgClearSeconds: 120, avgFailSeconds: 120, wouldSkip: true };
    }
    if (room.passable === true) {
      return { winRate: 0.85, avgClearSeconds: 55, avgFailSeconds: 120, wouldSkip: false };
    }
    if (skipContext && key) {
      const skipped = wouldRoomBeSkipped(room, skipContext);
      return {
        winRate: skipped ? 0 : 0.85,
        avgClearSeconds: 55,
        avgFailSeconds: 120,
        wouldSkip: skipped
      };
    }
    return null;
  };
}

export function createPlannerWorkerKernel() {
  let cachedJob = null;
  let cancelledGeneration = 0;
  const mixtureCache = new Map();

  function isCancelled(gen) {
    return Number.isFinite(gen) && gen <= cancelledGeneration;
  }

  function buildJobState(payload, options = {}) {
    const obs = payload.obs;
    const pricing = payload.pricing || {};
    const shroudPreference = normalizeShroudPreference(payload.shroudPreference ?? pricing.shroudPreference);
    const vp = buildPlannerValueParams(obs, { pricing, shroudPreference });
    const variants = normalizeVariants(payload.variants || obs.variants);
    const strictRedRule = payload.strictRedRule !== false;
    const knownOnly = payload.knownOnly !== false;
    const manualPathIgnoreSkip = strictRedRule ? false : Boolean(payload.manualPathIgnoreSkip);
    const maxBeacons =
      Number.isInteger(payload.maxBeacons) && payload.maxBeacons >= 0
        ? payload.maxBeacons
        : Math.max(0, Math.floor(Number(obs.beaconCount) || 0));

    // 先做可见格跳过阈值校准，再构造或复用按 (floor, skipContextSig, priorsSig) 缓存的 mixture
    const skipCal = options.skipCalibration === true || payload.skipCalibration === true;
    const rawSkipContext = payload.skipContext || null;
    const calibrated =
      !skipCal && rawSkipContext
        ? calibrateSkipContextFromVisibleRooms(obs, rawSkipContext)
        : {
            skipContext: rawSkipContext,
            adjustments: Array.isArray(payload.calibrations) ? payload.calibrations : []
          };
    const skipContext = calibrated.skipContext;
    const evalFn = makeRoomEvaluator(payload, skipContext);

    let mixture = payload.mixture || null;
    if (!mixture) {
      const canCacheMixture =
        !skipContext ||
        (typeof skipContext.getEffectiveLevel !== "function" && typeof skipContext.getSkipThreshold !== "function") ||
        Boolean(skipContext.effectiveLevels || skipContext.skipThresholds || skipContext.profile);
      const mixtureKey = canCacheMixture
        ? buildMixtureCacheKey(obs, vp, variants, skipContext, payload.roomTypePriors || null)
        : "";
      if (mixtureKey && mixtureCache.has(mixtureKey)) {
        mixture = mixtureCache.get(mixtureKey);
        mixtureCache.delete(mixtureKey);
        mixtureCache.set(mixtureKey, mixture);
      } else {
        mixture = buildFloorMixture({
          floor: obs.currentFloor,
          variants,
          shroudItemHrid: obs.shroudItemHrid,
          skipContext,
          evaluateRoom: evalFn,
          challengeRewardValue: vp.challengeValue,
          torchUnitCost: vp.torchUnitCost,
          shroudUnitCost: vp.shroudUnitCost,
          lambdaTime: vp.lambdaTime
        });
        if (mixtureKey) {
          mixtureCache.set(mixtureKey, mixture);
          if (mixtureCache.size > MIXTURE_CACHE_MAX) {
            mixtureCache.delete(mixtureCache.keys().next().value);
          }
        }
      }
    }

    const params = {
      ...vp,
      variants,
      strictRedRule,
      knownOnly,
      manualPathIgnoreSkip,
      shroudPreference,
      skipContext,
      calibrations: calibrated.adjustments,
      maxBeacons,
      evaluateRoom: evalFn,
      mixture,
      seed: (Number(payload.seed) || 20261213) >>> 0,
      maxBeaconScreen: payload.maxBeaconScreen || 8,
      coarseParticles: payload.coarseParticles || 16,
      coarseMaxTerminals: Number(payload.coarseMaxTerminals) || 6,
      coarseMaxShrouds: Math.min(obs.shroudCount || 0, 6),
      baseCoarseVal: payload.baseCoarseVal
    };

    const belief = options.skipInitialBelief
      ? null
      : createBeliefState(obs, {
          ...params,
          floor: vp.floor,
          variants,
          skipContext,
          calibrations: calibrated.adjustments,
          mixture,
          torchUnitCost: vp.torchUnitCost,
          shroudUnitCost: vp.shroudUnitCost,
          treasureValue: vp.treasureValue,
          challengeRewardValue: vp.challengeValue,
          lambdaTime: vp.lambdaTime,
          shroudItemHrid: obs.shroudItemHrid,
          skipUiStats: options.skipUiStats === true,
          skipCalibration: true
        });

    return {
      generation: payload.generation,
      obs,
      vp,
      variants,
      strictRedRule,
      knownOnly,
      shroudPreference,
      manualPathIgnoreSkip,
      skipContext,
      maxBeacons,
      mixture,
      params,
      belief
    };
  }

  function cancel(generation) {
    const gen = Number(generation) || 0;
    if (gen > cancelledGeneration) cancelledGeneration = gen;
    if (cachedJob && cachedJob.generation <= cancelledGeneration) {
      cachedJob = null;
    }
    return { cancelledGeneration };
  }

  function trimMemory(options = {}) {
    trimSteinerScratch();
    if (options.clearJob) {
      cachedJob = null;
      mixtureCache.clear();
    }
    return { trimmed: true };
  }

  function initJob(payload) {
    if (isCancelled(payload?.generation)) {
      return { cancelled: true, generation: payload.generation };
    }
    cachedJob = buildJobState(payload, { skipUiStats: true });
    return { cancelled: false, generation: cachedJob.generation };
  }

  // 将重计算的 prepareDecisionContext + Steiner 预设推导全部下沉到 Worker，彻底消除主线程冻结
  function prepareContext(payload) {
    const gen = payload?.generation;
    if (isCancelled(gen)) {
      return { cancelled: true, generation: gen };
    }
    const job = buildJobState(payload, { skipInitialBelief: true });
    const { obs, vp, variants, strictRedRule, knownOnly, shroudPreference, manualPathIgnoreSkip, maxBeacons, params } =
      job;
    const ctx = prepareDecisionContext(obs, { ...params, skipCalibration: true });
    if (isCancelled(gen)) {
      return { cancelled: true, generation: gen };
    }

    job.belief = ctx.belief;
    job.params.baseCoarseVal = ctx.baseCoarseVal;
    cachedJob = job;

    const size = obs.size;
    const queueCap = Math.max(3, Math.min(7, Math.floor(Number(payload.queueCap) || 7)));
    const plans = buildPlanPresets(obs, ctx.belief, ctx.built, ctx.steiner, vp, queueCap);
    const treasureLedger = buildTreasureLedger(obs, ctx.steiner);
    const baseComparisonRows = buildComparisonRows(plans);
    const fallbackNext = pickNextActionFromSteiner({
      size,
      rootIds: ctx.built.rootIds,
      cells: ctx.built.problem.cells,
      treasures: ctx.built.knownTreasures,
      exitId: size * size - 1,
      torchCost: vp.torchUnitCost,
      hasTorch: (obs.torchCount || 0) > 0,
      steinerResult: ctx.steiner
    });
    const exitDiagnostic = {
      status: ctx.built.exitStatus,
      reachableInKnown: ctx.built.exitReachableInKnown,
      minShroudsToExit: ctx.built.minShroudsToExitUnbounded,
      availableShrouds: Math.max(0, Math.floor(obs.shroudCount || 0)),
      deficit: ctx.built.shroudDeficitForExit || 0
    };

    return {
      cancelled: false,
      generation: gen,
      size,
      seed: params.seed,
      shroudPreference,
      strictRedRule,
      knownOnly,
      manualPathIgnoreSkip,
      maxBeacons,
      variants,
      coarseParticles: params.coarseParticles,
      maxBeaconScreen: params.maxBeaconScreen,
      queueCap,
      vpSummary: {
        pricingMode: vp.pricingMode,
        shadowSource: vp.shadowSource,
        shadowEstimated: vp.shadowEstimated,
        lambdaTime: vp.lambdaTime,
        refundUnusedSupplies: vp.refundUnusedSupplies,
        rawRewards: vp.rawRewards,
        shroudUnitCost: vp.shroudUnitCost,
        beaconUnitCost: vp.beaconUnitCost,
        torchUnitCost: vp.torchUnitCost,
        treasureValue: vp.treasureValue,
        exitValue: vp.exitValue,
        challengeValue: vp.challengeValue
      },
      mixture: job.mixture,
      calibratedSkipContext: serializeSkipContext(job.skipContext),
      rootIds: ctx.built.rootIds,
      mandatoryQueueIds: ctx.built.mandatoryQueueIds || [],
      lowWinWhiteRooms: ctx.built.lowWinWhiteRooms || [],
      exitDiagnostic,
      treasureLedger,
      plans,
      baseComparisonRows,
      unknownStats: ctx.belief.unknownStats,
      beaconGuide: {
        unknownIds: ctx.belief.unknownIds,
        treasureProbByCell: Array.from(ctx.belief.treasureProbByCell),
        passableProbByCell: Array.from(ctx.belief.passableProbByCell),
        cellWeights: (() => {
          const tCtx = buildTacticalContextFromObs(obs, ctx.belief, vp, { builtCells: ctx.built.problem.cells });
          return tCtx ? Array.from(computeTacticalField(tCtx).wTotal) : null;
        })()
      },
      dominance: ctx.dominance,
      fallbackNext,
      baseCandidates: ctx.baseCandidates,
      screenedBeacons: ctx.screenedBeacons,
      baseCoarseVal: ctx.baseCoarseVal,
      deterministicDone: ctx.belief.unknownIds.length === 0
    };
  }

  function runBeaconVoiChunk(msg) {
    if (isCancelled(msg.generation)) {
      return { cancelled: true, results: [] };
    }
    if (!cachedJob || cachedJob.generation !== msg.generation) {
      throw new Error("Worker job context not initialized for generation");
    }
    const params = Number.isFinite(msg.baseCoarseVal)
      ? { ...cachedJob.params, baseCoarseVal: msg.baseCoarseVal }
      : cachedJob.params;
    const results = evaluateBeaconVoiChunk(
      cachedJob.obs,
      cachedJob.belief,
      msg.candidates || [],
      msg.particleStart || 0,
      msg.particleCount || cachedJob.params.coarseParticles,
      msg.seed ?? cachedJob.params.seed,
      params,
      cachedJob.mixture
    );
    return { cancelled: isCancelled(msg.generation), results };
  }

  function runRolloutChunk(msg) {
    if (isCancelled(msg.generation)) {
      return { cancelled: true };
    }
    if (!cachedJob || cachedJob.generation !== msg.generation) {
      throw new Error("Worker job context not initialized for generation");
    }
    const out = evaluateRolloutChunk(
      cachedJob.obs,
      cachedJob.belief,
      msg.actions || [],
      msg.particleStart || 0,
      msg.particleCount || DEFAULT_CHUNK_SIZE,
      msg.seed ?? cachedJob.params.seed,
      cachedJob.params,
      cachedJob.mixture
    );
    return {
      cancelled: isCancelled(msg.generation),
      ...out
    };
  }

  function hasJob(gen) {
    return Boolean(cachedJob && cachedJob.generation === gen && !isCancelled(gen));
  }

  return {
    cancel,
    trimMemory,
    hasJob,
    initJob,
    prepareContext,
    runBeaconVoiChunk,
    runRolloutChunk
  };
}

export function attachWorkerScope(scope) {
  const kernel = createPlannerWorkerKernel();
  scope.onmessage = function onWorkerMessage(event) {
    const msg = event?.data ?? event;
    if (!msg || typeof msg !== "object") return;
    try {
      if (msg.type === "cancel") {
        kernel.cancel(msg.generation);
        if (Number.isInteger(msg.taskId)) {
          scope.postMessage({ ok: true, type: "cancel", generation: msg.generation, taskId: msg.taskId });
        }
        return;
      }
      if (msg.type === "trimMemory") {
        kernel.trimMemory(msg);
        if (Number.isInteger(msg.taskId)) {
          scope.postMessage({ ok: true, type: "trimMemory", taskId: msg.taskId });
        }
        return;
      }
      if (msg.type === "initJob") {
        const res = kernel.initJob(msg.payload);
        scope.postMessage({
          ok: true,
          type: "initJob",
          cancelled: Boolean(res.cancelled),
          generation: res.generation,
          taskId: msg.taskId
        });
        return;
      }
      if (msg.type === "prepareContext") {
        const context = kernel.prepareContext(msg.payload);
        scope.postMessage({
          ok: true,
          type: "prepareContext",
          cancelled: Boolean(context.cancelled),
          generation: msg.generation ?? context.generation,
          taskId: msg.taskId,
          context
        });
        return;
      }
      if (msg.type === "beaconVoiChunk") {
        const out = kernel.runBeaconVoiChunk(msg);
        scope.postMessage({
          ok: true,
          type: "beaconVoiChunk",
          cancelled: Boolean(out.cancelled),
          generation: msg.generation,
          taskId: msg.taskId,
          results: out.results
        });
        return;
      }
      if (msg.type === "rolloutChunk") {
        const out = kernel.runRolloutChunk(msg);
        if (out.cancelled) {
          scope.postMessage({
            ok: true,
            type: "rolloutChunk",
            cancelled: true,
            generation: msg.generation,
            taskId: msg.taskId
          });
          return;
        }
        scope.postMessage(
          {
            ok: true,
            type: "rolloutChunk",
            cancelled: false,
            generation: msg.generation,
            taskId: msg.taskId,
            chunkIndex: msg.chunkIndex,
            particleStart: out.particleStart,
            particleCount: out.particleCount,
            statsBuffer: out.stats.buffer,
            valuesBuffer: out.values.buffer
          },
          [out.stats.buffer, out.values.buffer]
        );
      }
    } catch (err) {
      scope.postMessage({
        ok: false,
        type: msg.type,
        generation: msg.generation,
        taskId: msg.taskId,
        error: err && err.message ? err.message : String(err)
      });
    }
  };
  return kernel;
}

if (typeof self !== "undefined" && typeof self.postMessage === "function" && typeof document === "undefined") {
  attachWorkerScope(self);
}
