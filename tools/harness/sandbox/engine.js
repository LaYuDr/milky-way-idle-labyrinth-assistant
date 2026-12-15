(function (root, factory) {
  const api = factory(
    typeof module === "object" && module.exports ? require("../../../src/core.js") : root.MwiLabyrinthCore,
    typeof module === "object" && module.exports
      ? require("../../../src/runtime/beacons.js")
      : root.MwiLabyrinthBeacons,
    typeof module === "object" && module.exports
      ? require("../../../src/runtime/shrouds.js")
      : root.MwiLabyrinthShrouds,
    typeof module === "object" && module.exports ? require("../../../src/planner/rules.js") : root.MwiLabyrinthRules
  );
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MwiLabyrinthSandbox = api;
})(globalThis, function (core, beacons, shrouds, rules) {
  "use strict";

  const {
    ROOM_TYPE,
    SKILL_ROOMS,
    COMBAT_ROOMS,
    SKILL_BY_HRID,
    COMBAT_BY_HRID,
    ROOM_META_BY_KEY,
    TORCH_PRESERVE_RATES: TORCH_PRESERVE,
    ROOM_DURATION_SECONDS,
    BASE_SKILLING_ACTION_SECONDS,
    BASE_ENHANCING_ACTION_SECONDS,
    ENHANCING_TARGET_LEVEL,
    TRAVEL_SECONDS,
    INITIAL_TRAVEL_SECONDS,
    DEFAULT_VARIANTS,
    normalizeVariants,
    getGridSize: gridSize,
    floorLevelRange,
    treasureCountForFloor,
    getRoomTypeKey: roomKeyOf,
    hashStream,
    createCounterRng
  } = rules;

  const TEA_CRATES = {
    "": { level: 0, efficiency: 0, success: 0, doubleProgress: 0, xp: 0 },
    "/items/basic_tea_crate": { level: 5, efficiency: 0.05, success: 0.02, doubleProgress: 0.02, xp: 0.05 },
    "/items/advanced_tea_crate": { level: 10, efficiency: 0.1, success: 0.04, doubleProgress: 0.04, xp: 0.1 },
    "/items/expert_tea_crate": { level: 15, efficiency: 0.15, success: 0.06, doubleProgress: 0.06, xp: 0.15 }
  };

  const COFFEE_CRATES = {
    "": { level: 0, attackSpeed: 0, castSpeed: 0, critRate: 0, critDamage: 0, xp: 0 },
    "/items/basic_coffee_crate": { level: 5, attackSpeed: 0.05, castSpeed: 0.05, critRate: 0, critDamage: 0, xp: 0.05 },
    "/items/advanced_coffee_crate": {
      level: 10,
      attackSpeed: 0.1,
      castSpeed: 0.1,
      critRate: 0.03,
      critDamage: 0.05,
      xp: 0.1
    },
    "/items/expert_coffee_crate": {
      level: 15,
      attackSpeed: 0.15,
      castSpeed: 0.15,
      critRate: 0.06,
      critDamage: 0.1,
      xp: 0.15
    }
  };

  // Kept for backward compatibility; core sandbox simulation uses counter-based streams.
  function createRng(seed) {
    return createCounterRng(seed, "legacy", 0, 0, 0, 0);
  }

  function roomLabel(room) {
    if (!room) return "未知";
    if (room.roomType === ROOM_TYPE.START) return "入口";
    if (room.roomType === ROOM_TYPE.DESCEND) return "出口";
    if (room.roomType === ROOM_TYPE.TREASURE) return "宝箱";
    if (room.roomType === ROOM_TYPE.SKILLING) return SKILL_BY_HRID[room.skillHrid]?.zh || room.skillHrid || "生活";
    if (room.roomType === ROOM_TYPE.COMBAT) return COMBAT_BY_HRID[room.monsterHrid]?.zh || room.monsterHrid || "战斗";
    return "未知";
  }

  function createDefaultProfile(preset = "floor11-rush") {
    const rooms = {};
    const strongSkills = new Set(["milking", "foraging", "woodcutting", "brewing"]);
    const strongMonsters = new Set(["shadow_archer", "siren"]);
    for (const s of SKILL_ROOMS) {
      const strong = preset === "floor11-rush" ? strongSkills.has(s.key) : true;
      rooms[s.key] = {
        effectiveLevel: strong ? 148 : 112,
        efficiency: strong ? 0.55 : 0.25,
        actionSpeed: strong ? 0.65 : 0.35,
        successBonus: strong ? 0.08 : 0.02,
        gatheringBonus: s.gathering ? 0.22 : 0,
        skipThreshold: strong ? 92 : 100,
        winRateCurve: null
      };
    }
    for (const c of COMBAT_ROOMS) {
      const strong = preset === "floor11-rush" ? strongMonsters.has(c.key) : true;
      rooms[c.key] = {
        effectiveLevel: strong ? 158 : 132,
        maxClearLevel: strong ? 236 : 196,
        falloffSpan: 18,
        avgClearSeconds: 62,
        skipThreshold: strong ? 80 : 62,
        winRateCurve: null
      };
    }
    return {
      schemaVersion: 1,
      name: preset === "floor11-rush" ? "高层 11 层测试预设（少数房型可过）" : "均衡高练度预设",
      teaCrateItemHrid: "/items/expert_tea_crate",
      coffeeCrateItemHrid: "/items/expert_coffee_crate",
      foodCrateItemHrid: "/items/expert_food_crate",
      upgrades: {
        skillActionSpeed: 10,
        skillingEfficiency: 10,
        skillingSuccess: 10,
        skillingDoubleProgress: 10,
        combatDamage: 10,
        attackSpeed: 10,
        castSpeed: 10,
        criticalRate: 10,
        labyrinthExperience: 10
      },
      maxAttemptsPerRoom: 5,
      manualPathIgnoreSkip: false,
      rushForExitFloor: 0,
      shroudAutoUse: "never",
      rooms
    };
  }

  function effectiveLevelOf(cfg, crate, fallback) {
    if (Number.isFinite(Number(cfg.baseLevel))) return Number(cfg.baseLevel) + (crate?.level || 0);
    return Number.isFinite(Number(cfg.effectiveLevel)) ? Number(cfg.effectiveLevel) : fallback;
  }

  function makeSkipContext(profile) {
    const teaCrate = TEA_CRATES[profile?.teaCrateItemHrid || ""] || TEA_CRATES[""];
    const coffeeCrate = COFFEE_CRATES[profile?.coffeeCrateItemHrid || ""] || COFFEE_CRATES[""];
    return {
      manualPathIgnoreSkip: Boolean(profile?.manualPathIgnoreSkip),
      maxAttemptsPerRoom: Number.isFinite(Number(profile?.maxAttemptsPerRoom)) ? Number(profile.maxAttemptsPerRoom) : 1,
      getSkipThreshold(key) {
        const val = profile?.rooms?.[key]?.skipThreshold;
        return Number.isFinite(Number(val)) ? Number(val) : 100;
      },
      getEffectiveLevel(room, key) {
        const cfg = profile?.rooms?.[key] || {};
        if (room.roomType === ROOM_TYPE.COMBAT) return effectiveLevelOf(cfg, coffeeCrate, 130);
        return effectiveLevelOf(cfg, teaCrate, 100);
      }
    };
  }

  function skillingParameters(room, profile) {
    const key = roomKeyOf(room);
    const meta = ROOM_META_BY_KEY[key];
    const cfg = profile?.rooms?.[key] || {};
    const crate = TEA_CRATES[profile?.teaCrateItemHrid || ""] || TEA_CRATES[""];
    const up = profile?.upgrades || {};
    const roomLevel = Math.max(1, Math.floor(Number(room.recommendedLevel) || 1));

    const effectiveLevel = effectiveLevelOf(cfg, crate, 100);
    const efficiency = Math.max(
      0,
      Number(cfg.efficiency || 0) + crate.efficiency + (up.skillingEfficiency || 0) * 0.01
    );
    const actionSpeed = Math.max(0, Number(cfg.actionSpeed || 0) + (up.skillActionSpeed || 0) * 0.01);
    const successBonus = Number(cfg.successBonus || 0) + crate.success + (up.skillingSuccess || 0) * 0.005;
    const doubleChance = Math.min(
      1,
      Math.max(
        0,
        crate.doubleProgress +
          (meta?.gathering ? Number(cfg.gatheringBonus || 0) : 0) +
          (up.skillingDoubleProgress || 0) * 0.01
      )
    );

    const levelDiff = effectiveLevel - roomLevel;
    const levelBonus = levelDiff < 0 ? levelDiff * 0.01 : levelDiff * 0.005;
    const successChance = Math.min(1, Math.max(0.05, 0.8 * (1 + levelBonus + successBonus)));
    const baseSec = meta?.enhancing ? BASE_ENHANCING_ACTION_SECONDS : BASE_SKILLING_ACTION_SECONDS;
    const actionSeconds = baseSec / (1 + actionSpeed);
    const attempts = Math.max(0, Math.floor(ROOM_DURATION_SECONDS / actionSeconds + 1e-9));
    const workPower = Math.floor(effectiveLevel * (1 + efficiency));
    const targetProgress = roomLevel * 10;
    const units = meta?.enhancing
      ? ENHANCING_TARGET_LEVEL
      : workPower > 0
        ? Math.ceil(targetProgress / workPower - 1e-9)
        : Infinity;

    return {
      key,
      meta,
      cfg,
      roomLevel,
      effectiveLevel,
      efficiency,
      actionSpeed,
      successBonus,
      doubleChance,
      successChance,
      actionSeconds,
      attempts,
      workPower,
      targetProgress,
      units
    };
  }

  // Exact DP matching src/calculator/skilling.js and official guide formulas.
  function solveSkillingRoom(room, profile) {
    const p = skillingParameters(room, profile);
    const pFail = 1 - p.successChance;
    const pDouble = p.successChance * p.doubleChance;
    const pSingle = p.successChance * (1 - p.doubleChance);

    let winRate = 0;
    let avgClearSeconds = Infinity;
    let targetLabel = "";

    if (p.meta?.enhancing) {
      targetLabel = `+${ENHANCING_TARGET_LEVEL}`;
      let cur = new Float64Array(ENHANCING_TARGET_LEVEL + 1);
      cur[0] = 1;
      let clearProb = 0;
      let weightedSteps = 0;
      for (let step = 1; step <= p.attempts; step++) {
        const nxt = new Float64Array(ENHANCING_TARGET_LEVEL + 1);
        for (let lv = 0; lv < ENHANCING_TARGET_LEVEL; lv++) {
          const mass = cur[lv];
          if (!mass) continue;
          nxt[Math.max(0, lv - 1)] += mass * pFail;
          if (lv + 1 >= ENHANCING_TARGET_LEVEL) {
            clearProb += mass * pSingle;
            weightedSteps += mass * pSingle * step;
          } else {
            nxt[lv + 1] += mass * pSingle;
          }
          if (lv + 2 >= ENHANCING_TARGET_LEVEL) {
            clearProb += mass * pDouble;
            weightedSteps += mass * pDouble * step;
          } else {
            nxt[lv + 2] += mass * pDouble;
          }
        }
        cur = nxt;
      }
      winRate = Math.min(1, Math.max(0, clearProb));
      avgClearSeconds = clearProb > 0 ? (weightedSteps / clearProb) * p.actionSeconds : Infinity;
    } else {
      targetLabel = `${p.targetProgress}（单次${p.workPower}）`;
      if (Number.isFinite(p.units) && p.units <= 0) {
        winRate = 1;
        avgClearSeconds = 0;
      } else if (Number.isFinite(p.units) && p.units <= p.attempts * 2) {
        let cur = new Float64Array(p.units);
        cur[0] = 1;
        let clearProb = 0;
        let weightedSteps = 0;
        for (let step = 1; step <= p.attempts; step++) {
          const nxt = new Float64Array(p.units);
          for (let u = 0; u < p.units; u++) {
            const mass = cur[u];
            if (!mass) continue;
            nxt[u] += mass * pFail;
            if (u + 1 >= p.units) {
              clearProb += mass * pSingle;
              weightedSteps += mass * pSingle * step;
            } else {
              nxt[u + 1] += mass * pSingle;
            }
            if (u + 2 >= p.units) {
              clearProb += mass * pDouble;
              weightedSteps += mass * pDouble * step;
            } else {
              nxt[u + 2] += mass * pDouble;
            }
          }
          cur = nxt;
        }
        winRate = Math.min(1, Math.max(0, clearProb));
        avgClearSeconds = clearProb > 0 ? (weightedSteps / clearProb) * p.actionSeconds : Infinity;
      }
    }

    const expectedTotalSeconds =
      winRate > 0
        ? (winRate * avgClearSeconds + (1 - winRate) * ROOM_DURATION_SECONDS + TRAVEL_SECONDS) / winRate
        : Infinity;
    const skipCtx = makeSkipContext(profile);
    const skipThreshold = skipCtx.getSkipThreshold(p.key);
    const wouldSkip = rules.wouldRoomBeSkipped(room, skipCtx);

    return {
      key: p.key,
      isCombat: false,
      effectiveLevel: p.effectiveLevel,
      skipThreshold,
      wouldSkip,
      winRate,
      avgClearSeconds,
      avgFailSeconds: ROOM_DURATION_SECONDS,
      expectedTotalSeconds,
      actionSeconds: p.actionSeconds,
      attempts: p.attempts,
      successChance: p.successChance,
      doubleChance: p.doubleChance,
      targetLabel
    };
  }

  // Exact action-by-action simulation for skilling rooms (S5 exact mode).
  function resolveSkillingRoomExact(room, profile, rng) {
    const p = skillingParameters(room, profile);
    if (!p.meta?.enhancing && Number.isFinite(p.units) && p.units <= 0) {
      return { cleared: true, seconds: 0 };
    }
    if (!Number.isFinite(p.units) || p.attempts <= 0) {
      return { cleared: false, seconds: ROOM_DURATION_SECONDS };
    }
    let state = 0;
    for (let step = 1; step <= p.attempts; step++) {
      const r = rng.next();
      if (r < p.successChance) {
        const isDouble = p.doubleChance > 0 && rng.next() < p.doubleChance;
        state += isDouble ? 2 : 1;
        if (state >= p.units) {
          return { cleared: true, seconds: step * p.actionSeconds };
        }
      } else if (p.meta?.enhancing) {
        state = Math.max(0, state - 1);
      }
    }
    return { cleared: false, seconds: ROOM_DURATION_SECONDS };
  }

  // Uses imported 1:1 WASM curve if present, otherwise deterministic logistic falloff from configured maxClearLevel.
  function solveCombatRoom(room, profile) {
    const key = roomKeyOf(room);
    const cfg = profile?.rooms?.[key] || {};
    const crate = COFFEE_CRATES[profile?.coffeeCrateItemHrid || ""] || COFFEE_CRATES[""];
    const roomLevel = Math.max(1, Math.floor(Number(room.recommendedLevel) || 1));
    const effectiveLevel = effectiveLevelOf(cfg, crate, 130);
    const skipCtx = makeSkipContext(profile);
    const skipThreshold = skipCtx.getSkipThreshold(key);
    const wouldSkip = rules.wouldRoomBeSkipped(room, skipCtx);

    let winRate = 0;
    let avgClearSeconds = Number(cfg.avgClearSeconds || 60);
    let avgFailSeconds = Number(cfg.avgFailSeconds || ROOM_DURATION_SECONDS);

    if (cfg.winRateCurve && typeof cfg.winRateCurve === "object") {
      const exact = cfg.winRateCurve[String(roomLevel)];
      if (exact && Number.isFinite(Number(exact.winRate ?? exact))) {
        winRate = Math.min(1, Math.max(0, Number(exact.winRate ?? exact)));
        if (Number.isFinite(Number(exact.avgClearSeconds))) avgClearSeconds = Number(exact.avgClearSeconds);
        if (Number.isFinite(Number(exact.avgFailSeconds))) avgFailSeconds = Number(exact.avgFailSeconds);
      } else {
        const levels = Object.keys(cfg.winRateCurve)
          .map(Number)
          .filter(Number.isFinite)
          .sort((a, b) => a - b);
        if (levels.length) {
          if (roomLevel <= levels[0])
            winRate = Number(cfg.winRateCurve[levels[0]]?.winRate ?? cfg.winRateCurve[levels[0]]);
          else if (roomLevel >= levels.at(-1))
            winRate = Number(cfg.winRateCurve[levels.at(-1)]?.winRate ?? cfg.winRateCurve[levels.at(-1)]);
          else {
            const hi = levels.findIndex((lv) => lv >= roomLevel);
            const l0 = levels[hi - 1];
            const l1 = levels[hi];
            const v0 = Number(cfg.winRateCurve[l0]?.winRate ?? cfg.winRateCurve[l0]);
            const v1 = Number(cfg.winRateCurve[l1]?.winRate ?? cfg.winRateCurve[l1]);
            winRate = v0 + ((v1 - v0) * (roomLevel - l0)) / (l1 - l0);
          }
          winRate = Math.min(1, Math.max(0, winRate));
        }
      }
    } else {
      const cap = Number.isFinite(Number(cfg.maxClearLevel)) ? Number(cfg.maxClearLevel) : effectiveLevel + 40;
      const span = Math.max(1, Number(cfg.falloffSpan || 16));
      const z = (roomLevel - cap) / (span / 4);
      winRate = 1 / (1 + Math.exp(z));
      if (winRate < 0.005) winRate = 0;
      if (winRate > 0.995) winRate = 1;
      avgClearSeconds = Math.min(
        ROOM_DURATION_SECONDS - 2,
        Math.max(15, 42 + Math.max(0, roomLevel - cap + span) * 1.6)
      );
    }

    const expectedTotalSeconds =
      winRate > 0 ? (winRate * avgClearSeconds + (1 - winRate) * avgFailSeconds + TRAVEL_SECONDS) / winRate : Infinity;

    return {
      key,
      isCombat: true,
      effectiveLevel,
      skipThreshold,
      wouldSkip,
      winRate,
      avgClearSeconds,
      avgFailSeconds,
      expectedTotalSeconds
    };
  }

  function evaluateRoom(room, profile) {
    if (!room) return null;
    if (room.roomType === ROOM_TYPE.SKILLING) return solveSkillingRoom(room, profile);
    if (room.roomType === ROOM_TYPE.COMBAT) return solveCombatRoom(room, profile);
    return {
      key: room.roomType,
      isCombat: false,
      effectiveLevel: null,
      skipThreshold: null,
      wouldSkip: false,
      winRate: 1,
      avgClearSeconds: 0,
      avgFailSeconds: 0,
      expectedTotalSeconds: TRAVEL_SECONDS
    };
  }

  // Official guide reward expectations (game-readable.js L15032 <heading>Formulas</heading>).
  function expectedRewardsForRoom(roomType, floor) {
    const f = Math.max(1, Math.floor(Number(floor) || 1));
    if (roomType === ROOM_TYPE.TREASURE) {
      const boxChance = Math.min(f * 0.05, 0.5);
      return {
        tokens: Math.min(f, 10),
        skillingBoxes: boxChance,
        combatBoxes: boxChance,
        refinementChests: 0,
        points: f
      };
    }
    if (roomType === ROOM_TYPE.DESCEND) {
      return {
        tokens: 5 * f,
        skillingBoxes: f >= 4 ? (f - 3) / 2 : 0,
        combatBoxes: f >= 4 ? (f - 3) / 2 : 0,
        refinementChests: f >= 6 ? (f - 4) / 2 : 0,
        points: f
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
        points: f
      };
    }
    return { tokens: 0, skillingBoxes: 0, combatBoxes: 0, refinementChests: 0, points: 0 };
  }

  function rollFractionalCount(expected, rng) {
    const base = Math.floor(expected);
    const frac = expected - base;
    return base + (frac > 0 && rng.next() < frac ? 1 : 0);
  }

  function rollRoomRewards(room, floor, profile, rng, variants = DEFAULT_VARIANTS) {
    const exp = expectedRewardsForRoom(room.roomType, floor);
    const xpUp = (profile?.upgrades?.labyrinthExperience || 0) * 0.01;
    const crateXp =
      room.roomType === ROOM_TYPE.SKILLING
        ? TEA_CRATES[profile?.teaCrateItemHrid || ""]?.xp || 0
        : room.roomType === ROOM_TYPE.COMBAT
          ? COFFEE_CRATES[profile?.coffeeCrateItemHrid || ""]?.xp || 0
          : 0;
    const xp =
      room.roomType === ROOM_TYPE.SKILLING || room.roomType === ROOM_TYPE.COMBAT
        ? Math.round((room.recommendedLevel || 0) * 50 * (1 + xpUp + crateXp))
        : 0;

    if (room.roomType === ROOM_TYPE.TREASURE) {
      let skillingBoxes;
      let combatBoxes;
      if (variants.treasureBoxesCoupled) {
        const hit = rng.next() < exp.skillingBoxes ? 1 : 0;
        skillingBoxes = hit;
        combatBoxes = hit;
      } else {
        skillingBoxes = rng.next() < exp.skillingBoxes ? 1 : 0;
        combatBoxes = rng.next() < exp.combatBoxes ? 1 : 0;
      }
      return {
        tokens: exp.tokens,
        skillingBoxes,
        combatBoxes,
        refinementChests: 0,
        points: exp.points,
        xp: 0
      };
    }
    if (room.roomType === ROOM_TYPE.DESCEND) {
      return {
        tokens: exp.tokens,
        skillingBoxes: rollFractionalCount(exp.skillingBoxes, rng),
        combatBoxes: rollFractionalCount(exp.combatBoxes, rng),
        refinementChests: rollFractionalCount(exp.refinementChests, rng),
        points: exp.points,
        xp: 0
      };
    }
    if (room.roomType === ROOM_TYPE.SKILLING || room.roomType === ROOM_TYPE.COMBAT) {
      return {
        tokens: rng.next() < exp.tokens ? 1 : 0,
        skillingBoxes: room.roomType === ROOM_TYPE.SKILLING && rng.next() < exp.skillingBoxes ? 1 : 0,
        combatBoxes: room.roomType === ROOM_TYPE.COMBAT && rng.next() < exp.combatBoxes ? 1 : 0,
        refinementChests: 0,
        points: exp.points,
        xp
      };
    }
    return { tokens: 0, skillingBoxes: 0, combatBoxes: 0, refinementChests: 0, points: 0, xp: 0 };
  }

  function pickWeightedWithoutReplacement(ids, count, weightFn, rng) {
    const pool = ids.slice();
    const chosen = new Set();
    for (let k = 0; k < count && pool.length > 0; k++) {
      const weights = pool.map(weightFn);
      const picked = rng.weightedPick(pool, weights);
      chosen.add(picked);
      const idx = pool.indexOf(picked);
      if (idx >= 0) pool.splice(idx, 1);
    }
    return chosen;
  }

  function pickLevel(range, variants, rng) {
    if (variants.levelDistribution === "triangular") {
      const u = (rng.next() + rng.next()) / 2;
      return Math.min(range.max, range.min + Math.floor(u * (range.max - range.min + 1)));
    }
    return rng.int(range.min, range.max);
  }

  function pickRoomFromList(list, roomTypeWeights, rng) {
    if (!roomTypeWeights || typeof roomTypeWeights !== "object") return rng.pick(list);
    const weights = list.map((item) => {
      const w = Number(roomTypeWeights[item.key]);
      return Number.isFinite(w) && w >= 0 ? w : 1;
    });
    return rng.weightedPick(list, weights);
  }

  function generateFloorOnce(f, seed, variants, attempt, options) {
    const size = gridSize(f);
    const rng = createCounterRng(seed, "mapgen", f, 0, 0, attempt);
    const range = floorLevelRange(f);
    const treasureCount = treasureCountForFloor(f);
    const totalCells = size * size;
    const exitId = totalCells - 1;

    const interior = [];
    for (let id = 1; id < exitId; id++) interior.push(id);

    let treasureIds;
    if (variants.treasurePlacement === "far_from_start") {
      treasureIds = pickWeightedWithoutReplacement(
        interior,
        treasureCount,
        (id) => (id % size) + Math.floor(id / size) + 1,
        rng
      );
    } else if (variants.treasurePlacement === "near_exit") {
      treasureIds = pickWeightedWithoutReplacement(
        interior,
        treasureCount,
        (id) => {
          const d = size - 1 - (id % size) + (size - 1 - Math.floor(id / size));
          return 1 / (d + 1);
        },
        rng
      );
    } else {
      const shuffled = rng.shuffle(interior);
      treasureIds = new Set(shuffled.slice(0, treasureCount));
    }

    const challengeIds = interior.filter((id) => !treasureIds.has(id));
    const exactSkilling = challengeIds.length * variants.skillingCombatRatio;
    const baseSkilling = Math.floor(exactSkilling);
    const skillingCount = baseSkilling + (rng.next() < exactSkilling - baseSkilling ? 1 : 0);
    const challengeKinds = rng.shuffle(
      challengeIds.map((_, idx) => (idx < skillingCount ? ROOM_TYPE.SKILLING : ROOM_TYPE.COMBAT))
    );
    const kindById = new Map(challengeIds.map((id, idx) => [id, challengeKinds[idx]]));

    const roomData = Array.from({ length: size }, (_, y) =>
      Array.from({ length: size }, (_, x) => {
        const id = y * size + x;
        if (id === 0) {
          return {
            x,
            y,
            id,
            roomType: ROOM_TYPE.START,
            isCleared: true,
            revealed: true,
            entryCount: 0,
            failCount: 0,
            shroudAttempts: 0
          };
        }
        if (id === exitId) {
          return {
            x,
            y,
            id,
            roomType: ROOM_TYPE.DESCEND,
            isCleared: false,
            revealed: true,
            entryCount: 0,
            failCount: 0,
            shroudAttempts: 0
          };
        }
        if (treasureIds.has(id)) {
          return {
            x,
            y,
            id,
            roomType: ROOM_TYPE.TREASURE,
            isCleared: false,
            revealed: false,
            entryCount: 0,
            failCount: 0,
            shroudAttempts: 0
          };
        }
        const kind = kindById.get(id);
        const level = pickLevel(range, variants, rng);
        if (kind === ROOM_TYPE.SKILLING) {
          const skill = pickRoomFromList(SKILL_ROOMS, variants.roomTypeWeights, rng);
          return {
            x,
            y,
            id,
            roomType: ROOM_TYPE.SKILLING,
            skillHrid: skill.skillHrid,
            recommendedLevel: level,
            isCleared: false,
            revealed: false,
            entryCount: 0,
            failCount: 0,
            shroudAttempts: 0
          };
        }
        const monster = pickRoomFromList(COMBAT_ROOMS, variants.roomTypeWeights, rng);
        return {
          x,
          y,
          id,
          roomType: ROOM_TYPE.COMBAT,
          monsterHrid: monster.monsterHrid,
          recommendedLevel: level,
          isCleared: false,
          revealed: false,
          entryCount: 0,
          failCount: 0,
          shroudAttempts: 0
        };
      })
    );

    for (const neighborId of core.neighbors(0, size)) {
      const nx = neighborId % size;
      const ny = Math.floor(neighborId / size);
      roomData[ny][nx].revealed = true;
    }

    return {
      floor: f,
      size,
      seed: Number(seed) >>> 0,
      levelRange: range,
      treasureTotal: treasureCount,
      roomData,
      ...(options.meta ? { meta: options.meta } : {})
    };
  }

  function hasPathWithoutShroud(roomData, size, profile) {
    if (!profile) return true;
    const skipCtx = makeSkipContext(profile);
    const exitId = size * size - 1;
    const visited = new Set([0]);
    const queue = [0];
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i];
      if (id === exitId) return true;
      for (const n of core.neighbors(id, size)) {
        if (visited.has(n)) continue;
        const room = roomData[Math.floor(n / size)][n % size];
        if (
          room.roomType === ROOM_TYPE.TREASURE ||
          room.roomType === ROOM_TYPE.DESCEND ||
          !rules.wouldRoomBeSkipped(room, skipCtx)
        ) {
          visited.add(n);
          queue.push(n);
        }
      }
    }
    return false;
  }

  // Generate one complete floor following confirmed rules + explicit variant switches.
  function generateFloor(floor, seed = 1001, options = {}) {
    const f = Math.max(1, Math.floor(Number(floor) || 1));
    const variants = normalizeVariants(options.variants);
    const maxRetries = variants.guaranteePathWithoutShroud && options.profile ? 64 : 1;
    let last = null;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      last = generateFloorOnce(f, seed, variants, attempt, options);
      if (!variants.guaranteePathWithoutShroud || !options.profile) return last;
      if (hasPathWithoutShroud(last.roomData, last.size, options.profile)) return last;
    }
    return last;
  }

  function createRun(config = {}) {
    const startFloor = Math.max(1, Math.floor(Number(config.startFloor ?? 11) || 1));
    const seed = Number.isFinite(Number(config.seed)) ? Number(config.seed) >>> 0 : 202611;
    const profile = structuredClone(
      config.profile || createDefaultProfile(startFloor >= 9 ? "floor11-rush" : "balanced")
    );
    const variants = normalizeVariants(config.variants);
    const torchItemHrid = config.torchItemHrid || "/items/expert_torch";
    const shroudItemHrid = config.shroudItemHrid || "/items/expert_shroud";
    const beaconItemHrid = config.beaconItemHrid || "/items/expert_beacon";
    const torchCount = Math.max(0, Math.floor(Number(config.torchCount ?? 40)));
    const shroudCount = Math.max(0, Math.floor(Number(config.shroudCount ?? 12)));
    const beaconCount = Math.max(0, Math.floor(Number(config.beaconCount ?? 10)));
    const pathCap = Math.max(1, Math.floor(Number(config.pathCap ?? 3)));
    const resolutionMode = config.resolutionMode === "exact" ? "exact" : "distribution";

    const floorState = generateFloor(startFloor, seed, { variants, profile });
    return {
      schemaVersion: 1,
      seed,
      variants,
      resolutionMode,
      isActive: true,
      currentFloor: startFloor,
      size: floorState.size,
      treasureTotal: floorState.treasureTotal,
      roomData: floorState.roomData,
      pathData: [],
      pathCap,
      profile,
      supplies: {
        torchItemHrid,
        torchCount,
        shroudItemHrid,
        shroudCount,
        beaconItemHrid,
        beaconCount
      },
      usedSupplies: {
        torchesSpent: 0,
        torchesPreserved: 0,
        shroudsUsed: 0,
        shroudsFailed: 0,
        beaconsUsed: 0
      },
      loot: {
        tokens: 0,
        skillingBoxes: 0,
        combatBoxes: 0,
        refinementChests: 0,
        points: 0,
        xp: 0,
        treasuresClaimed: 0,
        roomsCleared: 0,
        floorsCleared: 0
      },
      elapsedSeconds: 0,
      hasMovedOnFloor: false,
      log: [
        {
          step: 0,
          floor: startFloor,
          kind: "floor_start",
          text: `进入第 ${startFloor} 层（${floorState.size}×${floorState.size}，等级 ${floorState.levelRange.min}–${floorState.levelRange.max}，宝箱 ${floorState.treasureTotal} 个）`
        }
      ]
    };
  }

  function roomAt(run, x, y) {
    if (!run?.roomData || y < 0 || y >= run.size || x < 0 || x >= run.size) return null;
    return rules.getRoomAt(run.roomData, x, y);
  }

  function roomById(run, id) {
    return roomAt(run, id % run.size, Math.floor(id / run.size));
  }

  function asLabyrinthState(run) {
    return {
      currentFloor: run.currentFloor,
      roomData: run.roomData,
      torchItemHrid: run.supplies.torchItemHrid,
      torchCount: run.supplies.torchCount,
      shroudItemHrid: run.supplies.shroudItemHrid,
      shroudCount: run.supplies.shroudCount,
      beaconItemHrid: run.supplies.beaconItemHrid,
      beaconCount: run.supplies.beaconCount
    };
  }

  function revealNeighbors(run, id) {
    const revealed = [];
    for (const n of core.neighbors(id, run.size)) {
      const cell = roomById(run, n);
      if (cell && !cell.revealed) {
        cell.revealed = true;
        revealed.push(n);
      }
    }
    return revealed;
  }

  function getConnectedClearedSet(run) {
    return rules.getConnectedClearedRoomSet(asLabyrinthState(run), run.size);
  }

  function isRoomPathable(run, id, pathOverride) {
    const x = id % run.size;
    const y = Math.floor(id / run.size);
    return rules.isRoomPathable(
      x,
      y,
      asLabyrinthState(run),
      pathOverride !== undefined ? pathOverride : run.pathData,
      run.size,
      makeSkipContext(run.profile)
    );
  }

  function canMakeAdditionalProgress(run) {
    return rules.canMakeAdditionalProgress(asLabyrinthState(run), {
      ...makeSkipContext(run.profile),
      size: run.size
    });
  }

  function updatePath(run, coords, isUnqueue = false) {
    if (!run?.isActive) return { ok: false, reason: "挑战已结束" };
    const list = Array.isArray(coords) ? coords : [];
    const next = run.pathData.slice();
    if (isUnqueue) {
      const remove = new Set(list.map((c) => (Number.isInteger(c) ? c : c.y * run.size + c.x)));
      run.pathData = next.filter((p) => !remove.has(p.y * run.size + p.x));
      return { ok: true, pathData: run.pathData.slice() };
    }
    for (const item of list) {
      if (next.length >= (run.pathCap || 3)) break;
      const x = Number.isInteger(item) ? item % run.size : item.x;
      const y = Number.isInteger(item) ? Math.floor(item / run.size) : item.y;
      if (next.some((p) => p.x === x && p.y === y)) continue;
      if (isRoomPathable(run, y * run.size + x, next)) next.push({ x, y });
    }
    run.pathData = next;
    return { ok: true, pathData: run.pathData.slice() };
  }

  function roomNeedsTorch(run, room) {
    if (room.entryCount > 0) return false;
    if (room.roomType === ROOM_TYPE.TREASURE && !run.variants.treasureConsumesTorch) return false;
    if (room.roomType === ROOM_TYPE.DESCEND && !run.variants.exitConsumesTorch) return false;
    return true;
  }

  function canEnterRoom(run, id, options = {}) {
    if (!run?.isActive) return { ok: false, reason: "挑战已结束" };
    const room = roomById(run, id);
    if (!room) return { ok: false, reason: "房间越界" };
    if (room.roomType === ROOM_TYPE.START) return { ok: false, reason: "入口无需挑战" };
    if (room.isCleared) return { ok: false, reason: "房间已通关" };
    const connected = getConnectedClearedSet(run);
    if (!rules.isAdjacentToSet(room.x, room.y, connected, run.size)) {
      return { ok: false, reason: "未与已通关连通区相邻" };
    }
    const skipCtx = makeSkipContext(run.profile);
    if (
      !options.ignoreSkip &&
      !skipCtx.manualPathIgnoreSkip &&
      room.revealed &&
      rules.wouldRoomBeSkipped(room, skipCtx)
    ) {
      return { ok: false, reason: "超出跳过阈值（红房）" };
    }
    if (Number.isFinite(run.variants.manualRetryCap) && room.failCount >= run.variants.manualRetryCap) {
      return { ok: false, reason: "已达手动重试上限" };
    }
    const needsTorch = roomNeedsTorch(run, room);
    if (needsTorch && run.supplies.torchCount <= 0) return { ok: false, reason: "火把不足" };
    return { ok: true, needsTorch };
  }

  function canUseShroud(run, id) {
    if (!run?.isActive) return { ok: false, reason: "挑战已结束" };
    if (run.supplies.shroudCount <= 0) return { ok: false, reason: "斗篷不足" };
    if (run.variants.shroudConsumesTorch && run.supplies.torchCount <= 0) return { ok: false, reason: "火把不足" };
    const room = roomById(run, id);
    if (!room) return { ok: false, reason: "房间越界" };
    const lab = asLabyrinthState(run);
    if (!rules.isRoomVisible(lab, room.x, room.y)) return { ok: false, reason: "只能对已揭示房间使用斗篷" };
    if (room.isCleared) return { ok: false, reason: "房间已通关" };
    if (room.roomType !== ROOM_TYPE.SKILLING && room.roomType !== ROOM_TYPE.COMBAT)
      return { ok: false, reason: "只能对挑战房使用斗篷" };
    const rate = rules.getShroudSuccessRate(run.supplies.shroudItemHrid, room.recommendedLevel, { strict: true });
    if (!Number.isFinite(rate) || rate <= 0) return { ok: false, reason: "斗篷成功率 0%，不可使用" };
    return { ok: true, rate };
  }

  function getBeaconTargets(run, centerId) {
    const cx = centerId % run.size;
    const cy = Math.floor(centerId / run.size);
    const rooms = rules.getBeaconRevealRooms(asLabyrinthState(run), cx, cy, { size: run.size, strict: true });
    return {
      x: cx,
      y: cy,
      targets: rooms.map((p) => p.y * run.size + p.x).sort((a, b) => a - b)
    };
  }

  function canUseBeacon(run, centerId) {
    if (!run?.isActive) return { ok: false, reason: "挑战已结束" };
    if (run.supplies.beaconCount <= 0) return { ok: false, reason: "探照灯不足" };
    if (!Number.isInteger(centerId) || centerId < 0 || centerId >= run.size * run.size)
      return { ok: false, reason: "坐标越界" };
    return { ok: true, ...getBeaconTargets(run, centerId) };
  }

  function addLoot(run, reward) {
    run.loot.tokens += reward.tokens;
    run.loot.skillingBoxes += reward.skillingBoxes;
    run.loot.combatBoxes += reward.combatBoxes;
    run.loot.refinementChests += reward.refinementChests;
    run.loot.points += reward.points;
    run.loot.xp += reward.xp;
  }

  function spendTorch(run, room) {
    const preserveRate = rules.getTorchPreserveRate(run.supplies.torchItemHrid);
    const roll = hashStream(run.seed, "torch", run.currentFloor, room.x, room.y, 0, 0);
    if (preserveRate > 0 && roll < preserveRate) {
      run.usedSupplies.torchesPreserved += 1;
      return { torchSpent: false, torchPreserved: true };
    }
    run.supplies.torchCount -= 1;
    run.usedSupplies.torchesSpent += 1;
    return { torchSpent: true, torchPreserved: false };
  }

  function useBeacon(run, centerId) {
    const check = canUseBeacon(run, centerId);
    if (!check.ok) return check;
    run.supplies.beaconCount -= 1;
    run.usedSupplies.beaconsUsed += 1;
    const revealed = [];
    for (const id of check.targets) {
      const room = roomById(run, id);
      if (room && !room.revealed) {
        room.revealed = true;
        revealed.push(id);
      }
    }
    run.log.push({
      step: run.log.length,
      floor: run.currentFloor,
      kind: "beacon",
      centerId,
      revealedCount: revealed.length,
      text: `探照灯 (${check.x},${check.y})：揭示 ${revealed.length} 格（剩余 ${run.supplies.beaconCount}）`
    });
    return { ok: true, revealed };
  }

  function useShroud(run, id) {
    const check = canUseShroud(run, id);
    if (!check.ok) return check;
    const room = roomById(run, id);
    const attempt = room.shroudAttempts || 0;
    room.shroudAttempts = attempt + 1;
    const roll = hashStream(run.seed, "shroud", run.currentFloor, room.x, room.y, attempt, 0);
    const succeeded = check.rate >= 1 || roll < check.rate;

    if (succeeded || run.variants.shroudFailConsumes) {
      run.supplies.shroudCount -= 1;
      run.usedSupplies.shroudsUsed += 1;
    }
    if (run.variants.shroudConsumesTorch && room.entryCount <= 0) {
      spendTorch(run, room);
    }

    let revealed = [];
    if (succeeded) {
      room.isCleared = true;
      room.clearedByShroud = true;
      run.loot.roomsCleared += 1;
      run.pathData = run.pathData.filter((p) => p.x !== room.x || p.y !== room.y);
      if (run.variants.shroudRevealsNeighbors) revealed = revealNeighbors(run, id);
      run.log.push({
        step: run.log.length,
        floor: run.currentFloor,
        kind: "shroud_success",
        roomId: id,
        revealedCount: revealed.length,
        text: `斗篷清除 (${room.x},${room.y}) ${roomLabel(room)} Lv.${room.recommendedLevel}，新揭示 ${revealed.length} 格（无奖励/无经验）`
      });
    } else {
      run.usedSupplies.shroudsFailed += 1;
      if (run.variants.shroudFailReveals) revealed = revealNeighbors(run, id);
      run.log.push({
        step: run.log.length,
        floor: run.currentFloor,
        kind: "shroud_fail",
        roomId: id,
        text: `斗篷失败 (${room.x},${room.y}) ${roomLabel(room)} Lv.${room.recommendedLevel}（成功率 ${Math.round(check.rate * 100)}%）`
      });
    }
    return { ok: true, succeeded, rate: check.rate, revealed };
  }

  function resolveSingleAttempt(run, room, ev, attemptIndex, mode) {
    const rng = createCounterRng(run.seed, "room", run.currentFloor, room.x, room.y, attemptIndex);
    if (mode === "exact" && room.roomType === ROOM_TYPE.SKILLING) {
      return resolveSkillingRoomExact(room, run.profile, rng);
    }
    if (ev.winRate > 0 && (ev.winRate >= 1 || rng.next() < ev.winRate)) {
      return { cleared: true, seconds: Number.isFinite(ev.avgClearSeconds) ? ev.avgClearSeconds : 60 };
    }
    return {
      cleared: false,
      seconds: Number.isFinite(ev.avgFailSeconds) ? ev.avgFailSeconds : ROOM_DURATION_SECONDS
    };
  }

  // Enter room once (or up to maxAttemptsPerRoom if options.retryUntilClear is set).
  function enterRoom(run, id, options = {}) {
    const check = canEnterRoom(run, id, options);
    if (!check.ok) return check;
    const room = roomById(run, id);

    let torchSpent = false;
    let torchPreserved = false;
    if (check.needsTorch) {
      const spent = spendTorch(run, room);
      torchSpent = spent.torchSpent;
      torchPreserved = spent.torchPreserved;
    }

    room.revealed = true;
    room.entryCount += 1;
    const travel = run.hasMovedOnFloor ? TRAVEL_SECONDS : INITIAL_TRAVEL_SECONDS;
    run.hasMovedOnFloor = true;
    run.elapsedSeconds += travel;

    let revealed = [];
    if (run.variants.revealNeighborsOn === "enter") {
      revealed = revealNeighbors(run, id);
    }

    if (room.roomType === ROOM_TYPE.TREASURE || room.roomType === ROOM_TYPE.DESCEND) {
      room.isCleared = true;
      run.loot.roomsCleared += 1;
      run.pathData = run.pathData.filter((p) => p.x !== room.x || p.y !== room.y);
      if (room.roomType === ROOM_TYPE.TREASURE) run.loot.treasuresClaimed += 1;
      if (room.roomType === ROOM_TYPE.DESCEND) run.loot.floorsCleared += 1;
      const rewardRng = createCounterRng(run.seed, "reward", run.currentFloor, room.x, room.y, 0);
      const reward = rollRoomRewards(room, run.currentFloor, run.profile, rewardRng, run.variants);
      addLoot(run, reward);
      if (run.variants.revealNeighborsOn === "clear") revealed = revealNeighbors(run, id);
      run.log.push({
        step: run.log.length,
        floor: run.currentFloor,
        kind: room.roomType === ROOM_TYPE.TREASURE ? "treasure" : "exit",
        roomId: id,
        torchSpent,
        torchPreserved,
        reward,
        text:
          `${room.roomType === ROOM_TYPE.TREASURE ? "领取宝箱" : "到达出口"} (${room.x},${room.y})` +
          `：代币+${reward.tokens}，生活盒+${reward.skillingBoxes}，战斗盒+${reward.combatBoxes}` +
          (reward.refinementChests ? `，精炼箱+${reward.refinementChests}` : "") +
          (torchPreserved ? "（火把保留）" : "")
      });
      return { ok: true, cleared: true, torchSpent, torchPreserved, reward, revealed };
    }

    const ev = evaluateRoom(room, run.profile);
    const mode = options.resolutionMode || run.resolutionMode || "distribution";
    const maxAttempts = Number.isFinite(Number(run.profile.maxAttemptsPerRoom))
      ? Math.max(1, Math.floor(Number(run.profile.maxAttemptsPerRoom)))
      : 1;
    const manualCap = Number.isFinite(run.variants.manualRetryCap)
      ? Math.max(0, run.variants.manualRetryCap - room.failCount)
      : Infinity;
    const maxTries = options.retryUntilClear
      ? Math.min(manualCap, Math.max(1, maxAttempts - room.failCount))
      : Math.min(manualCap, 1);

    let cleared = false;
    let attemptsUsed = 0;
    let reward = null;

    for (let k = 0; k < maxTries; k++) {
      const attemptIndex = room.failCount;
      attemptsUsed += 1;
      if (k > 0) run.elapsedSeconds += TRAVEL_SECONDS;
      const outcome = resolveSingleAttempt(run, room, ev, attemptIndex, mode);
      run.elapsedSeconds += outcome.seconds;
      if (outcome.cleared) {
        cleared = true;
        room.isCleared = true;
        run.loot.roomsCleared += 1;
        run.pathData = run.pathData.filter((p) => p.x !== room.x || p.y !== room.y);
        const rewardRng = createCounterRng(run.seed, "reward", run.currentFloor, room.x, room.y, 0);
        reward = rollRoomRewards(room, run.currentFloor, run.profile, rewardRng, run.variants);
        addLoot(run, reward);
        if (run.variants.revealNeighborsOn === "clear") revealed = revealNeighbors(run, id);
        break;
      }
      room.failCount += 1;
    }

    run.log.push({
      step: run.log.length,
      floor: run.currentFloor,
      kind: cleared ? "challenge_clear" : "challenge_fail",
      roomId: id,
      attemptsUsed,
      winRate: ev.winRate,
      torchSpent,
      torchPreserved,
      reward,
      text: cleared
        ? `通关 (${room.x},${room.y}) ${roomLabel(room)} Lv.${room.recommendedLevel}（胜率 ${(ev.winRate * 100).toFixed(1)}%，用 ${attemptsUsed} 次${torchPreserved ? "，火把保留" : ""}）`
        : `失败 (${room.x},${room.y}) ${roomLabel(room)} Lv.${room.recommendedLevel}（胜率 ${(ev.winRate * 100).toFixed(1)}%，累计失败 ${room.failCount} 次）`
    });
    return { ok: true, cleared, attemptsUsed, winRate: ev.winRate, torchSpent, torchPreserved, reward, revealed };
  }

  function advanceFloor(run) {
    if (!run?.isActive) return { ok: false, reason: "挑战已结束" };
    const exitRoom = roomById(run, run.size * run.size - 1);
    if (!exitRoom?.isCleared) return { ok: false, reason: "尚未通关本层出口" };
    const nextFloor = run.currentFloor + 1;
    const floorState = generateFloor(nextFloor, run.seed, { variants: run.variants, profile: run.profile });
    run.currentFloor = nextFloor;
    run.size = floorState.size;
    run.treasureTotal = floorState.treasureTotal;
    run.roomData = floorState.roomData;
    run.pathData = [];
    run.hasMovedOnFloor = false;
    run.log.push({
      step: run.log.length,
      floor: nextFloor,
      kind: "floor_advance",
      text: `下到第 ${nextFloor} 层（${floorState.size}×${floorState.size}，等级 ${floorState.levelRange.min}–${floorState.levelRange.max}，宝箱 ${floorState.treasureTotal} 个）`
    });
    return { ok: true, floor: nextFloor };
  }

  function escapeRun(run) {
    if (!run?.isActive) return { ok: false, reason: "挑战已结束" };
    run.isActive = false;
    run.log.push({ step: run.log.length, floor: run.currentFloor, kind: "escape", text: "撤离迷宫" });
    return { ok: true };
  }

  // Convert current visible state into MwiLabyrinthCore board format (strictly no hidden room leaks).
  function toPlannerBoard(run) {
    const cells = [];
    const exitId = run.size * run.size - 1;
    const skipCtx = makeSkipContext(run.profile);
    const maxAttempts = skipCtx.maxAttemptsPerRoom;
    for (let y = 0; y < run.size; y++) {
      for (let x = 0; x < run.size; x++) {
        const room = run.roomData[y][x];
        const id = y * run.size + x;
        if (id === 0) {
          cells.push({ type: "start", revealed: true, visited: true, entered: true, passable: true, label: "" });
          continue;
        }
        if (id === exitId) {
          cells.push({
            type: "exit",
            revealed: true,
            visited: Boolean(room.isCleared),
            entered: room.entryCount > 0 || Boolean(room.isCleared),
            passable: true,
            label: ""
          });
          continue;
        }
        if (!room.revealed) {
          cells.push({ type: "unknown", revealed: false, visited: false, entered: false, passable: null, label: "" });
          continue;
        }
        if (room.roomType === ROOM_TYPE.TREASURE) {
          cells.push({
            type: "treasure",
            revealed: true,
            visited: Boolean(room.isCleared),
            entered: room.entryCount > 0 || Boolean(room.isCleared),
            passable: true,
            label: ""
          });
          continue;
        }
        const wouldSkip = rules.wouldRoomBeSkipped(room, skipCtx);
        const blocked =
          !room.isCleared &&
          ((!skipCtx.manualPathIgnoreSkip && wouldSkip) ||
            (!skipCtx.manualPathIgnoreSkip && room.failCount >= maxAttempts));
        cells.push({
          type: "challenge",
          revealed: true,
          visited: Boolean(room.isCleared),
          entered: room.entryCount > 0 || Boolean(room.isCleared),
          passable: room.isCleared ? true : !blocked,
          label: `Lv.${room.recommendedLevel}`,
          forceChance: room.isCleared
            ? null
            : rules.getShroudSuccessRate(run.supplies.shroudItemHrid, room.recommendedLevel, { strict: true })
        });
      }
    }
    return {
      size: run.size,
      cells,
      queue: run.pathData.map((p) => p.y * run.size + p.x),
      forcePlanningEnabled: true,
      shroudInfoKnown: Object.hasOwn(rules.SHROUD_CAPS, run.supplies.shroudItemHrid),
      shroudCount: run.supplies.shroudCount
    };
  }

  // Client-faithful visible state snapshot (zero hidden-data leakage).
  function toClientView(run) {
    const roomData = run.roomData.map((row) =>
      row.map((room) =>
        room.revealed
          ? {
              x: room.x,
              y: room.y,
              id: room.id,
              roomType: room.roomType,
              ...(room.skillHrid ? { skillHrid: room.skillHrid } : {}),
              ...(room.monsterHrid ? { monsterHrid: room.monsterHrid } : {}),
              ...(room.recommendedLevel !== undefined ? { recommendedLevel: room.recommendedLevel } : {}),
              isCleared: Boolean(room.isCleared),
              ...(room.clearedByShroud ? { clearedByShroud: true } : {}),
              revealed: true,
              entryCount: room.entryCount,
              failCount: room.failCount
            }
          : {}
      )
    );
    return {
      isActive: Boolean(run.isActive),
      currentFloor: run.currentFloor,
      size: run.size,
      treasureTotal: run.treasureTotal,
      treasureRemaining: run.roomData.flat().filter((room) => room.roomType === ROOM_TYPE.TREASURE && !room.isCleared)
        .length,
      pathData: run.pathData.map((p) => ({ x: p.x, y: p.y })),
      pathCap: run.pathCap,
      supplies: { ...run.supplies },
      torchItemHrid: run.supplies.torchItemHrid,
      torchCount: run.supplies.torchCount,
      shroudItemHrid: run.supplies.shroudItemHrid,
      shroudCount: run.supplies.shroudCount,
      beaconItemHrid: run.supplies.beaconItemHrid,
      beaconCount: run.supplies.beaconCount,
      loot: { ...run.loot },
      elapsedSeconds: run.elapsedSeconds,
      variants: { ...run.variants },
      roomData
    };
  }

  // Convert an observation (toClientView output) into a planner board without touching any truth state.
  function boardFromObservation(obs, profile) {
    const size = obs.size;
    const exitId = size * size - 1;
    const skipCtx = makeSkipContext(profile);
    const maxAttempts = skipCtx.maxAttemptsPerRoom;
    const cells = [];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const id = y * size + x;
        const room = obs.roomData[y][x];
        if (id === 0) {
          cells.push({ type: "start", revealed: true, visited: true, entered: true, passable: true, label: "" });
          continue;
        }
        if (id === exitId) {
          cells.push({
            type: "exit",
            revealed: true,
            visited: Boolean(room?.isCleared),
            entered: (room?.entryCount || 0) > 0 || Boolean(room?.isCleared),
            passable: true,
            label: ""
          });
          continue;
        }
        if (!room || Object.keys(room).length === 0) {
          cells.push({ type: "unknown", revealed: false, visited: false, entered: false, passable: null, label: "" });
          continue;
        }
        if (room.roomType === ROOM_TYPE.TREASURE) {
          cells.push({
            type: "treasure",
            revealed: true,
            visited: Boolean(room.isCleared),
            entered: (room.entryCount || 0) > 0 || Boolean(room.isCleared),
            passable: true,
            label: ""
          });
          continue;
        }
        const wouldSkip = rules.wouldRoomBeSkipped(room, skipCtx);
        const blocked = !room.isCleared && (wouldSkip || (room.failCount || 0) >= maxAttempts);
        cells.push({
          type: "challenge",
          revealed: true,
          visited: Boolean(room.isCleared),
          entered: (room.entryCount || 0) > 0 || Boolean(room.isCleared),
          passable: room.isCleared ? true : !blocked,
          label: `Lv.${room.recommendedLevel}`,
          forceChance: room.isCleared
            ? null
            : rules.getShroudSuccessRate(obs.shroudItemHrid, room.recommendedLevel, { strict: true })
        });
      }
    }
    return {
      size,
      cells,
      forcePlanningEnabled: true,
      shroudInfoKnown: Object.hasOwn(rules.SHROUD_CAPS, obs.shroudItemHrid),
      shroudCount: obs.shroudCount
    };
  }

  // S6: Full-auto baseline policy operating strictly on client observation (obs).
  // Order (official guide L15032): immediately reachable treasure -> exit -> remaining non-skipped rooms;
  // supports rushForExitFloor and shroudAutoUse="when_stuck".
  function chooseFullAutoAction(obs, profile, options = {}) {
    if (!obs?.isActive) return { type: "stop" };
    const size = obs.size;
    const exitId = size * size - 1;
    const variants = normalizeVariants(options.variants || obs.variants);
    const skipCtx = makeSkipContext(profile);
    const maxAttempts = skipCtx.maxAttemptsPerRoom;
    const rushFloor = Number(options.rushForExitFloor ?? profile?.rushForExitFloor ?? 0);
    const rushExit = rushFloor > 0 && obs.currentFloor >= rushFloor;
    const shroudAuto = options.shroudAutoUse ?? profile?.shroudAutoUse ?? "never";

    const connected = rules.getConnectedClearedRoomSet(obs, size);
    const exitCleared = rules.isRoomCleared(obs, size - 1, size - 1);

    const adjacent = [];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const id = y * size + x;
        const room = obs.roomData[y][x];
        if (id === 0 || room?.isCleared) continue;
        if (!rules.isAdjacentToSet(x, y, connected, size)) continue;
        adjacent.push({ id, x, y, room });
      }
    }

    const canAttempt = (item) => {
      const r = item.room;
      const needsTorch =
        (r.entryCount || 0) <= 0 &&
        !(r.roomType === ROOM_TYPE.TREASURE && !variants.treasureConsumesTorch) &&
        !(r.roomType === ROOM_TYPE.DESCEND && !variants.exitConsumesTorch);
      if (needsTorch && obs.torchCount <= 0) return false;
      if (!r || Object.keys(r).length === 0) return true; // fog room
      if (r.roomType === ROOM_TYPE.TREASURE || r.roomType === ROOM_TYPE.DESCEND) return true;
      return !rules.wouldRoomBeSkipped(r, skipCtx) && (r.failCount || 0) < maxAttempts;
    };

    const sortCandidates = (list) => {
      const ex = size - 1;
      const ey = size - 1;
      return list.slice().sort((a, b) => {
        if (variants.fullAutoTieBreak === "lowest_level") {
          const la = a.room?.recommendedLevel ?? 0;
          const lb = b.room?.recommendedLevel ?? 0;
          if (la !== lb) return la - lb;
        }
        if (variants.fullAutoTieBreak === "distance_then_id") {
          const da = Math.abs(ex - a.x) + Math.abs(ey - a.y);
          const db = Math.abs(ex - b.x) + Math.abs(ey - b.y);
          if (da !== db) return da - db;
        }
        return a.id - b.id;
      });
    };

    // 1. Immediately reachable reward (treasure) rooms first.
    const treasures = sortCandidates(adjacent.filter((c) => c.room?.roomType === ROOM_TYPE.TREASURE && canAttempt(c)));
    if (treasures.length > 0 && !rushExit) {
      return { type: "enter", id: treasures[0].id };
    }

    // 2. If exit is cleared and rushing (or no remaining clearable rooms), descend/stop.
    if (exitCleared && rushExit) {
      return { type: options.allowDescend ? "descend" : "stop" };
    }

    // 3. Path to floor exit via core planner (uses visible obs only).
    const board = boardFromObservation(obs, profile);
    if (!exitCleared) {
      const plan = core.plan(board);
      if (plan.main && plan.main.forceCount === 0 && plan.main.next !== null) {
        const nextId = plan.main.next;
        const hit = adjacent.find((c) => c.id === nextId && canAttempt(c));
        if (hit) return { type: "enter", id: hit.id };
      }
      // Stuck with no path to exit: auto-use shroud if enabled.
      if ((!plan.main || plan.main.forceCount > 0) && shroudAuto === "when_stuck" && obs.shroudCount > 0) {
        const forced = plan.breakthrough?.forcedRooms || [];
        for (const fid of forced) {
          const fx = fid % size;
          const fy = Math.floor(fid / size);
          if (rules.isValidShroudTarget(fx, fy, obs, { strict: true })) {
            return { type: "shroud", id: fid };
          }
        }
        // Fallback: shroud an adjacent blocked challenge room closest to exit.
        const blockedAdj = sortCandidates(
          adjacent.filter(
            (c) =>
              (c.room?.roomType === ROOM_TYPE.SKILLING || c.room?.roomType === ROOM_TYPE.COMBAT) &&
              rules.isValidShroudTarget(c.x, c.y, obs, { strict: true })
          )
        );
        if (blockedAdj.length > 0) return { type: "shroud", id: blockedAdj[0].id };
      }
    }

    // 4. Remaining non-skipped reachable rooms (unless rushing after exit).
    if (!rushExit) {
      const remaining = sortCandidates(adjacent.filter(canAttempt));
      if (remaining.length > 0) return { type: "enter", id: remaining[0].id };
    }

    // 5. All clearable rooms done -> descend if exit cleared, else stop.
    if (exitCleared) return { type: options.allowDescend ? "descend" : "stop" };
    return { type: "stop" };
  }

  // Execute a policy strictly through fog-isolated observations (toClientView).
  function runPolicy(run, policy, options = {}) {
    const maxSteps = Math.max(1, Math.floor(Number(options.maxSteps ?? 400)));
    const commands = [];
    for (let step = 0; step < maxSteps; step++) {
      if (!run.isActive) break;
      const obs = toClientView(run);
      const cmd = policy(obs, step);
      if (!cmd || cmd.type === "stop") {
        commands.push({ type: "stop" });
        break;
      }
      commands.push(cmd);
      let res;
      if (cmd.type === "enter") {
        res = enterRoom(run, cmd.id, {
          retryUntilClear: Boolean(cmd.retryUntilClear),
          ignoreSkip: Boolean(cmd.ignoreSkip),
          resolutionMode: options.resolutionMode
        });
      } else if (cmd.type === "shroud") {
        res = useShroud(run, cmd.id);
      } else if (cmd.type === "beacon") {
        res = useBeacon(run, cmd.id);
      } else if (cmd.type === "descend") {
        res = advanceFloor(run);
      } else if (cmd.type === "escape") {
        res = escapeRun(run);
      } else {
        break;
      }
      if (!res?.ok) break;
    }
    return { commands, run };
  }

  // Import player profile exported from live Milky Way Idle page (or saved sandbox JSON / LabyrinthProfile v1).
  function importProfile(raw) {
    if (!raw || typeof raw !== "object") throw new Error("导入数据不是有效 JSON 对象");
    const base = createDefaultProfile("floor11-rush");
    const name = raw.name || raw.character?.name;
    if (typeof name === "string" && name.trim()) base.name = name.trim().slice(0, 60);
    for (const field of ["teaCrateItemHrid", "coffeeCrateItemHrid", "foodCrateItemHrid"]) {
      const val = raw[field] ?? raw.supplies?.[field];
      if (typeof val === "string") base[field] = val;
    }
    const upgrades = raw.upgrades || raw.character?.upgrades;
    if (upgrades && typeof upgrades === "object") {
      for (const k of Object.keys(base.upgrades)) {
        if (Number.isFinite(Number(upgrades[k])))
          base.upgrades[k] = Math.max(0, Math.min(12, Math.floor(Number(upgrades[k]))));
      }
    }
    const settings = raw.settings || raw;
    if (Number.isFinite(Number(settings.maxAttemptsPerRoom))) {
      base.maxAttemptsPerRoom = Math.max(1, Math.min(99, Math.floor(Number(settings.maxAttemptsPerRoom))));
    }
    if (typeof settings.manualPathIgnoreSkip === "boolean") {
      base.manualPathIgnoreSkip = settings.manualPathIgnoreSkip;
    }
    if (Number.isFinite(Number(settings.rushForExitFloor))) {
      base.rushForExitFloor = Math.max(0, Math.floor(Number(settings.rushForExitFloor)));
    }
    if (typeof settings.shroudAutoUse === "string") {
      base.shroudAutoUse = settings.shroudAutoUse;
    }
    if (raw.meta && typeof raw.meta === "object") {
      base.meta = {
        schemaVersion: Number(raw.meta.schemaVersion) || 1,
        exportedAt: typeof raw.meta.exportedAt === "string" ? raw.meta.exportedAt : null,
        serverOrigin: typeof raw.meta.serverOrigin === "string" ? raw.meta.serverOrigin : null,
        clientChunkHash: typeof raw.meta.clientChunkHash === "string" ? raw.meta.clientChunkHash : null
      };
    }
    if (raw.rooms && typeof raw.rooms === "object") {
      for (const [key, meta] of Object.entries(ROOM_META_BY_KEY)) {
        const incoming = raw.rooms[key];
        if (!incoming || typeof incoming !== "object") continue;
        const target = base.rooms[key];
        for (const numKey of meta.isCombat
          ? [
              "baseLevel",
              "effectiveLevel",
              "maxClearLevel",
              "falloffSpan",
              "avgClearSeconds",
              "avgFailSeconds",
              "skipThreshold"
            ]
          : [
              "baseLevel",
              "effectiveLevel",
              "efficiency",
              "actionSpeed",
              "successBonus",
              "gatheringBonus",
              "skipThreshold"
            ]) {
          if (Number.isFinite(Number(incoming[numKey]))) target[numKey] = Number(incoming[numKey]);
        }
        if (incoming.winRateCurve && typeof incoming.winRateCurve === "object") {
          target.winRateCurve = structuredClone(incoming.winRateCurve);
        }
      }
    }
    return base;
  }

  // Read-only snippet users can run in the game tab console to export their character data to this sandbox.
  // Fixed to use client setting key `labyrinthSkip<RoomKey>` (game-readable.js L47826) and crate level boosts.
  const WEBPAGE_EXPORT_SNIPPET = `(() => {
  const rootEl = document.getElementById("root");
  const fiberKey = rootEl && Object.keys(rootEl).find((k) => k.startsWith("__reactContainer$") || k.startsWith("__reactFiber$"));
  if (!fiberKey) return console.error("未找到游戏 React 状态");
  const stack = [rootEl[fiberKey]], seen = new Set();
  let state = null;
  while (stack.length && !state) {
    const f = stack.pop();
    if (!f || seen.has(f)) continue;
    seen.add(f);
    const s = f.stateNode?.state;
    if (s && typeof s === "object" && ("characterLabyrinth" in s || "characterSkillMap" in s)) { state = s; break; }
    if (f.child) stack.push(f.child);
    if (f.sibling) stack.push(f.sibling);
  }
  if (!state) return console.error("未读取到角色状态");
  const getSkill = (hrid) => Number(state.characterSkillMap?.get?.(hrid)?.level ?? state.characterSkillMap?.[hrid]?.level ?? 1);
  const info = state.characterInfo || {};
  const setting = state.characterSetting || {};
  const lab = state.characterLabyrinth || {};
  const crateLevel = (hrid) => (hrid?.includes("expert_") ? 15 : hrid?.includes("advanced_") ? 10 : hrid?.includes("basic_") ? 5 : 0);
  const teaLv = crateLevel(lab.teaCrateItemHrid || setting.labyrinthTeaCrateHrid);
  const coffeeLv = crateLevel(lab.coffeeCrateItemHrid || setting.labyrinthCoffeeCrateHrid);
  const skills = ["milking","foraging","woodcutting","cheesesmithing","crafting","tailoring","cooking","brewing","alchemy","enhancing"];
  const monsters = ["shadow_archer","pyre_hunter","frost_sniper","siren","salamander","dryad","giant_scorpion","giant_mantis","cyclops","mimic"];
  const cSkill = (hrid) => getSkill(hrid) + coffeeLv;
  const combatLv = Math.floor(0.1*(cSkill("/skills/stamina")+cSkill("/skills/intelligence")+cSkill("/skills/attack")+cSkill("/skills/defense")+Math.max(cSkill("/skills/melee"),cSkill("/skills/ranged"),cSkill("/skills/magic")))+0.5*Math.max(cSkill("/skills/attack"),cSkill("/skills/defense"),cSkill("/skills/melee"),cSkill("/skills/ranged"),cSkill("/skills/magic")));
  const cap = (k) => k.split("_").map((p) => p[0].toUpperCase() + p.slice(1)).join("");
  const mainScript = [...document.scripts].map((s) => s.src).find((src) => /main\\.[0-9a-f]+\\.chunk\\.js/i.test(src || "")) || "";
  const chunkMatch = mainScript.match(/main\\.([0-9a-f]+)\\.chunk\\.js/i);
  const rooms = {};
  for (const k of skills) {
    const th = Number(setting["labyrinthSkip"+cap(k)]);
    rooms[k] = { baseLevel: getSkill("/skills/"+k), effectiveLevel: getSkill("/skills/"+k) + teaLv, skipThreshold: Number.isFinite(th) ? th : 200 };
  }
  for (const k of monsters) {
    const th = Number(setting["labyrinthSkip"+cap(k)]);
    rooms[k] = { effectiveLevel: combatLv, maxClearLevel: combatLv + (Number.isFinite(th) ? th : 40), skipThreshold: Number.isFinite(th) ? th : 200 };
  }
  const payload = {
    schemaVersion: 1,
    meta: { schemaVersion: 1, exportedAt: new Date().toISOString(), serverOrigin: location.origin, clientChunkHash: chunkMatch ? chunkMatch[1] : null },
    name: state.character?.name || "游戏导入角色",
    teaCrateItemHrid: lab.teaCrateItemHrid || setting.labyrinthTeaCrateHrid || "/items/expert_tea_crate",
    coffeeCrateItemHrid: lab.coffeeCrateItemHrid || setting.labyrinthCoffeeCrateHrid || "/items/expert_coffee_crate",
    foodCrateItemHrid: lab.foodCrateItemHrid || setting.labyrinthFoodCrateHrid || "/items/expert_food_crate",
    maxAttemptsPerRoom: Number(setting.labyrinthMaxAttemptsPerRoom ?? 1),
    manualPathIgnoreSkip: Boolean(setting.labyrinthManualPathIgnoreSkip),
    rushForExitFloor: Number(setting.labyrinthRushForExitFloor || 0),
    shroudAutoUse: setting.labyrinthShroudAutoUse || "never",
    upgrades: {
      skillActionSpeed: Number(info.labyrinthSkillActionSpeedLevel || 0),
      skillingEfficiency: Number(info.labyrinthSkillingEfficiencyLevel || 0),
      skillingSuccess: Number(info.labyrinthSkillingSuccessLevel || 0),
      skillingDoubleProgress: Number(info.labyrinthSkillingDoubleProgressLevel || 0),
      combatDamage: Number(info.labyrinthCombatDamageLevel || 0),
      attackSpeed: Number(info.labyrinthAttackSpeedLevel || 0),
      castSpeed: Number(info.labyrinthCastSpeedLevel || 0),
      criticalRate: Number(info.labyrinthCriticalRateLevel || 0),
      labyrinthExperience: Number(info.labyrinthExperienceLevel || 0)
    },
    supplies: {
      torchItemHrid: lab.torchItemHrid || setting.labyrinthTorchHrid || "/items/expert_torch",
      torchCount: Number(lab.torchCount ?? info.labyrinthTorchCap ?? 100),
      shroudItemHrid: lab.shroudItemHrid || setting.labyrinthShroudHrid || "/items/expert_shroud",
      shroudCount: Number(lab.shroudCount ?? info.labyrinthShroudCap ?? 4),
      beaconItemHrid: lab.beaconItemHrid || setting.labyrinthBeaconHrid || "/items/expert_beacon",
      beaconCount: Number(lab.beaconCount ?? info.labyrinthBeaconCap ?? 5)
    },
    currentFloor: Number(lab.currentFloor || 1),
    rooms
  };
  const json = JSON.stringify(payload, null, 2);
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(json).then(() => console.log("已复制角色快照到剪贴板"), () => console.log(json));
  else console.log(json);
  return payload;
})();`;

  return {
    ROOM_TYPE,
    SKILL_ROOMS,
    COMBAT_ROOMS,
    ROOM_META_BY_KEY,
    TORCH_PRESERVE,
    TEA_CRATES,
    COFFEE_CRATES,
    ROOM_DURATION_SECONDS,
    BASE_SKILLING_ACTION_SECONDS,
    BASE_ENHANCING_ACTION_SECONDS,
    ENHANCING_TARGET_LEVEL,
    TRAVEL_SECONDS,
    INITIAL_TRAVEL_SECONDS,
    DEFAULT_VARIANTS,
    WEBPAGE_EXPORT_SNIPPET,
    normalizeVariants,
    createRng,
    hashStream,
    createCounterRng,
    gridSize,
    floorLevelRange,
    treasureCountForFloor,
    roomKeyOf,
    roomLabel,
    createDefaultProfile,
    evaluateRoom,
    resolveSkillingRoomExact,
    expectedRewardsForRoom,
    generateFloor,
    createRun,
    roomAt,
    roomById,
    getConnectedClearedSet,
    isRoomPathable,
    canMakeAdditionalProgress,
    updatePath,
    canEnterRoom,
    canUseShroud,
    canUseBeacon,
    getBeaconTargets,
    useBeacon,
    useShroud,
    enterRoom,
    advanceFloor,
    escapeRun,
    toPlannerBoard,
    toClientView,
    boardFromObservation,
    chooseFullAutoAction,
    runPolicy,
    importProfile
  };
});
