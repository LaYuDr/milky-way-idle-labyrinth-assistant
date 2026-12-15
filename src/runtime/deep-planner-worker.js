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
      const fallbackWin = Number.isFinite(payload.defaultUnknownWinRate) ? payload.defaultUnknownWinRate : 0.35;

      return function evaluateRoom(room) {
        if (!room) return { winRate: 0, avgClearSeconds: 120, avgFailSeconds: 120, wouldSkip: true };
        if (Number.isInteger(room.id) && roomEvalById[room.id]) {
          return roomEvalById[room.id];
        }
        const key = r.getRoomTypeKey(room);
        if (key && roomTypePriors[key]) {
          return roomTypePriors[key];
        }
        return {
          winRate: room.passable === true ? Math.max(0.85, fallbackWin) : room.passable === false ? 0.05 : fallbackWin,
          avgClearSeconds: 55,
          avgFailSeconds: 120,
          wouldSkip: room.passable === false
        };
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

    function buildComparisonRows(obs, built, stRes, vp, altManualRes) {
      const exitId = obs.size * obs.size - 1;
      const terms = stRes.terminals || [];
      const exitIdx = terms.findIndex((t) => t.id === exitId);
      const exitMask = exitIdx >= 0 ? 1 << exitIdx : 0;
      let allTreasureMask = exitMask;
      let knownTreasureCount = 0;
      for (let i = 0; i < terms.length; i++) {
        if (terms[i].kind === "treasure") {
          allTreasureMask |= 1 << i;
          knownTreasureCount++;
        }
      }

      const estimateSeconds = (cellsList) => {
        let sec = 0;
        for (const id of cellsList) {
          const info = built.problem.cells[id];
          if (info?.expectedSeconds && Number.isFinite(info.expectedSeconds)) sec += info.expectedSeconds;
          else sec += 25;
        }
        return sec;
      };

      const directExit = exitMask
        ? stRes.querySubset(exitMask, obs.shroudCount || 0)
        : { reachable: true, cost: 0, shroudsUsed: 0, netValue: 0 };
      const allTreasures = allTreasureMask ? stRes.querySubset(allTreasureMask, obs.shroudCount || 0) : directExit;
      const recTreasures = (stRes.selectedTerminals || []).filter((t) => t.kind === "treasure").length;
      const recHasExit =
        r.isRoomCleared(obs, obs.size - 1, obs.size - 1) ||
        (stRes.selectedTerminals || []).some((t) => t.id === exitId);

      const rows = [
        {
          id: "direct_exit",
          label: "直奔出口",
          expectedValue: directExit.reachable ? directExit.netValue : 0,
          expectedTreasures: 0,
          exitProb: directExit.reachable ? 1 : 0,
          expectedShrouds: directExit.reachable ? directExit.shroudsUsed : 0,
          expectedSeconds: directExit.reachable ? Math.max(15, (obs.size * 2 - 2) * 20) : 0,
          reachable: directExit.reachable
        },
        {
          id: "all_known_treasures",
          label: knownTreasureCount > 0 ? `全宝箱(${knownTreasureCount})` : "全部宝箱",
          expectedValue: allTreasures.reachable ? allTreasures.netValue : 0,
          expectedTreasures: allTreasures.reachable ? knownTreasureCount : 0,
          exitProb: allTreasures.reachable ? 1 : 0,
          expectedShrouds: allTreasures.reachable ? allTreasures.shroudsUsed : 0,
          expectedSeconds: allTreasures.reachable ? Math.max(20, (obs.size * 2 + knownTreasureCount * 2) * 20) : 0,
          reachable: allTreasures.reachable
        },
        {
          id: "recommended",
          label: "收益推荐",
          expectedValue: stRes.netValue,
          expectedTreasures: recTreasures,
          exitProb: recHasExit ? 1 : 0,
          expectedShrouds: stRes.shroudsUsed,
          expectedSeconds: estimateSeconds(stRes.clearCells || []),
          reachable: true
        }
      ];

      if (altManualRes) {
        const altTreasures = (altManualRes.selectedTerminals || []).filter((t) => t.kind === "treasure").length;
        rows.push({
          id: "manual_ignore_skip_hint",
          label: "开忽略跳过",
          title: "需在游戏中开启「手动路径忽略跳过阈值」",
          expectedValue: altManualRes.netValue,
          expectedTreasures: altTreasures,
          exitProb: (altManualRes.selectedTerminals || []).some((t) => t.id === exitId) ? 1 : 0,
          expectedShrouds: altManualRes.shroudsUsed,
          expectedSeconds: estimateSeconds(altManualRes.clearCells || []),
          reachable: true,
          requiresSetting: true
        });
      }

      return rows;
    }

    function buildBeaconAdvice(bestAction, beaconVoiList, maxBeacons, size, vp) {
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
      return {
        recommended: true,
        centers: [
          {
            id: chosen.id,
            x: chosen.id % size,
            y: Math.floor(chosen.id / size),
            added: (chosen.targets || []).length,
            targets: chosen.targets || [],
            voi: val,
            netVoi: netVal,
            savedShrouds: saved
          }
        ].slice(0, maxBeacons),
        targets: chosen.targets || [],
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
      const vp = vMod.buildPlannerValueParams(obs, { pricing, valueTable });
      const evalFn = makeRoomEvaluator(payload);
      const variants = r.normalizeVariants(payload.variants || obs.variants);
      const manualPathIgnoreSkip = Boolean(payload.manualPathIgnoreSkip);
      const maxBeacons =
        Number.isInteger(payload.maxBeacons) && payload.maxBeacons >= 0
          ? payload.maxBeacons
          : Math.max(0, Math.floor(Number(obs.beaconCount) || 0));

      const mixture =
        payload.mixture ||
        bMod.buildFloorMixture({
          floor: obs.currentFloor,
          variants,
          shroudItemHrid: obs.shroudItemHrid,
          manualPathIgnoreSkip,
          evaluateRoom: evalFn,
          challengeRewardValue: vp.challengeValue,
          torchUnitCost: vp.torchUnitCost,
          shroudUnitCost: vp.shroudUnitCost,
          lambdaTime: vp.lambdaTime
        });

      const params = {
        ...vp,
        variants,
        manualPathIgnoreSkip,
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
        mixture,
        torchUnitCost: vp.torchUnitCost,
        shroudUnitCost: vp.shroudUnitCost,
        treasureValue: vp.treasureValue,
        challengeRewardValue: vp.challengeValue,
        lambdaTime: vp.lambdaTime,
        shroudItemHrid: obs.shroudItemHrid,
        manualPathIgnoreSkip
      });

      return {
        generation: payload.generation,
        obs,
        vp,
        variants,
        manualPathIgnoreSkip,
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
      const { obs, vp, variants, manualPathIgnoreSkip, maxBeacons, params } = job;
      const size = obs.size;

      const coarse = roMod.decideAction(obs, { ...params, coarseOnly: true });
      const built = roMod.buildSteinerProblem(obs, coarse.belief, params);

      let altManualRes = null;
      if (!manualPathIgnoreSkip) {
        const hasGrindableRed = built.problem.cells.some((cell) => cell?.grindableIfManualIgnoreSkip);
        if (hasGrindableRed) {
          const altBuilt = roMod.buildSteinerProblem(obs, coarse.belief, { ...params, manualPathIgnoreSkip: true });
          const altSt = stMod.solveSteinerTree(altBuilt.problem);
          if (altSt.netValue > coarse.steiner.netValue + 0.5) altManualRes = altSt;
        }
      }

      const coarseBeaconAdvice = buildBeaconAdvice(coarse.bestAction, coarse.beaconVoi, maxBeacons, size, vp);
      const topBeacon = coarseBeaconAdvice.recommended ? coarseBeaconAdvice.centers[0] : null;
      const treasureCells = Object.values(coarse.steiner.terminalMarginals || {})
        .filter((m) => m.kind === "treasure")
        .map((m) => ({
          id: m.id,
          included: m.included,
          marginalCost: m.marginalCost,
          marginalNet: m.marginalNet,
          prize: m.prize,
          extraShrouds: m.extraShrouds || 0
        }));

      const queueCap = Math.max(3, Math.min(7, Math.floor(Number(payload.queueCap) || 7)));
      const orderedCoarse = rpMod.deriveGainExecutionOrder({
        size,
        rootIds: built.rootIds,
        clearCells: coarse.steiner.clearCells || [],
        shroudCells: coarse.steiner.shroudCells || [],
        cells: built.problem.cells,
        terminals: coarse.steiner.terminals || [],
        selectedTerminals: coarse.steiner.selectedTerminals || [],
        queueCap
      });
      const coarseBest = (coarse.candidates || [])[0];

      const coarseMsg = {
        generation: payload.generation,
        size,
        stage: "coarse",
        elapsedMs: Date.now() - t0,
        rootIds: built.rootIds,
        mandatoryQueueIds: built.mandatoryQueueIds || [],
        orderedSteps: orderedCoarse.steps,
        segments: orderedCoarse.segments,
        firstBatchEnd: orderedCoarse.firstBatchEnd,
        queueCap: orderedCoarse.queueCap,
        nextAction: coarse.bestAction,
        nextActionLabel: formatActionLabel(coarse.bestAction, size),
        secondAction: coarse.secondBestAction,
        secondActionLabel: coarse.secondBestAction ? formatActionLabel(coarse.secondBestAction, size) : null,
        expectedGap: coarse.expectedGap || 0,
        bestMean: coarseBest?.mean ?? coarse.steiner.netValue,
        bestSe: coarseBest?.se ?? 0,
        bestCiLow: coarseBest?.ciLow ?? coarse.steiner.netValue,
        bestCiHigh: coarseBest?.ciHigh ?? coarse.steiner.netValue,
        beaconAdvice: coarseBeaconAdvice,
        overlay: {
          clearCells: coarse.steiner.clearCells || [],
          shroudCells: coarse.steiner.shroudCells || [],
          beaconCenter: topBeacon ? topBeacon.id : null,
          beaconTargets: topBeacon ? topBeacon.targets : [],
          treasureCells,
          branchCells: (coarse.steiner.clearCells || []).filter((id) => built.problem.cells[id]?.unknown)
        },
        comparisonRows: buildComparisonRows(obs, built, coarse.steiner, vp, altManualRes),
        meta: {
          pricingMode: vp.pricingMode,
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

      if (payload.coarseOnly || coarse.stage === "dominance") return coarseMsg;

      const particleBudget = Math.max(16, Math.floor(Number(payload.particles) || 64));
      const refined = roMod.decideAction(obs, {
        ...params,
        particles: particleBudget,
        rounds: Array.isArray(payload.rounds) ? payload.rounds : [Math.min(32, particleBudget), particleBudget],
        maxCandidates: Math.max(6, Math.floor(Number(payload.maxCandidates) || 10)),
        timeBudgetMs: Number.isFinite(payload.timeBudgetMs) ? payload.timeBudgetMs : DEFAULT_TIME_BUDGET_MS
      });

      const refBeaconAdvice = buildBeaconAdvice(refined.bestAction, refined.beaconVoi, maxBeacons, size, vp);
      const refBeacon = refBeaconAdvice.recommended ? refBeaconAdvice.centers[0] : null;
      const bestCand = (refined.candidates || [])[0];
      const rows = buildComparisonRows(obs, built, refined.steiner, vp, altManualRes);
      if (bestCand && rows[2]) {
        rows[2].expectedValue = bestCand.mean;
        rows[2].expectedTreasures = bestCand.avgTreasures ?? rows[2].expectedTreasures;
        rows[2].exitProb = bestCand.exitRate ?? rows[2].exitProb;
        rows[2].expectedShrouds = bestCand.avgShrouds ?? rows[2].expectedShrouds;
        rows[2].expectedSeconds = bestCand.avgSeconds ?? rows[2].expectedSeconds;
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
      `const beliefMod = (${beliefMod.__factory.toString()})(rules);`,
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
        const { obs, vp, variants, manualPathIgnoreSkip, maxBeacons, params } = job;
        const size = obs.size;
        const seed = params.seed;
        const ctx = rollout.prepareDecisionContext(obs, params);
        const { built, steiner: steinerRes, dominance, screenedBeacons, baseCoarseVal } = ctx;

        if (destroyed || myGen !== generation) return;

        // Check grindable red room alternative when manualPathIgnoreSkip is OFF.
        let altManualRes = null;
        if (!manualPathIgnoreSkip) {
          const hasGrindableRed = built.problem.cells.some((cell) => cell?.grindableIfManualIgnoreSkip);
          if (hasGrindableRed) {
            const altBuilt = rollout.buildSteinerProblem(obs, ctx.belief, { ...params, manualPathIgnoreSkip: true });
            const altSt = steiner.solveSteinerTree(altBuilt.problem);
            if (altSt.netValue > steinerRes.netValue + 0.5) altManualRes = altSt;
          }
        }

        // Stage 1: Sharded coarse beacon VOI across the pool (target p95 <= 100ms).
        let coarseBeacons = [];
        const initPayload = {
          generation: myGen,
          obs: req.obs,
          roomEvalById: req.roomEvalById,
          roomTypePriors: req.roomTypePriors,
          defaultUnknownWinRate: req.defaultUnknownWinRate,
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

        const coarseBeaconAdvice = localKernel.buildBeaconAdvice(coarseBestAction, coarseBeacons, maxBeacons, size, vp);
        const topBeacon = coarseBeaconAdvice.recommended ? coarseBeaconAdvice.centers[0] : null;
        const treasureCells = Object.values(steinerRes.terminalMarginals || {})
          .filter((m) => m.kind === "treasure")
          .map((m) => ({
            id: m.id,
            included: m.included,
            marginalCost: m.marginalCost,
            marginalNet: m.marginalNet,
            prize: m.prize,
            extraShrouds: m.extraShrouds || 0
          }));

        const queueCap = Math.max(3, Math.min(7, Math.floor(Number(req.queueCap) || 7)));
        const orderedCoarse = routePlanMod.deriveGainExecutionOrder({
          size,
          rootIds: built.rootIds,
          clearCells: steinerRes.clearCells || [],
          shroudCells: steinerRes.shroudCells || [],
          cells: built.problem.cells,
          terminals: steinerRes.terminals || [],
          selectedTerminals: steinerRes.selectedTerminals || [],
          queueCap
        });

        const baseComparisonRows = localKernel.buildComparisonRows(obs, built, steinerRes, vp, altManualRes);
        const coarseMsg = {
          generation: myGen,
          size,
          stage: "coarse",
          elapsedMs: Date.now() - t0,
          poolSize: getPoolTargetSize(),
          rootIds: built.rootIds,
          mandatoryQueueIds: built.mandatoryQueueIds || [],
          orderedSteps: orderedCoarse.steps,
          segments: orderedCoarse.segments,
          firstBatchEnd: orderedCoarse.firstBatchEnd,
          queueCap: orderedCoarse.queueCap,
          nextAction: coarseBestAction,
          nextActionLabel: localKernel.formatActionLabel(coarseBestAction, size),
          secondAction: coarseSecondAction,
          secondActionLabel: coarseSecondAction ? localKernel.formatActionLabel(coarseSecondAction, size) : null,
          expectedGap: coarseGap,
          bestMean: steinerRes.netValue,
          bestSe: 0,
          bestCiLow: steinerRes.netValue,
          bestCiHigh: steinerRes.netValue,
          beaconAdvice: coarseBeaconAdvice,
          overlay: {
            clearCells: steinerRes.clearCells || [],
            shroudCells: steinerRes.shroudCells || [],
            beaconCenter: topBeacon ? topBeacon.id : null,
            beaconTargets: topBeacon ? topBeacon.targets : [],
            treasureCells,
            branchCells: (steinerRes.clearCells || []).filter((id) => built.problem.cells[id]?.unknown)
          },
          comparisonRows: baseComparisonRows,
          meta: {
            pricingMode: vp.pricingMode,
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

        if (req.coarseOnly || dominance) return;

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
          const refBeaconAdvice = localKernel.buildBeaconAdvice(bestAction, refinedBeaconVoi, maxBeacons, size, vp);
          const refBeacon = refBeaconAdvice.recommended ? refBeaconAdvice.centers[0] : null;
          const rows = localKernel.buildComparisonRows(obs, built, steinerRes, vp, altManualRes);
          if (best && rows[2]) {
            rows[2].expectedValue = best.stats.mean;
            rows[2].expectedTreasures = best.avgTreasures ?? rows[2].expectedTreasures;
            rows[2].exitProb = best.exitRate ?? rows[2].exitProb;
            rows[2].expectedShrouds = best.avgShrouds ?? rows[2].expectedShrouds;
            rows[2].expectedSeconds = best.avgSeconds ?? rows[2].expectedSeconds;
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
