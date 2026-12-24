// Pure RoutePlan adapter, gain-strategy execution ordering, floor strategy resolution, and v1->v2 migration.
(function (root, factory) {
  const api = factory(typeof module === "object" && module.exports ? require("../core.js") : root.MwiLabyrinthCore);
  api.__factory = factory;
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MwiLabyrinthRoutePlan = api;
})(globalThis, function (core) {
  "use strict";

  const STRATEGIES = Object.freeze({
    OFF: "off",
    SPEED: "speed",
    GAIN: "gain"
  });

  const DEFAULT_QUEUE_CAP = 7;

  function isValidStrategy(value) {
    return value === STRATEGIES.OFF || value === STRATEGIES.SPEED || value === STRATEGIES.GAIN;
  }

  function formatCoord(id, size) {
    return `(${id % size},${Math.floor(id / size)})`;
  }

  // Design §4.1: four rules determining the effective strategy for the current floor.
  function resolveFloorStrategy({ automatic = true, stopBeforeFloor = null, floor = null, override = null } = {}) {
    if (isValidStrategy(override)) return override;
    if (!automatic) return STRATEGIES.OFF;
    if (
      stopBeforeFloor === null ||
      stopBeforeFloor === undefined ||
      (Number.isSafeInteger(floor) && floor > 0 && floor < stopBeforeFloor)
    ) {
      return STRATEGIES.SPEED;
    }
    return STRATEGIES.OFF;
  }

  // Design §6: migrate route-display:v1 ({ automatic, override: { key, value: boolean } }) -> v2 ("off"|"speed"|"gain").
  function migrateRouteDisplayStorage(rawV2, rawV1) {
    const parseObj = (raw) => {
      if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw;
      if (typeof raw !== "string" || !raw.trim()) return null;
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
      } catch {
        return null;
      }
    };

    const v2 = parseObj(rawV2);
    if (v2) {
      const automatic = typeof v2.automatic === "boolean" ? v2.automatic : true;
      const ov = v2.override;
      const override =
        ov && typeof ov === "object" && typeof ov.key === "string" && isValidStrategy(ov.value)
          ? { key: ov.key, value: ov.value }
          : null;
      return { automatic, override, migratedFromV1: false };
    }

    const v1 = parseObj(rawV1);
    if (v1) {
      const automatic = typeof v1.automatic === "boolean" ? v1.automatic : true;
      const ov = v1.override;
      let override = null;
      if (ov && typeof ov === "object" && typeof ov.key === "string" && typeof ov.value === "boolean") {
        override = { key: ov.key, value: ov.value ? STRATEGIES.SPEED : STRATEGIES.OFF };
      }
      return { automatic, override, migratedFromV1: true };
    }

    return { automatic: true, override: null, migratedFromV1: false };
  }

  // Check if any known unclaimed treasure requires passing a red room (unreachable on shroud-free graph).
  function hasShroudBlockedKnownTreasure(map, speedResult, treasureRemaining) {
    if (!map || !Array.isArray(map.cells)) return false;
    const rem = Number.isInteger(treasureRemaining) ? treasureRemaining : null;
    if (rem !== null && rem <= 0) return false;

    const unclaimedTreasures = [];
    for (let id = 0; id < map.cells.length; id++) {
      const c = map.cells[id];
      if (c && c.type === "treasure" && c.revealed && !c.visited) unclaimedTreasures.push(id);
    }
    if (unclaimedTreasures.length === 0) return false;

    // Fast path: if all unclaimed treasures are reachable without shroud in speedResult, none is blocked.
    const freeReachable = new Set();
    for (const tr of speedResult?.treasures || []) {
      if (Number.isInteger(tr?.target)) freeReachable.add(tr.target);
    }
    if (speedResult?.main && !(speedResult.main.forceCount > 0)) {
      for (const id of speedResult.main.path || []) freeReachable.add(id);
    }

    // BFS on full shroud-free graph (passable !== false) from planningOrigins to distinguish
    // genuinely red-blocked treasures from those merely behind unrevealed cells.
    const board = core.normalize(map);
    const { sources, planned } = core.planningOrigins(board, map.queue);
    const reachableNoShroud = new Set(sources);
    const bfs = [...sources];
    for (let i = 0; i < bfs.length; i++) {
      for (const nb of core.neighbors(bfs[i], board.size)) {
        if (!reachableNoShroud.has(nb) && board.cells[nb].passable !== false) {
          reachableNoShroud.add(nb);
          bfs.push(nb);
        }
      }
    }

    for (const tid of unclaimedTreasures) {
      if (planned.has(tid) || freeReachable.has(tid)) continue;
      if (!reachableNoShroud.has(tid)) return true;
    }
    return false;
  }

  // Design §4.1: conditions to display the non-intrusive "建议收益规划" hint (never auto-enables).
  function shouldSuggestGainStrategy({
    strategy = STRATEGIES.OFF,
    speedResult = null,
    map = null,
    treasureRemaining = null,
    roomEvaluations = null
  } = {}) {
    if (strategy === STRATEGIES.GAIN) return { suggest: false, reasons: [] };

    const reasons = [];

    // 1. Speed engine cannot find a shroud-free route (forceStatus non-empty).
    if (typeof speedResult?.forceStatus === "string" && speedResult.forceStatus.length > 0) {
      reasons.push("force_required");
    }

    // 2. Remaining treasures > 0 and at least one known unclaimed treasure requires a shroud.
    if (hasShroudBlockedKnownTreasure(map, speedResult, treasureRemaining)) {
      reasons.push("treasure_needs_shroud");
    }

    // 3. More than half of evaluated visible unvisited challenge rooms are grindable or need a shroud.
    if (roomEvaluations && map?.cells) {
      const getEval =
        roomEvaluations instanceof Map
          ? (id, x, y) => roomEvaluations.get(id) ?? roomEvaluations.get(`${x},${y}`) ?? null
          : (id, x, y) => roomEvaluations[id] ?? roomEvaluations[`${x},${y}`] ?? null;
      let totalEvaluated = 0;
      let hardCount = 0;
      const size = map.size;
      for (let id = 0; id < map.cells.length; id++) {
        const c = map.cells[id];
        if (!c || c.type !== "challenge" || !c.revealed || c.visited) continue;
        const ev = getEval(id, id % size, Math.floor(id / size));
        if (!ev) continue;
        const p = Number(ev.p ?? ev.winRate);
        if (!Number.isFinite(p)) continue;
        totalEvaluated += 1;
        const queueable = ev.queueable !== false;
        if (!queueable || p < 0.9) hardCount += 1;
      }
      if (totalEvaluated > 0 && hardCount * 2 > totalEvaluated) {
        reasons.push("mostly_hard_rooms");
      }
    }

    return { suggest: reasons.length > 0, reasons };
  }

  // Design §5.3: derive numbered execution order from Steiner tree and segment by queue cap (3..7).
  // Priority: 1. adjacent positive-net treasure (dominance) -> 2. non-shroud toward exit -> 3. shroud -> 4. treasure branch.
  // When prioritizeExitForTorch is true (tight torch budget), exit spine takes precedence over side treasures to lock descent first.
  function deriveGainExecutionOrder({
    size,
    rootIds = [0],
    clearCells = [],
    shroudCells = [],
    cells = [],
    terminals = [],
    selectedTerminals = [],
    exitId = size * size - 1,
    queueCap = DEFAULT_QUEUE_CAP,
    prioritizeExitForTorch = false
  } = {}) {
    const cap = Math.max(3, Math.min(7, Math.floor(Number(queueCap) || DEFAULT_QUEUE_CAP)));
    const rootSet = new Set(rootIds && rootIds.length ? rootIds : [0]);
    const shroudSet = new Set((shroudCells || []).filter((id) => !rootSet.has(id) && !cells[id]?.cleared));
    const clearSet = new Set(
      (clearCells || []).filter((id) => !rootSet.has(id) && !shroudSet.has(id) && !cells[id]?.cleared)
    );
    const remaining = new Set([...clearSet, ...shroudSet]);

    if (remaining.size === 0) {
      return { steps: [], segments: [], firstBatchEnd: 0, queueCap: cap };
    }

    // Flood-fill helper absorbing any adjacent already-cleared islands.
    const reached = new Set(rootSet);
    const expandCleared = (seedList) => {
      const q = [...seedList];
      for (let i = 0; i < q.length; i++) {
        for (const nb of core.neighbors(q[i], size)) {
          if (!reached.has(nb) && cells[nb]?.cleared) {
            reached.add(nb);
            q.push(nb);
          }
        }
      }
    };
    expandCleared(rootSet);

    const positiveTreasureSet = new Set();
    const termList = selectedTerminals.length ? selectedTerminals : terminals;
    for (const t of termList) {
      if (t && t.kind === "treasure" && Number(t.prize) > 0 && remaining.has(t.id)) {
        positiveTreasureSet.add(t.id);
      }
    }

    // Subgraph of planned cells + reached + cleared islands to identify cells heading toward exit.
    const subgraph = new Set([...remaining, ...reached]);
    for (let id = 0; id < cells.length; id++) {
      if (cells[id]?.cleared) subgraph.add(id);
    }

    const distToExit = new Map();
    const exitOnTree = remaining.has(exitId) || termList.some((t) => t?.id === exitId);
    if (exitOnTree && subgraph.has(exitId)) {
      distToExit.set(exitId, 0);
      const q = [exitId];
      for (let i = 0; i < q.length; i++) {
        const u = q[i];
        const du = distToExit.get(u);
        for (const nb of core.neighbors(u, size)) {
          if (subgraph.has(nb) && !distToExit.has(nb)) {
            distToExit.set(nb, du + 1);
            q.push(nb);
          }
        }
      }
    }

    // Shortest-path cells from reached to exit inside the Steiner tree form the exit spine.
    const exitPathSet = new Set();
    if (distToExit.size > 0) {
      const distFromRoot = new Map();
      const q = [];
      for (const id of reached) {
        distFromRoot.set(id, 0);
        q.push(id);
      }
      for (let i = 0; i < q.length; i++) {
        const u = q[i];
        const du = distFromRoot.get(u);
        for (const nb of core.neighbors(u, size)) {
          if (subgraph.has(nb) && !distFromRoot.has(nb)) {
            distFromRoot.set(nb, du + 1);
            q.push(nb);
          }
        }
      }
      const rootToExit = distFromRoot.get(exitId);
      if (Number.isFinite(rootToExit)) {
        for (const id of remaining) {
          const dFrom = distFromRoot.get(id);
          const dTo = distToExit.get(id);
          if (Number.isFinite(dFrom) && Number.isFinite(dTo) && dFrom + dTo === rootToExit) {
            exitPathSet.add(id);
          }
        }
      }
    }

    const isAdjToReached = (id) => core.neighbors(id, size).some((nb) => reached.has(nb));
    const steps = [];

    while (remaining.size > 0) {
      const candidates = [];
      for (const id of remaining) {
        const isShroud = shroudSet.has(id);
        const adj = isAdjToReached(id);
        if (!isShroud && !adj) continue;
        let tier;
        let phase;
        if (prioritizeExitForTorch && exitPathSet.has(id)) {
          tier = isShroud ? 2.5 : 1;
          phase = isShroud ? "shroud" : "exit";
        } else if (!isShroud && positiveTreasureSet.has(id)) {
          tier = prioritizeExitForTorch ? 2 : 1;
          phase = "dominance";
        } else if (!isShroud && exitPathSet.has(id)) {
          tier = 2;
          phase = "exit";
        } else if (isShroud) {
          tier = exitPathSet.has(id) ? 3 : 3.5;
          phase = "shroud";
        } else {
          tier = 4;
          phase = "treasure";
        }
        const dExit = distToExit.has(id)
          ? distToExit.get(id)
          : Math.abs((exitId % size) - (id % size)) + Math.abs(Math.floor(exitId / size) - Math.floor(id / size));
        candidates.push({ id, isShroud, adj, tier, phase, dExit });
      }

      if (candidates.length === 0) {
        // Fallback if a disconnected non-shroud node remains: pick smallest id so every node is ordered.
        const fallbackId = Math.min(...remaining);
        candidates.push({
          id: fallbackId,
          isShroud: shroudSet.has(fallbackId),
          adj: false,
          tier: 5,
          phase: "treasure",
          dExit: 0
        });
      }

      candidates.sort((a, b) => {
        if (a.tier !== b.tier) return a.tier - b.tier;
        if (a.isShroud && b.isShroud && a.adj !== b.adj) return a.adj ? -1 : 1;
        if (a.dExit !== b.dExit) return a.dExit - b.dExit;
        return a.id - b.id;
      });

      const chosen = candidates[0];
      remaining.delete(chosen.id);
      reached.add(chosen.id);
      expandCleared([chosen.id]);

      const cellInfo = cells[chosen.id] || {};
      const isUnknown = Boolean(cellInfo.unknown);
      steps.push({
        id: chosen.id,
        order: steps.length + 1,
        action: chosen.isShroud ? "shroud" : "clear",
        certainty: isUnknown ? "branch" : "known",
        known: !isUnknown,
        phase: chosen.phase
      });
    }

    let leadClear = 0;
    while (leadClear < steps.length && steps[leadClear].action === "clear") leadClear++;
    const firstBatchEnd = Math.min(leadClear, cap);

    const segments = [];
    for (let start = 1; start <= steps.length; start += cap) {
      segments.push({ start, end: Math.min(steps.length, start + cap - 1) });
    }

    return { steps, segments, firstBatchEnd, queueCap: cap };
  }

  // Adapt core.plan(map) result into unified RoutePlan (zero change to speed algorithm).
  function adaptSpeedResult(map, coreResult, beaconPlan = null) {
    const size = map?.size || 8;
    const route = coreResult?.main || coreResult?.breakthrough || null;
    const steps = [];

    if (route && Array.isArray(route.path)) {
      let number = 0;
      const seen = new Set();
      for (const id of route.path) {
        const cell = map.cells[id];
        const forced = Boolean(route.forcedRooms?.includes(id));
        if (!cell || id === route.source || cell.visited || (cell.entered && !forced) || seen.has(id)) continue;
        seen.add(id);
        if (!cell.entered) number++;
        const known = Boolean(cell.revealed && cell.passable === true);
        steps.push({
          id,
          order: cell.entered ? null : number,
          action: forced ? "shroud" : "clear",
          certainty: known ? "known" : "branch",
          known,
          entered: Boolean(cell.entered),
          forceChance: forced ? cell.forceChance : undefined
        });
      }
    }

    const treasures = (coreResult?.treasures || []).map((tr, index) => ({
      id: tr.target,
      included: index === 0,
      source: tr.source,
      path: tr.path,
      cost: tr.cost,
      marginalCost: tr.cost
    }));

    let next = null;
    if (steps.length > 0) {
      const first = steps[0];
      next = {
        type: first.action === "shroud" ? "shroud" : "enter",
        id: first.id,
        label:
          first.action === "shroud" ? `斗篷 ${formatCoord(first.id, size)}` : `下一格 ${formatCoord(first.id, size)}`
      };
    }

    const beacon = beaconPlan
      ? {
          centers: (beaconPlan.points || []).map((p) => ({
            id: p.id,
            x: p.id % size,
            y: Math.floor(p.id / size),
            added: p.added
          })),
          targets: beaconPlan.targets || [],
          total: beaconPlan.total || 0,
          recommended: (beaconPlan.points || []).length > 0
        }
      : null;

    return {
      strategy: STRATEGIES.SPEED,
      stage: "instant",
      steps,
      treasures,
      beacon,
      next,
      comparison: null,
      segments: null,
      meta: {
        forceStatus: coreResult?.forceStatus || "",
        forceCount: route?.forceCount || 0,
        forceSuccess: route?.forceSuccess ?? 1,
        availableShrouds: route?.availableShrouds ?? null,
        explorationOptimal: coreResult?.main ? coreResult.main.explorationOptimal : true,
        cost: route?.cost ?? null,
        hasRoute: Boolean(route),
        isBreakthroughOnly: !coreResult?.main && Boolean(coreResult?.breakthrough),
        source: route?.source ?? null,
        rawPath: Array.isArray(route?.path) ? route.path : []
      }
    };
  }

  // Adapt gain worker result into unified RoutePlan.
  function adaptGainResult(workerResult, options = {}) {
    if (!workerResult) return null;
    const size = Number(workerResult.size || options.size || 8);
    const ov = workerResult.overlay || {};
    const ordered = workerResult.orderedSteps
      ? {
          steps: workerResult.orderedSteps,
          segments: workerResult.segments || [],
          firstBatchEnd: workerResult.firstBatchEnd ?? 0,
          queueCap: workerResult.queueCap ?? DEFAULT_QUEUE_CAP
        }
      : deriveGainExecutionOrder({
          size,
          rootIds: workerResult.rootIds || [0],
          clearCells: ov.clearCells || [],
          shroudCells: ov.shroudCells || [],
          cells: options.cells || [],
          selectedTerminals: (ov.treasureCells || [])
            .filter((t) => t.included)
            .map((t) => ({ id: t.id, kind: "treasure", prize: t.prize })),
          queueCap: options.queueCap ?? DEFAULT_QUEUE_CAP
        });

    const branchSet = new Set(ov.branchCells || []);
    const steps = ordered.steps.map((s) => ({
      ...s,
      certainty: branchSet.has(s.id) || s.certainty === "branch" ? "branch" : "known",
      known: !(branchSet.has(s.id) || s.certainty === "branch")
    }));

    const treasures = (ov.treasureCells || []).map((t) => ({
      id: t.id,
      included: Boolean(t.included),
      marginalCost: t.marginalCost,
      marginalNet: t.marginalNet,
      value: t.prize,
      extraShrouds: t.extraShrouds || 0
    }));

    const beaconInfo = workerResult.beaconAdvice || null;
    const beacon = beaconInfo
      ? {
          centers: beaconInfo.centers || [],
          targets: beaconInfo.targets || [],
          total: (beaconInfo.targets || []).length,
          value: beaconInfo.value,
          netValue: beaconInfo.netValue,
          savedShrouds: beaconInfo.savedShrouds,
          recommended: Boolean(beaconInfo.recommended),
          maxBeacons: beaconInfo.maxBeacons
        }
      : Number.isInteger(ov.beaconCenter)
        ? {
            centers: [
              {
                id: ov.beaconCenter,
                x: ov.beaconCenter % size,
                y: Math.floor(ov.beaconCenter / size),
                added: (ov.beaconTargets || []).length
              }
            ],
            targets: ov.beaconTargets || [],
            total: (ov.beaconTargets || []).length,
            recommended: true
          }
        : null;

    const nextAction = workerResult.nextAction || null;
    const next = nextAction
      ? {
          type: nextAction.type,
          id: nextAction.id ?? null,
          label: workerResult.nextActionLabel || "等待",
          gain: workerResult.expectedGap || 0,
          mean: workerResult.bestMean,
          se: workerResult.bestSe,
          ciLow: workerResult.bestCiLow,
          ciHigh: workerResult.bestCiHigh
        }
      : null;

    return {
      strategy: STRATEGIES.GAIN,
      stage: workerResult.stage === "refined" ? "refined" : "coarse",
      steps,
      treasures,
      treasureLedger: workerResult.treasureLedger || [],
      plans: workerResult.plans || [],
      defaultPlanId: workerResult.defaultPlanId || "recommended",
      unknownStats: workerResult.unknownStats || null,
      torchSafety: workerResult.torchSafety || null,
      exitDiagnostic: workerResult.exitDiagnostic || null,
      lowWinWhiteRooms: workerResult.lowWinWhiteRooms || [],
      beacon,
      next,
      comparison: workerResult.comparisonRows || [],
      segments: {
        queueCap: ordered.queueCap,
        firstBatchEnd: ordered.firstBatchEnd,
        ranges: ordered.segments
      },
      meta: {
        ...(workerResult.meta || {}),
        elapsedMs: workerResult.elapsedMs || 0,
        particlesEvaluated: workerResult.particlesEvaluated || 0,
        mandatoryQueueIds: workerResult.mandatoryQueueIds || [],
        generation: workerResult.generation
      }
    };
  }

  // Design §5.6 (fix G7): replace an established refined recommendation only if the new expected value
  // exceeds the current recommendation's upper confidence bound; map facts or queue changes always replace immediately.
  function shouldReplaceGainPlan(currentPlan, candidatePlan, { factsOrQueueChanged = false } = {}) {
    if (!candidatePlan) return false;
    if (!currentPlan || factsOrQueueChanged) return true;
    if (currentPlan.stage === "coarse" && candidatePlan.stage === "refined") return true;
    const curNext = currentPlan.next;
    const candNext = candidatePlan.next;
    if (!curNext || !candNext) return true;
    if (curNext.type === candNext.type && curNext.id === candNext.id) return true;
    if (currentPlan.stage !== "refined") return true;
    const candMean = Number(candNext.mean);
    const curCiHigh = Number(curNext.ciHigh);
    if (!Number.isFinite(candMean) || !Number.isFinite(curCiHigh)) return true;
    return candMean > curCiHigh;
  }

  return {
    STRATEGIES,
    DEFAULT_QUEUE_CAP,
    resolveFloorStrategy,
    migrateRouteDisplayStorage,
    shouldSuggestGainStrategy,
    shouldReplaceGainPlan,
    deriveGainExecutionOrder,
    adaptSpeedResult,
    adaptGainResult
  };
});
