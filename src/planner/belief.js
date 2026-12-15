// Particle belief model with exact hidden treasure count constraint and 20-room-type discrete mixture lookup.
(function (root, factory) {
  const api = factory(typeof module === "object" && module.exports ? require("./rules.js") : root.MwiLabyrinthRules);
  api.__factory = factory;
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MwiLabyrinthBelief = api;
})(globalThis, function (rules) {
  "use strict";

  const {
    ROOM_TYPE,
    SKILL_ROOMS,
    COMBAT_ROOMS,
    ROOM_DURATION_SECONDS,
    TRAVEL_SECONDS,
    floorLevelRange,
    treasureCountForFloor,
    getShroudSuccessRate,
    wouldRoomBeSkipped,
    isRoomVisible,
    normalizeVariants,
    createCounterRng
  } = rules;

  // Four-way room classification (integrated plan §3 & B doc §2.3).
  function classifyRoom(summary, params = {}) {
    const p = Number(summary.winRate) || 0;
    const sigma = Number(summary.shroudRate) || 0;
    const expectedSeconds = Number.isFinite(summary.expectedTotalSeconds) ? summary.expectedTotalSeconds : Infinity;
    const queueable = summary.queueable !== false;
    const lambdaTime = Math.max(0, Number(params.lambdaTime) || 0);
    const shroudEffectiveCost = sigma > 0 ? (Number(params.shroudUnitCost) || 0) / sigma : Infinity;
    const torchCost = Number(params.torchUnitCost) || 0;
    const rewardValue = Number(summary.rewardValue) || 0;
    const grindCost =
      p > 0 && Number.isFinite(expectedSeconds) ? torchCost + lambdaTime * expectedSeconds - rewardValue : Infinity;
    const shroudNetCost = shroudEffectiveCost + (params.shroudConsumesTorch ? torchCost : 0);

    const wouldBeSteadyOrGrindable = p >= 0.9 || (p > 0.05 && grindCost < shroudNetCost);
    const grindableIfManualIgnoreSkip = !queueable && wouldBeSteadyOrGrindable;

    if (queueable && p >= 0.9) {
      return {
        category: "steady",
        fightCost: Math.max(0, grindCost),
        fightNetValue: -grindCost,
        shroudCost: shroudNetCost,
        grindableIfManualIgnoreSkip: false
      };
    }
    if (queueable && p > 0.05 && grindCost < shroudNetCost) {
      return {
        category: "grindable",
        fightCost: Math.max(0, grindCost),
        fightNetValue: -grindCost,
        shroudCost: shroudNetCost,
        grindableIfManualIgnoreSkip: false
      };
    }
    if (sigma > 0) {
      return {
        category: "shroud",
        fightCost: queueable && p > 0.05 ? Math.max(0, grindCost) : Infinity,
        fightNetValue: queueable && p > 0.05 ? -grindCost : -Infinity,
        shroudCost: shroudNetCost,
        grindableIfManualIgnoreSkip
      };
    }
    if (queueable && p > 1e-4) {
      return {
        category: "grindable",
        fightCost: Math.max(0, grindCost),
        fightNetValue: -grindCost,
        shroudCost: Infinity,
        grindableIfManualIgnoreSkip: false
      };
    }
    return {
      category: "unsolvable",
      fightCost: Infinity,
      fightNetValue: -Infinity,
      shroudCost: Infinity,
      grindableIfManualIgnoreSkip
    };
  }

  // Build the 20-entry discrete mixture table for one floor over L ~ U[20F, 20F+20] (plan §5.3).
  function buildFloorMixture(options = {}) {
    const floor = Math.max(1, Math.floor(Number(options.floor) || 1));
    const range = floorLevelRange(floor);
    const variants = normalizeVariants(options.variants);
    const shroudItemHrid = options.shroudItemHrid || "/items/expert_shroud";
    const manualPathIgnoreSkip = Boolean(options.manualPathIgnoreSkip);
    const evaluateRoom = options.evaluateRoom;
    const challengeRewardValue = Number(options.challengeRewardValue) || 0;
    const torchUnitCost = Number(options.torchUnitCost) || 0;
    const shroudUnitCost = Number(options.shroudUnitCost) || 0;
    const lambdaTime = Math.max(0, Number(options.lambdaTime) || 0);

    const allMeta = [
      ...SKILL_ROOMS.map((s) => ({ ...s, isCombat: false, roomType: ROOM_TYPE.SKILLING })),
      ...COMBAT_ROOMS.map((c) => ({ ...c, isCombat: true, roomType: ROOM_TYPE.COMBAT }))
    ];

    const skillRatio = variants.skillingCombatRatio;
    const rawSkillW = SKILL_ROOMS.map((s) => Math.max(0, Number(variants.roomTypeWeights?.[s.key] ?? 1)));
    const rawCombatW = COMBAT_ROOMS.map((c) => Math.max(0, Number(variants.roomTypeWeights?.[c.key] ?? 1)));
    const sumSkillW = rawSkillW.reduce((a, b) => a + b, 0) || 1;
    const sumCombatW = rawCombatW.reduce((a, b) => a + b, 0) || 1;

    const entries = [];
    const levelCount = range.max - range.min + 1;

    for (let i = 0; i < allMeta.length; i++) {
      const meta = allMeta[i];
      const weight = meta.isCombat
        ? (1 - skillRatio) * (rawCombatW[i - SKILL_ROOMS.length] / sumCombatW)
        : skillRatio * (rawSkillW[i] / sumSkillW);

      let pSum = 0;
      let tsSum = 0;
      let tfSum = 0;
      let etSum = 0;
      let sigmaSum = 0;
      let queueableSum = 0;
      let bestCostSum = 0;
      let fightCostSum = 0;
      let shroudCostSum = 0;
      let passableSum = 0;
      let shroudNeedSum = 0;

      for (let lv = range.min; lv <= range.max; lv++) {
        const room = meta.isCombat
          ? { roomType: ROOM_TYPE.COMBAT, monsterHrid: meta.monsterHrid, recommendedLevel: lv }
          : { roomType: ROOM_TYPE.SKILLING, skillHrid: meta.skillHrid, recommendedLevel: lv };

        const ev =
          typeof evaluateRoom === "function"
            ? evaluateRoom(room)
            : {
                winRate: 0.5,
                avgClearSeconds: 60,
                avgFailSeconds: ROOM_DURATION_SECONDS,
                wouldSkip: false
              };

        const p = Math.min(1, Math.max(0, Number(ev?.winRate) || 0));
        const ts = Number.isFinite(ev?.avgClearSeconds) ? ev.avgClearSeconds : 60;
        const tf = Number.isFinite(ev?.avgFailSeconds) ? ev.avgFailSeconds : ROOM_DURATION_SECONDS;
        const et = p > 0 ? (p * ts + (1 - p) * tf + TRAVEL_SECONDS) / p : Infinity;
        const sigma = getShroudSuccessRate(shroudItemHrid, lv, { strict: true }) || 0;
        const skipped =
          typeof ev?.wouldSkip === "boolean"
            ? ev.wouldSkip
            : options.skipContext
              ? wouldRoomBeSkipped(room, options.skipContext)
              : false;
        const queueable = manualPathIgnoreSkip || !skipped;
        const cls = classifyRoom(
          {
            winRate: p,
            expectedTotalSeconds: et,
            shroudRate: sigma,
            queueable,
            rewardValue: challengeRewardValue
          },
          {
            lambdaTime,
            torchUnitCost,
            shroudUnitCost,
            shroudConsumesTorch: variants.shroudConsumesTorch
          }
        );

        const effectiveFight = cls.fightCost;
        const effectiveShroud = cls.shroudCost;
        const bestCost = Math.min(effectiveFight, effectiveShroud);
        const isPassable = cls.category === "steady" || cls.category === "grindable";
        const needsShroud = !isPassable && sigma > 0;

        pSum += p;
        tsSum += ts;
        tfSum += tf;
        etSum += Number.isFinite(et) ? Math.min(et, 3600) : 3600;
        sigmaSum += sigma;
        queueableSum += queueable ? 1 : 0;
        fightCostSum += Number.isFinite(effectiveFight) ? Math.min(effectiveFight, 1e6) : 1e6;
        shroudCostSum += Number.isFinite(effectiveShroud) ? Math.min(effectiveShroud, 1e6) : 1e6;
        bestCostSum += Number.isFinite(bestCost) ? Math.min(bestCost, 1e6) : 1e6;
        passableSum += isPassable ? 1 : 0;
        shroudNeedSum += needsShroud ? 1 / sigma : 0;
      }

      const avgP = pSum / levelCount;
      const avgSigma = sigmaSum / levelCount;
      const avgBestCost = bestCostSum / levelCount;
      const avgPassable = passableSum / levelCount;
      entries.push({
        key: meta.key,
        roomType: meta.roomType,
        skillHrid: meta.skillHrid || null,
        monsterHrid: meta.monsterHrid || null,
        weight,
        avgWinRate: avgP,
        avgClearSeconds: tsSum / levelCount,
        avgFailSeconds: tfSum / levelCount,
        avgExpectedSeconds: etSum / levelCount,
        avgShroudRate: avgSigma,
        queueableRate: queueableSum / levelCount,
        avgFightCost: fightCostSum / levelCount,
        avgShroudCost: shroudCostSum / levelCount,
        avgBestCost,
        passableRate: avgPassable,
        expectedShrouds: shroudNeedSum / levelCount
      });
    }

    // Aggregate challenge-room prior moments across the 20 discrete types.
    let meanCost = 0;
    let meanPassable = 0;
    let meanShrouds = 0;
    for (const e of entries) {
      meanCost += e.weight * e.avgBestCost;
      meanPassable += e.weight * e.passableRate;
      meanShrouds += e.weight * e.expectedShrouds;
    }
    let varCost = 0;
    for (const e of entries) {
      const diff = e.avgBestCost - meanCost;
      varCost += e.weight * diff * diff;
    }

    return {
      floor,
      levelRange: range,
      entries,
      challengePrior: {
        meanCost,
        varCost,
        passableProb: meanPassable,
        expectedShrouds: meanShrouds
      }
    };
  }

  function placementWeight(id, size, placement) {
    const x = id % size;
    const y = Math.floor(id / size);
    if (placement === "far_from_start") return x + y + 1;
    if (placement === "near_exit") return 1 / (size - 1 - x + (size - 1 - y) + 1);
    return 1;
  }

  // Build full belief state from a visible client observation (never touches hidden truth).
  function createBeliefState(obs, options = {}) {
    const floor = Math.max(1, Math.floor(Number(obs?.currentFloor) || 1));
    const size = Number(obs?.size) || rules.getGridSize(floor);
    const n = size * size;
    const exitId = n - 1;
    const variants = normalizeVariants(options.variants || obs?.variants);

    const unknownIds = [];
    let visibleUnclaimedTreasures = 0;
    let visibleClaimedTreasures = 0;

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const id = y * size + x;
        if (id === 0 || id === exitId) continue;
        if (!isRoomVisible(obs, x, y)) {
          unknownIds.push(id);
        } else {
          const room = obs.roomData[y][x];
          if (room?.roomType === ROOM_TYPE.TREASURE) {
            if (room.isCleared) visibleClaimedTreasures += 1;
            else visibleUnclaimedTreasures += 1;
          }
        }
      }
    }

    const expectedTotal = treasureCountForFloor(floor);
    const totalTreasures = Number.isInteger(obs?.treasureTotal) ? obs.treasureTotal : expectedTotal;
    const remainingTreasures = Number.isInteger(obs?.treasureRemaining)
      ? obs.treasureRemaining
      : Math.max(0, totalTreasures - visibleClaimedTreasures);
    // Exact hidden treasure count constraint (integrated plan §5.3).
    const hiddenTreasures = Math.min(unknownIds.length, Math.max(0, remainingTreasures - visibleUnclaimedTreasures));

    const mixture = options.mixture || buildFloorMixture({ ...options, floor, variants });

    // Per-cell treasure posterior probability (exact H / |U| under uniform placement).
    const weights = unknownIds.map((id) => placementWeight(id, size, variants.treasurePlacement));
    const weightSum = weights.reduce((a, b) => a + b, 0) || 1;
    const treasureProbByCell = new Float64Array(n);
    for (let i = 0; i < unknownIds.length; i++) {
      treasureProbByCell[unknownIds[i]] = Math.min(1, hiddenTreasures * (weights[i] / weightSum));
    }

    const torchUnitCost = Number(options.torchUnitCost) || 0;
    const treasureCost = variants.treasureConsumesTorch ? torchUnitCost : 0;
    const treasureValue = Number(options.treasureValue) || 0;
    const netTreasureCost = Math.max(0, treasureCost - treasureValue);

    const expectedCellCost = new Float64Array(n);
    const cellCostVariance = new Float64Array(n);
    const passableProbByCell = new Float64Array(n);

    for (const id of unknownIds) {
      const tau = treasureProbByCell[id];
      const ch = mixture.challengePrior;
      const mean = tau * netTreasureCost + (1 - tau) * ch.meanCost;
      const dT = netTreasureCost - mean;
      const dC = ch.meanCost - mean;
      const variance = tau * dT * dT + (1 - tau) * (ch.varCost + dC * dC);
      expectedCellCost[id] = mean;
      cellCostVariance[id] = variance;
      passableProbByCell[id] = tau + (1 - tau) * ch.passableProb;
    }

    return {
      floor,
      size,
      variants,
      unknownIds,
      totalTreasures,
      remainingTreasures,
      visibleUnclaimedTreasures,
      hiddenTreasures,
      mixture,
      treasureProbByCell,
      expectedCellCost,
      cellCostVariance,
      passableProbByCell
    };
  }

  // Sample a single deterministic truth particle by index pIdx (supports zero-skip parallel sharding).
  function sampleParticleAt(obs, belief, pIdx, seed = 202612, options = {}) {
    const size = belief.size;
    const unknownIds = belief.unknownIds;
    const H = belief.hiddenTreasures;
    const entries = belief.mixture.entries;
    const entryWeights = options.entryWeights || entries.map((e) => e.weight);
    const range = belief.mixture.levelRange;

    const rng = createCounterRng(seed, "belief", belief.floor, 0, 0, pIdx);
    const pool = unknownIds.slice();
    const treasureSet = new Set();
    for (let h = 0; h < H && pool.length > 0; h++) {
      if (belief.variants.treasurePlacement === "uniform") {
        const idx = Math.floor(rng.next() * pool.length);
        treasureSet.add(pool[idx]);
        pool.splice(idx, 1);
      } else {
        const w = pool.map((id) => placementWeight(id, size, belief.variants.treasurePlacement));
        const chosen = rng.weightedPick(pool, w);
        treasureSet.add(chosen);
        pool.splice(pool.indexOf(chosen), 1);
      }
    }

    const hiddenRooms = new Map();
    for (const id of unknownIds) {
      const x = id % size;
      const y = Math.floor(id / size);
      if (typeof options.customCellSampler === "function") {
        hiddenRooms.set(id, options.customCellSampler({ id, x, y, isTreasure: treasureSet.has(id), rng, belief }));
        continue;
      }
      if (treasureSet.has(id)) {
        hiddenRooms.set(id, {
          x,
          y,
          id,
          roomType: ROOM_TYPE.TREASURE,
          isCleared: false,
          revealed: false,
          entryCount: 0,
          failCount: 0
        });
      } else {
        const chosen = rng.weightedPick(entries, entryWeights);
        const lv = rng.int(range.min, range.max);
        hiddenRooms.set(id, {
          x,
          y,
          id,
          roomType: chosen.roomType,
          ...(chosen.skillHrid ? { skillHrid: chosen.skillHrid } : {}),
          ...(chosen.monsterHrid ? { monsterHrid: chosen.monsterHrid } : {}),
          recommendedLevel: lv,
          isCleared: false,
          revealed: false,
          entryCount: 0,
          failCount: 0
        });
      }
    }

    return {
      index: pIdx,
      seed: (seed + pIdx * 2654435761) >>> 0,
      hiddenRooms
    };
  }

  // Sample K full-board truth particles conditioned on the current observation and exact hidden treasure count H.
  function sampleParticles(obs, belief, count = 128, seed = 202612, options = {}) {
    const entries = belief.mixture.entries;
    const entryWeights = entries.map((e) => e.weight);
    const opts = { ...options, entryWeights };
    const particles = new Array(count);
    for (let pIdx = 0; pIdx < count; pIdx++) {
      particles[pIdx] = sampleParticleAt(obs, belief, pIdx, seed, opts);
    }
    return particles;
  }

  return {
    classifyRoom,
    buildFloorMixture,
    createBeliefState,
    sampleParticleAt,
    sampleParticles
  };
});
