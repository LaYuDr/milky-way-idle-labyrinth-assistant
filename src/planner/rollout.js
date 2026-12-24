// Layer-B planner: CRN Rollout, Successive Halving (anytime), and Beacon/Shroud Value of Information (VOI).
(function (root, factory) {
  const api = factory(
    typeof module === "object" && module.exports ? require("../core.js") : root.MwiLabyrinthCore,
    typeof module === "object" && module.exports ? require("./rules.js") : root.MwiLabyrinthRules,
    typeof module === "object" && module.exports ? require("./steiner.js") : root.MwiLabyrinthSteiner,
    typeof module === "object" && module.exports ? require("./belief.js") : root.MwiLabyrinthBelief
  );
  api.__factory = factory;
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MwiLabyrinthRollout = api;
})(globalThis, function (core, rules, steiner, beliefMod) {
  "use strict";

  const {
    ROOM_TYPE,
    ROOM_DURATION_SECONDS,
    TRAVEL_SECONDS,
    INITIAL_TRAVEL_SECONDS,
    getConnectedClearedRoomSet,
    isRoomVisible,
    isRoomCleared,
    isAdjacentToSet,
    isValidShroudTarget,
    getShroudSuccessRate,
    getBeaconRevealRooms,
    getTorchPreserveRate,
    wouldRoomBeSkipped,
    normalizeVariants,
    hashStream
  } = rules;

  function cloneObs(obs) {
    return {
      isActive: obs.isActive !== false,
      currentFloor: obs.currentFloor,
      size: obs.size,
      treasureTotal: obs.treasureTotal,
      treasureRemaining: obs.treasureRemaining,
      torchItemHrid: obs.torchItemHrid || "/items/expert_torch",
      torchCount: obs.torchCount ?? 0,
      shroudItemHrid: obs.shroudItemHrid || "/items/expert_shroud",
      shroudCount: obs.shroudCount ?? 0,
      beaconItemHrid: obs.beaconItemHrid || "/items/expert_beacon",
      beaconCount: obs.beaconCount ?? 0,
      hasMovedOnFloor: Boolean(obs.hasMovedOnFloor),
      queue: Array.isArray(obs.queue) ? [...obs.queue] : [],
      variants: obs.variants ? { ...obs.variants } : undefined,
      roomData: obs.roomData.map((row) => row.map((cell) => (cell && Object.keys(cell).length ? { ...cell } : {})))
    };
  }

  // Share core.planningOrigins as the single source of truth for connected cleared + valid native queue (fix G1).
  function resolveQueueOrigins(obs, vp) {
    const size = obs.size;
    const n = size * size;
    const exitId = n - 1;
    const cells = new Array(n);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const id = y * size + x;
        const room = obs.roomData[y][x];
        const visible = id === 0 || isRoomVisible(obs, x, y);
        const visited = id === 0 || Boolean(room?.isCleared);
        const type =
          id === 0
            ? "start"
            : id === exitId
              ? "exit"
              : !visible
                ? "unknown"
                : room?.roomType === ROOM_TYPE.TREASURE
                  ? "treasure"
                  : "challenge";
        let passable;
        if (visited || type === "start" || type === "exit" || type === "treasure") passable = true;
        else if (!visible) passable = null;
        else if (room?.passable === false) passable = false;
        else if (room?.passable === true) passable = true;
        else {
          const ev = typeof vp.evaluateRoom === "function" ? vp.evaluateRoom(room) : null;
          const skipped =
            typeof ev?.wouldSkip === "boolean"
              ? ev.wouldSkip
              : vp.skipContext
                ? wouldRoomBeSkipped(room, vp.skipContext)
                : false;
          passable = vp.manualPathIgnoreSkip || !skipped;
        }
        cells[id] = {
          type,
          revealed: visible,
          visited,
          entered: visited || (room?.entryCount || 0) > 0,
          passable
        };
      }
    }
    const { sources, planned } = core.planningOrigins({ size, cells }, obs.queue);
    const plannedQueue = [...planned];
    const mandatoryQueueIds = plannedQueue.filter((id) => !cells[id].visited);
    // Contract connected cleared region + valid native queue (+ absorbed cleared islands) as Steiner root.
    // Without pending queue, unqueued adjacent white rooms remain paid cells rather than free roots.
    const rootIds = mandatoryQueueIds.length > 0 ? sources : sources.filter((id) => cells[id].visited);
    return {
      sources,
      plannedQueue,
      mandatoryQueueIds,
      rootIds: rootIds.length > 0 ? rootIds : [0]
    };
  }

  function defaultRewardValues(floor) {
    // Default token-equivalent values (aligned with official live v1.20261223.0 formulas; Phase 6 values.js overrides with full pricing).
    const f = Math.max(1, Math.floor(Number(floor) || 1));
    const boxEq = 20;
    const chestEq = 40;
    const exitTokens = 5 * f + (f >= 6 ? (5 * (f - 5) * (f - 4)) / 2 : 0);
    const exitRefinementChests = f >= 6 ? 1 + (f - 6) / 5 : 0;
    return {
      challenge: Math.min(f * 0.05, 0.5) + Math.min(f * 0.01, 0.1) * boxEq,
      treasure: Math.min(f, 10) + Math.min(f * 0.05, 0.5) * 2 * boxEq,
      exit: exitTokens + (f >= 4 ? (f - 3) * boxEq : 0) + exitRefinementChests * chestEq
    };
  }

  function resolveValueParams(obs, params = {}) {
    const floor = Math.max(1, Math.floor(Number(obs?.currentFloor) || 1));
    const variants = normalizeVariants(params.variants || obs?.variants);
    const defaults = defaultRewardValues(floor);
    const torchPreserve = getTorchPreserveRate(obs?.torchItemHrid || "/items/expert_torch");
    const torchExpectedConsume = 1 - torchPreserve;
    const torchShadow = Number.isFinite(params.torchShadowPrice) ? params.torchShadowPrice : 0.4;
    const torchDirect = Number.isFinite(params.torchDirectCost) ? params.torchDirectCost : 0;
    const torchUnitCost = torchExpectedConsume * (torchDirect + torchShadow);

    const shroudShadow = Number.isFinite(params.shroudShadowPrice) ? params.shroudShadowPrice : 12;
    const shroudDirect = Number.isFinite(params.shroudDirectCost) ? params.shroudDirectCost : 0;
    const shroudUnitCost = shroudDirect + shroudShadow;

    const beaconShadow = Number.isFinite(params.beaconShadowPrice) ? params.beaconShadowPrice : 4;
    const beaconDirect = Number.isFinite(params.beaconDirectCost) ? params.beaconDirectCost : 0;
    const beaconUnitCost = beaconDirect + beaconShadow;

    return {
      floor,
      variants,
      torchPreserve,
      torchExpectedConsume,
      torchUnitCost,
      shroudUnitCost,
      beaconUnitCost,
      torchDirect,
      shroudDirect,
      beaconDirect,
      lambdaTime: Math.max(0, Number(params.lambdaTime) || 0),
      strictRedRule: params.strictRedRule !== false,
      knownOnly: params.knownOnly !== false,
      manualPathIgnoreSkip: params.strictRedRule === false ? Boolean(params.manualPathIgnoreSkip) : false,
      challengeValue: Number.isFinite(params.challengeValue) ? params.challengeValue : defaults.challenge,
      treasureValue: Number.isFinite(params.treasureValue) ? params.treasureValue : defaults.treasure,
      exitValue: Number.isFinite(params.exitValue) ? params.exitValue : defaults.exit,
      continuationValue:
        typeof params.continuationValue === "function"
          ? params.continuationValue
          : (s, b, t) => s * shroudShadow + b * beaconShadow + t * torchShadow,
      evaluateRoom: params.evaluateRoom,
      skipContext: params.skipContext
    };
  }

  // Evaluate one visible cell for Layer-A Steiner DP.
  function evaluateVisibleCell(room, obs, vp, penalty = 0) {
    if (!room || Object.keys(room).length === 0) return null;
    if (room.isCleared || room.roomType === ROOM_TYPE.START) {
      return { cleared: true, fightCost: 0, shroudCost: Infinity, canShroud: false, needsTorch: false };
    }
    const needsTorch =
      (room.entryCount || 0) <= 0 &&
      !(room.roomType === ROOM_TYPE.TREASURE && !vp.variants.treasureConsumesTorch) &&
      !(room.roomType === ROOM_TYPE.DESCEND && !vp.variants.exitConsumesTorch);
    const hasTorch = !needsTorch || (obs.torchCount || 0) > 0;
    const tCost = needsTorch ? vp.torchUnitCost : 0;

    if (room.roomType === ROOM_TYPE.TREASURE || room.roomType === ROOM_TYPE.DESCEND) {
      return {
        cleared: false,
        fightCost: hasTorch ? tCost + vp.lambdaTime * TRAVEL_SECONDS + penalty : Infinity,
        shroudCost: Infinity,
        canShroud: false,
        needsTorch
      };
    }

    const ev = typeof vp.evaluateRoom === "function" ? vp.evaluateRoom(room) : null;
    const skipped =
      room.passable === false
        ? true
        : typeof ev?.wouldSkip === "boolean"
          ? ev.wouldSkip
          : vp.skipContext
            ? wouldRoomBeSkipped(room, vp.skipContext)
            : false;
    const hasExplicitEval = Boolean(ev && Number.isFinite(Number(ev.winRate)));
    const p = hasExplicitEval ? Math.min(1, Math.max(0, Number(ev.winRate))) : skipped ? 0 : 0.85;
    const zeroWinWhite = !skipped && hasExplicitEval && p <= 1e-4;
    const lowWinWhite = !skipped && hasExplicitEval && p > 1e-4 && p < 0.1;
    const ts = Number.isFinite(ev?.avgClearSeconds) ? ev.avgClearSeconds : 55;
    const tf = Number.isFinite(ev?.avgFailSeconds) ? ev.avgFailSeconds : ROOM_DURATION_SECONDS;
    const et = p > 0 ? (p * ts + (1 - p) * tf + TRAVEL_SECONDS) / p : Infinity;
    const queueable = (vp.strictRedRule ? !skipped : vp.manualPathIgnoreSkip || !skipped) && !zeroWinWhite && hasTorch;
    const sigma = getShroudSuccessRate(obs.shroudItemHrid, room.recommendedLevel, { strict: true }) || 0;
    const canShroud =
      sigma > 0 && (!vp.variants.shroudConsumesTorch || (obs.torchCount || 0) > 0 || (room.entryCount || 0) > 0);

    const cls = beliefMod.classifyRoom(
      { winRate: p, expectedTotalSeconds: et, shroudRate: sigma, queueable, rewardValue: vp.challengeValue },
      {
        lambdaTime: vp.lambdaTime,
        torchUnitCost: tCost,
        shroudUnitCost: vp.shroudUnitCost,
        shroudConsumesTorch: vp.variants.shroudConsumesTorch,
        strictRedRule: vp.strictRedRule
      }
    );

    // Tiny deterministic tie-breaker favoring higher win rate and shorter clear time at equal token cost.
    const stabilityTieBreak =
      queueable && hasExplicitEval && Number.isFinite(cls.fightCost)
        ? Math.min(0.08, (Math.min(et, 1800) / 1800) * 0.04 + (1 - p) * 0.04)
        : 0;

    const profitableSurplus =
      queueable && p > 0.05 && Number.isFinite(et) ? vp.challengeValue - (tCost + vp.lambdaTime * et) : -Infinity;

    return {
      cleared: false,
      unknown: false,
      fightCost: Number.isFinite(cls.fightCost) ? cls.fightCost + stabilityTieBreak + penalty : Infinity,
      shroudCost: canShroud && Number.isFinite(cls.shroudCost) ? cls.shroudCost + penalty : Infinity,
      shroudUse: sigma > 0 ? Math.max(1, Math.ceil(1 / sigma - 1e-9)) : 1,
      canShroud,
      needsTorch,
      category: cls.category,
      zeroWinWhite,
      lowWinWhite,
      grindableIfManualIgnoreSkip: cls.grindableIfManualIgnoreSkip,
      profitableSurplus: profitableSurplus > 0 ? profitableSurplus : 0,
      winRate: p,
      shroudRate: sigma,
      expectedSeconds: et
    };
  }

  // Fast 0-1 BFS on the visible-only graph to check whether exitId is reachable within maxShrouds.
  function checkKnownExitReachability(size, rootSet, cells, exitId, maxShrouds) {
    const n = size * size;
    if (rootSet.has(exitId) || cells[exitId]?.cleared) return { reachable: true, minShrouds: 0 };
    const dist = new Int32Array(n);
    dist.fill(1e9);
    const deque = [];
    for (const r of rootSet) {
      dist[r] = 0;
      deque.push(r);
    }
    let head = 0;
    while (head < deque.length) {
      const u = deque[head++];
      const du = dist[u];
      if (du > maxShrouds) continue;
      if (u === exitId) return { reachable: true, minShrouds: du };
      for (const nb of core.neighbors(u, size)) {
        const c = cells[nb];
        if (!c || c.unknown) continue;
        let stepShrouds = 1e9;
        if (c.cleared || Number.isFinite(c.fightCost)) stepShrouds = 0;
        else if (c.canShroud && Number.isFinite(c.shroudCost)) stepShrouds = c.shroudUse || 1;
        if (stepShrouds >= 1e9) continue;
        const nd = du + stepShrouds;
        if (nd <= maxShrouds && nd < dist[nb]) {
          dist[nb] = nd;
          if (stepShrouds === 0) {
            if (head > 0) deque[--head] = nb;
            else deque.unshift(nb);
          } else {
            deque.push(nb);
          }
        }
      }
    }
    return { reachable: dist[exitId] <= maxShrouds, minShrouds: dist[exitId] <= maxShrouds ? dist[exitId] : Infinity };
  }

  // Build Layer-A Steiner DP input from visible obs + belief.
  // By default (knownOnly=true), unknown cells are impassable (Infinity) so routes stay strictly inside revealed tiles.
  // Horizon valuation (extra.horizonValuation=true) uses unknown-cell red/passable expectations solely for VOI scoring.
  function buildSteinerProblem(obs, belief, params = {}, extra = {}) {
    const rawVp = resolveValueParams(obs, params);
    const knownOnly = extra.horizonValuation === true ? false : (extra.knownOnly ?? rawVp.knownOnly);
    const evalCache = extra.evalCache || new Map();
    const rawEval = rawVp.evaluateRoom;
    const vp =
      typeof rawEval === "function"
        ? {
            ...rawVp,
            evaluateRoom(room) {
              if (evalCache.has(room)) return evalCache.get(room);
              const res = rawEval(room);
              evalCache.set(room, res);
              return res;
            }
          }
        : rawVp;
    const size = obs.size;
    const n = size * size;
    const exitId = n - 1;
    const origins = extra.origins || resolveQueueOrigins(obs, vp);
    const rootSet = new Set(origins.rootIds);
    const penalties = extra.penalties || null;
    const cells = new Array(n);
    const terminals = [];
    const knownTreasures = [];
    const lowWinWhiteRooms = [];

    const hasTorch = (obs.torchCount || 0) > 0;
    const maxShrouds = Math.min(
      Math.max(0, Math.floor(obs.shroudCount || 0)),
      Number.isFinite(extra.maxShroudsCap) ? extra.maxShroudsCap : 30
    );

    // Precompute visible-neighbor degree for each unknown cell to distribute first-order opportunity gently without double counting.
    const unknownSet = new Set(belief?.unknownIds || []);
    const visibleDegForUnknown = new Uint8Array(n);
    if (knownOnly && unknownSet.size > 0) {
      for (const uid of unknownSet) {
        let deg = 0;
        for (const nb of core.neighbors(uid, size)) {
          if (nb !== 0 && nb !== exitId && !rootSet.has(nb) && isRoomVisible(obs, nb % size, Math.floor(nb / size))) {
            const r = obs.roomData[Math.floor(nb / size)][nb % size];
            if (r && !r.isCleared) deg++;
          }
        }
        visibleDegForUnknown[uid] = Math.max(1, deg);
      }
    }
    const netTreasureGain = Math.max(0, vp.treasureValue - (vp.variants.treasureConsumesTorch ? vp.torchUnitCost : 0));

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const id = y * size + x;
        const pen = penalties ? penalties[id] || 0 : 0;
        if (rootSet.has(id)) {
          cells[id] = { cleared: true, fightCost: 0, shroudCost: Infinity, canShroud: false, needsTorch: false };
          continue;
        }
        if (id === exitId) {
          const room = obs.roomData[y][x];
          const cleared = Boolean(room?.isCleared);
          const needsTorch = vp.variants.exitConsumesTorch && (room?.entryCount || 0) <= 0;
          cells[id] = {
            cleared,
            fightCost: cleared ? 0 : !needsTorch || hasTorch ? (needsTorch ? vp.torchUnitCost : 0) + pen : Infinity,
            shroudCost: Infinity,
            canShroud: false,
            needsTorch
          };
          if (!cleared) {
            const descendGain = Number.isFinite(params.descendBonus) ? params.descendBonus : 0;
            terminals.push({ id: exitId, prize: vp.exitValue + descendGain, kind: "exit" });
          }
          continue;
        }

        if (!isRoomVisible(obs, x, y)) {
          if (knownOnly) {
            cells[id] = {
              cleared: false,
              unknown: true,
              fightCost: Infinity,
              shroudCost: Infinity,
              shroudUse: 0,
              canShroud: false,
              needsTorch: true,
              expectedShrouds: 0
            };
            continue;
          }
          const tau = belief.treasureProbByCell[id];
          const ch = belief.mixture.challengePrior;
          const expectedCost = belief.expectedCellCost[id];
          const expectedShrouds = (1 - tau) * ch.expectedShrouds;
          const canTraverse = hasTorch || (obs.shroudCount || 0) > 0;
          cells[id] = {
            cleared: false,
            unknown: true,
            fightCost: canTraverse ? Math.max(0, expectedCost) + pen : Infinity,
            shroudCost: Infinity,
            shroudUse: 0,
            canShroud: false,
            needsTorch: true,
            expectedShrouds
          };
          continue;
        }

        const room = obs.roomData[y][x];
        const info = evaluateVisibleCell(room, obs, vp, pen);
        // Gentle non-negative opportunity preference on visible frontier cells so equal-shroud paths prefer revealing more unknowns.
        if (knownOnly && !info.cleared && unknownSet.size > 0) {
          let shareOpp = 0;
          for (const nb of core.neighbors(id, size)) {
            if (!unknownSet.has(nb)) continue;
            const tau = belief.treasureProbByCell[nb] || 0;
            const passP = belief.passableProbByCell[nb] || 0;
            shareOpp += (tau * netTreasureGain + 0.08 * passP) / visibleDegForUnknown[nb];
          }
          if (shareOpp > 0) {
            const discount = shareOpp * 0.35;
            if (Number.isFinite(info.fightCost) && info.fightCost > 0.01) {
              info.fightCost = Math.max(0.01, info.fightCost - Math.min(info.fightCost * 0.4, discount));
            }
            if (Number.isFinite(info.shroudCost) && info.shroudCost > 0.01) {
              info.shroudCost = Math.max(0.01, info.shroudCost - Math.min(info.shroudCost * 0.12, discount));
            }
          }
        }
        cells[id] = info;
        if (!info.cleared && (info.zeroWinWhite || info.lowWinWhite)) {
          lowWinWhiteRooms.push({
            id,
            x,
            y,
            winRate: info.winRate,
            expectedSeconds: info.expectedSeconds,
            zeroWin: Boolean(info.zeroWinWhite)
          });
        }
        if (room.roomType === ROOM_TYPE.TREASURE && !room.isCleared) {
          terminals.push({ id, prize: vp.treasureValue, kind: "treasure" });
          knownTreasures.push({ id, prize: vp.treasureValue });
        } else if (info.profitableSurplus > Math.max(1.5, vp.torchUnitCost * 3)) {
          terminals.push({ id, prize: info.profitableSurplus, kind: "profitable_challenge" });
        }
      }
    }

    const exitCleared = isRoomCleared(obs, size - 1, size - 1);
    const exitReach = knownOnly
      ? checkKnownExitReachability(size, rootSet, cells, exitId, maxShrouds)
      : { reachable: true, minShrouds: 0 };
    const exitReachUnbounded =
      knownOnly && !exitReach.reachable && !exitCleared
        ? checkKnownExitReachability(size, rootSet, cells, exitId, 30)
        : exitReach;
    const exitStatus = exitCleared
      ? "cleared"
      : exitReach.reachable
        ? "reachable"
        : exitReachUnbounded.reachable
          ? "shroud_shortage"
          : "fog_disconnected";

    // When revealed tiles do not yet connect to exit (fog_disconnected), add top visible frontier cells (adjacent to unknowns)
    // as opportunity terminals so the planner advances through revealed tiles toward unknowns/exit without blind-stepping fog.
    // When exitStatus === "shroud_shortage", keep Steiner focused on stop-loss known treasure harvesting within available shrouds.
    if (knownOnly && exitStatus === "fog_disconnected" && unknownSet.size > 0 && extra.addFrontierTerminals !== false) {
      const existingTermIds = new Set(terminals.map((t) => t.id));
      const frontierCands = [];
      const exitX = size - 1;
      const exitY = size - 1;
      const maxDist = Math.max(1, exitX + exitY);
      for (let id = 1; id < exitId; id++) {
        if (rootSet.has(id) || existingTermIds.has(id)) continue;
        const c = cells[id];
        if (!c || c.unknown || c.cleared) continue;
        if (!Number.isFinite(c.fightCost) && !(c.canShroud && Number.isFinite(c.shroudCost))) continue;
        const revUnknowns = core.neighbors(id, size).filter((nb) => unknownSet.has(nb));
        if (revUnknowns.length === 0) continue;
        const opp = beliefMod.evaluateRouteOpportunity(obs, belief, [id], {
          treasureValue: vp.treasureValue,
          torchUnitCost: vp.torchUnitCost
        });
        // Bridge value toward exit weighted by unknown passable rate.
        let bridgeScore = 0;
        for (const u of revUnknowns) {
          const ux = u % size;
          const uy = Math.floor(u / size);
          const progress = 1 - (Math.abs(exitX - ux) + Math.abs(exitY - uy)) / maxDist;
          const passP = belief.passableProbByCell[u] || 0;
          bridgeScore += (0.6 + 1.2 * Math.max(0, progress)) * (0.25 + 0.75 * passP);
        }
        const prize = opp.totalOpportunityValue + bridgeScore;
        if (prize > 0.25) {
          frontierCands.push({ id, prize, kind: "frontier", freePass: Number.isFinite(c.fightCost) });
        }
      }
      frontierCands.sort((a, b) => Number(b.freePass) - Number(a.freePass) || b.prize - a.prize || a.id - b.id);
      const maxFrontier = Math.min(3, frontierCands.length);
      for (let i = 0; i < maxFrontier; i++) {
        terminals.push({ id: frontierCands[i].id, prize: frontierCands[i].prize, kind: "frontier" });
      }
    }

    if (Array.isArray(extra.probeTerminals)) {
      for (const pt of extra.probeTerminals) terminals.push(pt);
    }

    const maxTerminals = Math.max(
      1,
      Math.min(steiner.MAX_TERMINALS, Math.floor(Number(extra.maxTerminals ?? params.maxTerminals ?? 8)))
    );
    const terminalsTruncated = terminals.length > maxTerminals;
    if (terminalsTruncated) {
      terminals.sort((a, b) => {
        const prio = (k) => (k === "exit" ? 4 : k === "treasure" ? 3 : k === "frontier" ? 2 : 1);
        return prio(b.kind) - prio(a.kind) || b.prize - a.prize || a.id - b.id;
      });
      terminals.length = maxTerminals;
    }

    return {
      vp,
      knownOnly,
      exitStatus,
      exitReachableInKnown: exitReach.reachable,
      minShroudsToExitInKnown: exitReach.minShrouds,
      minShroudsToExitUnbounded: exitReachUnbounded.minShrouds,
      shroudDeficitForExit:
        exitStatus === "shroud_shortage" ? Math.max(0, exitReachUnbounded.minShrouds - maxShrouds) : 0,
      lowWinWhiteRooms,
      rootIds: [...rootSet],
      originSources: origins.sources,
      plannedQueue: origins.plannedQueue,
      mandatoryQueueIds: origins.mandatoryQueueIds,
      knownTreasures,
      terminalsTruncated,
      problem: {
        size,
        rootIds: [...rootSet],
        ...(Array.isArray(extra.requiredIds) && extra.requiredIds.length ? { requiredIds: extra.requiredIds } : {}),
        ...(extra.valueOnly ? { valueOnly: true } : {}),
        ...(extra.extractPresets ? { extractPresets: true } : {}),
        cells,
        terminals,
        maxShrouds
      }
    };
  }

  // Apply one action to (obs, truth) in-place using CRN counter-based streams; returns incremental realized reward/cost.
  function applySimAction(sim, action, truth, vp, seed) {
    const obs = sim.obs;
    const size = obs.size;
    const exitId = size * size - 1;
    const variants = vp.variants;

    let revealedCount = 0;
    const revealCell = (id) => {
      const x = id % size;
      const y = Math.floor(id / size);
      if (isRoomVisible(obs, x, y)) return false;
      const hidden = truth.hiddenRooms.get(id);
      if (hidden) {
        obs.roomData[y][x] = { ...hidden, revealed: true };
        revealedCount += 1;
        return true;
      }
      return false;
    };

    const revealNeighbors = (id) => {
      for (const nb of core.neighbors(id, size)) {
        if (nb !== exitId) revealCell(nb);
      }
    };

    if (action.type === "descend") {
      if (!isRoomCleared(obs, size - 1, size - 1)) return { done: true, descended: false };
      sim.descended = true;
      return { done: true, descended: true };
    }

    if (action.type === "stop") {
      return { done: true, descended: false };
    }

    if (action.type === "beacon") {
      if ((obs.beaconCount || 0) <= 0) return { ok: false };
      const cx = action.id % size;
      const cy = Math.floor(action.id / size);
      const targets = getBeaconRevealRooms(obs, cx, cy, { size, strict: true });
      obs.beaconCount -= 1;
      sim.beaconsUsed += 1;
      sim.directCost += vp.beaconDirect;
      for (const p of targets) revealCell(p.y * size + p.x);
      return { ok: true, revealedCount: targets.length };
    }

    if (action.type === "shroud") {
      if ((obs.shroudCount || 0) <= 0) return { ok: false };
      const x = action.id % size;
      const y = Math.floor(action.id / size);
      if (!isValidShroudTarget(x, y, obs, { strict: true })) return { ok: false };
      const room = obs.roomData[y][x];
      const rate = getShroudSuccessRate(obs.shroudItemHrid, room.recommendedLevel, { strict: true }) || 0;
      const attempt = room.shroudAttempts || 0;
      room.shroudAttempts = attempt + 1;
      const roll = hashStream(seed, "shroud", obs.currentFloor, x, y, attempt, 0);
      const ok = rate >= 1 || roll < rate;

      if (ok || variants.shroudFailConsumes) {
        obs.shroudCount -= 1;
        sim.shroudsUsed += 1;
        sim.directCost += vp.shroudDirect;
      }
      if (variants.shroudConsumesTorch && (room.entryCount || 0) <= 0 && (obs.torchCount || 0) > 0) {
        const tRoll = hashStream(seed, "torch", obs.currentFloor, x, y, 0, 0);
        if (!(vp.torchPreserve > 0 && tRoll < vp.torchPreserve)) {
          obs.torchCount -= 1;
          sim.torchesSpent += 1;
          sim.directCost += vp.torchDirect;
        }
      }
      if (ok) {
        room.isCleared = true;
        room.clearedByShroud = true;
        if (variants.shroudRevealsNeighbors) revealNeighbors(action.id);
      } else if (variants.shroudFailReveals) {
        revealNeighbors(action.id);
      }
      return { ok: true, succeeded: ok, revealedCount };
    }

    if (action.type === "enter") {
      const id = action.id;
      const x = id % size;
      const y = Math.floor(id / size);
      const connected = getConnectedClearedRoomSet(obs, size);
      if (!isAdjacentToSet(x, y, connected, size)) return { ok: false };

      // Enforce revealed-only traversal when knownOnly is active: never blind-enter an unrevealed fog cell.
      if (vp.knownOnly && id !== exitId && !isRoomVisible(obs, x, y)) return { ok: false };

      // Reveal hidden room upon entering (only reachable when knownOnly=false).
      if (id !== exitId && !isRoomVisible(obs, x, y)) revealCell(id);
      const room = obs.roomData[y][x];
      if (!room || room.isCleared || room.roomType === ROOM_TYPE.START) return { ok: false };

      const needsTorch =
        (room.entryCount || 0) <= 0 &&
        !(room.roomType === ROOM_TYPE.TREASURE && !variants.treasureConsumesTorch) &&
        !(room.roomType === ROOM_TYPE.DESCEND && !variants.exitConsumesTorch);
      if (needsTorch) {
        if ((obs.torchCount || 0) <= 0) return { ok: false };
        const tRoll = hashStream(seed, "torch", obs.currentFloor, x, y, 0, 0);
        if (!(vp.torchPreserve > 0 && tRoll < vp.torchPreserve)) {
          obs.torchCount -= 1;
          sim.torchesSpent += 1;
          sim.directCost += vp.torchDirect;
        }
      }

      room.entryCount = (room.entryCount || 0) + 1;
      sim.elapsedSeconds += obs.hasMovedOnFloor ? TRAVEL_SECONDS : INITIAL_TRAVEL_SECONDS;
      obs.hasMovedOnFloor = true;
      if (variants.revealNeighborsOn === "enter") revealNeighbors(id);

      if (room.roomType === ROOM_TYPE.TREASURE) {
        room.isCleared = true;
        obs.treasureRemaining = Math.max(0, (obs.treasureRemaining || 0) - 1);
        sim.treasuresClaimed += 1;
        sim.rewardValue += vp.treasureValue;
        if (variants.revealNeighborsOn === "clear") revealNeighbors(id);
        return { ok: true, cleared: true, revealedCount };
      }

      if (room.roomType === ROOM_TYPE.DESCEND || id === exitId) {
        room.roomType = ROOM_TYPE.DESCEND;
        room.isCleared = true;
        sim.exitCleared = true;
        sim.rewardValue += vp.exitValue;
        if (variants.revealNeighborsOn === "clear") revealNeighbors(id);
        return { ok: true, cleared: true, revealedCount };
      }

      // Challenge room: check skip constraint.
      const ev =
        typeof vp.evaluateRoom === "function"
          ? vp.evaluateRoom(room)
          : { winRate: 0.5, avgClearSeconds: 60, avgFailSeconds: ROOM_DURATION_SECONDS, wouldSkip: false };
      const skipped =
        typeof ev?.wouldSkip === "boolean"
          ? ev.wouldSkip
          : vp.skipContext
            ? wouldRoomBeSkipped(room, vp.skipContext)
            : false;
      if (!vp.manualPathIgnoreSkip && skipped) {
        // Entered a hidden room that turned out to be skipped (red); room stays uncleared and revealed.
        return { ok: true, cleared: false, skipped: true, revealedCount };
      }

      const p = Math.min(1, Math.max(0, Number(ev?.winRate) || 0));
      const attemptIdx = room.failCount || 0;
      const roll = hashStream(seed, "room", obs.currentFloor, x, y, attemptIdx, 0);
      if (p > 0 && (p >= 1 || roll < p)) {
        room.isCleared = true;
        sim.elapsedSeconds += Number.isFinite(ev?.avgClearSeconds) ? ev.avgClearSeconds : 60;
        sim.rewardValue += vp.challengeValue;
        if (variants.revealNeighborsOn === "clear") revealNeighbors(id);
        return { ok: true, cleared: true, revealedCount };
      }
      room.failCount = attemptIdx + 1;
      sim.elapsedSeconds += Number.isFinite(ev?.avgFailSeconds) ? ev.avgFailSeconds : ROOM_DURATION_SECONDS;
      return { ok: true, cleared: false, revealedCount };
    }

    return { ok: false };
  }

  // Base policy π0: re-solves Layer-A Steiner DP after each observation and executes the best next step.
  function planBasePolicyStep(obs, beliefOptions, params) {
    const size = obs.size;
    const exitId = size * size - 1;
    // Drain any valid committed queue rooms that are adjacent to cleared territory first.
    if (Array.isArray(obs.queue) && obs.queue.length > 0) {
      const vp = resolveValueParams(obs, params);
      const { mandatoryQueueIds } = resolveQueueOrigins(obs, vp);
      if (mandatoryQueueIds.length > 0) {
        const connected = getConnectedClearedRoomSet(obs, size);
        const nextQueued = mandatoryQueueIds.find((id) =>
          isAdjacentToSet(id % size, Math.floor(id / size), connected, size)
        );
        if (nextQueued !== undefined) return { action: { type: "enter", id: nextQueued }, plan: null };
      }
    }
    const belief = beliefMod.createBeliefState(obs, beliefOptions);
    const built = buildSteinerProblem(obs, belief, params);
    const st = steiner.solveSteinerTree(built.problem);
    const next = steiner.pickNextActionFromSteiner({
      size,
      rootIds: built.rootIds,
      cells: built.problem.cells,
      treasures: built.knownTreasures,
      exitId,
      torchCost: built.vp.torchUnitCost,
      hasTorch: (obs.torchCount || 0) > 0,
      steinerResult: st
    });
    // When strictly walking revealed tiles and exit is not yet reachable in revealed territory,
    // use an available beacon if present so the rollout reflects real high-floor beacon-then-walk play.
    if (
      built.knownOnly &&
      !built.exitReachableInKnown &&
      !isRoomCleared(obs, size - 1, size - 1) &&
      (obs.beaconCount || 0) > 0 &&
      belief.unknownIds.length > 0 &&
      (!next?.action || next.rule !== "immediate_positive_treasure")
    ) {
      const topBeacon = screenBeaconCandidates(obs, belief, { ...params, maxBeaconScreen: 1 })[0];
      if (topBeacon) {
        return {
          action: { type: "beacon", id: topBeacon.id, x: topBeacon.x, y: topBeacon.y },
          plan: null
        };
      }
    }
    const action = next?.action || (isRoomCleared(obs, size - 1, size - 1) ? { type: "descend" } : { type: "stop" });
    return {
      action,
      plan: built.terminalsTruncated
        ? null
        : {
            size,
            exitId,
            rootIds: [...built.rootIds],
            cells: built.problem.cells,
            knownTreasures: built.knownTreasures,
            torchCost: built.vp.torchUnitCost,
            steinerResult: st,
            clearSet: new Set(st.clearCells)
          }
    };
  }

  function basePolicyAction(obs, beliefOptions, params) {
    return planBasePolicyStep(obs, beliefOptions, params).action;
  }

  // Run one full-floor rollout starting with `firstAction` on particle `truth` under CRN, then following π0.
  function simulateRollout(obs, firstAction, truth, params = {}, mixtureCache = null) {
    const vp = resolveValueParams(obs, params);
    const sim = {
      obs: cloneObs(obs),
      rewardValue: 0,
      directCost: 0,
      elapsedSeconds: 0,
      torchesSpent: 0,
      shroudsUsed: 0,
      beaconsUsed: 0,
      treasuresClaimed: 0,
      exitCleared: isRoomCleared(obs, obs.size - 1, obs.size - 1),
      descended: false
    };

    const beliefOptions = {
      ...params,
      floor: vp.floor,
      variants: vp.variants,
      mixture: mixtureCache,
      torchUnitCost: vp.torchUnitCost,
      shroudUnitCost: vp.shroudUnitCost,
      treasureValue: vp.treasureValue,
      challengeRewardValue: vp.challengeValue,
      lambdaTime: vp.lambdaTime,
      shroudItemHrid: obs.shroudItemHrid,
      manualPathIgnoreSkip: vp.manualPathIgnoreSkip
    };

    // If firstAction enters a continuation cell behind a valid committed queue, advance the queue prefix first.
    let step0 = null;
    if (firstAction.type === "enter" && Array.isArray(sim.obs.queue) && sim.obs.queue.length > 0) {
      const size = sim.obs.size;
      const fx = firstAction.id % size;
      const fy = Math.floor(firstAction.id / size);
      let connected = getConnectedClearedRoomSet(sim.obs, size);
      if (!isAdjacentToSet(fx, fy, connected, size)) {
        const { mandatoryQueueIds } = resolveQueueOrigins(sim.obs, vp);
        let queueBlocked = false;
        for (const qid of mandatoryQueueIds) {
          connected = getConnectedClearedRoomSet(sim.obs, size);
          if (isAdjacentToSet(fx, fy, connected, size)) break;
          if (!isAdjacentToSet(qid % size, Math.floor(qid / size), connected, size)) {
            queueBlocked = true;
            break;
          }
          const qRes = applySimAction(sim, { type: "enter", id: qid }, truth, vp, truth.seed);
          sim.obs.queue = sim.obs.queue.filter((x) => x !== qid);
          if (!qRes?.ok || !qRes.cleared) {
            queueBlocked = true;
            break;
          }
        }
        if (queueBlocked) {
          step0 = { ok: true, done: false };
        }
      }
    }

    if (!step0) {
      step0 = applySimAction(sim, firstAction, truth, vp, truth.seed);
      if (firstAction.type === "enter" && Array.isArray(sim.obs.queue) && sim.obs.queue.length > 0) {
        if (step0?.cleared || step0?.skipped) {
          sim.obs.queue = sim.obs.queue.filter((x) => x !== firstAction.id);
        }
      }
    }
    if (step0?.ok === false) {
      return { ok: false, value: -Infinity };
    }

    const maxSteps = Math.max(16, Math.floor(Number(params.maxRolloutSteps) || obs.size * obs.size * 2));
    if (!step0?.done) {
      let cachedRetryAction = null;
      let cachedPlan = null;
      for (let step = 0; step < maxSteps; step++) {
        let act;
        if (cachedRetryAction) {
          act = cachedRetryAction;
          cachedRetryAction = null;
        } else if (cachedPlan) {
          const picked = steiner.pickNextActionFromSteiner({
            size: cachedPlan.size,
            rootIds: cachedPlan.rootIds,
            cells: cachedPlan.cells,
            treasures: cachedPlan.knownTreasures,
            exitId: cachedPlan.exitId,
            torchCost: cachedPlan.torchCost,
            hasTorch: (sim.obs.torchCount || 0) > 0,
            steinerResult: cachedPlan.steinerResult
          });
          act =
            picked?.action ||
            (isRoomCleared(sim.obs, sim.obs.size - 1, sim.obs.size - 1) ? { type: "descend" } : { type: "stop" });
        } else {
          const planned = planBasePolicyStep(sim.obs, beliefOptions, params);
          act = planned.action;
          cachedPlan = planned.plan;
        }
        let wasVisibleAndEntered = false;
        if (act.type === "enter" && Number.isInteger(act.id)) {
          const rx = act.id % sim.obs.size;
          const ry = Math.floor(act.id / sim.obs.size);
          const roomBefore = sim.obs.roomData[ry]?.[rx];
          wasVisibleAndEntered = Boolean(
            roomBefore && Object.keys(roomBefore).length > 0 && (roomBefore.entryCount || 0) > 0
          );
        }
        const res = applySimAction(sim, act, truth, vp, truth.seed);
        if (act.type === "enter" && Array.isArray(sim.obs.queue) && sim.obs.queue.length > 0) {
          if (res?.cleared || res?.skipped) {
            sim.obs.queue = sim.obs.queue.filter((x) => x !== act.id);
          }
        }
        if (!res?.ok || res.done) break;
        // Reuse the solved Steiner plan when a cleared planned cell reveals no new rooms and supplies remain intact.
        if (
          act.type === "enter" &&
          res.cleared &&
          (res.revealedCount || 0) === 0 &&
          cachedPlan &&
          cachedPlan.clearSet.has(act.id) &&
          (sim.obs.torchCount || 0) > 0 &&
          !(Array.isArray(sim.obs.queue) && sim.obs.queue.length > 0)
        ) {
          cachedPlan.rootIds.push(act.id);
          cachedPlan.cells[act.id] = {
            cleared: true,
            fightCost: 0,
            shroudCost: Infinity,
            canShroud: false,
            needsTorch: false
          };
          continue;
        }
        cachedPlan = null;
        // Failed retry on an already-visible, already-entered room changes no board/supply state;
        // π0 is pure over observation so repeating the same action is mathematically identical.
        if (
          act.type === "enter" &&
          wasVisibleAndEntered &&
          !res.cleared &&
          !res.skipped &&
          vp.variants.revealNeighborsOn === "clear"
        ) {
          const rx = act.id % sim.obs.size;
          const ry = Math.floor(act.id / sim.obs.size);
          const fails = sim.obs.roomData[ry]?.[rx]?.failCount || 0;
          if (fails < vp.variants.manualRetryCap) {
            cachedRetryAction = act;
          }
        }
      }
    }

    // If exit is cleared at end of rollout, decide automatically whether descending yields positive continuation value.
    const exitDone = sim.exitCleared || isRoomCleared(sim.obs, sim.obs.size - 1, sim.obs.size - 1);
    const contVal = exitDone
      ? Math.max(0, vp.continuationValue(sim.obs.shroudCount || 0, sim.obs.beaconCount || 0, sim.obs.torchCount || 0))
      : 0;
    const totalValue = sim.rewardValue - sim.directCost - vp.lambdaTime * sim.elapsedSeconds + contVal;

    return {
      ok: true,
      value: totalValue,
      rewardValue: sim.rewardValue,
      directCost: sim.directCost,
      continuationValue: contVal,
      elapsedSeconds: sim.elapsedSeconds,
      torchesSpent: sim.torchesSpent,
      shroudsUsed: sim.shroudsUsed,
      beaconsUsed: sim.beaconsUsed,
      treasuresClaimed: sim.treasuresClaimed,
      exitReached: exitDone
    };
  }

  function resolveBeaconBudget(obs, params = {}) {
    if (Number.isInteger(params.maxBeacons) && params.maxBeacons >= 0) return params.maxBeacons;
    return Math.max(0, Math.floor(Number(obs?.beaconCount) || 0));
  }

  // Stage 1 of Beacon VOI: screen top <=12 centers using horizon valuation (unknown red/passable expectations)
  // so beacon centers that bridge unrevealed corridors toward exit or treasures are scored accurately.
  function screenBeaconCandidates(obs, belief, params = {}, precomputed = null) {
    if (resolveBeaconBudget(obs, params) <= 0 || belief.unknownIds.length === 0) return [];
    const size = obs.size;
    const n = size * size;
    const evalCache = new Map();
    const usePrecomputed = precomputed?.built && !precomputed.built.knownOnly && precomputed.steiner;
    const baseBuilt = usePrecomputed
      ? precomputed.built
      : buildSteinerProblem(obs, belief, params, { evalCache, horizonValuation: true });
    const bestTree = usePrecomputed ? precomputed.steiner : steiner.solveSteinerTree(baseBuilt.problem);

    const trees = [bestTree];
    const unknownsOnBest = bestTree.treeCells.filter((id) => baseBuilt.problem.cells[id]?.unknown);

    // Compute up to 3 alternative runner-up trees by penalizing distinct subsets of key unknown cells on P*.
    const maxAlt = Math.min(3, unknownsOnBest.length);
    for (let k = 0; k < maxAlt; k++) {
      const penalties = new Float64Array(n);
      const targetId = unknownsOnBest[Math.floor((k * unknownsOnBest.length) / maxAlt)];
      penalties[targetId] = Math.max(20, baseBuilt.vp.shroudUnitCost * 2);
      const altBuilt = buildSteinerProblem(obs, belief, params, { penalties, evalCache, horizonValuation: true });
      trees.push(steiner.solveSteinerTree(altBuilt.problem));
    }

    // Build sensitivity weight for every unknown cell u in D.
    const appearanceCount = new Uint8Array(n);
    for (const tr of trees) {
      for (const id of tr.treeCells) {
        if (baseBuilt.problem.cells[id]?.unknown) appearanceCount[id] += 1;
      }
    }

    const sensitivity = new Float64Array(n);
    let totalSens = 0;
    const avgTreasureP = belief.unknownIds.length > 0 ? belief.hiddenTreasures / belief.unknownIds.length : 0;
    for (const id of belief.unknownIds) {
      const freq = appearanceCount[id];
      const variance = belief.cellCostVariance[id];
      const treasureBoost = belief.treasureProbByCell[id] >= avgTreasureP && belief.hiddenTreasures > 0 ? 0.25 : 0;
      // Cells that appear on some top plans and not others (0 < freq < trees.length) have highest branching sensitivity.
      const branchFactor = freq === 0 ? treasureBoost : freq < trees.length ? 2.0 : 1.0;
      const s = Math.sqrt(Math.max(0, variance)) * branchFactor + (freq > 0 ? 0.5 : 0) + treasureBoost;
      sensitivity[id] = s;
      totalSens += s;
    }

    if (totalSens <= 1e-12) return [];

    // Score every beacon center, deduplicating identical revealed target sets.
    const byTargetKey = new Map();
    for (let cy = 0; cy < size; cy++) {
      for (let cx = 0; cx < size; cx++) {
        const revealed = getBeaconRevealRooms(obs, cx, cy, { size, strict: true });
        if (revealed.length === 0) continue;
        const ids = revealed.map((p) => p.y * size + p.x).sort((a, b) => a - b);
        let score = 0;
        for (const id of ids) score += sensitivity[id];
        if (score <= 1e-12) continue;
        const key = ids.join(",");
        const centerId = cy * size + cx;
        const existing = byTargetKey.get(key);
        if (!existing || score > existing.screenScore) {
          byTargetKey.set(key, {
            id: centerId,
            x: cx,
            y: cy,
            targets: ids,
            revealCount: ids.length,
            screenScore: score
          });
        }
      }
    }

    return [...byTargetKey.values()]
      .sort((a, b) => b.screenScore - a.screenScore || b.revealCount - a.revealCount || a.id - b.id)
      .slice(0, Number(params.maxBeaconScreen) || 12);
  }

  // Stage 2 of Beacon VOI (coarse estimate): enumerate particle observations & re-solve Layer-A DP (with caching).
  function estimateBeaconVoiCoarse(obs, candidates, particles, params = {}, mixtureCache = null) {
    if (!candidates.length || !particles.length) return [];
    const vp = resolveValueParams(obs, params);
    const beliefOpts = {
      ...params,
      floor: vp.floor,
      variants: vp.variants,
      mixture: mixtureCache,
      torchUnitCost: vp.torchUnitCost,
      shroudUnitCost: vp.shroudUnitCost,
      treasureValue: vp.treasureValue,
      challengeRewardValue: vp.challengeValue,
      lambdaTime: vp.lambdaTime,
      shroudItemHrid: obs.shroudItemHrid,
      manualPathIgnoreSkip: vp.manualPathIgnoreSkip
    };
    const coarseExtra = {
      maxTerminals: Number(params.coarseMaxTerminals) || 5,
      maxShroudsCap: Number(params.coarseMaxShrouds) || 6,
      valueOnly: true,
      horizonValuation: true,
      evalCache: new Map(),
      origins: !(Array.isArray(obs.queue) && obs.queue.length > 0) ? resolveQueueOrigins(obs, vp) : null
    };
    const baseBelief = beliefMod.createBeliefState(obs, beliefOpts);
    const baseVal = steiner.solveSteinerTree(
      buildSteinerProblem(obs, baseBelief, params, coarseExtra).problem
    ).netValue;
    const size = obs.size;
    const coarseN = Math.min(particles.length, Number(params.coarseParticles) || 32);

    const results = [];
    const workObs = cloneObs(obs);
    for (const cand of candidates) {
      let sumVal = 0;
      for (let i = 0; i < coarseN; i++) {
        const pt = particles[i];
        for (const tid of cand.targets) {
          const hr = pt.hiddenRooms.get(tid);
          if (hr) workObs.roomData[Math.floor(tid / size)][tid % size] = { ...hr, revealed: true };
        }
        const nextBelief = beliefMod.createBeliefState(workObs, beliefOpts);
        sumVal += steiner.solveSteinerTree(
          buildSteinerProblem(workObs, nextBelief, params, coarseExtra).problem
        ).netValue;
        for (const tid of cand.targets) {
          workObs.roomData[Math.floor(tid / size)][tid % size] = {};
        }
      }
      const coarseVoi = sumVal / coarseN - baseVal;
      results.push({
        ...cand,
        coarseVoi,
        coarseNetVoi: coarseVoi - vp.beaconUnitCost
      });
    }

    return results.sort((a, b) => b.coarseVoi - a.coarseVoi || b.screenScore - a.screenScore || a.id - b.id);
  }

  function summarizeSamples(values) {
    const n = values.length;
    if (n === 0) return { mean: -Infinity, se: Infinity, ciLow: -Infinity, ciHigh: Infinity, n: 0 };
    let sum = 0;
    for (let i = 0; i < n; i++) sum += values[i];
    const mean = sum / n;
    let sq = 0;
    for (let i = 0; i < n; i++) {
      const d = values[i] - mean;
      sq += d * d;
    }
    const se = n > 1 ? Math.sqrt(sq / (n * (n - 1))) : 0;
    return {
      mean,
      se,
      ciLow: mean - 1.96 * se,
      ciHigh: mean + 1.96 * se,
      n
    };
  }

  // Stage 3 + Layer-B Anytime Rollout Action Selector with CRN and Successive Halving.
  function decideAction(obs, params = {}) {
    const beaconBudget = resolveBeaconBudget(obs, params);
    const effectiveObs = beaconBudget !== (obs?.beaconCount || 0) ? { ...obs, beaconCount: beaconBudget } : obs;
    const vp = resolveValueParams(effectiveObs, params);
    const size = effectiveObs.size;
    const exitId = size * size - 1;
    const mixture =
      params.mixture ||
      beliefMod.buildFloorMixture({
        ...params,
        floor: vp.floor,
        variants: vp.variants,
        shroudItemHrid: effectiveObs.shroudItemHrid,
        manualPathIgnoreSkip: vp.manualPathIgnoreSkip,
        challengeRewardValue: vp.challengeValue,
        torchUnitCost: vp.torchUnitCost,
        shroudUnitCost: vp.shroudUnitCost,
        lambdaTime: vp.lambdaTime
      });
    const beliefOpts = {
      ...params,
      floor: vp.floor,
      variants: vp.variants,
      mixture,
      torchUnitCost: vp.torchUnitCost,
      shroudUnitCost: vp.shroudUnitCost,
      treasureValue: vp.treasureValue,
      challengeRewardValue: vp.challengeValue,
      lambdaTime: vp.lambdaTime,
      shroudItemHrid: effectiveObs.shroudItemHrid,
      manualPathIgnoreSkip: vp.manualPathIgnoreSkip
    };

    const belief = beliefMod.createBeliefState(effectiveObs, beliefOpts);
    const built = buildSteinerProblem(effectiveObs, belief, params, { extractPresets: true });
    const steinerRes = steiner.solveSteinerTree(built.problem);

    // 1. Immediate dominance check (e.g., adjacent positive-net treasure).
    const dom = steiner.applyDominanceRules({
      size,
      rootIds: built.rootIds,
      cells: built.problem.cells,
      treasures: built.knownTreasures,
      exitId,
      torchCost: vp.torchUnitCost,
      hasTorch: (obs.torchCount || 0) > 0,
      steinerResult: steinerRes
    });
    if (dom && !params.skipDominance) {
      return {
        stage: "dominance",
        bestAction: dom.action,
        secondBestAction: null,
        expectedGap: 0,
        reason: dom.reason,
        steiner: steinerRes,
        belief,
        candidates: [
          {
            action: dom.action,
            mean: steinerRes.netValue,
            se: 0,
            ciLow: steinerRes.netValue,
            ciHigh: steinerRes.netValue,
            n: 0
          }
        ],
        beaconVoi: []
      };
    }

    // 2. Build candidate action pool (adjacent clears + valid shrouds + screened beacons + descend/stop).
    const candidateActions = [];
    const seenKey = new Set();
    const addCandidate = (action, priority = 0) => {
      const k = `${action.type}:${action.id ?? ""}`;
      if (seenKey.has(k)) return;
      seenKey.add(k);
      candidateActions.push({ action, priority });
    };

    const rootSet = new Set(built.rootIds);
    const isAdj = (id) => core.neighbors(id, size).some((nb) => rootSet.has(nb));
    const hasTorch = (obs.torchCount || 0) > 0;

    // Adjacent enterable cells (prioritize those on Steiner tree).
    const treeSet = new Set(steinerRes.treeCells);
    for (let id = 1; id < size * size; id++) {
      if (rootSet.has(id) || !isAdj(id)) continue;
      const cell = built.problem.cells[id];
      if (!cell || cell.cleared) continue;
      if (built.knownOnly && cell.unknown) continue;
      if (Number.isFinite(cell.fightCost) && (!cell.needsTorch || hasTorch)) {
        addCandidate({ type: "enter", id }, treeSet.has(id) ? 10 : 4);
      }
    }

    // Valid shroud targets: Steiner shroud cells + remote probes that reveal >=1 unknown neighbor.
    if ((obs.shroudCount || 0) > 0) {
      for (const sid of steinerRes.shroudCells) {
        if (isValidShroudTarget(sid % size, Math.floor(sid / size), obs, { strict: true })) {
          addCandidate({ type: "shroud", id: sid }, 9);
        }
      }
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const id = y * size + x;
          if (!isValidShroudTarget(x, y, obs, { strict: true })) continue;
          const adj = isAdj(id);
          const hiddenNbrs = vp.variants.shroudRevealsNeighbors
            ? core
                .neighbors(id, size)
                .filter((nb) => nb !== exitId && !isRoomVisible(obs, nb % size, Math.floor(nb / size))).length
            : 0;
          if (adj || hiddenNbrs >= 2) {
            addCandidate({ type: "shroud", id }, adj ? 7 : 3 + hiddenNbrs * 0.2);
          }
        }
      }
    }

    if (isRoomCleared(obs, size - 1, size - 1)) addCandidate({ type: "descend" }, 6);
    addCandidate({ type: "stop" }, 1);

    // 3. Particle generation (shared CRN across all candidates & beacon VOI!).
    const totalParticles = Math.max(8, Math.floor(Number(params.particles) || 64));
    const seed = Number.isFinite(params.seed) ? params.seed >>> 0 : 20261213;
    const particles =
      Array.isArray(params.customParticles) && params.customParticles.length > 0
        ? params.customParticles
        : beliefMod.sampleParticles(obs, belief, totalParticles, seed, {
            customCellSampler: params.customCellSampler
          });

    // 4. Beacon VOI: Screen -> Coarse -> include top 3 in Rollout refinement (respecting maxBeacons cap!).
    const screenedBeacons =
      beaconBudget > 0 ? screenBeaconCandidates(effectiveObs, belief, params, { built, steiner: steinerRes }) : [];
    const coarseBeacons =
      beaconBudget > 0 ? estimateBeaconVoiCoarse(effectiveObs, screenedBeacons, particles, params, mixture) : [];
    const topBeacons = beaconBudget > 0 ? coarseBeacons.slice(0, Number(params.maxBeaconRefine) || 3) : [];
    for (const b of topBeacons) {
      addCandidate(
        { type: "beacon", id: b.id, x: b.x, y: b.y, revealCount: b.revealCount },
        8 + Math.max(0, b.coarseVoi)
      );
    }

    // Cap total candidates to keep rollout fast; sort by prior priority descending.
    candidateActions.sort((a, b) => b.priority - a.priority);
    const maxCandidates = Math.max(4, Math.floor(Number(params.maxCandidates) || 16));
    let active = candidateActions.slice(0, maxCandidates).map((c) => ({
      action: c.action,
      priority: c.priority,
      values: [],
      shrouds: [],
      treasures: [],
      exits: [],
      seconds: [],
      stats: null
    }));

    if (active.length === 0) {
      return {
        stage: "empty",
        bestAction: { type: "stop" },
        secondBestAction: null,
        expectedGap: 0,
        steiner: steinerRes,
        belief,
        candidates: [],
        beaconVoi: coarseBeacons
      };
    }

    // Fast coarse-only return if caller requested first-pass result (<=150ms budget).
    if (params.coarseOnly) {
      const fallback = steiner.pickNextActionFromSteiner({
        size,
        rootIds: built.rootIds,
        cells: built.problem.cells,
        treasures: built.knownTreasures,
        exitId,
        torchCost: vp.torchUnitCost,
        hasTorch,
        steinerResult: steinerRes
      });
      const bestBeacon = topBeacons[0];
      const bestAction =
        bestBeacon && bestBeacon.coarseNetVoi > 0
          ? { type: "beacon", id: bestBeacon.id, x: bestBeacon.x, y: bestBeacon.y }
          : fallback?.action || active[0].action;
      return {
        stage: "coarse",
        bestAction,
        secondBestAction: fallback?.action && bestAction.type === "beacon" ? fallback.action : null,
        expectedGap: bestBeacon && bestBeacon.coarseNetVoi > 0 ? bestBeacon.coarseNetVoi : 0,
        steiner: steinerRes,
        belief,
        candidates: active.map((a) => ({ action: a.action, mean: steinerRes.netValue, se: 0, n: 0 })),
        beaconVoi: coarseBeacons
      };
    }

    // 5. Successive Halving with Common Random Numbers (CRN) & anytime cancellation.
    const startMs = Date.now();
    const timeBudgetMs = Number.isFinite(params.timeBudgetMs) ? params.timeBudgetMs : Infinity;
    const shouldCancel = typeof params.shouldCancel === "function" ? params.shouldCancel : () => false;
    const roundSchedule = Array.isArray(params.rounds)
      ? params.rounds
      : [
          Math.min(16, particles.length),
          Math.min(32, particles.length),
          Math.min(64, particles.length),
          particles.length
        ].filter((v, idx, arr) => v > 0 && (idx === 0 || v > arr[idx - 1]));

    const allEvaluated = [...active];
    let offset = 0;

    for (let rIdx = 0; rIdx < roundSchedule.length; rIdx++) {
      const targetN = Math.min(particles.length, roundSchedule[rIdx]);
      for (let i = offset; i < targetN; i++) {
        if (shouldCancel() || Date.now() - startMs > timeBudgetMs) break;
        const pt = particles[i];
        for (const cand of active) {
          const out = simulateRollout(effectiveObs, cand.action, pt, params, mixture);
          if (out.ok) {
            cand.values.push(out.value);
            cand.shrouds.push(out.shroudsUsed);
            cand.treasures.push(out.treasuresClaimed);
            cand.exits.push(out.exitReached ? 1 : 0);
            cand.seconds.push(out.elapsedSeconds);
          }
        }
      }
      offset = targetN;

      for (const cand of active) {
        cand.stats = summarizeSamples(cand.values);
        const nSamples = cand.values.length || 1;
        cand.avgShrouds = cand.shrouds.reduce((a, b) => a + b, 0) / nSamples;
        cand.avgTreasures = cand.treasures.reduce((a, b) => a + b, 0) / nSamples;
        cand.exitRate = cand.exits.reduce((a, b) => a + b, 0) / nSamples;
        cand.avgSeconds = cand.seconds.reduce((a, b) => a + b, 0) / nSamples;
      }

      active.sort((a, b) => (b.stats?.mean ?? -Infinity) - (a.stats?.mean ?? -Infinity));
      if (typeof params.onProgress === "function" && active[0]?.stats) {
        params.onProgress({
          round: rIdx + 1,
          particlesEvaluated: offset,
          bestAction: active[0].action,
          bestMean: active[0].stats.mean
        });
      }

      if (shouldCancel() || Date.now() - startMs > timeBudgetMs) break;
      if (active.length > 2 && rIdx < roundSchedule.length - 1) {
        const keep = Math.max(2, Math.ceil(active.length / 2));
        const leaderLow = active[0].stats.ciLow;
        active = active.filter((c, idx) => idx < keep || c.stats.ciHigh >= leaderLow);
        if (active.length > keep + 2) active = active.slice(0, keep + 2);
      }
    }

    // Final sort: prefer higher mean among candidates with most particles.
    const maxN = Math.max(...allEvaluated.map((c) => c.values.length), 0);
    const finalists = allEvaluated
      .filter((c) => c.values.length === maxN && c.stats)
      .sort((a, b) => b.stats.mean - a.stats.mean);
    const ranked = [
      ...finalists,
      ...allEvaluated.filter((c) => c.values.length < maxN && c.stats).sort((a, b) => b.stats.mean - a.stats.mean)
    ];

    const best = ranked[0];
    const second = ranked[1] || null;
    const expectedGap = best && second ? best.stats.mean - second.stats.mean : 0;

    // Attach refined VOI (paired CRN difference against best non-beacon action).
    const bestNonBeacon = ranked.find((c) => c.action.type !== "beacon") || null;
    const refinedBeaconVoi = coarseBeacons.map((b) => {
      const evalEntry = ranked.find((c) => c.action.type === "beacon" && c.action.id === b.id);
      if (!evalEntry || !bestNonBeacon) return b;
      const m = Math.min(evalEntry.values.length, bestNonBeacon.values.length);
      const diffs = [];
      for (let i = 0; i < m; i++) diffs.push(evalEntry.values[i] - bestNonBeacon.values[i]);
      const diffStats = summarizeSamples(diffs);
      return {
        ...b,
        refinedNetVoi: diffStats.mean,
        refinedVoi: diffStats.mean + vp.beaconUnitCost,
        ciLow: diffStats.ciLow,
        ciHigh: diffStats.ciHigh,
        shroudsSaved: bestNonBeacon.avgShrouds - evalEntry.avgShrouds
      };
    });

    return {
      stage: "refined",
      bestAction: best ? best.action : { type: "stop" },
      secondBestAction: second ? second.action : null,
      expectedGap,
      steiner: steinerRes,
      belief,
      particlesEvaluated: maxN,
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
      beaconVoi: refinedBeaconVoi
    };
  }

  // Exact Chan (1979) parallel central moment merger (identical to combat-stats.js).
  function mergeChanMoments(a, b) {
    if (!a || a.n === 0) return b ? { n: b.n, mean: b.mean, m2: b.m2 } : { n: 0, mean: 0, m2: 0 };
    if (!b || b.n === 0) return { n: a.n, mean: a.mean, m2: a.m2 };
    const n = a.n + b.n;
    const delta = b.mean - a.mean;
    const mean = a.mean + delta * (b.n / n);
    const m2 = Math.max(0, a.m2 + b.m2 + delta * delta * ((a.n * b.n) / n));
    return { n, mean, m2 };
  }

  function finalizeChanMoments(acc) {
    const n = acc?.n || 0;
    if (n === 0) return { mean: -Infinity, se: Infinity, ciLow: -Infinity, ciHigh: Infinity, n: 0 };
    const mean = acc.mean;
    const se = n > 1 ? Math.sqrt(Math.max(0, acc.m2) / (n * (n - 1))) : 0;
    return {
      mean,
      se,
      ciLow: mean - 1.96 * se,
      ciHigh: mean + 1.96 * se,
      n
    };
  }

  // Evaluate a subset of beacon candidates on deterministic particle slice [particleStart .. particleStart+particleCount).
  function evaluateBeaconVoiChunk(
    obs,
    belief,
    candidates,
    particleStart,
    particleCount,
    seed,
    params = {},
    mixtureCache = null
  ) {
    if (!candidates.length || particleCount <= 0) return [];
    const beaconBudget = resolveBeaconBudget(obs, params);
    const effectiveObs = beaconBudget !== (obs?.beaconCount || 0) ? { ...obs, beaconCount: beaconBudget } : obs;
    const vp = resolveValueParams(effectiveObs, params);
    const beliefOpts = {
      ...params,
      floor: vp.floor,
      variants: vp.variants,
      mixture: mixtureCache || belief.mixture,
      torchUnitCost: vp.torchUnitCost,
      shroudUnitCost: vp.shroudUnitCost,
      treasureValue: vp.treasureValue,
      challengeRewardValue: vp.challengeValue,
      lambdaTime: vp.lambdaTime,
      shroudItemHrid: effectiveObs.shroudItemHrid,
      manualPathIgnoreSkip: vp.manualPathIgnoreSkip
    };
    const coarseExtra = {
      maxTerminals: Number(params.coarseMaxTerminals) || 5,
      maxShroudsCap: Number(params.coarseMaxShrouds) || 6,
      valueOnly: true,
      horizonValuation: true,
      evalCache: new Map(),
      origins: !(Array.isArray(effectiveObs.queue) && effectiveObs.queue.length > 0)
        ? resolveQueueOrigins(effectiveObs, vp)
        : null
    };
    const baseVal = Number.isFinite(params.baseCoarseVal)
      ? params.baseCoarseVal
      : steiner.solveSteinerTree(buildSteinerProblem(effectiveObs, belief, params, coarseExtra).problem).netValue;
    const size = effectiveObs.size;
    const entryWeights = belief.mixture.entries.map((e) => e.weight);
    const particles = new Array(particleCount);
    for (let i = 0; i < particleCount; i++) {
      particles[i] = beliefMod.sampleParticleAt(effectiveObs, belief, particleStart + i, seed, {
        entryWeights,
        customCellSampler: params.customCellSampler
      });
    }

    const out = [];
    const workObs = cloneObs(effectiveObs);
    for (const cand of candidates) {
      let sumVal = 0;
      for (let i = 0; i < particleCount; i++) {
        const pt = particles[i];
        for (const tid of cand.targets) {
          const hr = pt.hiddenRooms.get(tid);
          if (hr) workObs.roomData[Math.floor(tid / size)][tid % size] = { ...hr, revealed: true };
        }
        const nextBelief = beliefMod.createBeliefState(workObs, beliefOpts);
        sumVal += steiner.solveSteinerTree(
          buildSteinerProblem(workObs, nextBelief, params, coarseExtra).problem
        ).netValue;
        for (const tid of cand.targets) {
          workObs.roomData[Math.floor(tid / size)][tid % size] = {};
        }
      }
      out.push({
        ...cand,
        sumVal,
        count: particleCount,
        baseVal,
        coarseVoi: sumVal / particleCount - baseVal,
        coarseNetVoi: sumVal / particleCount - baseVal - vp.beaconUnitCost
      });
    }
    return out;
  }

  // Evaluate ALL candidate actions on deterministic CRN particle chunk [particleStart .. particleStart+particleCount).
  // Returns compact transferable Float64Arrays: stats (7 doubles per action: n, mean, m2, sumShrouds, sumTreasures, sumExits, sumSeconds)
  // and per-particle values (actions.length * particleCount) for exact paired beacon-vs-non-beacon VOI.
  const CHUNK_STAT_STRIDE = 7;
  function evaluateRolloutChunk(
    obs,
    belief,
    actions,
    particleStart,
    particleCount,
    seed,
    params = {},
    mixtureCache = null
  ) {
    const beaconBudget = resolveBeaconBudget(obs, params);
    const effectiveObs = beaconBudget !== (obs?.beaconCount || 0) ? { ...obs, beaconCount: beaconBudget } : obs;
    const entryWeights = belief.mixture.entries.map((e) => e.weight);
    const numActions = actions.length;
    const stats = new Float64Array(numActions * CHUNK_STAT_STRIDE);
    const values = new Float64Array(numActions * particleCount);
    values.fill(NaN);

    const particles = new Array(particleCount);
    for (let i = 0; i < particleCount; i++) {
      particles[i] = beliefMod.sampleParticleAt(effectiveObs, belief, particleStart + i, seed, {
        entryWeights,
        customCellSampler: params.customCellSampler
      });
    }

    for (let aIdx = 0; aIdx < numActions; aIdx++) {
      const action = actions[aIdx];
      let n = 0;
      let mean = 0;
      let m2 = 0;
      let sumShrouds = 0;
      let sumTreasures = 0;
      let sumExits = 0;
      let sumSeconds = 0;
      const valBase = aIdx * particleCount;
      for (let i = 0; i < particleCount; i++) {
        const out = simulateRollout(effectiveObs, action, particles[i], params, mixtureCache || belief.mixture);
        if (out.ok) {
          values[valBase + i] = out.value;
          n += 1;
          const delta = out.value - mean;
          mean += delta / n;
          m2 += delta * (out.value - mean);
          sumShrouds += out.shroudsUsed;
          sumTreasures += out.treasuresClaimed;
          sumExits += out.exitReached ? 1 : 0;
          sumSeconds += out.elapsedSeconds;
        }
      }
      const off = aIdx * CHUNK_STAT_STRIDE;
      stats[off + 0] = n;
      stats[off + 1] = mean;
      stats[off + 2] = m2;
      stats[off + 3] = sumShrouds;
      stats[off + 4] = sumTreasures;
      stats[off + 5] = sumExits;
      stats[off + 6] = sumSeconds;
    }

    return { stats, values, particleStart, particleCount };
  }

  // Prepare Layer-A Steiner solution, dominance check, non-beacon candidates, and screened beacon candidates.
  function prepareDecisionContext(obs, params = {}) {
    const beaconBudget = resolveBeaconBudget(obs, params);
    const effectiveObs = beaconBudget !== (obs?.beaconCount || 0) ? { ...obs, beaconCount: beaconBudget } : obs;
    const vp = resolveValueParams(effectiveObs, params);
    const size = effectiveObs.size;
    const exitId = size * size - 1;
    const mixture =
      params.mixture ||
      beliefMod.buildFloorMixture({
        ...params,
        floor: vp.floor,
        variants: vp.variants,
        shroudItemHrid: effectiveObs.shroudItemHrid,
        manualPathIgnoreSkip: vp.manualPathIgnoreSkip,
        challengeRewardValue: vp.challengeValue,
        torchUnitCost: vp.torchUnitCost,
        shroudUnitCost: vp.shroudUnitCost,
        lambdaTime: vp.lambdaTime
      });
    const beliefOpts = {
      ...params,
      floor: vp.floor,
      variants: vp.variants,
      mixture,
      torchUnitCost: vp.torchUnitCost,
      shroudUnitCost: vp.shroudUnitCost,
      treasureValue: vp.treasureValue,
      challengeRewardValue: vp.challengeValue,
      lambdaTime: vp.lambdaTime,
      shroudItemHrid: effectiveObs.shroudItemHrid,
      manualPathIgnoreSkip: vp.manualPathIgnoreSkip
    };

    const belief = beliefMod.createBeliefState(effectiveObs, beliefOpts);
    const built = buildSteinerProblem(effectiveObs, belief, params, { extractPresets: true });
    const steinerRes = steiner.solveSteinerTree(built.problem);
    const dom = params.skipDominance
      ? null
      : steiner.applyDominanceRules({
          size,
          rootIds: built.rootIds,
          cells: built.problem.cells,
          treasures: built.knownTreasures,
          exitId,
          torchCost: vp.torchUnitCost,
          hasTorch: (effectiveObs.torchCount || 0) > 0,
          steinerResult: steinerRes
        });

    const candidateActions = [];
    const seenKey = new Set();
    const addCandidate = (action, priority = 0) => {
      const k = `${action.type}:${action.id ?? ""}`;
      if (seenKey.has(k)) return;
      seenKey.add(k);
      candidateActions.push({ action, priority });
    };

    const rootSet = new Set(built.rootIds);
    const isAdj = (id) => core.neighbors(id, size).some((nb) => rootSet.has(nb));
    const hasTorch = (effectiveObs.torchCount || 0) > 0;
    const treeSet = new Set(steinerRes.treeCells);
    for (let id = 1; id < size * size; id++) {
      if (rootSet.has(id) || !isAdj(id)) continue;
      const cell = built.problem.cells[id];
      if (!cell || cell.cleared) continue;
      if (built.knownOnly && cell.unknown) continue;
      if (Number.isFinite(cell.fightCost) && (!cell.needsTorch || hasTorch)) {
        addCandidate({ type: "enter", id }, treeSet.has(id) ? 10 : 4);
      }
    }
    if ((effectiveObs.shroudCount || 0) > 0) {
      for (const sid of steinerRes.shroudCells) {
        if (isValidShroudTarget(sid % size, Math.floor(sid / size), effectiveObs, { strict: true })) {
          addCandidate({ type: "shroud", id: sid }, 9);
        }
      }
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const id = y * size + x;
          if (!isValidShroudTarget(x, y, effectiveObs, { strict: true })) continue;
          const adj = isAdj(id);
          const hiddenNbrs = vp.variants.shroudRevealsNeighbors
            ? core
                .neighbors(id, size)
                .filter((nb) => nb !== exitId && !isRoomVisible(effectiveObs, nb % size, Math.floor(nb / size))).length
            : 0;
          if (adj || hiddenNbrs >= 2) {
            addCandidate({ type: "shroud", id }, adj ? 7 : 3 + hiddenNbrs * 0.2);
          }
        }
      }
    }
    if (isRoomCleared(effectiveObs, size - 1, size - 1)) addCandidate({ type: "descend" }, 6);
    addCandidate({ type: "stop" }, 1);

    const screenedBeacons =
      !dom && beaconBudget > 0
        ? screenBeaconCandidates(effectiveObs, belief, params, { built, steiner: steinerRes })
        : [];
    const coarseExtra = {
      maxTerminals: Number(params.coarseMaxTerminals) || 5,
      maxShroudsCap: Number(params.coarseMaxShrouds) || 6,
      valueOnly: true,
      horizonValuation: true
    };
    const baseCoarseVal =
      screenedBeacons.length > 0
        ? steiner.solveSteinerTree(buildSteinerProblem(effectiveObs, belief, params, coarseExtra).problem).netValue
        : steinerRes.netValue;

    return {
      beaconBudget,
      effectiveObs,
      vp,
      mixture,
      beliefOpts,
      belief,
      built,
      steiner: steinerRes,
      dominance: dom,
      baseCandidates: candidateActions,
      screenedBeacons,
      baseCoarseVal
    };
  }

  return {
    CHUNK_STAT_STRIDE,
    cloneObs,
    resolveQueueOrigins,
    resolveValueParams,
    buildSteinerProblem,
    applySimAction,
    basePolicyAction,
    simulateRollout,
    screenBeaconCandidates,
    estimateBeaconVoiCoarse,
    mergeChanMoments,
    finalizeChanMoments,
    evaluateBeaconVoiChunk,
    evaluateRolloutChunk,
    prepareDecisionContext,
    decideAction
  };
});
