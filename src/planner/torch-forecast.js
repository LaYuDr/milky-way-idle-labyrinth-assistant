// Pure torch endurance, next-floor red-room probability, floor torch demand, and cross-floor feasibility calculations.
(function (root, factory) {
  const api = factory(
    typeof module === "object" && module.exports ? require("./rules.js") : root.MwiLabyrinthRules,
    typeof module === "object" && module.exports ? require("./belief.js") : root.MwiLabyrinthBelief,
    typeof module === "object" && module.exports ? require("../core.js") : root.MwiLabyrinthCore
  );
  api.__factory = factory;
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MwiLabyrinthTorchForecast = api;
})(globalThis, function (rules, belief, core) {
  "use strict";

  const {
    ROOM_TYPE,
    SKILL_ROOMS,
    COMBAT_ROOMS,
    ROOM_META_BY_KEY,
    getGridSize,
    floorLevelRange,
    treasureCountForFloor,
    getTorchPreserveRate,
    normalizeVariants,
    createCounterRng
  } = rules;

  const TORCH_TIERS = Object.freeze([
    Object.freeze({ hrid: "/items/basic_torch", zh: "基础火把", shortZh: "基础", preserveRate: 0 }),
    Object.freeze({ hrid: "/items/advanced_torch", zh: "进阶火把", shortZh: "进阶", preserveRate: 0.1 }),
    Object.freeze({ hrid: "/items/expert_torch", zh: "专家火把", shortZh: "专家", preserveRate: 0.2 })
  ]);

  const TORCH_TIER_MAP = Object.freeze(Object.fromEntries(TORCH_TIERS.map((t) => [t.hrid, t])));

  const LOG_FACT_CACHE = [0];
  function logFactorial(n) {
    for (let i = LOG_FACT_CACHE.length; i <= n; i++) {
      LOG_FACT_CACHE[i] = LOG_FACT_CACHE[i - 1] + Math.log(i);
    }
    return LOG_FACT_CACHE[n];
  }

  function clamp01(value) {
    return Math.min(1, Math.max(0, Number(value) || 0));
  }

  function binomialPmf(n, p, k) {
    if (k < 0 || k > n || n < 0) return 0;
    if (n === 0) return k === 0 ? 1 : 0;
    if (p <= 0) return k === 0 ? 1 : 0;
    if (p >= 1) return k === n ? 1 : 0;
    return Math.exp(
      logFactorial(n) - logFactorial(k) - logFactorial(n - k) + k * Math.log(p) + (n - k) * Math.log(1 - p)
    );
  }

  function binomialCdf(n, p, limit) {
    if (limit < 0) return 0;
    if (n <= 0 || limit >= n) return 1;
    if (p <= 0) return 1;
    if (p >= 1) return limit >= n ? 1 : 0;
    const lnP = Math.log(p);
    const lnQ = Math.log(1 - p);
    const lfN = logFactorial(n);
    const maxK = Math.min(n, Math.floor(limit));
    let sum = 0;
    for (let k = 0; k <= maxK; k++) {
      sum += Math.exp(lfN - logFactorial(k) - logFactorial(n - k) + k * lnP + (n - k) * lnQ);
    }
    return Math.min(1, Math.max(0, sum));
  }

  function getTorchMeta(torchItemHrid) {
    if (torchItemHrid && Object.hasOwn(TORCH_TIER_MAP, torchItemHrid)) {
      return { ...TORCH_TIER_MAP[torchItemHrid], known: true };
    }
    const preserveRate = getTorchPreserveRate(torchItemHrid);
    return {
      hrid: torchItemHrid || "",
      zh: "火把",
      shortZh: "火把",
      preserveRate,
      known: false
    };
  }

  // Exact probability that T torches allow entering all m billed rooms before reaching 0 torches.
  // Because torches must be >= 1 BEFORE the m-th entry, the first m-1 entries may consume at most T-1 torches.
  function probCanEnterRooms(billedRooms, torchCount, preserveRate) {
    const m = Math.max(0, Math.floor(Number(billedRooms) || 0));
    const T = Math.max(0, Math.floor(Number(torchCount) || 0));
    const q = clamp01(1 - clamp01(preserveRate));
    if (m <= 0) return 1;
    if (T <= 0) return 0;
    if (m <= T) return 1;
    if (q >= 1) return 0;
    if (q <= 0) return 1;
    return binomialCdf(m - 1, q, T - 1);
  }

  // Largest integer k >= T such that P(N >= k) >= minProb.
  function maxRoomsAtProb(torchCount, preserveRate, minProb) {
    const T = Math.max(0, Math.floor(Number(torchCount) || 0));
    if (T <= 0) return 0;
    const r = clamp01(preserveRate);
    const q = 1 - r;
    if (r <= 0) return T;
    if (q <= 0) return Infinity;
    let lo = T;
    let hi = Math.max(T + 1, Math.ceil(T / q) + 4);
    while (probCanEnterRooms(hi, T, r) >= minProb && hi < 50000) {
      lo = hi;
      hi = Math.min(50000, hi * 2);
    }
    while (lo < hi) {
      const mid = Math.floor((lo + hi + 1) / 2);
      if (probCanEnterRooms(mid, T, r) >= minProb) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  // Smallest integer T >= 0 such that probCanEnterRooms(m, T, preserveRate) >= targetProb.
  function minTorchesForProb(billedRooms, preserveRate, targetProb = 0.9) {
    const m = Math.max(0, Math.floor(Number(billedRooms) || 0));
    if (m <= 0) return 0;
    const r = clamp01(preserveRate);
    const q = 1 - r;
    if (r <= 0) return m;
    if (q <= 0) return 1;
    let lo = 1;
    let hi = m;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (probCanEnterRooms(m, mid, r) >= targetProb) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  // Exact Negative Binomial endurance distribution for T torches.
  function evaluateTorchEndurance(torchCount, torchItemHrid) {
    const T = Math.max(0, Math.floor(Number(torchCount) || 0));
    const meta = getTorchMeta(torchItemHrid);
    const r = meta.preserveRate;
    const q = clamp01(1 - r);
    if (T <= 0) {
      return {
        ...meta,
        torchCount: 0,
        consumeProb: q,
        guaranteedRooms: 0,
        expectedRooms: 0,
        expectedExtraRooms: 0,
        stdRooms: 0,
        p90Rooms: 0,
        p50Rooms: 0,
        p10Rooms: 0
      };
    }
    const expectedRooms = q > 0 ? T / q : Infinity;
    const stdRooms = q > 0 ? Math.sqrt(T * r) / q : 0;
    return {
      ...meta,
      torchCount: T,
      consumeProb: q,
      guaranteedRooms: T,
      expectedRooms,
      expectedExtraRooms: Number.isFinite(expectedRooms) ? expectedRooms - T : Infinity,
      stdRooms,
      p90Rooms: maxRoomsAtProb(T, r, 0.9),
      p50Rooms: maxRoomsAtProb(T, r, 0.5),
      p10Rooms: maxRoomsAtProb(T, r, 0.1)
    };
  }

  // Exact route torch survival and remaining-torch distribution for m billed rooms starting from T torches.
  function evaluateRouteTorchOutcome(torchCount, billedRooms, torchItemHrid) {
    const T = Math.max(0, Math.floor(Number(torchCount) || 0));
    const m = Math.max(0, Math.floor(Number(billedRooms) || 0));
    const meta = getTorchMeta(torchItemHrid);
    const r = meta.preserveRate;
    const q = clamp01(1 - r);

    const enterProb = probCanEnterRooms(m, T, r);
    const surviveWithSpareProb = T <= 0 ? 0 : m <= 0 ? 1 : binomialCdf(m, q, T - 1);
    const expectedConsumed = m * q;

    // Exact E[remaining] = sum_{k=0}^{min(m, T-1)} (T - k) * P(Binomial(m, q) == k).
    let expectedRemaining = 0;
    if (T > 0) {
      if (m <= 0) {
        expectedRemaining = T;
      } else {
        const limit = Math.min(m, T - 1);
        for (let k = 0; k <= limit; k++) {
          expectedRemaining += (T - k) * binomialPmf(m, q, k);
        }
      }
    }

    // Largest integer rem in [0, T] with P(remaining >= rem) >= 0.90.
    let p90Remaining = 0;
    if (T > 0) {
      if (m <= 0) {
        p90Remaining = T;
      } else {
        for (let rem = T; rem >= 1; rem--) {
          if (binomialCdf(m, q, T - rem) >= 0.9) {
            p90Remaining = rem;
            break;
          }
        }
      }
    }

    const status = enterProb >= 0.95 ? "safe" : enterProb >= 0.7 ? "warn" : "danger";
    return {
      ...meta,
      torchCount: T,
      billedRooms: m,
      expectedConsumed,
      expectedRemaining,
      p90Remaining,
      enterProb,
      surviveWithSpareProb,
      status,
      insufficient: enterProb < 0.95
    };
  }

  function readRoomCutoff(key, isCombat, skipContext) {
    if (!skipContext || !key) return null;
    const meta = ROOM_META_BY_KEY?.[key] || null;
    const sampleRoom = isCombat
      ? { roomType: ROOM_TYPE.COMBAT, monsterHrid: meta?.monsterHrid || `/monsters/${key}`, recommendedLevel: 1 }
      : { roomType: ROOM_TYPE.SKILLING, skillHrid: meta?.skillHrid || `/skills/${key}`, recommendedLevel: 1 };

    let eff;
    if (typeof skipContext.getEffectiveLevel === "function")
      eff = Number(skipContext.getEffectiveLevel(sampleRoom, key));
    else if (skipContext.effectiveLevels && Object.hasOwn(skipContext.effectiveLevels, key))
      eff = Number(skipContext.effectiveLevels[key]);
    else if (skipContext.profile?.rooms?.[key]) eff = Number(skipContext.profile.rooms[key].effectiveLevel);

    let thr;
    if (typeof skipContext.getSkipThreshold === "function") thr = Number(skipContext.getSkipThreshold(key, sampleRoom));
    else if (skipContext.skipThresholds && Object.hasOwn(skipContext.skipThresholds, key))
      thr = Number(skipContext.skipThresholds[key]);
    else if (skipContext.profile?.rooms?.[key]) thr = Number(skipContext.profile.rooms[key].skipThreshold);

    if (!Number.isFinite(eff) || eff <= 0 || !Number.isFinite(thr)) return null;
    return {
      effectiveLevel: eff,
      skipThreshold: thr,
      cutoffLevel: Math.ceil(eff + thr)
    };
  }

  // Detailed 20-room-type red-room probability analysis for any floor F.
  function analyzeFloorRedRooms(floor, options = {}) {
    const f = Math.max(1, Math.floor(Number(floor) || 1));
    const size = getGridSize(f);
    const totalRooms = Math.max(0, size * size - 2);
    const treasureCount = treasureCountForFloor(f);
    const challengeRooms = Math.max(0, totalRooms - treasureCount);
    const range = floorLevelRange(f);
    const variants = normalizeVariants(options.variants);
    const skipContext = options.skipContext || null;

    const mixture = belief.buildFloorMixture({
      floor: f,
      skipContext,
      variants,
      shroudItemHrid: options.shroudItemHrid || "/items/expert_shroud"
    });

    const alwaysRed = [];
    const partialRed = [];
    const alwaysWhite = [];
    let skillingRedSum = 0;
    let skillingCount = 0;
    let combatRedSum = 0;
    let combatCount = 0;

    for (const entry of mixture.entries) {
      const isCombat = entry.roomType === ROOM_TYPE.COMBAT;
      const cutoff = readRoomCutoff(entry.key, isCombat, skipContext);
      const item = {
        key: entry.key,
        zh: entry.zh || ROOM_META_BY_KEY?.[entry.key]?.zh || entry.key,
        isCombat,
        redRate: entry.redRate,
        passableRate: entry.passableRate,
        cutoffLevel: cutoff ? cutoff.cutoffLevel : null,
        effectiveLevel: cutoff ? cutoff.effectiveLevel : null,
        skipThreshold: cutoff ? cutoff.skipThreshold : null,
        avgRedShroudRate: entry.avgRedShroudRate
      };
      if (isCombat) {
        combatRedSum += entry.redRate;
        combatCount += 1;
      } else {
        skillingRedSum += entry.redRate;
        skillingCount += 1;
      }
      if (entry.redRate >= 1 - 1e-9) alwaysRed.push(item);
      else if (entry.redRate <= 1e-9) alwaysWhite.push(item);
      else partialRed.push(item);
    }

    alwaysRed.sort((a, b) => Number(a.isCombat) - Number(b.isCombat) || a.key.localeCompare(b.key));
    partialRed.sort((a, b) => b.redRate - a.redRate || a.key.localeCompare(b.key));
    alwaysWhite.sort((a, b) => Number(a.isCombat) - Number(b.isCombat) || a.key.localeCompare(b.key));

    const challengeRedProb = clamp01(mixture.challengePrior.redProb);
    const skillingRedProb = skillingCount > 0 ? skillingRedSum / skillingCount : 0;
    const combatRedProb = combatCount > 0 ? combatRedSum / combatCount : 0;
    const unknownCellRedProb = totalRooms > 0 ? (challengeRooms / totalRooms) * challengeRedProb : 0;
    const expectedRedRooms = challengeRooms * challengeRedProb;

    let deltaChallengeRedProb = null;
    let newlyAlwaysRed = [];
    if (Number.isInteger(options.baselineFloor) && options.baselineFloor >= 1 && options.baselineFloor !== f) {
      const base = analyzeFloorRedRooms(options.baselineFloor, {
        ...options,
        baselineFloor: null
      });
      deltaChallengeRedProb = challengeRedProb - base.challengeRedProb;
      const baseRedKeys = new Set(base.alwaysRed.map((item) => item.key));
      newlyAlwaysRed = alwaysRed.filter((item) => !baseRedKeys.has(item.key));
    }

    return {
      floor: f,
      size,
      levelRange: range,
      totalRooms,
      treasureCount,
      challengeRooms,
      challengeRedProb,
      challengePassableProb: clamp01(1 - challengeRedProb),
      skillingRedProb,
      combatRedProb,
      unknownCellRedProb,
      expectedRedRooms,
      avgRedShroudRate: mixture.challengePrior.avgRedShroudRate,
      skipContextKnown: Boolean(mixture.challengePrior.skipContextKnown),
      knownRoomTypeCount: mixture.challengePrior.knownRoomTypeCount || 0,
      alwaysRed,
      partialRed,
      alwaysWhite,
      deltaChallengeRedProb,
      newlyAlwaysRed
    };
  }

  function gridNeighbors(id, size) {
    if (core && typeof core.neighbors === "function") return core.neighbors(id, size);
    const x = id % size;
    const y = Math.floor(id / size);
    const out = [];
    if (x + 1 < size) out.push(id + 1);
    if (x > 0) out.push(id - 1);
    if (y + 1 < size) out.push(id + size);
    if (y > 0) out.push(id - size);
    return out;
  }

  // Dijkstra minimizing (shroudsUsed * SHROUD_WEIGHT + billedRooms) from start (0) to all cells.
  function runGridShortestPaths(size, isRed, shroudCostPerRed, exitConsumesTorch) {
    const n = size * size;
    const exitId = n - 1;
    const SHROUD_WEIGHT = 1000;
    const dist = new Float64Array(n);
    const billed = new Int32Array(n);
    const shrouds = new Float64Array(n);
    const visited = new Uint8Array(n);
    dist.fill(Infinity);
    dist[0] = 0;

    for (let iter = 0; iter < n; iter++) {
      let u = -1;
      let best = Infinity;
      for (let i = 0; i < n; i++) {
        if (!visited[i] && dist[i] < best) {
          best = dist[i];
          u = i;
        }
      }
      if (u < 0) break;
      visited[u] = 1;
      const nbrs = gridNeighbors(u, size);
      for (let j = 0; j < nbrs.length; j++) {
        const v = nbrs[j];
        if (visited[v]) continue;
        let addBilled = 0;
        let addShroud = 0;
        if (v === exitId) {
          addBilled = exitConsumesTorch ? 1 : 0;
        } else if (isRed[v]) {
          if (!Number.isFinite(shroudCostPerRed)) continue;
          addShroud = shroudCostPerRed;
          addBilled = 0; // Shroud-cleared rooms do not consume torches (verified 0/76).
        } else {
          addBilled = 1;
        }
        const cand = dist[u] + addShroud * SHROUD_WEIGHT + addBilled;
        if (cand < dist[v]) {
          dist[v] = cand;
          billed[v] = billed[u] + addBilled;
          shrouds[v] = shrouds[u] + addShroud;
        }
      }
    }
    return { dist, billed, shrouds };
  }

  const DEMAND_CACHE = new Map();
  const DEMAND_CACHE_MAX = 128;

  // Compute smallest T such that average over sample billed-room counts of probCanEnterRooms(m_s, T, r) >= targetProb.
  function minTorchesForSampleMixture(sampleBilledList, preserveRate, targetProb = 0.9) {
    if (!sampleBilledList.length) return 0;
    let maxM = 0;
    for (let i = 0; i < sampleBilledList.length; i++) {
      if (sampleBilledList[i] > maxM) maxM = sampleBilledList[i];
    }
    if (maxM <= 0) return 0;
    let lo = 1;
    let hi = maxM;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      let sum = 0;
      for (let i = 0; i < sampleBilledList.length; i++) {
        sum += probCanEnterRooms(sampleBilledList[i], mid, preserveRate);
      }
      if (sum / sampleBilledList.length >= targetProb) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  // Estimate next-floor torch and shroud demand using deterministic seeded percolation sampling.
  function estimateFloorTorchDemand(floor, options = {}) {
    const f = Math.max(1, Math.floor(Number(floor) || 1));
    const size = getGridSize(f);
    const n = size * size;
    const exitId = n - 1;
    const totalRooms = Math.max(0, n - 2);
    const treasureCount = treasureCountForFloor(f);
    const torchMeta = getTorchMeta(options.torchItemHrid || "/items/expert_torch");
    const preserveRate = torchMeta.preserveRate;
    const consumeProb = clamp01(1 - preserveRate);
    const variants = normalizeVariants(options.variants);
    const redAnalysis = options.redAnalysis || analyzeFloorRedRooms(f, options);
    const redProb = clamp01(redAnalysis.challengeRedProb);
    const avgRedShroudRate = Number(redAnalysis.avgRedShroudRate) || 0;
    const shroudCostPerRed = avgRedShroudRate > 1e-6 ? 1 / avgRedShroudRate : Infinity;
    const beaconCount = Math.max(0, Math.floor(Number(options.beaconCount ?? 0)));
    const samples = Math.max(16, Math.min(256, Math.floor(Number(options.samples) || 64)));

    const visionBucket = beaconCount >= 2 ? 2 : beaconCount === 1 ? 1 : 0;
    const cacheKey = [
      f,
      Math.round(redProb * 10000),
      Math.round(avgRedShroudRate * 10000),
      Math.round(preserveRate * 1000),
      visionBucket,
      variants.exitConsumesTorch ? 1 : 0,
      samples
    ].join("|");
    const cached = DEMAND_CACHE.get(cacheKey);
    if (cached) return cached;

    // Exploration friction accounts for blind dead-ends when player does not know the full floor layout.
    const friction =
      visionBucket === 2 ? 0.05 + 0.1 * redProb : visionBucket === 1 ? 0.08 + 0.16 * redProb : 0.12 + 0.22 * redProb;

    const minBilledRooms = 2 * (size - 1) - (variants.exitConsumesTorch ? 0 : 1);
    const rushBilledSamples = [];
    const balancedBilledSamples = [];
    let rushBilledSum = 0;
    let rushShroudSum = 0;
    let balancedBilledSum = 0;
    let balancedShroudSum = 0;
    let unreachableCount = 0;

    const candidateCells = [];
    for (let id = 1; id < exitId; id++) candidateCells.push(id);
    const targetBalancedTreasures = Math.min(treasureCount, Math.max(1, Math.ceil(treasureCount * 0.5)));

    for (let s = 0; s < samples; s++) {
      const rng = createCounterRng(0x544f5243 + s * 7919, "mapgen", f, size, visionBucket, s);
      const isTreasure = new Uint8Array(n);
      const isRed = new Uint8Array(n);

      // Partial Fisher-Yates for treasure rooms.
      const pool = candidateCells.slice();
      const treasureIds = [];
      for (let t = 0; t < treasureCount && t < pool.length; t++) {
        const pickIdx = t + Math.floor(rng.next() * (pool.length - t));
        const chosen = pool[pickIdx];
        pool[pickIdx] = pool[t];
        isTreasure[chosen] = 1;
        treasureIds.push(chosen);
      }

      for (let id = 1; id < exitId; id++) {
        if (!isTreasure[id] && rng.next() < redProb) {
          isRed[id] = 1;
        }
      }

      const sp = runGridShortestPaths(size, isRed, shroudCostPerRed, variants.exitConsumesTorch !== false);
      if (!Number.isFinite(sp.dist[exitId])) {
        unreachableCount += 1;
        const fallbackBilled = Math.max(minBilledRooms, Math.round(minBilledRooms * (1 + friction)));
        rushBilledSamples.push(fallbackBilled);
        balancedBilledSamples.push(Math.min(totalRooms + 1, fallbackBilled + targetBalancedTreasures * 2));
        rushBilledSum += fallbackBilled;
        balancedBilledSum += Math.min(totalRooms + 1, fallbackBilled + targetBalancedTreasures * 2);
        continue;
      }

      const baseBilled = sp.billed[exitId];
      const baseShrouds = sp.shrouds[exitId];
      const exitFee = variants.exitConsumesTorch !== false ? 1 : 0;
      const moveBilled = Math.max(0, baseBilled - exitFee);
      const maxNonShroud = Math.max(baseBilled, totalRooms + exitFee - Math.ceil(baseShrouds));
      const rushBilled = Math.min(
        maxNonShroud,
        Math.max(baseBilled, Math.round(exitFee + moveBilled * (1 + friction)))
      );

      // Estimate extra billed rooms / shrouds for picking up ~half the floor's treasures along the way.
      let extraBilled = 0;
      let extraShrouds = 0;
      if (treasureIds.length > 0) {
        const treasureCosts = treasureIds
          .filter((tid) => Number.isFinite(sp.dist[tid]))
          .map((tid) => {
            const tx = tid % size;
            const ty = Math.floor(tid / size);
            // Distance off main diagonal approximates detour overhead relative to start->exit spine.
            const diagOff = Math.abs(tx - ty);
            const approxDetour = Math.max(1, Math.min(sp.billed[tid], Math.round(1 + diagOff * 0.85)));
            const approxShroudDetour = Math.max(0, sp.shrouds[tid] - baseShrouds * 0.5) * 0.5;
            return { approxDetour, approxShroudDetour };
          })
          .sort((a, b) => a.approxShroudDetour - b.approxShroudDetour || a.approxDetour - b.approxDetour);
        const take = Math.min(targetBalancedTreasures, treasureCosts.length);
        for (let k = 0; k < take; k++) {
          extraBilled += treasureCosts[k].approxDetour;
          extraShrouds += treasureCosts[k].approxShroudDetour;
        }
      }
      const balancedBilled = Math.min(totalRooms + exitFee, Math.max(rushBilled, Math.round(rushBilled + extraBilled)));
      const balancedShrouds = baseShrouds + extraShrouds;

      rushBilledSamples.push(rushBilled);
      balancedBilledSamples.push(balancedBilled);
      rushBilledSum += rushBilled;
      rushShroudSum += baseShrouds;
      balancedBilledSum += balancedBilled;
      balancedShroudSum += balancedShrouds;
    }

    const rushMeanBilled = rushBilledSum / samples;
    const balancedMeanBilled = balancedBilledSum / samples;
    const rushSorted = rushBilledSamples.slice().sort((a, b) => a - b);
    const balSorted = balancedBilledSamples.slice().sort((a, b) => a - b);
    const p90Idx = Math.min(samples - 1, Math.floor(samples * 0.9));

    const result = {
      floor: f,
      size,
      preserveRate,
      torchItemHrid: torchMeta.hrid,
      samples,
      unreachableRate: unreachableCount / samples,
      minPath: {
        billedRooms: minBilledRooms,
        expectedTorches: minBilledRooms * consumeProb,
        p90Torches: minTorchesForProb(minBilledRooms, preserveRate, 0.9)
      },
      rush: {
        meanBilledRooms: rushMeanBilled,
        p90BilledRooms: rushSorted[p90Idx],
        expectedTorches: rushMeanBilled * consumeProb,
        p90Torches: minTorchesForSampleMixture(rushBilledSamples, preserveRate, 0.9),
        expectedShrouds: rushShroudSum / samples,
        sampleBilledRooms: rushBilledSamples
      },
      balanced: {
        meanBilledRooms: balancedMeanBilled,
        p90BilledRooms: balSorted[p90Idx],
        expectedTorches: balancedMeanBilled * consumeProb,
        p90Torches: minTorchesForSampleMixture(balancedBilledSamples, preserveRate, 0.9),
        expectedShrouds: balancedShroudSum / samples,
        sampleBilledRooms: balancedBilledSamples
      }
    };

    if (DEMAND_CACHE.size >= DEMAND_CACHE_MAX) {
      const oldestKey = DEMAND_CACHE.keys().next().value;
      DEMAND_CACHE.delete(oldestKey);
    }
    DEMAND_CACHE.set(cacheKey, result);
    return result;
  }

  // Joint probability that currentTorchCount covers currentBilledRooms PLUS one sampled next-floor rush path.
  function probSurviveCurrentPlusSamples(torchCount, currentBilledRooms, sampleBilledRooms, preserveRate) {
    if (!Array.isArray(sampleBilledRooms) || !sampleBilledRooms.length) {
      return probCanEnterRooms(currentBilledRooms, torchCount, preserveRate);
    }
    const base = Math.max(0, Math.floor(Number(currentBilledRooms) || 0));
    let sum = 0;
    for (let i = 0; i < sampleBilledRooms.length; i++) {
      sum += probCanEnterRooms(base + sampleBilledRooms[i], torchCount, preserveRate);
    }
    return sum / sampleBilledRooms.length;
  }

  // Evaluate whether spare shrouds can be spent on white challenge rooms to rescue a tight torch budget.
  function evaluateShroudSwapAdvice({
    torchCount,
    preserveRate,
    billedRooms,
    shroudCount,
    routeShrouds,
    swappableWhiteRooms
  }) {
    const baseProb = probCanEnterRooms(billedRooms, torchCount, preserveRate);
    const spareShrouds = Math.max(
      0,
      Math.floor(Number(shroudCount) || 0) - Math.max(0, Math.floor(Number(routeShrouds) || 0))
    );
    const swappable = Math.max(0, Math.floor(Number(swappableWhiteRooms) || 0));
    const maxSwap = Math.min(spareShrouds, swappable);
    if (baseProb >= 0.9 || maxSwap <= 0) {
      return { recommended: false, swapCount: 0, beforeProb: baseProb, afterProb: baseProb, spareShrouds };
    }
    let chosen = maxSwap;
    for (let k = 1; k <= maxSwap; k++) {
      if (probCanEnterRooms(Math.max(0, billedRooms - k), torchCount, preserveRate) >= 0.95) {
        chosen = k;
        break;
      }
    }
    const afterProb = probCanEnterRooms(Math.max(0, billedRooms - chosen), torchCount, preserveRate);
    if (afterProb <= baseProb + 0.02) {
      return { recommended: false, swapCount: 0, beforeProb: baseProb, afterProb: baseProb, spareShrouds };
    }
    return {
      recommended: true,
      swapCount: chosen,
      beforeProb: baseProb,
      afterProb,
      spareShrouds
    };
  }

  // Multi-floor prep calculator comparing all 3 torch tiers from startFloor through targetFloor (inclusive).
  function estimatePrepTorches(startFloor, targetFloor, options = {}) {
    const start = Math.max(1, Math.floor(Number(startFloor) || 1));
    const end = Math.max(start, Math.min(start + 19, Math.floor(Number(targetFloor) || start)));
    const mode = options.mode === "balanced" ? "balanced" : "rush";
    const floors = [];
    let totalBilledRooms = 0;
    let totalShrouds = 0;

    for (let f = start; f <= end; f++) {
      const red = analyzeFloorRedRooms(f, options);
      const demand = estimateFloorTorchDemand(f, { ...options, redAnalysis: red });
      const leg = demand[mode];
      totalBilledRooms += leg.meanBilledRooms;
      totalShrouds += leg.expectedShrouds;
      floors.push({
        floor: f,
        challengeRedProb: red.challengeRedProb,
        meanBilledRooms: leg.meanBilledRooms,
        expectedShrouds: leg.expectedShrouds
      });
    }

    const roundedBilled = Math.max(0, Math.round(totalBilledRooms));
    const basicExpected = totalBilledRooms;
    const tiers = TORCH_TIERS.map((tier) => {
      const q = 1 - tier.preserveRate;
      const expectedTorches = totalBilledRooms * q;
      const p90Torches = minTorchesForProb(roundedBilled, tier.preserveRate, 0.9);
      return {
        ...tier,
        expectedTorches,
        p90Torches,
        savedVsBasic: Math.max(0, basicExpected - expectedTorches)
      };
    });

    return {
      startFloor: start,
      targetFloor: end,
      floorCount: end - start + 1,
      mode,
      totalBilledRooms,
      totalShrouds,
      floors,
      tiers
    };
  }

  // Full cross-floor snapshot combining endurance, current route outcome, next-floor forecast, and Go/No-Go verdict.
  function evaluateCrossFloorPlan(params = {}) {
    const currentFloor = Math.max(1, Math.floor(Number(params.currentFloor) || 1));
    const previewFloor = Math.max(currentFloor + 1, Math.floor(Number(params.previewFloor) || currentFloor + 1));
    const torchCount = Math.max(0, Math.floor(Number(params.torchCount) || 0));
    const torchItemHrid = params.torchItemHrid || "/items/expert_torch";
    const shroudCount = Math.max(0, Math.floor(Number(params.shroudCount) || 0));
    const shroudItemHrid = params.shroudItemHrid || "/items/expert_shroud";
    const beaconCount = Math.max(0, Math.floor(Number(params.beaconCount) || 0));
    const currentRouteBilledRooms = Math.max(0, Math.floor(Number(params.currentRouteBilledRooms) || 0));
    const currentRouteShrouds = Math.max(0, Math.floor(Number(params.currentRouteShrouds) || 0));
    const swappableWhiteRooms = Math.max(0, Math.floor(Number(params.swappableWhiteRooms) || 0));
    const freeRetryRooms = Math.max(0, Math.floor(Number(params.freeRetryRooms) || 0));
    const currentVisibleUnclaimedTreasures = Math.max(
      0,
      Math.floor(Number(params.currentVisibleUnclaimedTreasures) || 0)
    );
    const skipContext = params.skipContext || null;
    const variants = normalizeVariants(params.variants);

    const endurance = evaluateTorchEndurance(torchCount, torchItemHrid);
    const currentRoute = evaluateRouteTorchOutcome(torchCount, currentRouteBilledRooms, torchItemHrid);
    const shroudSwapAdvice = evaluateShroudSwapAdvice({
      torchCount,
      preserveRate: endurance.preserveRate,
      billedRooms: currentRouteBilledRooms,
      shroudCount,
      routeShrouds: currentRouteShrouds,
      swappableWhiteRooms
    });

    const floorOptions = { skipContext, variants, torchItemHrid, shroudItemHrid, beaconCount };
    const immediateNextFloor = currentFloor + 1;
    const immediateRed = analyzeFloorRedRooms(immediateNextFloor, {
      ...floorOptions,
      baselineFloor: currentFloor
    });
    const immediateDemand = estimateFloorTorchDemand(immediateNextFloor, {
      ...floorOptions,
      redAnalysis: immediateRed
    });

    const previewRed =
      previewFloor === immediateNextFloor
        ? immediateRed
        : analyzeFloorRedRooms(previewFloor, {
            ...floorOptions,
            baselineFloor: currentFloor
          });
    const previewDemand =
      previewFloor === immediateNextFloor
        ? immediateDemand
        : estimateFloorTorchDemand(previewFloor, {
            ...floorOptions,
            redAnalysis: previewRed
          });

    const nextFloorRushProb = probSurviveCurrentPlusSamples(
      torchCount,
      currentRouteBilledRooms,
      immediateDemand.rush.sampleBilledRooms,
      endurance.preserveRate
    );
    const carryoverTorches = currentRoute.expectedRemaining;
    const carryoverP90Torches = currentRoute.p90Remaining;
    const carryoverShrouds = Math.max(0, shroudCount - currentRouteShrouds);
    const nextShroudTight =
      immediateDemand.rush.expectedShrouds > 0.25 && carryoverShrouds + 0.25 < immediateDemand.rush.expectedShrouds;

    // Estimate how many additional floors ahead remain reachable at >= 50% rush probability.
    let cumulativeBilled = currentRouteBilledRooms;
    let additionalReachableFloors = 0;
    for (let step = 1; step <= 8; step++) {
      const f = currentFloor + step;
      const d = f === immediateNextFloor ? immediateDemand : estimateFloorTorchDemand(f, floorOptions);
      cumulativeBilled += Math.round(d.rush.meanBilledRooms);
      if (probCanEnterRooms(cumulativeBilled, torchCount, endurance.preserveRate) >= 0.5) {
        additionalReachableFloors = step;
      } else {
        break;
      }
    }

    let verdict = "go";
    let verdictLabel = "可冲";
    let advice = `下层直冲 ${Math.round(nextFloorRushProb * 100)}%`;
    if (currentRoute.enterProb < 0.7) {
      verdict = "stop";
      verdictLabel = "火把告急";
      advice = shroudSwapAdvice.recommended
        ? `斗篷替 ${shroudSwapAdvice.swapCount} 白房 → 够 ${Math.round(shroudSwapAdvice.afterProb * 100)}%`
        : "勿盲探 · 直奔出口/收尾";
    } else if (nextFloorRushProb < 0.35 || (immediateDemand.unreachableRate > 0.5 && carryoverShrouds <= 0)) {
      verdict = "stop";
      verdictLabel = "建议收尾";
      advice =
        currentVisibleUnclaimedTreasures > 0
          ? `下层仅 ${Math.round(nextFloorRushProb * 100)}% · 优先吃本层 ${currentVisibleUnclaimedTreasures} 宝`
          : `下层仅 ${Math.round(nextFloorRushProb * 100)}% · 本层收尾`;
    } else if (nextFloorRushProb < 0.75 || nextShroudTight) {
      verdict = "tight";
      verdictLabel = "紧平衡";
      advice = nextShroudTight
        ? `下层 ${Math.round(nextFloorRushProb * 100)}% · 缺篷(需${immediateDemand.rush.expectedShrouds.toFixed(1)}/余${carryoverShrouds})`
        : `下层 ${Math.round(nextFloorRushProb * 100)}% · 少绕支线`;
    } else if (additionalReachableFloors >= 2) {
      advice = `下层直冲 ${Math.round(nextFloorRushProb * 100)}% · 约可至F${currentFloor + additionalReachableFloors}`;
    }

    return {
      currentFloor,
      previewFloor,
      endurance,
      currentRoute,
      shroudSwapAdvice,
      freeRetryRooms,
      carryover: {
        expectedTorches: carryoverTorches,
        p90Torches: carryoverP90Torches,
        shrouds: carryoverShrouds
      },
      immediateNext: {
        floor: immediateNextFloor,
        red: immediateRed,
        demand: immediateDemand
      },
      preview: {
        floor: previewFloor,
        red: previewRed,
        demand: previewDemand
      },
      crossFloor: {
        verdict,
        verdictLabel,
        advice,
        nextFloorRushProb,
        additionalReachableFloors,
        estimatedMaxFloor: currentFloor + additionalReachableFloors
      }
    };
  }

  // Passive run-level torch preservation tracker (never reads hidden rooms or sends messages).
  function createRunTorchTracker() {
    let runKey = null;
    let floor = null;
    let seenEntered = new Set();
    let exitWasEntered = false;
    let lastTorchCount = null;
    let lastShroudCount = null;
    let totalBilled = 0;
    let totalConsumed = 0;
    let totalSaved = 0;

    function reset(nextRunKey) {
      runKey = nextRunKey;
      floor = null;
      seenEntered = new Set();
      exitWasEntered = false;
      lastTorchCount = null;
      lastShroudCount = null;
      totalBilled = 0;
      totalConsumed = 0;
      totalSaved = 0;
    }

    function snapshot() {
      return {
        runKey,
        totalBilled,
        totalConsumed,
        totalSaved,
        observedPreserveRate: totalBilled > 0 ? totalSaved / totalBilled : null
      };
    }

    function observe(map, state) {
      const lab = state?.characterLabyrinth;
      const startedAt = lab?.startedAt ? String(lab.startedAt) : null;
      const torchCount = Number.isInteger(lab?.torchCount) ? lab.torchCount : null;
      const shroudCount = Number.isInteger(lab?.shroudCount) ? lab.shroudCount : null;
      const currentFloor =
        Number.isInteger(map?.floor) && map.floor > 0
          ? map.floor
          : Number.isInteger(lab?.currentFloor) && lab.currentFloor > 0
            ? lab.currentFloor
            : null;
      if (!startedAt || torchCount === null || currentFloor === null || !Array.isArray(map?.cells)) {
        return snapshot();
      }

      const enteredSet = new Set();
      const exitId = map.cells.length - 1;
      for (let id = 1; id < map.cells.length; id++) {
        const cell = map.cells[id];
        if (cell && (cell.entered || cell.visited)) enteredSet.add(id);
      }

      if (runKey !== startedAt) {
        reset(startedAt);
        floor = currentFloor;
        seenEntered = enteredSet;
        exitWasEntered = enteredSet.has(exitId);
        lastTorchCount = torchCount;
        lastShroudCount = shroudCount;
        return snapshot();
      }

      const torchDelta = lastTorchCount !== null ? Math.max(0, lastTorchCount - torchCount) : 0;
      const shroudDelta =
        lastShroudCount !== null && shroudCount !== null ? Math.max(0, lastShroudCount - shroudCount) : 0;

      if (floor === currentFloor) {
        let newEntered = 0;
        for (const id of enteredSet) {
          if (!seenEntered.has(id)) newEntered += 1;
        }
        if (newEntered > 0 || torchDelta > 0) {
          const billed = Math.max(torchDelta, Math.max(0, newEntered - shroudDelta));
          const saved = Math.max(0, billed - torchDelta);
          totalBilled += billed;
          totalConsumed += torchDelta;
          totalSaved += saved;
        }
        seenEntered = enteredSet;
        exitWasEntered = enteredSet.has(exitId);
      } else if (currentFloor === floor + 1) {
        // Account for exit entry if floor transitioned between ticks before we saw exit entered.
        if (!exitWasEntered && torchDelta <= 1) {
          totalBilled += 1;
          totalConsumed += torchDelta;
          totalSaved += 1 - torchDelta;
        }
        floor = currentFloor;
        seenEntered = enteredSet;
        exitWasEntered = enteredSet.has(exitId);
      } else {
        floor = currentFloor;
        seenEntered = enteredSet;
        exitWasEntered = enteredSet.has(exitId);
      }

      lastTorchCount = torchCount;
      lastShroudCount = shroudCount;
      return snapshot();
    }

    return { observe, reset: () => reset(null), snapshot };
  }

  return {
    TORCH_TIERS,
    getTorchMeta,
    binomialPmf,
    binomialCdf,
    probCanEnterRooms,
    maxRoomsAtProb,
    minTorchesForProb,
    evaluateTorchEndurance,
    evaluateRouteTorchOutcome,
    analyzeFloorRedRooms,
    estimateFloorTorchDemand,
    evaluateShroudSwapAdvice,
    estimatePrepTorches,
    evaluateCrossFloorPlan,
    createRunTorchTracker,
    SKILL_ROOMS,
    COMBAT_ROOMS
  };
});
