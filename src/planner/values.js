// Value conversion (token-equivalent only), expected torch consumption, and cross-floor value table / shadow prices.
(function (root, factory) {
  const api = factory(typeof module === "object" && module.exports ? require("./rules.js") : root.MwiLabyrinthRules);
  api.__factory = factory;
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MwiLabyrinthValues = api;
})(globalThis, function (rules) {
  "use strict";

  const { ROOM_TYPE, getTorchPreserveRate } = rules;

  const PRICING_MODE = Object.freeze({
    TOKEN_EQUIVALENT: "token_equivalent"
  });

  // 3-tier shroud preference presets (avoids requiring an offline value table for routine play).
  const SHROUD_PREFERENCES = Object.freeze({
    save: Object.freeze({ id: "save", label: "省篷冲层", shroudScale: 1.65 }),
    balanced: Object.freeze({ id: "balanced", label: "均衡", shroudScale: 1.0 }),
    greedy: Object.freeze({ id: "greedy", label: "贪箱", shroudScale: 0.55 })
  });

  function normalizeShroudPreference(pref) {
    if (typeof pref === "string" && Object.hasOwn(SHROUD_PREFERENCES, pref)) return pref;
    return "balanced";
  }

  // Token-equivalent weights (budget-constrained pure reward in token equivalents).
  const DEFAULT_TOKEN_WEIGHTS = Object.freeze({
    token: 1,
    skillingBox: 20,
    combatBox: 20,
    refinementChest: 40,
    purityRune: 0,
    xpPerThousand: 0
  });

  // Default fallback shadow prices (in token equivalents) when no offline value table is loaded.
  const DEFAULT_SHADOW_PRICES = Object.freeze({
    shroud: 14,
    beacon: 5,
    torch: 0.5
  });

  const DEFAULT_TORCH_BUCKETS = Object.freeze([0, 1, 6, 11, 21, 41]);

  function normalizePricingConfig(input = {}) {
    const mode = PRICING_MODE.TOKEN_EQUIVALENT;
    const refundUnusedSupplies = Boolean(input.refundUnusedSupplies);
    const lambdaTime = Math.max(0, Number(input.lambdaTime) || 0);

    const tokenWeights = {
      ...DEFAULT_TOKEN_WEIGHTS,
      ...(input.tokenWeights && typeof input.tokenWeights === "object" ? input.tokenWeights : {})
    };
    const fallbackShadowPrices = {
      ...DEFAULT_SHADOW_PRICES,
      ...(input.fallbackShadowPrices && typeof input.fallbackShadowPrices === "object"
        ? input.fallbackShadowPrices
        : {})
    };

    return {
      mode,
      refundUnusedSupplies,
      lambdaTime,
      tokenWeights,
      fallbackShadowPrices
    };
  }

  // Official live v1.20261223.0 expected reward vector for one room clear.
  function expectedRoomRewards(roomType, floor) {
    const f = Math.max(1, Math.floor(Number(floor) || 1));
    if (roomType === ROOM_TYPE.TREASURE) {
      const boxChance = Math.min(f * 0.05, 0.5);
      return {
        tokens: Math.min(f, 10),
        skillingBoxes: boxChance,
        combatBoxes: boxChance,
        refinementChests: 0,
        purityRunes: 0,
        points: f,
        xp: 0
      };
    }
    if (roomType === ROOM_TYPE.DESCEND) {
      return {
        tokens: 5 * f + (f >= 6 ? (5 * (f - 5) * (f - 4)) / 2 : 0),
        skillingBoxes: f >= 4 ? (f - 3) / 2 : 0,
        combatBoxes: f >= 4 ? (f - 3) / 2 : 0,
        refinementChests: f >= 6 ? 1 + (f - 6) / 5 : 0,
        purityRunes: f >= 8 ? Math.min(1, (f - 7) * 0.02) : 0,
        points: f,
        xp: 0
      };
    }
    if (roomType === ROOM_TYPE.SKILLING || roomType === ROOM_TYPE.COMBAT) {
      const tokenChance = Math.min(f * 0.05, 0.5);
      const boxChance = Math.min(f * 0.01, 0.1);
      return {
        tokens: tokenChance,
        skillingBoxes: roomType === ROOM_TYPE.SKILLING ? boxChance : 0,
        combatBoxes: roomType === ROOM_TYPE.COMBAT ? boxChance : 0,
        refinementChests: 0,
        purityRunes: 0,
        points: f,
        xp: 0
      };
    }
    return { tokens: 0, skillingBoxes: 0, combatBoxes: 0, refinementChests: 0, purityRunes: 0, points: 0, xp: 0 };
  }

  function valueOfRewardVector(vec, pricingInput = {}) {
    if (!vec) return 0;
    const cfg = normalizePricingConfig(pricingInput);
    const w = cfg.tokenWeights;
    return (
      (Number(vec.tokens) || 0) * (Number(w.token) || 0) +
      (Number(vec.skillingBoxes) || 0) * (Number(w.skillingBox) || 0) +
      (Number(vec.combatBoxes) || 0) * (Number(w.combatBox) || 0) +
      (Number(vec.refinementChests) || 0) * (Number(w.refinementChest) || 0) +
      (Number(vec.purityRunes) || 0) * (Number(w.purityRune) || 0) +
      ((Number(vec.xp) || 0) / 1000) * (Number(w.xpPerThousand) || 0)
    );
  }

  // Expected torch consumption per first room entry = 1 - preserveRate (1.0 / 0.9 / 0.8).
  function expectedTorchConsumption(torchItemHrid) {
    return 1 - getTorchPreserveRate(torchItemHrid);
  }

  // Direct supply cost κ depends on refundUnusedSupplies (0 when sunk on entry).
  function directSupplyCosts(pricingInput = {}) {
    const cfg = normalizePricingConfig(pricingInput);
    if (!cfg.refundUnusedSupplies) {
      return { torch: 0, shroud: 0, beacon: 0 };
    }
    return {
      torch: Math.max(0, Number(cfg.tokenWeights.torch) || 0),
      shroud: Math.max(0, Number(cfg.tokenWeights.shroud) || 0),
      beacon: Math.max(0, Number(cfg.tokenWeights.beacon) || 0)
    };
  }

  // 1D Pool-Adjacent-Violators (PAV) isotonic non-decreasing regression.
  function pavNonDecreasing(arr) {
    const n = arr.length;
    const blocks = [];
    for (let i = 0; i < n; i++) {
      let sum = Number(arr[i]) || 0;
      let count = 1;
      while (blocks.length > 0 && blocks[blocks.length - 1].mean > sum / count) {
        const prev = blocks.pop();
        sum += prev.sum;
        count += prev.count;
      }
      blocks.push({ sum, count, mean: sum / count });
    }
    const out = new Float64Array(n);
    let idx = 0;
    for (const b of blocks) {
      for (let k = 0; k < b.count; k++) out[idx++] = Math.max(0, b.mean);
    }
    return out;
  }

  // Enforce non-decreasing monotonicity along all three inventory axes (s, b, t) by alternating PAV projections.
  function enforceMonotone3D(values, nS, nB, nT, iterations = 4) {
    const arr = Float64Array.from(values);
    const idx = (s, b, t) => (s * nB + b) * nT + t;

    for (let iter = 0; iter < iterations; iter++) {
      // Along s
      for (let b = 0; b < nB; b++) {
        for (let t = 0; t < nT; t++) {
          const line = new Float64Array(nS);
          for (let s = 0; s < nS; s++) line[s] = arr[idx(s, b, t)];
          const iso = pavNonDecreasing(line);
          for (let s = 0; s < nS; s++) arr[idx(s, b, t)] = iso[s];
        }
      }
      // Along b
      for (let s = 0; s < nS; s++) {
        for (let t = 0; t < nT; t++) {
          const line = new Float64Array(nB);
          for (let b = 0; b < nB; b++) line[b] = arr[idx(s, b, t)];
          const iso = pavNonDecreasing(line);
          for (let b = 0; b < nB; b++) arr[idx(s, b, t)] = iso[b];
        }
      }
      // Along t
      for (let s = 0; s < nS; s++) {
        for (let b = 0; b < nB; b++) {
          const line = new Float64Array(nT);
          for (let t = 0; t < nT; t++) line[t] = arr[idx(s, b, t)];
          const iso = pavNonDecreasing(line);
          for (let t = 0; t < nT; t++) arr[idx(s, b, t)] = iso[t];
        }
      }
    }
    // Final cumulative max pass guarantees strict numerical non-decreasing monotonicity in all 3 axes.
    for (let s = 0; s < nS; s++) {
      for (let b = 0; b < nB; b++) {
        for (let t = 0; t < nT; t++) {
          let v = Math.max(0, arr[idx(s, b, t)]);
          if (s > 0) v = Math.max(v, arr[idx(s - 1, b, t)]);
          if (b > 0) v = Math.max(v, arr[idx(s, b - 1, t)]);
          if (t > 0) v = Math.max(v, arr[idx(s, b, t - 1)]);
          arr[idx(s, b, t)] = v;
        }
      }
    }
    return arr;
  }

  // Evaluate V_f(s, b, t) from an imported/computed cross-floor value table (interpolating along torch buckets).
  function lookupFloorValue(table, floor, s, b, t) {
    if (!table || !table.floors || !table.floors[String(floor)]) return null;
    const grid = table.floors[String(floor)];
    const nS = table.maxShrouds + 1;
    const nB = table.maxBeacons + 1;
    const buckets = table.torchBuckets || DEFAULT_TORCH_BUCKETS;
    const nT = buckets.length;
    if (!grid || grid.length !== nS * nB * nT) return null;

    const cs = Math.max(0, Math.min(table.maxShrouds, Math.round(Number(s) || 0)));
    const cb = Math.max(0, Math.min(table.maxBeacons, Math.round(Number(b) || 0)));
    const ct = Math.max(0, Number(t) || 0);

    const getAt = (ti) => Number(grid[(cs * nB + cb) * nT + ti]) || 0;
    if (ct <= buckets[0]) return getAt(0);
    if (ct >= buckets[nT - 1]) return getAt(nT - 1);

    for (let i = 1; i < nT; i++) {
      if (ct <= buckets[i]) {
        const lo = buckets[i - 1];
        const hi = buckets[i];
        const alpha = hi > lo ? (ct - lo) / (hi - lo) : 0;
        return getAt(i - 1) * (1 - alpha) + getAt(i) * alpha;
      }
    }
    return getAt(nT - 1);
  }

  // Compute shadow prices μ_s, μ_b, μ_t for floor f from V_{f+1}, falling back to default token-equivalent estimates.
  function getShadowPrices(table, floor, s, b, t, pricingInput = {}) {
    const cfg = normalizePricingConfig(pricingInput);
    const nextFloor = Math.floor(Number(floor) || 1) + 1;

    const vCurr = lookupFloorValue(table, nextFloor, s, b, t);
    if (vCurr !== null) {
      const sRef = Math.max(1, Math.round(s || 0));
      const bRef = Math.max(1, Math.round(b || 0));
      const tRef = Math.max(1, Math.round(t || 0));

      const vS1 = lookupFloorValue(table, nextFloor, sRef, b, t);
      const vS0 = lookupFloorValue(table, nextFloor, sRef - 1, b, t);
      const vB1 = lookupFloorValue(table, nextFloor, s, bRef, t);
      const vB0 = lookupFloorValue(table, nextFloor, s, bRef - 1, t);
      const vT1 = lookupFloorValue(table, nextFloor, s, b, tRef);
      const vT0 = lookupFloorValue(table, nextFloor, s, b, tRef - 1);

      return {
        source: "value_table",
        estimated: false,
        shroud: Math.max(0, vS1 - vS0),
        beacon: Math.max(0, vB1 - vB0),
        torch: Math.max(0, vT1 - vT0),
        continuationValue: (ns, nb, nt) => {
          const val = lookupFloorValue(table, nextFloor, ns, nb, nt);
          return val !== null ? Math.max(0, val) : 0;
        }
      };
    }

    const fb = cfg.fallbackShadowPrices;
    const shroud = Math.max(0, Number(fb.shroud) || 0);
    const beacon = Math.max(0, Number(fb.beacon) || 0);
    const torch = Math.max(0, Number(fb.torch) || 0);
    return {
      source: "estimated",
      estimated: true,
      shroud,
      beacon,
      torch,
      continuationValue: (ns, nb, nt) => Math.max(0, ns * shroud + nb * beacon + nt * torch)
    };
  }

  // Build planner value parameters combining pricing mode, direct costs, shadow prices, and expected rewards.
  function buildPlannerValueParams(obs, options = {}) {
    const floor = Math.max(1, Math.floor(Number(obs?.currentFloor) || 1));
    const cfg = normalizePricingConfig(options.pricing || options);
    const shroudPreference = normalizeShroudPreference(options.shroudPreference ?? options.pricing?.shroudPreference);
    const shroudScale = SHROUD_PREFERENCES[shroudPreference].shroudScale;
    const direct = directSupplyCosts(cfg);
    const rawShadow = getShadowPrices(
      options.valueTable || null,
      floor,
      obs?.shroudCount ?? 0,
      obs?.beaconCount ?? 0,
      obs?.torchCount ?? 0,
      cfg
    );
    const scaledShroudShadow = rawShadow.shroud * shroudScale;
    const shroudDelta = scaledShroudShadow - rawShadow.shroud;
    const shadow = {
      ...rawShadow,
      shroud: scaledShroudShadow,
      continuationValue: (ns, nb, nt) => Math.max(0, rawShadow.continuationValue(ns, nb, nt) + ns * shroudDelta)
    };
    const torchConsume = expectedTorchConsumption(obs?.torchItemHrid || "/items/expert_torch");

    const challengeVec = expectedRoomRewards(ROOM_TYPE.SKILLING, floor);
    const treasureVec = expectedRoomRewards(ROOM_TYPE.TREASURE, floor);
    const exitVec = expectedRoomRewards(ROOM_TYPE.DESCEND, floor);

    return {
      pricingMode: cfg.mode,
      shroudPreference,
      shroudScale,
      refundUnusedSupplies: cfg.refundUnusedSupplies,
      lambdaTime: cfg.lambdaTime,
      shadowSource: shadow.source,
      shadowEstimated: shadow.estimated,
      torchExpectedConsumption: torchConsume,
      torchDirectCost: direct.torch,
      shroudDirectCost: direct.shroud,
      beaconDirectCost: direct.beacon,
      torchShadowPrice: shadow.torch,
      shroudShadowPrice: shadow.shroud,
      beaconShadowPrice: shadow.beacon,
      torchUnitCost: torchConsume * (direct.torch + shadow.torch),
      shroudUnitCost: direct.shroud + shadow.shroud,
      beaconUnitCost: direct.beacon + shadow.beacon,
      challengeValue: valueOfRewardVector(challengeVec, cfg),
      treasureValue: valueOfRewardVector(treasureVec, cfg),
      exitValue: valueOfRewardVector(exitVec, cfg),
      rawRewards: {
        challenge: challengeVec,
        treasure: treasureVec,
        exit: exitVec
      },
      continuationValue: shadow.continuationValue
    };
  }

  function exportValueTable(table) {
    if (!table || typeof table !== "object") throw new Error("跨层价值表对象无效");
    const floors = {};
    for (const [f, arr] of Object.entries(table.floors || {})) {
      floors[f] = Array.from(arr, (v) => Math.round((Number(v) || 0) * 1000) / 1000);
    }
    return {
      schemaVersion: 1,
      generatedAt: table.generatedAt || new Date().toISOString(),
      characterFingerprint: table.characterFingerprint || "default",
      pricingMode: table.pricingMode || PRICING_MODE.TOKEN_EQUIVALENT,
      maxShrouds: Number(table.maxShrouds) || 0,
      maxBeacons: Number(table.maxBeacons) || 0,
      torchBuckets: Array.from(table.torchBuckets || DEFAULT_TORCH_BUCKETS),
      variants: table.variants || rules.DEFAULT_VARIANTS,
      floors
    };
  }

  function importValueTable(raw) {
    const obj = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!obj || obj.schemaVersion !== 1 || !obj.floors || typeof obj.floors !== "object") {
      throw new Error("跨层价值表 JSON 格式无效");
    }
    const maxShrouds = Math.floor(Number(obj.maxShrouds));
    const maxBeacons = Math.floor(Number(obj.maxBeacons));
    const torchBuckets = Array.isArray(obj.torchBuckets) ? obj.torchBuckets.map(Number) : [...DEFAULT_TORCH_BUCKETS];
    if (!Number.isInteger(maxShrouds) || maxShrouds < 0 || !Number.isInteger(maxBeacons) || maxBeacons < 0) {
      throw new Error("跨层价值表维度无效");
    }
    const expectedLen = (maxShrouds + 1) * (maxBeacons + 1) * torchBuckets.length;
    const floors = {};
    for (const [f, arr] of Object.entries(obj.floors)) {
      const isTyped = arr instanceof Float64Array;
      if ((!Array.isArray(arr) && !isTyped) || arr.length !== expectedLen) {
        throw new Error(`第 ${f} 层价值表长度不匹配`);
      }
      floors[String(f)] = isTyped ? arr : Float64Array.from(arr, (v) => (Number.isFinite(Number(v)) ? Number(v) : 0));
    }
    return {
      schemaVersion: 1,
      generatedAt: obj.generatedAt || null,
      characterFingerprint: String(obj.characterFingerprint || "default"),
      pricingMode: PRICING_MODE.TOKEN_EQUIVALENT,
      maxShrouds,
      maxBeacons,
      torchBuckets,
      variants: rules.normalizeVariants(obj.variants),
      floors
    };
  }

  return {
    PRICING_MODE,
    SHROUD_PREFERENCES,
    normalizeShroudPreference,
    DEFAULT_TOKEN_WEIGHTS,
    DEFAULT_SHADOW_PRICES,
    DEFAULT_TORCH_BUCKETS,
    normalizePricingConfig,
    expectedRoomRewards,
    valueOfRewardVector,
    expectedTorchConsumption,
    directSupplyCosts,
    pavNonDecreasing,
    enforceMonotone3D,
    lookupFloorValue,
    getShadowPrices,
    buildPlannerValueParams,
    exportValueTable,
    importValueTable
  };
});
