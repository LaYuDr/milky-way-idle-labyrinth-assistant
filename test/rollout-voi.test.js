const test = require("node:test");
const assert = require("node:assert/strict");
const rules = require("../src/planner/rules.js");
const beliefMod = require("../src/planner/belief.js");
const rollout = require("../src/planner/rollout.js");
const planHelpers = require("../src/planner/plan-helpers.js");
const workerHost = require("../src/planner/worker-host.js");
const workerEntry = require("../src/planner/worker-entry.js");
const S = require("../tools/harness/sandbox/engine.js");

function actionKey(action) {
  return `${action.type}:${action.id ?? ""}`;
}

// Helper exercising the new chunked Layer-B rollout + VOI + Chan moment merge + successive halving pipeline.
function decideActionChunked(obs, params = {}) {
  const ctx = rollout.prepareDecisionContext(obs, params);
  if (ctx.dominance) {
    return {
      bestAction: ctx.dominance.action,
      secondAction: null,
      expectedGap: 0,
      candidates: [],
      particlesEvaluated: 0
    };
  }

  const seed = (Number(params.seed) || 20261213) >>> 0;
  let topBeacons = [];
  if (ctx.screenedBeacons.length > 0) {
    if (Array.isArray(params.customParticles)) {
      topBeacons = ctx.screenedBeacons.slice(0, Number(params.maxBeaconRefine) || 3);
    } else {
      const coarseBeacons = rollout
        .evaluateBeaconVoiChunk(
          ctx.effectiveObs,
          ctx.belief,
          ctx.screenedBeacons,
          0,
          Number(params.coarseParticles) || 16,
          seed,
          { ...params, baseCoarseVal: ctx.baseCoarseVal },
          ctx.mixture
        )
        .sort((a, b) => b.coarseVoi - a.coarseVoi || b.screenScore - a.screenScore || a.id - b.id);
      topBeacons = coarseBeacons.slice(0, Number(params.maxBeaconRefine) || 3);
    }
  }

  const allCandidates = [...ctx.baseCandidates];
  const seenKeys = new Set(allCandidates.map((c) => actionKey(c.action)));
  for (const b of topBeacons) {
    const act = { type: "beacon", id: b.id, x: b.x, y: b.y, revealCount: b.revealCount };
    const k = actionKey(act);
    if (!seenKeys.has(k)) {
      seenKeys.add(k);
      allCandidates.push({ action: act, priority: 8 + Math.max(0, b.coarseVoi || b.screenScore || 0) });
    }
  }
  allCandidates.sort((a, b) => b.priority - a.priority || (actionKey(a.action) < actionKey(b.action) ? -1 : 1));
  const maxCandidates = Math.max(4, Math.floor(Number(params.maxCandidates) || 10));
  let active = allCandidates.slice(0, maxCandidates).map((c) => ({
    action: c.action,
    key: actionKey(c.action),
    chan: { n: 0, mean: 0, m2: 0 },
    sumShrouds: 0,
    sumTreasures: 0,
    sumExits: 0,
    sumSeconds: 0,
    stats: null
  }));
  const allEvaluated = [...active];

  const compareRanked = (a, b) => {
    const ma = a.stats?.mean ?? -Infinity;
    const mb = b.stats?.mean ?? -Infinity;
    if (mb !== ma) return mb - ma;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  };

  if (Array.isArray(params.customParticles)) {
    const pts = params.customParticles;
    const chunkSize = 25;
    for (let start = 0; start < pts.length; start += chunkSize) {
      const end = Math.min(pts.length, start + chunkSize);
      for (const cand of active) {
        let cn = 0;
        let cMean = 0;
        let cM2 = 0;
        for (let i = start; i < end; i += 1) {
          const out = rollout.simulateRollout(ctx.effectiveObs, cand.action, pts[i], params, ctx.mixture);
          if (out.ok) {
            cn += 1;
            const delta = out.value - cMean;
            cMean += delta / cn;
            cM2 += delta * (out.value - cMean);
            cand.sumShrouds += out.shroudsUsed;
            cand.sumTreasures += out.treasuresClaimed;
            cand.sumExits += out.exitReached ? 1 : 0;
            cand.sumSeconds += out.elapsedSeconds;
          }
        }
        if (cn > 0) cand.chan = planHelpers.mergeChanMoments(cand.chan, { n: cn, mean: cMean, m2: cM2 });
      }
    }
    for (const cand of active) {
      cand.stats = planHelpers.finalizeChanMoments(cand.chan);
      const nS = cand.chan.n || 1;
      cand.avgShrouds = cand.sumShrouds / nS;
      cand.avgTreasures = cand.sumTreasures / nS;
      cand.exitRate = cand.sumExits / nS;
      cand.avgSeconds = cand.sumSeconds / nS;
    }
    active.sort(compareRanked);
  } else {
    const rounds = Array.isArray(params.rounds) && params.rounds.length ? params.rounds : [32, 64];
    const chunkSize = Number(params.chunkSize) || 8;
    let offset = 0;
    for (let rIdx = 0; rIdx < rounds.length; rIdx += 1) {
      const targetN = rounds[rIdx];
      if (targetN <= offset) continue;
      const actions = active.map((c) => c.action);
      for (let pStart = offset; pStart < targetN; pStart += chunkSize) {
        const pCount = Math.min(chunkSize, targetN - pStart);
        const chunk = rollout.evaluateRolloutChunk(
          ctx.effectiveObs,
          ctx.belief,
          actions,
          pStart,
          pCount,
          seed,
          params,
          ctx.mixture
        );
        for (let aIdx = 0; aIdx < active.length; aIdx += 1) {
          const cand = active[aIdx];
          const off = aIdx * planHelpers.CHUNK_STAT_STRIDE;
          const cn = chunk.stats[off + 0];
          if (cn > 0) {
            cand.chan = planHelpers.mergeChanMoments(cand.chan, {
              n: cn,
              mean: chunk.stats[off + 1],
              m2: chunk.stats[off + 2]
            });
            cand.sumShrouds += chunk.stats[off + 3];
            cand.sumTreasures += chunk.stats[off + 4];
            cand.sumExits += chunk.stats[off + 5];
            cand.sumSeconds += chunk.stats[off + 6];
          }
        }
      }
      offset = targetN;
      for (const cand of active) {
        cand.stats = planHelpers.finalizeChanMoments(cand.chan);
        const nS = cand.chan.n || 1;
        cand.avgShrouds = cand.sumShrouds / nS;
        cand.avgTreasures = cand.sumTreasures / nS;
        cand.exitRate = cand.sumExits / nS;
        cand.avgSeconds = cand.sumSeconds / nS;
      }
      active.sort(compareRanked);
      active = planHelpers.selectSuccessiveHalvingSurvivors(active, rIdx, rounds.length);
    }
  }

  const maxN = Math.max(...allEvaluated.map((c) => c.chan.n), 0);
  const ranked = [
    ...allEvaluated.filter((c) => c.chan.n === maxN && c.stats).sort(compareRanked),
    ...allEvaluated.filter((c) => c.chan.n < maxN && c.stats).sort(compareRanked)
  ];
  const best = ranked[0];
  const second = ranked[1] || null;
  return {
    bestAction: best ? best.action : { type: "stop" },
    secondAction: second ? second.action : null,
    expectedGap: best && second ? best.stats.mean - second.stats.mean : 0,
    candidates: ranked,
    particlesEvaluated: maxN
  };
}

const PASSABLE_ROOM = {
  roomType: rules.ROOM_TYPE.SKILLING,
  skillHrid: "/skills/milking",
  recommendedLevel: 220,
  isCleared: false,
  revealed: true,
  entryCount: 0,
  failCount: 0
};

const RED_ROOM = {
  roomType: rules.ROOM_TYPE.COMBAT,
  monsterHrid: "/monsters/mimic",
  recommendedLevel: 235,
  isCleared: false,
  revealed: true,
  entryCount: 0,
  failCount: 0
};

const WALL_ROOM = {
  roomType: rules.ROOM_TYPE.COMBAT,
  monsterHrid: "/monsters/cyclops",
  recommendedLevel: 999, // unshroudable with basic/advanced if needed, or custom eval
  isCleared: false,
  revealed: true,
  entryCount: 0,
  failCount: 0
};

function simpleEval(room) {
  if (!room) return { winRate: 0, avgClearSeconds: 60, avgFailSeconds: 120, wouldSkip: true };
  if (room.skillHrid === "/skills/milking") {
    return { winRate: 1, avgClearSeconds: 20, avgFailSeconds: 120, wouldSkip: false };
  }
  if (room.monsterHrid === "/monsters/mimic") {
    return { winRate: 0, avgClearSeconds: 120, avgFailSeconds: 120, wouldSkip: true };
  }
  if (room.monsterHrid === "/monsters/cyclops") {
    return { winRate: 0, avgClearSeconds: 120, avgFailSeconds: 120, wouldSkip: true };
  }
  return { winRate: 0, avgClearSeconds: 120, avgFailSeconds: 120, wouldSkip: true };
}

test("信念模型：精确宝箱计数约束与 20 房型离散混合先验计算准确", () => {
  const profile = S.createDefaultProfile("floor11-rush");
  const run = S.createRun({ startFloor: 11, seed: 202611, profile });
  const obs = S.toClientView(run);

  // Build exact 3/20 steady room types evaluator to verify plan §5.3 formula:
  // P(passable) = H/|U| + (1 - H/|U|) * 3/20.
  const steadyKeys = new Set(["milking", "foraging", "shadow_archer"]);
  const eval3of20 = (room) => {
    const key = rules.getRoomTypeKey(room);
    if (steadyKeys.has(key)) return { winRate: 1, avgClearSeconds: 30, avgFailSeconds: 120, wouldSkip: false };
    return { winRate: 0, avgClearSeconds: 120, avgFailSeconds: 120, wouldSkip: true };
  };

  const belief = beliefMod.createBeliefState(obs, {
    evaluateRoom: eval3of20,
    torchUnitCost: 0.5,
    shroudUnitCost: 12,
    treasureValue: 15,
    challengeRewardValue: 1
  });

  // Floor 11 has 6 treasures total; H = remaining - visibleUnclaimed.
  const expectedH = obs.treasureRemaining - belief.visibleUnclaimedTreasures;
  assert.equal(belief.hiddenTreasures, expectedH);
  assert.equal(belief.mixture.entries.length, 20);

  const uCount = belief.unknownIds.length;
  const expectedTau = expectedH / uCount;
  const expectedPassable = expectedTau + (1 - expectedTau) * (3 / 20);
  const sampleId = belief.unknownIds[0];
  assert.ok(Math.abs(belief.treasureProbByCell[sampleId] - expectedTau) < 1e-9);
  assert.ok(Math.abs(belief.passableProbByCell[sampleId] - expectedPassable) < 1e-6);

  // Every sampled particle must satisfy the EXACT hidden treasure count H.
  const particles = Array.from({ length: 150 }, (_, i) => beliefMod.sampleParticleAt(obs, belief, i, 777));
  assert.equal(particles.length, 150);
  for (const pt of particles) {
    let tCount = 0;
    for (const room of pt.hiddenRooms.values()) {
      if (room.roomType === rules.ROOM_TYPE.TREASURE) tCount++;
      else assert.ok(room.recommendedLevel >= 220 && room.recommendedLevel <= 240);
    }
    assert.equal(tCount, expectedH, "Every particle must have exact hidden treasure count H");
  }

  // Verify four-way classification & grindableIfManualIgnoreSkip flag.
  const redGrindable = beliefMod.classifyRoom(
    { winRate: 0.35, expectedTotalSeconds: 260, shroudRate: 1, queueable: false, rewardValue: 1 },
    { lambdaTime: 0, torchUnitCost: 0.5, shroudUnitCost: 12 }
  );
  assert.equal(redGrindable.category, "shroud");
  assert.equal(redGrindable.grindableIfManualIgnoreSkip, true);

  const allowedGrind = beliefMod.classifyRoom(
    { winRate: 0.35, expectedTotalSeconds: 260, shroudRate: 1, queueable: true, rewardValue: 1 },
    { lambdaTime: 0, torchUnitCost: 0.5, shroudUnitCost: 12 }
  );
  assert.equal(allowedGrind.category, "grindable");
  assert.equal(allowedGrind.grindableIfManualIgnoreSkip, false);
});

test("B 文档 §4.6 两条走廊算例：探照灯同时覆盖 a、b 时严格省 0.21 个斗篷并做出正确用灯决策", () => {
  // 3x3 two-corridor grid:
  // (0,0) Start  (1,0) r_A(red)   (2,0) a(hidden, q=0.3)
  // (0,1) r_B    (1,1) Wall       (2,1) white
  // (0,2) b(hid) (1,2) white      (2,2) Exit
  // Advanced beacon (3x3) centered at (1,1) reveals exactly {a=(2,0), b=(0,2)}.
  // Shroud is basic/expert? Use advanced_shroud? No, wall has level 999 -> expert_shroud has cap 999,
  // so use advanced_shroud with r_A/r_B/a/b at Lv.100 (sigma=1.0) and Wall at Lv.200 (sigma=0 -> unshroudable!).
  const rRed = (x, y) => ({ ...RED_ROOM, x, y, id: y * 3 + x, recommendedLevel: 100 });
  const rWhite = (x, y) => ({ ...PASSABLE_ROOM, x, y, id: y * 3 + x, recommendedLevel: 100 });
  const rWall = (x, y) => ({ ...WALL_ROOM, x, y, id: y * 3 + x, recommendedLevel: 200 });

  const obs = {
    isActive: true,
    currentFloor: 5,
    size: 3,
    treasureTotal: 0,
    treasureRemaining: 0,
    torchItemHrid: "/items/basic_torch",
    torchCount: 20,
    shroudItemHrid: "/items/advanced_shroud", // Lv.100 => sigma=1.0; Lv.200 Wall => sigma=0!
    shroudCount: 4,
    beaconItemHrid: "/items/advanced_beacon", // 3x3 covers (2,0) & (0,2) from center (1,1)
    beaconCount: 1,
    roomData: [
      [{ roomType: rules.ROOM_TYPE.START, isCleared: true, revealed: true, x: 0, y: 0, id: 0 }, rRed(1, 0), {}],
      [rRed(0, 1), rWall(1, 1), rWhite(2, 1)],
      [{}, rWhite(1, 2), { roomType: rules.ROOM_TYPE.DESCEND, isCleared: false, revealed: true, x: 2, y: 2, id: 8 }]
    ]
  };

  // Exact stratified 100-particle representation of independent q=0.3 on a=(id 2) and b=(id 6):
  // (P,P): 9, (P,R): 21, (R,P): 21, (R,R): 49 => exact joint distribution!
  const exactParticles = [];
  const specs = [
    { aPass: true, bPass: true, count: 9 },
    { aPass: true, bPass: false, count: 21 },
    { aPass: false, bPass: true, count: 21 },
    { aPass: false, bPass: false, count: 49 }
  ];
  let idx = 0;
  for (const sp of specs) {
    for (let k = 0; k < sp.count; k++) {
      const hiddenRooms = new Map();
      hiddenRooms.set(2, sp.aPass ? { ...rWhite(2, 0), revealed: false } : { ...rRed(2, 0), revealed: false });
      hiddenRooms.set(6, sp.bPass ? { ...rWhite(0, 2), revealed: false } : { ...rRed(0, 2), revealed: false });
      exactParticles.push({ index: idx, seed: 1000 + idx, hiddenRooms });
      idx++;
    }
  }

  // Case 1: shroudCost = 20, beaconCost = 3 -> 0.21 * 20 = 4.2 > 3 => MUST use beacon at (1,1)!
  const paramsUseBeacon = {
    evaluateRoom: simpleEval,
    customParticles: exactParticles,
    torchShadowPrice: 0,
    torchDirectCost: 0,
    shroudShadowPrice: 20,
    shroudDirectCost: 0,
    beaconShadowPrice: 3,
    beaconDirectCost: 0,
    challengeValue: 0,
    treasureValue: 0,
    exitValue: 100,
    lambdaTime: 0,
    continuationValue: (s, b) => s * 20 + b * 3,
    rounds: [100] // exact full evaluation on all 100 stratified particles
  };

  const resUse = decideActionChunked(obs, paramsUseBeacon);
  const beaconEntry = resUse.candidates.find((c) => c.action.type === "beacon" && c.action.id === 4);
  const shroudEntry = resUse.candidates.find(
    (c) => c.action.type === "shroud" && (c.action.id === 1 || c.action.id === 3)
  );
  assert.ok(beaconEntry, "beacon at (1,1) must be evaluated");
  assert.ok(shroudEntry, "shroud on corridor entry must be evaluated");

  // Expected shrouds: without beacon = 1.70, with beacon = 1.49 -> saved = 0.21!
  assert.ok(
    Math.abs(shroudEntry.avgShrouds - 1.7) < 1e-9,
    `expected 1.70 shrouds without beacon, got ${shroudEntry.avgShrouds}`
  );
  assert.ok(
    Math.abs(beaconEntry.avgShrouds - 1.49) < 1e-9,
    `expected 1.49 shrouds with beacon, got ${beaconEntry.avgShrouds}`
  );
  const shroudsSaved = shroudEntry.avgShrouds - beaconEntry.avgShrouds;
  assert.ok(Math.abs(shroudsSaved - 0.21) < 1e-9, `expected 0.21 shrouds saved, got ${shroudsSaved}`);

  assert.equal(resUse.bestAction.type, "beacon");
  assert.equal(resUse.bestAction.id, 4); // center (1,1)
  assert.ok(Math.abs(resUse.expectedGap - 1.2) < 1e-6, `expected net gain 4.2 - 3 = 1.2, got ${resUse.expectedGap}`);

  // Case 2: shroudCost = 10, beaconCost = 3 -> 0.21 * 10 = 2.1 < 3 => MUST NOT use beacon (choose shroud)!
  const paramsSkipBeacon = {
    ...paramsUseBeacon,
    shroudShadowPrice: 10,
    continuationValue: (s, b) => s * 10 + b * 3
  };
  const resSkip = decideActionChunked(obs, paramsSkipBeacon);
  assert.equal(resSkip.bestAction.type, "shroud");
});

test("小图（3x3，未知格<=6）与独立精确 POMDP 贝尔曼求解对照：期望价值差距 <= 2%", () => {
  // Independent exact POMDP solver for a 3x3 grid with 4 unknown cells (ids 2, 4, 5, 6),
  // each independently Passable (prob q) or Red/shroud-needed (prob 1-q), with known treasure at id=7 or none.
  // Total 2^4 = 16 world states -> exact Bayesian belief DP over (visibleState, consistentWorldsMask)!
  const unknownIds = [2, 4, 5, 6];
  const rWhite = (id) => ({ ...PASSABLE_ROOM, x: id % 3, y: Math.floor(id / 3), id, recommendedLevel: 100 });
  const rRed = (id) => ({ ...RED_ROOM, x: id % 3, y: Math.floor(id / 3), id, recommendedLevel: 100 });

  function solveExactPomdpAndCompare(cfg) {
    const { q, shroudCount, beaconCount, shroudPrice, beaconPrice, exitValue, treasureAt7 } = cfg;
    const baseRoomData = [
      [{ roomType: rules.ROOM_TYPE.START, isCleared: true, revealed: true, x: 0, y: 0, id: 0 }, rRed(1), {}],
      [rRed(3), {}, {}],
      [
        {},
        treasureAt7
          ? {
              roomType: rules.ROOM_TYPE.TREASURE,
              isCleared: false,
              revealed: true,
              x: 1,
              y: 2,
              id: 7,
              entryCount: 0,
              failCount: 0
            }
          : rWhite(7),
        {
          roomType: rules.ROOM_TYPE.DESCEND,
          isCleared: false,
          revealed: true,
          x: 2,
          y: 2,
          id: 8,
          entryCount: 0,
          failCount: 0
        }
      ]
    ];

    const initialObs = {
      isActive: true,
      currentFloor: 5,
      size: 3,
      treasureTotal: treasureAt7 ? 1 : 0,
      treasureRemaining: treasureAt7 ? 1 : 0,
      torchItemHrid: "/items/basic_torch",
      torchCount: 20,
      shroudItemHrid: "/items/advanced_shroud",
      shroudCount,
      beaconItemHrid: "/items/basic_beacon",
      beaconCount,
      roomData: baseRoomData
    };

    // Enumerate all 16 worlds and their exact probabilities.
    const worlds = [];
    for (let w = 0; w < 16; w++) {
      let prob = 1;
      const hiddenRooms = new Map();
      for (let i = 0; i < 4; i++) {
        const isPass = ((w >> i) & 1) === 1;
        prob *= isPass ? q : 1 - q;
        hiddenRooms.set(unknownIds[i], { ...(isPass ? rWhite(unknownIds[i]) : rRed(unknownIds[i])), revealed: false });
      }
      worlds.push({ id: w, prob, hiddenRooms });
    }

    const contVal = (s, b) => s * shroudPrice + b * beaconPrice;
    const treasureVal = treasureAt7 ? 15 : 0;

    // Exact memoized POMDP Bellman value function V*(obsKey, worldMask).
    const memo = new Map();
    function stateKey(obs, worldMask) {
      let s = `${obs.shroudCount}|${obs.beaconCount}|${worldMask}|`;
      for (let id = 0; id < 9; id++) {
        const r = obs.roomData[Math.floor(id / 3)][id % 3];
        if (!r || !Object.keys(r).length) s += "?";
        else if (r.isCleared) s += "C";
        else if (r.roomType === rules.ROOM_TYPE.TREASURE) s += "T";
        else if (r.roomType === rules.ROOM_TYPE.DESCEND) s += "E";
        else if (r.skillHrid === "/skills/milking") s += "W";
        else s += "R";
      }
      return s;
    }

    function exactV(obs, worldMask) {
      const key = stateKey(obs, worldMask);
      if (memo.has(key)) return memo.get(key);

      const exitCleared = rules.isRoomCleared(obs, 2, 2);
      // Action: stop / descend
      let best = exitCleared ? contVal(obs.shroudCount, obs.beaconCount) : 0;

      const conn = rules.getConnectedClearedRoomSet(obs, 3);
      const totalProb = worlds.reduce((acc, w) => acc + (worldMask & (1 << w.id) ? w.prob : 0), 0);
      if (totalProb <= 0) return 0;

      const evalAction = (action) => {
        // Group worlds by resulting observation signature!
        const buckets = new Map();
        for (const w of worlds) {
          if ((worldMask & (1 << w.id)) === 0) continue;
          const nextObs = rollout.cloneObs(obs);
          const sim = {
            obs: nextObs,
            rewardValue: 0,
            directCost: 0,
            elapsedSeconds: 0,
            torchesSpent: 0,
            shroudsUsed: 0,
            beaconsUsed: 0,
            treasuresClaimed: 0,
            exitCleared
          };
          const vp = rollout.resolveValueParams(nextObs, {
            evaluateRoom: simpleEval,
            torchShadowPrice: 0,
            shroudShadowPrice: shroudPrice,
            beaconShadowPrice: beaconPrice,
            challengeValue: 0,
            treasureValue: treasureVal,
            exitValue,
            lambdaTime: 0,
            continuationValue: contVal
          });
          const res = rollout.applySimAction(sim, action, w, vp, 1);
          if (!res?.ok) return -Infinity;
          const sig = stateKey(nextObs, 0);
          let b = buckets.get(sig);
          if (!b) {
            b = { nextObs, mask: 0, prob: 0, immReward: sim.rewardValue };
            buckets.set(sig, b);
          }
          b.mask |= 1 << w.id;
          b.prob += w.prob;
        }
        let expVal = 0;
        for (const b of buckets.values()) {
          expVal += (b.prob / totalProb) * (b.immReward + exactV(b.nextObs, b.mask));
        }
        return expVal;
      };

      // Try all adjacent enterable rooms (white, treasure, exit, or unknown).
      for (let id = 1; id < 9; id++) {
        const x = id % 3;
        const y = Math.floor(id / 3);
        const r = obs.roomData[y][x];
        if (r?.isCleared) continue;
        if (!rules.isAdjacentToSet(x, y, conn, 3)) continue;
        if (r && Object.keys(r).length && r.monsterHrid === "/monsters/mimic") continue; // red unqueueable
        best = Math.max(best, evalAction({ type: "enter", id }));
      }
      // Try all valid shroud targets.
      if (obs.shroudCount > 0) {
        for (let id = 1; id < 8; id++) {
          if (rules.isValidShroudTarget(id % 3, Math.floor(id / 3), obs, { strict: true })) {
            best = Math.max(best, evalAction({ type: "shroud", id }));
          }
        }
      }
      // Try all useful beacon centers (revealing >= 1 unknown cell).
      if (obs.beaconCount > 0) {
        for (let id = 0; id < 9; id++) {
          const rev = rules.getBeaconRevealRooms(obs, id % 3, Math.floor(id / 3), { size: 3, strict: true });
          if (rev.length > 0) best = Math.max(best, evalAction({ type: "beacon", id }));
        }
      }

      memo.set(key, best);
      return best;
    }

    const vExact = exactV(initialObs, (1 << 16) - 1);

    // Evaluate rollout planner online across all 16 exact worlds!
    const customCellSampler = ({ id, x, y, rng }) =>
      rng.next() < q ? { ...rWhite(id), x, y, revealed: false } : { ...rRed(id), x, y, revealed: false };

    let vRollout = 0;
    for (const w of worlds) {
      const sim = {
        obs: rollout.cloneObs(initialObs),
        rewardValue: 0,
        directCost: 0,
        elapsedSeconds: 0,
        torchesSpent: 0,
        shroudsUsed: 0,
        beaconsUsed: 0,
        treasuresClaimed: 0,
        exitCleared: false
      };
      const params = {
        evaluateRoom: simpleEval,
        customCellSampler,
        torchShadowPrice: 0,
        torchDirectCost: 0,
        shroudShadowPrice: shroudPrice,
        shroudDirectCost: 0,
        beaconShadowPrice: beaconPrice,
        beaconDirectCost: 0,
        challengeValue: 0,
        treasureValue: treasureVal,
        exitValue,
        lambdaTime: 0,
        continuationValue: contVal,
        particles: 64,
        rounds: [32, 64]
      };
      const vp = rollout.resolveValueParams(sim.obs, params);
      for (let step = 0; step < 25; step++) {
        const decision = decideActionChunked(sim.obs, { ...params, seed: 5000 + step });
        const act = decision.bestAction;
        if (!act || act.type === "stop" || act.type === "descend") break;
        const r = rollout.applySimAction(sim, act, w, vp, 1);
        if (!r?.ok || r.done) break;
      }
      const exitDone = sim.exitCleared || rules.isRoomCleared(sim.obs, 2, 2);
      const realized = sim.rewardValue + (exitDone ? contVal(sim.obs.shroudCount, sim.obs.beaconCount) : 0);
      vRollout += w.prob * realized;
    }

    const relGap = Math.max(0, (vExact - vRollout) / Math.max(1e-6, vExact));
    return { vExact, vRollout, relGap };
  }

  const scenarios = [
    { q: 0.35, shroudCount: 3, beaconCount: 1, shroudPrice: 18, beaconPrice: 3, exitValue: 80, treasureAt7: false },
    { q: 0.5, shroudCount: 2, beaconCount: 1, shroudPrice: 20, beaconPrice: 4, exitValue: 90, treasureAt7: true },
    { q: 0.3, shroudCount: 3, beaconCount: 0, shroudPrice: 15, beaconPrice: 4, exitValue: 70, treasureAt7: true }
  ];

  for (const sc of scenarios) {
    const out = solveExactPomdpAndCompare(sc);
    assert.ok(
      out.relGap <= 0.02,
      `POMDP gap too high: exact=${out.vExact.toFixed(3)}, rollout=${out.vRollout.toFixed(3)}, gap=${(out.relGap * 100).toFixed(2)}%`
    );
  }
});

test("B 层支持分片 Chan 精确矩合并、连续减半与宿主随时返回/取消", async () => {
  const profile = S.createDefaultProfile("floor11-rush");
  const run = S.createRun({ startFloor: 11, seed: 202611, profile, shroudCount: 6, beaconCount: 3 });
  const obs = S.toClientView(run);
  const evalFn = (room) => S.evaluateRoom(room, profile);
  const ctx = rollout.prepareDecisionContext(obs, { evaluateRoom: evalFn });
  const actions = ctx.baseCandidates.slice(0, 3).map((c) => c.action);

  // 1. Splitting 32 particles into 4 chunks of 8 merged via Chan matches a single 32-particle chunk.
  const single = rollout.evaluateRolloutChunk(
    ctx.effectiveObs,
    ctx.belief,
    actions,
    0,
    32,
    202612,
    {
      evaluateRoom: evalFn
    },
    ctx.mixture
  );
  const merged = actions.map(() => ({ n: 0, mean: 0, m2: 0 }));
  for (let start = 0; start < 32; start += 8) {
    const part = rollout.evaluateRolloutChunk(
      ctx.effectiveObs,
      ctx.belief,
      actions,
      start,
      8,
      202612,
      {
        evaluateRoom: evalFn
      },
      ctx.mixture
    );
    for (let aIdx = 0; aIdx < actions.length; aIdx += 1) {
      const off = aIdx * planHelpers.CHUNK_STAT_STRIDE;
      merged[aIdx] = planHelpers.mergeChanMoments(merged[aIdx], {
        n: part.stats[off + 0],
        mean: part.stats[off + 1],
        m2: part.stats[off + 2]
      });
    }
  }
  for (let aIdx = 0; aIdx < actions.length; aIdx += 1) {
    const off = aIdx * planHelpers.CHUNK_STAT_STRIDE;
    const ref = planHelpers.finalizeChanMoments({
      n: single.stats[off + 0],
      mean: single.stats[off + 1],
      m2: single.stats[off + 2]
    });
    const got = planHelpers.finalizeChanMoments(merged[aIdx]);
    assert.equal(got.n, ref.n);
    assert.ok(Math.abs(got.mean - ref.mean) < 1e-10, `Chan mean mismatch: ${got.mean} vs ${ref.mean}`);
    assert.ok(Math.abs(got.se - ref.se) < 1e-10, `Chan SE mismatch: ${got.se} vs ${ref.se}`);
  }

  // 2. Successive halving retains top half and overlapping-CI contenders.
  const ranked = [
    { key: "a", stats: { mean: 100, ciLow: 98, ciHigh: 102 } },
    { key: "b", stats: { mean: 99, ciLow: 97, ciHigh: 101 } },
    { key: "c", stats: { mean: 96, ciLow: 93, ciHigh: 99 } },
    { key: "d", stats: { mean: 80, ciLow: 78, ciHigh: 82 } },
    { key: "e", stats: { mean: 70, ciLow: 68, ciHigh: 72 } },
    { key: "f", stats: { mean: 60, ciLow: 58, ciHigh: 62 } }
  ];
  const survivors = planHelpers.selectSuccessiveHalvingSurvivors(ranked, 0, 3);
  assert.deepEqual(
    survivors.map((s) => s.key),
    ["a", "b", "c"]
  );

  // 3. Host anytime coarse emission + immediate cancellation stops refined stage.
  const host = workerHost.createDeepPlannerHost({
    forceInline: true,
    inlineKernel: workerEntry.createPlannerWorkerKernel()
  });
  try {
    const stages = [];
    await new Promise((resolve, reject) => {
      host.plan(
        { obs, particles: 64, rounds: [16, 32, 64] },
        {
          onResult(res) {
            stages.push(res.stage);
            if (res.stage === "coarse") {
              host.cancel();
              setTimeout(resolve, 40);
            }
          },
          onError: reject
        }
      );
    });
    assert.deepEqual(stages, ["coarse"]);
  } finally {
    host.destroy();
  }
});
