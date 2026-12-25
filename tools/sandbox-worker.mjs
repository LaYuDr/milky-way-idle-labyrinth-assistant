// Worker thread for parallel Monte Carlo backtesting and offline C-layer value-table induction.
import { parentPort } from "node:worker_threads";
import { createRequire } from "node:module";
import * as core from "../src/planner/path-solver.js";
import * as rules from "../src/planner/rules.js";
import * as steiner from "../src/planner/steiner.js";
import * as beliefMod from "../src/planner/belief.js";
import * as rollout from "../src/planner/rollout.js";
import * as routePlan from "../src/planner/route-plan.js";
import * as beaconsMod from "../src/planner/beacons.js";
import * as rulesExt from "./harness/sandbox/rules-ext.js";

const require = createRequire(import.meta.url);
const S = require("./harness/sandbox/engine.js");

function buildOfflineValueParams(obs, { pricing = {}, valueTable = null } = {}) {
  const base = routePlan.buildPlannerValueParams(obs, { pricing });
  if (!valueTable) return base;
  const nextFloor = Math.max(1, Math.floor(Number(obs?.currentFloor) || 1)) + 1;
  const s = obs?.shroudCount ?? 0;
  const b = obs?.beaconCount ?? 0;
  const t = obs?.torchCount ?? 0;
  if (rulesExt.lookupFloorValue(valueTable, nextFloor, s, b, t) === null) return base;

  const sRef = Math.max(1, Math.round(s));
  const bRef = Math.max(1, Math.round(b));
  const tRef = Math.max(1, Math.round(t));
  const rawShroud = Math.max(
    0,
    rulesExt.lookupFloorValue(valueTable, nextFloor, sRef, b, t) -
      rulesExt.lookupFloorValue(valueTable, nextFloor, sRef - 1, b, t)
  );
  const beaconShadow = Math.max(
    0,
    rulesExt.lookupFloorValue(valueTable, nextFloor, s, bRef, t) -
      rulesExt.lookupFloorValue(valueTable, nextFloor, s, bRef - 1, t)
  );
  const torchShadow = Math.max(
    0,
    rulesExt.lookupFloorValue(valueTable, nextFloor, s, b, tRef) -
      rulesExt.lookupFloorValue(valueTable, nextFloor, s, b, tRef - 1)
  );
  const shroudShadow = rawShroud * base.shroudScale;
  const shroudDelta = shroudShadow - rawShroud;
  return {
    ...base,
    shadowSource: "value_table",
    shadowEstimated: false,
    torchShadowPrice: torchShadow,
    shroudShadowPrice: shroudShadow,
    beaconShadowPrice: beaconShadow,
    torchUnitCost: base.torchExpectedConsumption * (base.torchDirectCost + torchShadow),
    shroudUnitCost: base.shroudDirectCost + shroudShadow,
    beaconUnitCost: base.beaconDirectCost + beaconShadow,
    continuationValue: (ns, nb, nt) => {
      const val = rulesExt.lookupFloorValue(valueTable, nextFloor, ns, nb, nt);
      return Math.max(0, (val !== null ? val : 0) + ns * shroudDelta);
    }
  };
}

function makeDeepPolicy(profile, options = {}) {
  const pricing = options.pricing || {};
  const valueTable = options.valueTable || null;
  const evalFn = (room) => S.evaluateRoom(room, profile);
  const skipCtx = {
    manualPathIgnoreSkip: Boolean(profile.manualPathIgnoreSkip),
    getSkipThreshold: (key) => profile.rooms?.[key]?.skipThreshold ?? 100,
    getEffectiveLevel: (room, key) => profile.rooms?.[key]?.effectiveLevel ?? 100
  };
  let cachedFloor = -1;
  let cachedMixture = null;

  return function policy(obs, step) {
    if (!obs.isActive) return { type: "stop" };
    const vp = buildOfflineValueParams(obs, { pricing, valueTable });
    if (obs.currentFloor !== cachedFloor || !cachedMixture) {
      cachedFloor = obs.currentFloor;
      cachedMixture = beliefMod.buildFloorMixture({
        floor: obs.currentFloor,
        variants: obs.variants,
        shroudItemHrid: obs.shroudItemHrid,
        manualPathIgnoreSkip: Boolean(profile.manualPathIgnoreSkip),
        evaluateRoom: evalFn,
        skipContext: skipCtx,
        challengeRewardValue: vp.challengeValue,
        torchUnitCost: vp.torchUnitCost,
        shroudUnitCost: vp.shroudUnitCost,
        lambdaTime: vp.lambdaTime
      });
    }

    const params = {
      ...vp,
      variants: obs.variants,
      manualPathIgnoreSkip: Boolean(profile.manualPathIgnoreSkip),
      evaluateRoom: evalFn,
      skipContext: skipCtx,
      mixture: cachedMixture
    };

    const belief = beliefMod.createBeliefState(obs, {
      floor: obs.currentFloor,
      variants: obs.variants,
      mixture: cachedMixture,
      torchUnitCost: vp.torchUnitCost,
      shroudUnitCost: vp.shroudUnitCost,
      treasureValue: vp.treasureValue,
      challengeRewardValue: vp.challengeValue,
      lambdaTime: vp.lambdaTime
    });
    const built = rollout.buildSteinerProblem(obs, belief, params);
    const st = steiner.solveSteinerTree(built.problem);

    const exitId = obs.size * obs.size - 1;
    const exitCleared = rules.isRoomCleared(obs, obs.size - 1, obs.size - 1);

    // 1. Dominance rules first (immediate positive treasure, early exit on tree).
    const dom = steiner.applyDominanceRules({
      size: obs.size,
      rootIds: built.rootIds,
      cells: built.problem.cells,
      treasures: built.knownTreasures,
      exitId,
      torchCost: vp.torchUnitCost,
      hasTorch: obs.torchCount > 0,
      steinerResult: st
    });
    if (dom) return dom.action;

    // 2. Beacon VOI check only when blocking uncertainty or torch scarcity makes information actionable
    // (on easy floors where almost all rooms are freely passable and torches are plentiful, sweeping beats burning beacons).
    const passablePrior = belief.mixture.challengePrior.passableProb;
    const hasBlockingUncertainty = passablePrior < 0.85 || st.shroudsUsed > 0;
    const torchScarce =
      belief.hiddenTreasures > 0 && obs.torchCount < belief.unknownIds.length * vp.torchExpectedConsume * 0.35;
    if (obs.beaconCount > 0 && belief.unknownIds.length > 0 && (hasBlockingUncertainty || torchScarce)) {
      const unknownOnTree = st.treeCells.filter((id) => built.problem.cells[id]?.unknown).length;
      const shouldCheckBeacon =
        (!exitCleared && (!built.exitReachableInKnown || st.shroudsUsed > 0 || unknownOnTree >= 2)) ||
        (exitCleared && belief.hiddenTreasures > 0 && obs.torchCount > 4);
      if (shouldCheckBeacon) {
        const screened = rollout.screenBeaconCandidates(obs, belief, {
          ...params,
          maxBeaconScreen: options.maxBeaconScreen || 6
        });
        if (screened.length > 0) {
          const coarse = rollout
            .evaluateBeaconVoiChunk(
              obs,
              belief,
              screened,
              0,
              options.beaconParticles || 20,
              ((obs.currentFloor * 100003) ^ (step * 7919) ^ 0x51a7) >>> 0,
              params,
              cachedMixture
            )
            .sort((a, b) => b.coarseVoi - a.coarseVoi || b.screenScore - a.screenScore || a.id - b.id);
          // coarseVoi already includes both path/shroud savings AND newly discovered treasures!
          const bestB = coarse[0];
          if (bestB && bestB.coarseVoi > vp.beaconUnitCost) {
            return { type: "beacon", id: bestB.id };
          }
        }
      }
    }

    // 3. Pick next action from Layer-A Steiner tree (clearable/info before irreversible shroud).
    const next = steiner.pickNextActionFromSteiner({
      size: obs.size,
      rootIds: built.rootIds,
      cells: built.problem.cells,
      treasures: built.knownTreasures,
      exitId,
      torchCost: vp.torchUnitCost,
      hasTorch: obs.torchCount > 0,
      steinerResult: st
    });
    if (next?.action) {
      if (next.action.type === "enter") {
        return { ...next.action, retryUntilClear: true };
      }
      return next.action;
    }

    // 4. Positive-EV residual exploration (e.g. low/mid floors with remaining hidden treasures or profitable passable rooms).
    if (obs.torchCount > 0) {
      const rootSet = new Set(built.rootIds);
      const size = obs.size;
      let bestExplore = null;
      let bestScore = 0;

      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const id = y * size + x;
          if (id === 0 || id === exitId || rootSet.has(id)) continue;
          if (!rules.isAdjacentToSet(x, y, rootSet, size)) continue;
          const cell = built.problem.cells[id];
          if (!cell || cell.cleared || !Number.isFinite(cell.fightCost)) continue;

          const hiddenNbrs = core
            .neighbors(id, size)
            .filter((nb) => nb !== exitId && !rules.isRoomVisible(obs, nb % size, Math.floor(nb / size))).length;

          if (cell.unknown) {
            const tau = belief.treasureProbByCell[id];
            const ch = belief.mixture.challengePrior;
            // Expected immediate net value of stepping into unknown cell u (without spending shrouds).
            const evClear = tau * vp.treasureValue + (1 - tau) * ch.passableProb * vp.challengeValue - vp.torchUnitCost;
            const revealOptionValue =
              belief.hiddenTreasures > 0 && ch.passableProb >= 0.75
                ? hiddenNbrs * (belief.hiddenTreasures / Math.max(1, belief.unknownIds.length)) * vp.treasureValue * 0.4
                : 0;
            // Only enter unknown cell speculatively if passable probability is high enough that we won't waste torches on red walls.
            const net = evClear + revealOptionValue;
            if (ch.passableProb >= 0.7 && net > bestScore) {
              bestScore = net;
              bestExplore = id;
            }
          } else {
            // Known queueable challenge room: enter if immediate reward > torch cost (or opens hidden cells when treasures remain).
            const room = obs.roomData[y][x];
            if (room?.roomType === rules.ROOM_TYPE.SKILLING || room?.roomType === rules.ROOM_TYPE.COMBAT) {
              const p = cell.winRate || 0;
              const immNet =
                p > 0.5 ? vp.challengeValue - vp.torchUnitCost - vp.lambdaTime * (cell.expectedSeconds || 0) : -1;
              const revealBonus =
                p >= 0.85 && belief.hiddenTreasures > 0 && hiddenNbrs > 0
                  ? hiddenNbrs *
                    (belief.hiddenTreasures / Math.max(1, belief.unknownIds.length)) *
                    vp.treasureValue *
                    0.5
                  : 0;
              const net = immNet + revealBonus;
              if (net > bestScore) {
                bestScore = net;
                bestExplore = id;
              }
            }
          }
        }
      }

      if (bestExplore !== null) {
        return { type: "enter", id: bestExplore, retryUntilClear: true };
      }
    }

    return { type: "stop" };
  };
}

function makeBinaryAPolicy(profile) {
  // Scheme A binary baseline: white = walk, red = shroud, shortest path via core.plan, no beacons.
  return function policy(obs) {
    if (!obs.isActive) return { type: "stop" };
    const size = obs.size;
    if (rules.isRoomCleared(obs, size - 1, size - 1)) return { type: "stop" };
    const board = S.boardFromObservation(obs, profile);
    const plan = core.plan(board);
    const connected = rules.getConnectedClearedRoomSet(obs, size);
    // Grab immediately adjacent treasure if torch available.
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const r = obs.roomData[y][x];
        const id = y * size + x;
        if (
          r?.roomType === rules.ROOM_TYPE.TREASURE &&
          !r.isCleared &&
          rules.isAdjacentToSet(x, y, connected, size) &&
          obs.torchCount > 0
        ) {
          return { type: "enter", id };
        }
      }
    }
    const route = plan.main || plan.breakthrough;
    if (!route || !Array.isArray(route.path)) return { type: "stop" };
    // Pick the first uncleared cell along route.path (handles adjacent white origins cleanly).
    const firstStep = route.path.find(
      (id) => !connected.has(id) && !rules.isRoomCleared(obs, id % size, Math.floor(id / size))
    );
    if (firstStep !== undefined) {
      const fx = firstStep % size;
      const fy = Math.floor(firstStep / size);
      if (route.forcedRooms?.includes(firstStep) && obs.shroudCount > 0) {
        if (rules.isValidShroudTarget(fx, fy, obs, { strict: true })) {
          return { type: "shroud", id: firstStep };
        }
      }
      if (rules.isAdjacentToSet(fx, fy, connected, size) && obs.torchCount > 0) {
        return { type: "enter", id: firstStep, retryUntilClear: true };
      }
    }
    if (route.forcedRooms?.length > 0 && obs.shroudCount > 0) {
      const sid = route.forcedRooms[0];
      if (rules.isValidShroudTarget(sid % size, Math.floor(sid / size), obs, { strict: true })) {
        return { type: "shroud", id: sid };
      }
    }
    return { type: "stop" };
  };
}

function makeMaxRevealPolicy(profile) {
  // "Max Reveal" baseline: greedily uses beacons at max-new-reveal center, then follows binary A planner.
  const binaryA = makeBinaryAPolicy(profile);
  return function policy(obs) {
    if (!obs.isActive) return { type: "stop" };
    const size = obs.size;
    if (rules.isRoomCleared(obs, size - 1, size - 1)) return { type: "stop" };
    if (obs.beaconCount > 0) {
      const board = S.boardFromObservation(obs, profile);
      const rec = beaconsMod.recommend(board, obs.beaconItemHrid);
      if (rec && rec.maxNew > 0 && rec.positions.length > 0) {
        return { type: "beacon", id: rec.positions[0] };
      }
    }
    return binaryA(obs);
  };
}

function makeFullAutoPolicy(profile) {
  return function policy(obs) {
    const act = S.chooseFullAutoAction(obs, profile, {
      shroudAutoUse: "when_stuck",
      rushForExitFloor: 0,
      allowDescend: false
    });
    if (act.type === "enter") return { ...act, retryUntilClear: true };
    return act;
  };
}

function evaluateSingleEpisode(task) {
  const { scenario, policyName, seed, pricing, valueTable, variants, deepOptions } = task;
  const profile = scenario.profile
    ? S.importProfile(scenario.profile)
    : S.createDefaultProfile(scenario.preset || (scenario.floor >= 9 ? "floor11-rush" : "balanced"));

  const run = S.createRun({
    startFloor: scenario.floor,
    seed,
    torchItemHrid: scenario.torchItemHrid || "/items/expert_torch",
    torchCount: scenario.torchCount ?? 40,
    shroudItemHrid: scenario.shroudItemHrid || "/items/expert_shroud",
    shroudCount: scenario.shroudCount ?? 8,
    beaconItemHrid: scenario.beaconItemHrid || "/items/expert_beacon",
    beaconCount: scenario.beaconCount ?? 6,
    profile,
    variants
  });

  const policy =
    policyName === "deep_planner"
      ? makeDeepPolicy(profile, { pricing, valueTable, ...(deepOptions || {}) })
      : policyName === "max_reveal"
        ? makeMaxRevealPolicy(profile)
        : policyName === "binary_a"
          ? makeBinaryAPolicy(profile)
          : makeFullAutoPolicy(profile);

  S.runPolicy(run, policy, { maxSteps: 250 });

  const exitCleared = rules.isRoomCleared({ roomData: run.roomData }, run.size - 1, run.size - 1);
  const vp = buildOfflineValueParams(S.toClientView(run), { pricing, valueTable });
  const directCosts = routePlan.directSupplyCosts(pricing);
  const realizedReward = routePlan.valueOfRewardVector(run.loot, pricing);
  const directSpent =
    run.usedSupplies.torchesSpent * directCosts.torch +
    run.usedSupplies.shroudsUsed * directCosts.shroud +
    run.usedSupplies.beaconsUsed * directCosts.beacon;
  const continuation = exitCleared
    ? vp.continuationValue(run.supplies.shroudCount, run.supplies.beaconCount, run.supplies.torchCount)
    : 0;
  const totalValue = realizedReward - directSpent - vp.lambdaTime * run.elapsedSeconds + continuation;

  return {
    seed,
    policy: policyName,
    scenarioId: scenario.id,
    floor: scenario.floor,
    exitCleared,
    treasuresClaimed: run.loot.treasuresClaimed,
    roomsCleared: run.loot.roomsCleared,
    shroudsUsed: run.usedSupplies.shroudsUsed,
    beaconsUsed: run.usedSupplies.beaconsUsed,
    torchesSpent: run.usedSupplies.torchesSpent,
    elapsedSeconds: run.elapsedSeconds,
    realizedReward,
    continuation,
    totalValue,
    loot: { ...run.loot }
  };
}

if (parentPort) {
  parentPort.on("message", (msg) => {
    try {
      if (msg.type === "batch") {
        const results = msg.tasks.map(evaluateSingleEpisode);
        parentPort.postMessage({ id: msg.id, ok: true, results });
      }
    } catch (error) {
      parentPort.postMessage({ id: msg.id, ok: false, error: error.message || String(error) });
    }
  });
}

export { evaluateSingleEpisode };
