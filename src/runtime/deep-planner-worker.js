// Full-core Blob Web Worker pool host for Gain Route Planner (sharded coarse VOI & CRN rollout, Chan merging, shared scheduler).
(function (root, factory) {
  const api = factory(
    root,
    typeof module === "object" && module.exports ? require("../core.js") : root.MwiLabyrinthCore,
    typeof module === "object" && module.exports ? require("./beacons.js") : root.MwiLabyrinthBeacons,
    typeof module === "object" && module.exports ? require("./shrouds.js") : root.MwiLabyrinthShrouds,
    typeof module === "object" && module.exports ? require("../planner/rules.js") : root.MwiLabyrinthRules,
    typeof module === "object" && module.exports ? require("../planner/steiner.js") : root.MwiLabyrinthSteiner,
    typeof module === "object" && module.exports ? require("../planner/belief.js") : root.MwiLabyrinthBelief,
    typeof module === "object" && module.exports ? require("../planner/rollout.js") : root.MwiLabyrinthRollout,
    typeof module === "object" && module.exports ? require("../planner/values.js") : root.MwiLabyrinthValues,
    typeof module === "object" && module.exports ? require("../planner/route-plan.js") : root.MwiLabyrinthRoutePlan
  );
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MwiLabyrinthDeepPlannerWorker = api;
})(globalThis, function (root, core, beacons, shrouds, rules, steiner, beliefMod, rollout, valuesMod, routePlanMod) {
  "use strict";

  const CONCURRENCY_KEY = "mwi-labyrinth:planner-concurrency:v1";
  const DEFAULT_IDLE_RELEASE_MS = 60000;
  const DEFAULT_TIME_BUDGET_MS = 1000;
  const DEFAULT_CHUNK_SIZE = 2;

  // Shared scheduler (§5.8): gain planner has highest priority; combat-engine pauses new dispatches while active.
  function createSharedScheduler() {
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
              /* Listener errors must not break scheduler release. */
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

  const scheduler = root.MwiLabyrinthScheduler || (root.MwiLabyrinthScheduler = createSharedScheduler());

  // Pool size policy (§5.8): hardwareConcurrency (all-core default or leave-one), memory caps <=2G->2 / <=4G->4, -1 per stall.
  function resolvePoolSize({ hardwareConcurrency, deviceMemory, mode = "all", backoffs = 0 } = {}) {
    const hw = Math.max(1, Math.floor(Number(hardwareConcurrency) || 1));
    const base = mode === "leave_one" ? Math.max(1, hw - 1) : hw;
    const mem = Number(deviceMemory);
    const memCapped = mem > 0 && mem <= 2 ? Math.min(base, 2) : mem > 0 && mem <= 4 ? Math.min(base, 4) : base;
    const penalty = Math.max(0, Math.floor(Number(backoffs) || 0));
    return Math.max(1, memCapped - penalty);
  }

  // Self-contained planner computation executed either inside a Blob Web Worker or in-process fallback.
  function createComputationKernel(deps) {
    const { rules: r, steiner: stMod, beliefMod: bMod, rollout: roMod, valuesMod: vMod, routePlanMod: rpMod } = deps;
    let cachedJob = null;
    let cachedValueTableVersion = 0;
    let cachedValueTable = null;

    function makeRoomEvaluator(payload) {
      const roomEvalById = payload.roomEvalById || {};
      const roomTypePriors = payload.roomTypePriors || {};
      const skipContext = payload.skipContext || null;

      return function evaluateRoom(room) {
        if (!room) return { winRate: 0, avgClearSeconds: 120, avgFailSeconds: 120, wouldSkip: true };
        if (Number.isInteger(room.id) && roomEvalById[room.id]) {
          return roomEvalById[room.id];
        }
        const key = r.getRoomTypeKey(room);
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
          const skipped = r.wouldRoomBeSkipped(room, skipContext);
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

    function formatActionLabel(action, size) {
      if (!action) return "等待";
      if (action.type === "descend") return "前往下一层";
      if (action.type === "stop") return "结束本层";
      const x = Number.isInteger(action.id) ? action.id % size : action.x;
      const y = Number.isInteger(action.id) ? Math.floor(action.id / size) : action.y;
      if (action.type === "beacon") return `探照灯 (${x},${y})`;
      if (action.type === "shroud") return `斗篷 (${x},${y})`;
      if (action.type === "enter") return `进入 (${x},${y})`;
      return "等待";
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

    function buildTreasureLedger(obs, stRes) {
      const size = obs.size;
      const ledger = [];
      for (const m of Object.values(stRes.terminalMarginals || {})) {
        if (m.kind !== "treasure") continue;
        const x = m.id % size;
        const y = Math.floor(m.id / size);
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

    function buildPlanPresets(obs, belief, built, stRes, vp, queueCap) {
      const size = obs.size;
      const exitId = size * size - 1;
      const exitAlreadyCleared = r.isRoomCleared(obs, size - 1, size - 1);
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
        const opp = bMod.evaluateRouteOpportunity(obs, belief, routeCells, {
          treasureValue: vp.treasureValue,
          torchUnitCost: vp.torchUnitCost
        });
        const torchSafety = bMod.evaluateTorchSafety(obs, clearCells, shroudCells, { variants: vp.variants });
        const ordered = rpMod.deriveGainExecutionOrder({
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
      const recEntry = makePlanEntry("recommended", recLabel, recSol, { isRecommended: true });
      plans.push(recEntry);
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

      // Surface up to 2 Pareto shroud-upgrade tiers (e.g., +2 shrouds for +1 treasure on high floors).
      let addedTiers = 0;
      for (const tier of presets?.paretoByShrouds || []) {
        if (addedTiers >= 2) break;
        const tSig = sigOf(tier);
        if (!tSig || seenSignature.has(tSig)) continue;
        seenSignature.add(tSig);
        plans.push(
          makePlanEntry(`shroud_tier_${tier.shroudsUsed}`, `${tier.treasureCount}宝(${tier.shroudsUsed}篷)`, tier)
        );
        addedTiers++;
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

    function buildComparisonRows(obs, built, stRes, vp, altManualRes, plans = null) {
      if (Array.isArray(plans) && plans.length > 0) {
        return plans.map((p) => ({
          id: p.id,
          label: p.label,
          expectedValue: p.expectedValue,
          baseNetValue: p.baseNetValue,
          opportunityValue: p.opportunityValue,
          knownTreasures: p.knownTreasures,
          expectedTreasures: p.expectedTreasures,
          expectedShrouds: p.expectedShrouds,
          revealUnknownCount: p.revealUnknownCount,
          exitProb: p.exitProb,
          expectedSeconds: p.expectedSeconds,
          torchSafety: p.torchSafety,
          reachable: p.reachable,
          isRecommended: p.isRecommended,
          note: p.note || ""
        }));
      }
      const exitId = obs.size * obs.size - 1;
      const recTreasures = (stRes.selectedTerminals || []).filter((t) => t.kind === "treasure").length;
      const recHasExit =
        r.isRoomCleared(obs, obs.size - 1, obs.size - 1) ||
        (stRes.selectedTerminals || []).some((t) => t.id === exitId);
      return [
        {
          id: "recommended",
          label: "收益推荐",
          expectedValue: stRes.netValue,
          expectedTreasures: recTreasures,
          exitProb: recHasExit ? 1 : 0,
          expectedShrouds: stRes.shroudsUsed,
          expectedSeconds: estimatePlanSeconds(stRes.clearCells || [], built.problem.cells),
          reachable: true,
          isRecommended: true
        }
      ];
    }

    function buildBeaconAdvice(bestAction, beaconVoiList, maxBeacons, size, vp, obs = null, belief = null) {
      if (maxBeacons <= 0) {
        return { recommended: false, centers: [], targets: [], value: 0, netValue: 0, savedShrouds: 0, maxBeacons: 0 };
      }
      const chosen =
        bestAction?.type === "beacon" ? (beaconVoiList || []).find((b) => b.id === bestAction.id) || null : null;
      if (!chosen) {
        return { recommended: false, centers: [], targets: [], value: 0, netValue: 0, savedShrouds: 0, maxBeacons };
      }
      const val = Number.isFinite(chosen.refinedVoi) ? chosen.refinedVoi : chosen.coarseVoi || 0;
      const netVal = Number.isFinite(chosen.refinedNetVoi) ? chosen.refinedNetVoi : chosen.coarseNetVoi || 0;
      const saved = Number.isFinite(chosen.shroudsSaved)
        ? Math.max(0, chosen.shroudsSaved)
        : vp.shroudUnitCost > 0
          ? Math.max(0, val / vp.shroudUnitCost)
          : 0;
      if (netVal <= 0) {
        return {
          recommended: false,
          centers: [],
          targets: [],
          value: val,
          netValue: netVal,
          savedShrouds: saved,
          maxBeacons
        };
      }

      const covered = new Set(chosen.targets || []);
      const centers = [
        {
          id: chosen.id,
          x: chosen.id % size,
          y: Math.floor(chosen.id / size),
          added: covered.size,
          targets: [...covered],
          voi: val,
          netVoi: netVal,
          savedShrouds: saved,
          role: "primary_voi"
        }
      ];

      // Sequential multi-beacon guide preview when planned beacon quantity > 1 and unknowns remain.
      if (maxBeacons > 1 && obs && belief && belief.unknownIds.length > covered.size) {
        const exitX = size - 1;
        const exitY = size - 1;
        const maxDist = Math.max(1, exitX + exitY);
        const usedCenters = new Set([chosen.id]);
        while (centers.length < maxBeacons && covered.size < belief.unknownIds.length) {
          let bestNext = null;
          for (let cy = 0; cy < size; cy++) {
            for (let cx = 0; cx < size; cx++) {
              const cid = cy * size + cx;
              if (usedCenters.has(cid)) continue;
              const rawTargets = r.getBeaconRevealRooms(obs, cx, cy, { size, strict: true });
              const fresh = [];
              let score = 0;
              for (const p of rawTargets) {
                const tid = p.y * size + p.x;
                if (covered.has(tid)) continue;
                fresh.push(tid);
                const progress = 1 - (Math.abs(exitX - p.x) + Math.abs(exitY - p.y)) / maxDist;
                const tau = belief.treasureProbByCell[tid] || 0;
                const passP = belief.passableProbByCell[tid] || 0;
                score += 1 + tau * 4 + passP * 0.5 + progress * 0.35;
              }
              if (fresh.length === 0) continue;
              if (
                !bestNext ||
                score > bestNext.score + 1e-9 ||
                (Math.abs(score - bestNext.score) <= 1e-9 && fresh.length > bestNext.targets.length)
              ) {
                bestNext = { id: cid, x: cx, y: cy, targets: fresh, score };
              }
            }
          }
          if (!bestNext) break;
          usedCenters.add(bestNext.id);
          for (const t of bestNext.targets) covered.add(t);
          centers.push({
            id: bestNext.id,
            x: bestNext.x,
            y: bestNext.y,
            added: bestNext.targets.length,
            targets: bestNext.targets,
            role: "followup_guide"
          });
        }
      }

      return {
        recommended: true,
        centers: centers.slice(0, maxBeacons),
        targets: [...covered],
        value: val,
        netValue: netVal,
        savedShrouds: saved,
        maxBeacons
      };
    }

    function buildJobState(payload) {
      const obs = payload.obs;
      const pricing = payload.pricing || {};
      let valueTable = null;
      if (payload.valueTable) {
        valueTable = vMod.importValueTable(payload.valueTable);
        if (payload.valueTableVersion) {
          cachedValueTableVersion = payload.valueTableVersion;
          cachedValueTable = valueTable;
        }
      } else if (payload.valueTableVersion && payload.valueTableVersion === cachedValueTableVersion) {
        valueTable = cachedValueTable;
      }
      const shroudPreference = vMod.normalizeShroudPreference(payload.shroudPreference ?? pricing.shroudPreference);
      const vp = vMod.buildPlannerValueParams(obs, { pricing, shroudPreference, valueTable });
      const variants = r.normalizeVariants(payload.variants || obs.variants);
      const strictRedRule = payload.strictRedRule !== false;
      const knownOnly = payload.knownOnly !== false;
      const manualPathIgnoreSkip = strictRedRule ? false : Boolean(payload.manualPathIgnoreSkip);
      const maxBeacons =
        Number.isInteger(payload.maxBeacons) && payload.maxBeacons >= 0
          ? payload.maxBeacons
          : Math.max(0, Math.floor(Number(obs.beaconCount) || 0));

      const rawSkipContext = payload.skipContext || null;
      const calibrated = rawSkipContext
        ? bMod.calibrateSkipContextFromVisibleRooms(obs, rawSkipContext)
        : { skipContext: null, adjustments: [] };
      const skipContext = calibrated.skipContext;
      const evalFn = makeRoomEvaluator({ ...payload, skipContext });

      const mixture =
        payload.mixture ||
        bMod.buildFloorMixture({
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

      const params = {
        ...vp,
        variants,
        strictRedRule,
        knownOnly,
        manualPathIgnoreSkip,
        shroudPreference,
        skipContext,
        maxBeacons,
        evaluateRoom: evalFn,
        mixture,
        seed: (Number(payload.seed) || 20261213) >>> 0,
        maxBeaconScreen: payload.maxBeaconScreen || 8,
        coarseParticles: payload.coarseParticles || 16,
        coarseMaxTerminals: 5,
        coarseMaxShrouds: Math.min(obs.shroudCount || 0, 6),
        baseCoarseVal: payload.baseCoarseVal
      };

      const belief = bMod.createBeliefState(obs, {
        ...params,
        floor: vp.floor,
        variants,
        skipContext,
        mixture,
        torchUnitCost: vp.torchUnitCost,
        shroudUnitCost: vp.shroudUnitCost,
        treasureValue: vp.treasureValue,
        challengeRewardValue: vp.challengeValue,
        lambdaTime: vp.lambdaTime,
        shroudItemHrid: obs.shroudItemHrid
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

    // Worker shard handlers (cached per generation so static job data is initialized once per Worker).
    function initJob(payload) {
      cachedJob = buildJobState(payload);
      return { generation: cachedJob.generation };
    }

    function runBeaconCoarseShard(msg) {
      if (!cachedJob || cachedJob.generation !== msg.generation) {
        throw new Error("Worker job context not initialized for generation");
      }
      const params = Number.isFinite(msg.baseCoarseVal)
        ? { ...cachedJob.params, baseCoarseVal: msg.baseCoarseVal }
        : cachedJob.params;
      return roMod.evaluateBeaconVoiChunk(
        cachedJob.obs,
        cachedJob.belief,
        msg.candidates || [],
        msg.particleStart || 0,
        msg.particleCount || cachedJob.params.coarseParticles,
        msg.seed ?? cachedJob.params.seed,
        params,
        cachedJob.mixture
      );
    }

    function runRolloutChunkShard(msg) {
      if (!cachedJob || cachedJob.generation !== msg.generation) {
        throw new Error("Worker job context not initialized for generation");
      }
      return roMod.evaluateRolloutChunk(
        cachedJob.obs,
        cachedJob.belief,
        msg.actions || [],
        msg.particleStart || 0,
        msg.particleCount || DEFAULT_CHUNK_SIZE,
        msg.seed ?? cachedJob.params.seed,
        cachedJob.params,
        cachedJob.mixture
      );
    }

    // Legacy single-message two-stage execution (kept for isolated VM tests & fallback).
    function runTwoStage(payload, emit) {
      const t0 = Date.now();
      const job = buildJobState(payload);
      const { obs, vp, variants, shroudPreference, maxBeacons, params } = job;
      const size = obs.size;

      const coarse = roMod.decideAction(obs, { ...params, coarseOnly: true });
      const built = roMod.buildSteinerProblem(obs, coarse.belief, params, { extractPresets: true });
      const stWithPresets = stMod.solveSteinerTree(built.problem);
      const queueCap = Math.max(3, Math.min(7, Math.floor(Number(payload.queueCap) || 7)));
      const plans = buildPlanPresets(obs, coarse.belief, built, stWithPresets, vp, queueCap);
      const primaryPlan = plans[0];
      const treasureLedger = buildTreasureLedger(obs, stWithPresets);
      const exitDiagnostic = {
        status: built.exitStatus,
        reachableInKnown: built.exitReachableInKnown,
        minShroudsToExit: built.minShroudsToExitUnbounded,
        availableShrouds: Math.max(0, Math.floor(obs.shroudCount || 0)),
        deficit: built.shroudDeficitForExit || 0
      };

      const coarseBeaconAdvice = buildBeaconAdvice(
        coarse.bestAction,
        coarse.beaconVoi,
        maxBeacons,
        size,
        vp,
        obs,
        coarse.belief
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
      const coarseBest = (coarse.candidates || [])[0];
      const deterministicDone = coarse.belief.unknownIds.length === 0;

      const coarseMsg = {
        generation: payload.generation,
        size,
        stage: deterministicDone ? "refined" : "coarse",
        elapsedMs: Date.now() - t0,
        rootIds: built.rootIds,
        mandatoryQueueIds: built.mandatoryQueueIds || [],
        orderedSteps: primaryPlan.orderedSteps,
        segments: primaryPlan.segments,
        firstBatchEnd: primaryPlan.firstBatchEnd,
        queueCap,
        plans,
        defaultPlanId: primaryPlan.id,
        treasureLedger,
        unknownStats: coarse.belief.unknownStats,
        torchSafety: primaryPlan.torchSafety,
        exitDiagnostic,
        lowWinWhiteRooms: built.lowWinWhiteRooms || [],
        nextAction: coarse.bestAction,
        nextActionLabel: formatActionLabel(coarse.bestAction, size),
        secondAction: coarse.secondBestAction,
        secondActionLabel: coarse.secondBestAction ? formatActionLabel(coarse.secondBestAction, size) : null,
        expectedGap: coarse.expectedGap || 0,
        bestMean: coarseBest?.mean ?? primaryPlan.expectedValue,
        bestSe: coarseBest?.se ?? 0,
        bestCiLow: coarseBest?.ciLow ?? primaryPlan.expectedValue,
        bestCiHigh: coarseBest?.ciHigh ?? primaryPlan.expectedValue,
        beaconAdvice: coarseBeaconAdvice,
        overlay: {
          clearCells: primaryPlan.clearCells,
          shroudCells: primaryPlan.shroudCells,
          beaconCenter: topBeacon ? topBeacon.id : null,
          beaconTargets: topBeacon ? topBeacon.targets : [],
          treasureCells,
          branchCells: []
        },
        comparisonRows: buildComparisonRows(obs, built, stWithPresets, vp, null, plans),
        meta: {
          pricingMode: vp.pricingMode,
          shroudPreference,
          shadowSource: vp.shadowSource,
          shadowEstimated: vp.shadowEstimated,
          lambdaTime: vp.lambdaTime,
          refundUnusedSupplies: vp.refundUnusedSupplies,
          variants,
          rawRewards: vp.rawRewards,
          needsRoomCalculation: Boolean(payload.needsRoomCalculation)
        }
      };
      emit(coarseMsg);

      if (payload.coarseOnly || coarse.stage === "dominance" || deterministicDone) return coarseMsg;

      const particleBudget = Math.max(16, Math.floor(Number(payload.particles) || 64));
      const refined = roMod.decideAction(obs, {
        ...params,
        particles: particleBudget,
        rounds: Array.isArray(payload.rounds) ? payload.rounds : [Math.min(32, particleBudget), particleBudget],
        maxCandidates: Math.max(6, Math.floor(Number(payload.maxCandidates) || 10)),
        timeBudgetMs: Number.isFinite(payload.timeBudgetMs) ? payload.timeBudgetMs : DEFAULT_TIME_BUDGET_MS
      });

      const refBeaconAdvice = buildBeaconAdvice(
        refined.bestAction,
        refined.beaconVoi,
        maxBeacons,
        size,
        vp,
        obs,
        coarse.belief
      );
      const refBeacon = refBeaconAdvice.recommended ? refBeaconAdvice.centers[0] : null;
      const bestCand = (refined.candidates || [])[0];
      const rows = buildComparisonRows(obs, built, stWithPresets, vp, null, plans);
      const recRow = rows.find((row) => row.id === "recommended");
      if (bestCand && recRow && refined.bestAction?.type === "beacon") {
        recRow.note = `推荐先照灯 (${refined.bestAction.x},${refined.bestAction.y})`;
      }

      const refinedMsg = {
        ...coarseMsg,
        stage: "refined",
        elapsedMs: Date.now() - t0,
        particlesEvaluated: refined.particlesEvaluated || 0,
        nextAction: refined.bestAction,
        nextActionLabel: formatActionLabel(refined.bestAction, size),
        secondAction: refined.secondBestAction,
        secondActionLabel: refined.secondBestAction ? formatActionLabel(refined.secondBestAction, size) : null,
        expectedGap: refined.expectedGap || 0,
        bestMean: bestCand?.mean ?? coarseMsg.bestMean,
        bestSe: bestCand?.se ?? 0,
        bestCiLow: bestCand?.ciLow ?? coarseMsg.bestCiLow,
        bestCiHigh: bestCand?.ciHigh ?? coarseMsg.bestCiHigh,
        beaconAdvice: refBeaconAdvice,
        overlay: {
          ...coarseMsg.overlay,
          beaconCenter: refBeacon ? refBeacon.id : null,
          beaconTargets: refBeacon ? refBeacon.targets : []
        },
        comparisonRows: rows
      };
      emit(refinedMsg);
      return refinedMsg;
    }

    return {
      buildJobState,
      formatActionLabel,
      buildTreasureLedger,
      buildPlanPresets,
      buildComparisonRows,
      buildBeaconAdvice,
      initJob,
      runBeaconCoarseShard,
      runRolloutChunkShard,
      runTwoStage
    };
  }

  function buildWorkerBlobSource() {
    const shroudShim = `const shrouds = { success(item, level) {
      const caps = { "/items/basic_shroud": 50, "/items/advanced_shroud": 100, "/items/expert_shroud": 999 };
      if (!Object.prototype.hasOwnProperty.call(caps, item) || !Number.isFinite(level) || level < 0) return null;
      return Math.max(0, 1 - Math.max(0, level - caps[item]) * 0.02);
    } };`;
    return [
      '"use strict";',
      `const neighbors = ${core.neighbors.toString()};`,
      `const planningOrigins = ${core.planningOrigins.toString()};`,
      `const core = { neighbors, planningOrigins };`,
      `const beacons = { patterns: ${JSON.stringify(beacons.patterns)} };`,
      shroudShim,
      `const rules = (${rules.__factory.toString()})(core, beacons, shrouds);`,
      `const steiner = (${steiner.__factory.toString()})(core);`,
      `const beliefMod = (${beliefMod.__factory.toString()})(rules, core);`,
      `const rollout = (${rollout.__factory.toString()})(core, rules, steiner, beliefMod);`,
      `const valuesMod = (${valuesMod.__factory.toString()})(rules);`,
      `const routePlanMod = (${routePlanMod.__factory.toString()})(core);`,
      `const kernel = (${createComputationKernel.toString()})({ core, rules, steiner, beliefMod, rollout, valuesMod, routePlanMod });`,
      `self.onmessage = function (event) {`,
      `  const msg = event.data;`,
      `  if (!msg) return;`,
      `  try {`,
      `    if (msg.type === "initJob") {`,
      `      const res = kernel.initJob(msg.payload);`,
      `      self.postMessage({ ok: true, type: "initJob", generation: res.generation, taskId: msg.taskId });`,
      `      return;`,
      `    }`,
      `    if (msg.type === "beaconCoarse") {`,
      `      const results = kernel.runBeaconCoarseShard(msg);`,
      `      self.postMessage({ ok: true, type: "beaconCoarse", generation: msg.generation, taskId: msg.taskId, results });`,
      `      return;`,
      `    }`,
      `    if (msg.type === "rolloutChunk") {`,
      `      const out = kernel.runRolloutChunkShard(msg);`,
      `      self.postMessage({`,
      `        ok: true,`,
      `        type: "rolloutChunk",`,
      `        generation: msg.generation,`,
      `        taskId: msg.taskId,`,
      `        chunkIndex: msg.chunkIndex,`,
      `        particleStart: out.particleStart,`,
      `        particleCount: out.particleCount,`,
      `        statsBuffer: out.stats.buffer,`,
      `        valuesBuffer: out.values.buffer`,
      `      }, [out.stats.buffer, out.values.buffer]);`,
      `      return;`,
      `    }`,
      `    if (msg.type === "plan") {`,
      `      kernel.runTwoStage(msg, (result) => self.postMessage({ ok: true, result }));`,
      `    }`,
      `  } catch (err) {`,
      `    self.postMessage({ ok: false, type: msg.type, generation: msg.generation, taskId: msg.taskId, error: err && err.message ? err.message : String(err) });`,
      `  }`,
      `};`
    ].join("\n");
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

  function createHost(options = {}) {
    const win = options.window || globalThis;
    const WorkerCtor = options.Worker || (typeof win.Worker === "function" ? win.Worker : null);
    const forceInline = Boolean(options.forceInline);
    const idleReleaseMs = Number.isFinite(options.idleReleaseMs)
      ? Math.max(0, options.idleReleaseMs)
      : DEFAULT_IDLE_RELEASE_MS;
    const explicitWorkerCount =
      Number.isInteger(options.workerCount) && options.workerCount > 0 ? options.workerCount : null;
    const localKernel = createComputationKernel({ core, rules, steiner, beliefMod, rollout, valuesMod, routePlanMod });

    let concurrencyMode = options.concurrencyMode === "leave_one" ? "leave_one" : "all";
    if (!options.concurrencyMode) {
      try {
        const saved = win.localStorage?.getItem?.(CONCURRENCY_KEY);
        if (saved === "all" || saved === "leave_one") concurrencyMode = saved;
      } catch {
        /* Storage may be unavailable; keep default all-core mode. */
      }
    }

    let backoffs = 0;
    let hadStallInRun = false;
    let lastValueTableRef = null;
    let valueTableVersion = 0;
    let pool = [];
    let blobUrl = null;
    let generation = 0;
    let taskSeq = 0;
    let destroyed = false;
    let running = false;
    let idleTimer = null;
    let monitorTimer = null;
    let inlineTimer = null;

    function getPoolTargetSize() {
      if (explicitWorkerCount !== null) return Math.max(1, explicitWorkerCount - backoffs);
      return resolvePoolSize({
        hardwareConcurrency: win.navigator?.hardwareConcurrency,
        deviceMemory: win.navigator?.deviceMemory,
        mode: concurrencyMode,
        backoffs
      });
    }

    function setConcurrencyMode(nextMode) {
      const normalized = nextMode === "leave_one" ? "leave_one" : "all";
      if (normalized === concurrencyMode) return concurrencyMode;
      concurrencyMode = normalized;
      try {
        win.localStorage?.setItem?.(CONCURRENCY_KEY, concurrencyMode);
      } catch {
        /* Ignore storage errors. */
      }
      trimPool(getPoolTargetSize());
      return concurrencyMode;
    }

    function observeResponsiveness(delayMs, hidden = false) {
      if (hidden || !Number.isFinite(delayMs)) return getPoolTargetSize();
      if (delayMs > 120 && getPoolTargetSize() > 1) {
        // §5.8: reduce by 1 lane per stall (not halving).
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

    function disposePool() {
      cancelIdleRelease();
      for (const slot of pool) {
        rejectSlotPending(slot, new Error("收益规划线程池已释放"));
        try {
          slot.worker?.terminate?.();
        } catch {
          /* Ignore worker termination error. */
        }
      }
      pool = [];
      if (blobUrl && typeof win.URL?.revokeObjectURL === "function") {
        try {
          win.URL.revokeObjectURL(blobUrl);
        } catch {
          /* Ignore revoke error. */
        }
        blobUrl = null;
      }
    }

    function scheduleIdleRelease(delayMs = idleReleaseMs) {
      cancelIdleRelease();
      if (destroyed || pool.length === 0) return;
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

    function rejectSlotPending(slot, err) {
      for (const [, pending] of slot.pending.entries()) pending.reject(err);
      slot.pending.clear();
    }

    function trimPool(target) {
      while (pool.length > target) {
        const slot = pool.pop();
        if (!slot.busy) {
          rejectSlotPending(slot, new Error("收益规划并发缩减"));
          try {
            slot.worker?.terminate?.();
          } catch {
            /* Ignore. */
          }
        } else {
          // Put back if busy; idle cleanup will reclaim later.
          pool.push(slot);
          break;
        }
      }
    }

    function canUseRealWorkers() {
      if (forceInline || !WorkerCtor) return false;
      if (options.Worker) return true;
      return typeof win.Blob === "function" && typeof win.URL?.createObjectURL === "function";
    }

    function ensurePool(targetCount) {
      if (!canUseRealWorkers()) return [];
      cancelIdleRelease();
      const count = Math.max(1, targetCount);
      if (!blobUrl && !options.Worker) {
        const blob = new win.Blob([buildWorkerBlobSource()], { type: "application/javascript" });
        blobUrl = win.URL.createObjectURL(blob);
      }
      while (pool.length < count) {
        const worker = options.Worker ? new WorkerCtor(buildWorkerBlobSource()) : new WorkerCtor(blobUrl);
        const slot = {
          index: pool.length,
          worker,
          busy: false,
          initedGen: -1,
          valueTableVersion: 0,
          pending: new Map()
        };
        const onMessage = (event) => {
          const data = event?.data ?? event;
          if (!data || !Number.isInteger(data.taskId)) return;
          const pending = slot.pending.get(data.taskId);
          if (!pending) return;
          slot.pending.delete(data.taskId);
          if (!data.ok) pending.reject(new Error(data.error || "收益规划计算失败"));
          else pending.resolve(data);
        };
        const onError = (err) => {
          const error = err instanceof Error ? err : new Error(String(err?.message || err || "Worker 异常"));
          rejectSlotPending(slot, error);
          slot.initedGen = -1;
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
      return new Promise((resolve, reject) => {
        slot.pending.set(taskId, { resolve, reject });
        try {
          slot.worker.postMessage({ ...message, taskId });
        } catch (err) {
          slot.pending.delete(taskId);
          reject(err);
        }
      });
    }

    // Dispatch independent tasks across pool slots up to current concurrency limit; returns results in canonical task order.
    async function dispatchTasks(tasks, myGen, initPayload) {
      if (tasks.length === 0) return [];
      const activeTarget = Math.min(tasks.length, getPoolTargetSize());
      const workers = ensurePool(activeTarget);

      if (workers.length === 0) {
        // Deterministic inline fallback executing the exact same shard handlers.
        localKernel.initJob(initPayload);
        const results = new Array(tasks.length);
        for (let i = 0; i < tasks.length; i++) {
          if (destroyed || myGen !== generation) return null;
          const t = tasks[i];
          if (t.type === "beaconCoarse") {
            results[i] = { results: localKernel.runBeaconCoarseShard(t) };
          } else if (t.type === "rolloutChunk") {
            const out = localKernel.runRolloutChunkShard(t);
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

      const results = new Array(tasks.length);
      let cursor = 0;
      const runWorkerLane = async (slot) => {
        if (destroyed || myGen !== generation) return;
        if (slot.initedGen !== myGen) {
          slot.busy = true;
          try {
            const slotInitPayload =
              initPayload.valueTableVersion && slot.valueTableVersion === initPayload.valueTableVersion
                ? { ...initPayload, valueTable: null }
                : initPayload;
            await sendToSlot(slot, { type: "initJob", generation: myGen, payload: slotInitPayload });
            slot.initedGen = myGen;
            slot.valueTableVersion = initPayload.valueTableVersion || 0;
          } finally {
            slot.busy = false;
          }
        }
        while (cursor < tasks.length && !destroyed && myGen === generation) {
          // Respect single-step dynamic backoff if active limit shrank.
          if (slot.index >= getPoolTargetSize()) return;
          const idx = cursor++;
          const task = tasks[idx];
          slot.busy = true;
          try {
            const res = await sendToSlot(slot, task);
            results[idx] = res;
          } finally {
            slot.busy = false;
          }
        }
      };

      await Promise.all(workers.map((slot) => runWorkerLane(slot)));
      if (destroyed || myGen !== generation) return null;
      return results;
    }

    async function executePlanAsync(req, myGen, callbacks) {
      const t0 = Date.now();
      running = true;
      hadStallInRun = false;
      scheduler.setGainPlannerActive(true);
      startMonitor();

      try {
        if (req.valueTable && req.valueTable !== lastValueTableRef) {
          lastValueTableRef = req.valueTable;
          valueTableVersion += 1;
        }
        const vtVersion = req.valueTable ? valueTableVersion : 0;
        const job = localKernel.buildJobState({ ...req, valueTableVersion: vtVersion });
        const {
          obs,
          vp,
          variants,
          strictRedRule,
          knownOnly,
          shroudPreference,
          manualPathIgnoreSkip,
          maxBeacons,
          params
        } = job;
        const size = obs.size;
        const seed = params.seed;
        const ctx = rollout.prepareDecisionContext(obs, params);
        const { built, steiner: steinerRes, dominance, screenedBeacons, baseCoarseVal } = ctx;

        if (destroyed || myGen !== generation) return;

        // Stage 1: Sharded coarse beacon VOI across the pool (target p95 <= 100ms).
        let coarseBeacons = [];
        const initPayload = {
          generation: myGen,
          obs: req.obs,
          roomEvalById: req.roomEvalById,
          roomTypePriors: req.roomTypePriors,
          skipContext: req.skipContext || null,
          shroudPreference,
          strictRedRule,
          knownOnly,
          pricing: req.pricing,
          valueTable: req.valueTable || null,
          valueTableVersion: vtVersion,
          variants: req.variants,
          mixture: job.mixture,
          manualPathIgnoreSkip,
          maxBeacons,
          seed,
          maxBeaconScreen: params.maxBeaconScreen,
          coarseParticles: params.coarseParticles,
          baseCoarseVal
        };

        if (!dominance && screenedBeacons.length > 0) {
          const coarseTasks = screenedBeacons.map((cand) => ({
            type: "beaconCoarse",
            generation: myGen,
            candidates: [cand],
            particleStart: 0,
            particleCount: params.coarseParticles,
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
        const fallbackNext = steiner.pickNextActionFromSteiner({
          size,
          rootIds: built.rootIds,
          cells: built.problem.cells,
          treasures: built.knownTreasures,
          exitId: size * size - 1,
          torchCost: vp.torchUnitCost,
          hasTorch: (obs.torchCount || 0) > 0,
          steinerResult: steinerRes
        });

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
          coarseBestAction = fallbackNext?.action || ctx.baseCandidates[0]?.action || { type: "stop" };
        }

        const queueCap = Math.max(3, Math.min(7, Math.floor(Number(req.queueCap) || 7)));
        const plans = localKernel.buildPlanPresets(obs, ctx.belief, built, steinerRes, vp, queueCap);
        const primaryPlan = plans[0];
        const treasureLedger = localKernel.buildTreasureLedger(obs, steinerRes);
        const exitDiagnostic = {
          status: built.exitStatus,
          reachableInKnown: built.exitReachableInKnown,
          minShroudsToExit: built.minShroudsToExitUnbounded,
          availableShrouds: Math.max(0, Math.floor(obs.shroudCount || 0)),
          deficit: built.shroudDeficitForExit || 0
        };
        const deterministicDone = ctx.belief.unknownIds.length === 0;

        const coarseBeaconAdvice = localKernel.buildBeaconAdvice(
          coarseBestAction,
          coarseBeacons,
          maxBeacons,
          size,
          vp,
          obs,
          ctx.belief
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

        const baseComparisonRows = localKernel.buildComparisonRows(obs, built, steinerRes, vp, null, plans);
        const coarseMsg = {
          generation: myGen,
          size,
          stage: deterministicDone ? "refined" : "coarse",
          elapsedMs: Date.now() - t0,
          poolSize: getPoolTargetSize(),
          rootIds: built.rootIds,
          mandatoryQueueIds: built.mandatoryQueueIds || [],
          orderedSteps: primaryPlan.orderedSteps,
          segments: primaryPlan.segments,
          firstBatchEnd: primaryPlan.firstBatchEnd,
          queueCap,
          plans,
          defaultPlanId: primaryPlan.id,
          treasureLedger,
          unknownStats: ctx.belief.unknownStats,
          torchSafety: primaryPlan.torchSafety,
          exitDiagnostic,
          lowWinWhiteRooms: built.lowWinWhiteRooms || [],
          nextAction: coarseBestAction,
          nextActionLabel: localKernel.formatActionLabel(coarseBestAction, size),
          secondAction: coarseSecondAction,
          secondActionLabel: coarseSecondAction ? localKernel.formatActionLabel(coarseSecondAction, size) : null,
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
            pricingMode: vp.pricingMode,
            shroudPreference,
            shadowSource: vp.shadowSource,
            shadowEstimated: vp.shadowEstimated,
            lambdaTime: vp.lambdaTime,
            refundUnusedSupplies: vp.refundUnusedSupplies,
            variants,
            rawRewards: vp.rawRewards,
            needsRoomCalculation: Boolean(req.needsRoomCalculation)
          }
        };

        if (destroyed || myGen !== generation) return;
        callbacks.onResult?.(coarseMsg);

        if (req.coarseOnly || dominance || deterministicDone) return;

        // Stage 2: Sharded Rollout Refinement with fixed canonical chunks & Chan merging.
        const allCandidates = [...ctx.baseCandidates];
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
          // Adaptive anytime waves within timeBudgetMs (1s default): more cores => more waves & tighter CI.
          roundSchedule = [32, 64, 128, 256, 512, 1024];
        }

        const stride = rollout.CHUNK_STAT_STRIDE;
        let offset = 0;
        let latestRefinedMsg = null;

        for (let rIdx = 0; rIdx < roundSchedule.length; rIdx++) {
          if (destroyed || myGen !== generation) return;
          if (rIdx > 0 && Date.now() - t0 >= timeBudgetMs) break;

          const targetN = roundSchedule[rIdx];
          if (targetN <= offset) continue;

          const roundParticles = targetN - offset;
          const chunkSize =
            explicitChunkSize || Math.max(4, Math.ceil(roundParticles / (Math.max(1, getPoolTargetSize()) * 4)));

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

          // Canonical ascending chunk order merge via exact Chan formula => bit-identical across 1/4/all cores!
          chunkResults.sort((a, b) => a.chunkIndex - b.chunkIndex);
          for (const res of chunkResults) {
            const statsView = new Float64Array(res.statsBuffer);
            const valsView = new Float64Array(res.valuesBuffer);
            const pStart = res.particleStart;
            const pCount = res.particleCount;
            for (let aIdx = 0; aIdx < active.length; aIdx++) {
              const cand = active[aIdx];
              const off = aIdx * stride;
              const cn = statsView[off + 0];
              if (cn > 0) {
                cand.chan = rollout.mergeChanMoments(cand.chan, {
                  n: cn,
                  mean: statsView[off + 1],
                  m2: statsView[off + 2]
                });
                cand.sumShrouds += statsView[off + 3];
                cand.sumTreasures += statsView[off + 4];
                cand.sumExits += statsView[off + 5];
                cand.sumSeconds += statsView[off + 6];
              }
              const vBase = aIdx * pCount;
              for (let k = 0; k < pCount; k++) {
                cand.values[pStart + k] = valsView[vBase + k];
              }
            }
          }

          offset = targetN;
          for (const cand of active) {
            cand.stats = rollout.finalizeChanMoments(cand.chan);
            const nS = cand.chan.n || 1;
            cand.avgShrouds = cand.sumShrouds / nS;
            cand.avgTreasures = cand.sumTreasures / nS;
            cand.exitRate = cand.sumExits / nS;
            cand.avgSeconds = cand.sumSeconds / nS;
          }

          active.sort(compareRankedCandidates);

          // Prepare ranked summary & emit anytime refined update.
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
            for (let i = 0; i < m; i++) {
              const vb = evalEntry.values[i];
              const vn = bestNonBeacon.values[i];
              if (!Number.isFinite(vb) || !Number.isFinite(vn)) continue;
              const d = vb - vn;
              acc = rollout.mergeChanMoments(acc, { n: 1, mean: d, m2: 0 });
            }
            const diffStats = rollout.finalizeChanMoments(acc);
            return {
              ...b,
              refinedNetVoi: diffStats.mean,
              refinedVoi: diffStats.mean + vp.beaconUnitCost,
              ciLow: diffStats.ciLow,
              ciHigh: diffStats.ciHigh,
              shroudsSaved: bestNonBeacon.avgShrouds - evalEntry.avgShrouds
            };
          });

          const bestAction = best ? best.action : { type: "stop" };
          const refBeaconAdvice = localKernel.buildBeaconAdvice(
            bestAction,
            refinedBeaconVoi,
            maxBeacons,
            size,
            vp,
            obs,
            ctx.belief
          );
          const refBeacon = refBeaconAdvice.recommended ? refBeaconAdvice.centers[0] : null;
          const rows = localKernel.buildComparisonRows(obs, built, steinerRes, vp, null, plans);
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
            nextActionLabel: localKernel.formatActionLabel(bestAction, size),
            secondAction: second ? second.action : null,
            secondActionLabel: second ? localKernel.formatActionLabel(second.action, size) : null,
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

          // Successive Halving between waves.
          if (active.length > 2 && rIdx < roundSchedule.length - 1) {
            const keep = Math.max(2, Math.ceil(active.length / 2));
            const leaderLow = active[0].stats.ciLow;
            active = active.filter((c, idx) => idx < keep || c.stats.ciHigh >= leaderLow);
            if (active.length > keep + 2) active = active.slice(0, keep + 2);
          }

          // Emit intermediate wave result only if more waves remain and caller wants updates, or final after loop.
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
          if (!destroyed) scheduleIdleRelease(idleReleaseMs);
        }
      }
    }

    function cancelStaleWorkers() {
      if (pool.length === 0) return;
      const err = new Error("收益规划任务已取消");
      const survivors = [];
      for (const slot of pool) {
        if (slot.busy || slot.pending.size > 0) {
          rejectSlotPending(slot, err);
          slot.busy = false;
          try {
            slot.worker?.terminate?.();
          } catch {
            /* Ignore termination error. */
          }
        } else {
          slot.index = survivors.length;
          survivors.push(slot);
        }
      }
      pool = survivors;
    }

    function plan(payload, callbacks = {}) {
      if (destroyed) return -1;
      cancelIdleRelease();
      generation += 1;
      const myGen = generation;
      if (running) cancelStaleWorkers();
      if (inlineTimer !== null) {
        clearTimeout(inlineTimer);
        inlineTimer = null;
      }
      const req = { ...payload, type: "plan", generation: myGen };
      inlineTimer = setTimeout(() => {
        inlineTimer = null;
        if (destroyed || myGen !== generation) return;
        void executePlanAsync(req, myGen, callbacks);
      }, 0);
      return myGen;
    }

    function cancel() {
      generation += 1;
      const wasRunning = running;
      running = false;
      stopMonitor();
      scheduler.setGainPlannerActive(false);
      if (wasRunning) cancelStaleWorkers();
      if (inlineTimer !== null) {
        clearTimeout(inlineTimer);
        inlineTimer = null;
      }
    }

    function setPanelActive(active) {
      if (active) cancelIdleRelease();
      else {
        cancel();
        scheduleIdleRelease(idleReleaseMs);
      }
    }

    function destroy() {
      destroyed = true;
      cancel();
      disposePool();
    }

    return {
      plan,
      cancel,
      destroy,
      setPanelActive,
      scheduleIdleRelease,
      getGeneration: () => generation,
      getPoolSize: () => getPoolTargetSize(),
      getActiveWorkerCount: () => pool.length,
      getConcurrencyMode: () => concurrencyMode,
      setConcurrencyMode,
      observeResponsiveness,
      getBackoffs: () => backoffs
    };
  }

  return {
    CONCURRENCY_KEY,
    DEFAULT_IDLE_RELEASE_MS,
    DEFAULT_TIME_BUDGET_MS,
    DEFAULT_CHUNK_SIZE,
    scheduler,
    resolvePoolSize,
    createHost,
    createComputationKernel,
    buildWorkerBlobSource
  };
});
