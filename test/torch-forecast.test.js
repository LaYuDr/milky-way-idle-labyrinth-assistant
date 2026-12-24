const test = require("node:test");
const assert = require("node:assert/strict");

const belief = require("../src/planner/belief.js");
const forecast = require("../src/planner/torch-forecast.js");

function makeSkipContext(cutoffByKey) {
  const effectiveLevels = {};
  const skipThresholds = {};
  for (const [key, cutoff] of Object.entries(cutoffByKey)) {
    effectiveLevels[key] = cutoff - 10;
    skipThresholds[key] = 10;
  }
  return { effectiveLevels, skipThresholds };
}

test("probCanEnterRooms and belief.evaluateTorchSafety use exact stopping-time boundary", () => {
  // T=1, m=2, preserve=0.2 (consume=0.8):
  // Room 1 must preserve (prob 0.2) to enter room 2; room 2 may consume or preserve. Exact prob = 0.20 (not 0.36).
  assert.ok(Math.abs(forecast.probCanEnterRooms(2, 1, 0.2) - 0.2) < 1e-12);
  assert.equal(forecast.probCanEnterRooms(1, 1, 0.2), 1);
  assert.equal(forecast.probCanEnterRooms(1, 0, 0.2), 0);
  assert.equal(forecast.probCanEnterRooms(0, 0, 0.2), 1);
  assert.equal(forecast.probCanEnterRooms(5, 4, 0), 0);
  assert.equal(forecast.probCanEnterRooms(4, 4, 0), 1);

  const obs = {
    size: 4,
    torchItemHrid: "/items/expert_torch",
    torchCount: 1,
    roomData: Array.from({ length: 4 }, (_, y) =>
      Array.from({ length: 4 }, (_, x) =>
        x === 0 && y === 0 ? { isCleared: true } : { isCleared: false, entryCount: 0 }
      )
    )
  };
  const safety = belief.evaluateTorchSafety(obs, [1, 2], []);
  assert.equal(safety.billedRooms, 2);
  assert.ok(Math.abs(safety.safeProb - 0.2) < 1e-12);
  assert.ok(Math.abs(safety.surviveWithSpareProb - 0.04) < 1e-12);
  assert.equal(safety.status, "danger");
});

test("evaluateTorchEndurance computes exact Negative Binomial expectation and quantiles", () => {
  const zero = forecast.evaluateTorchEndurance(0, "/items/expert_torch");
  assert.equal(zero.guaranteedRooms, 0);
  assert.equal(zero.expectedRooms, 0);
  assert.equal(zero.p90Rooms, 0);

  const basic = forecast.evaluateTorchEndurance(20, "/items/basic_torch");
  assert.equal(basic.guaranteedRooms, 20);
  assert.equal(basic.expectedRooms, 20);
  assert.equal(basic.p90Rooms, 20);
  assert.equal(basic.p50Rooms, 20);
  assert.equal(basic.p10Rooms, 20);

  const adv = forecast.evaluateTorchEndurance(18, "/items/advanced_torch");
  assert.ok(Math.abs(adv.expectedRooms - 20) < 1e-9);
  assert.ok(adv.p90Rooms >= 18 && adv.p90Rooms <= adv.p50Rooms && adv.p50Rooms <= adv.p10Rooms);

  const exp = forecast.evaluateTorchEndurance(20, "/items/expert_torch");
  assert.equal(exp.guaranteedRooms, 20);
  assert.ok(Math.abs(exp.expectedRooms - 25) < 1e-9);
  assert.ok(Math.abs(exp.stdRooms - 2.5) < 1e-9);
  assert.ok(forecast.probCanEnterRooms(exp.p90Rooms, 20, 0.2) >= 0.9);
  assert.ok(forecast.probCanEnterRooms(exp.p90Rooms + 1, 20, 0.2) < 0.9);
  assert.ok(forecast.probCanEnterRooms(exp.p50Rooms, 20, 0.2) >= 0.5);
  assert.ok(forecast.probCanEnterRooms(exp.p50Rooms + 1, 20, 0.2) < 0.5);
  assert.ok(forecast.probCanEnterRooms(exp.p10Rooms, 20, 0.2) >= 0.1);
  assert.ok(forecast.probCanEnterRooms(exp.p10Rooms + 1, 20, 0.2) < 0.1);
});

test("evaluateRouteTorchOutcome computes exact truncated expected remaining torches", () => {
  // T=2, m=2, preserve=0.2 (q=0.8):
  // P(0 consumed)=0.04 -> rem 2; P(1 consumed)=0.32 -> rem 1; P(2 consumed)=0.64 -> rem 0 => E[rem]=0.40.
  const out = forecast.evaluateRouteTorchOutcome(2, 2, "/items/expert_torch");
  assert.equal(out.enterProb, 1);
  assert.ok(Math.abs(out.surviveWithSpareProb - 0.36) < 1e-12);
  assert.ok(Math.abs(out.expectedRemaining - 0.4) < 1e-12);
  assert.equal(out.p90Remaining, 0);
});

test("analyzeFloorRedRooms classifies 20 room types accurately and computes floor delta", () => {
  const allKeys = [...forecast.SKILL_ROOMS.map((r) => r.key), ...forecast.COMBAT_ROOMS.map((r) => r.key)];
  const cutoffs = {};
  for (let i = 0; i < allKeys.length; i++) {
    if (i < 5)
      cutoffs[allKeys[i]] = 195; // Always red on floor 10 (200..220)
    else if (i < 10)
      cutoffs[allKeys[i]] = 210; // Red on 210..220 => 11/21
    else cutoffs[allKeys[i]] = 230; // Always white on floor 10
  }
  const skipContext = makeSkipContext(cutoffs);

  const f10 = forecast.analyzeFloorRedRooms(10, { skipContext, baselineFloor: 9 });
  assert.equal(f10.size, 8);
  assert.equal(f10.treasureCount, 6);
  assert.equal(f10.levelRange.min, 200);
  assert.equal(f10.levelRange.max, 220);
  assert.equal(f10.alwaysRed.length, 5);
  assert.equal(f10.partialRed.length, 5);
  assert.equal(f10.alwaysWhite.length, 10);
  assert.ok(Math.abs(f10.partialRed[0].redRate - 11 / 21) < 1e-12);
  assert.equal(f10.partialRed[0].cutoffLevel, 210);

  const expectedChRed = (5 * 1 + 5 * (11 / 21)) / 20;
  assert.ok(Math.abs(f10.challengeRedProb - expectedChRed) < 1e-12);
  assert.ok(Math.abs(f10.skillingRedProb - (5 + 5 * (11 / 21)) / 10) < 1e-12);
  assert.equal(f10.combatRedProb, 0);
  assert.ok(Math.abs(f10.unknownCellRedProb - (56 / 62) * expectedChRed) < 1e-12);
  assert.ok(f10.deltaChallengeRedProb > 0);
  assert.equal(f10.newlyAlwaysRed.length, 5);
});

test("estimateFloorTorchDemand responds monotonically to torch tier, red rate, and beacons", () => {
  const allKeys = [...forecast.SKILL_ROOMS.map((r) => r.key), ...forecast.COMBAT_ROOMS.map((r) => r.key)];
  const lowRedSkip = makeSkipContext(Object.fromEntries(allKeys.map((k) => [k, 250])));
  const highRedSkip = makeSkipContext(Object.fromEntries(allKeys.map((k) => [k, 190])));

  const expertLow = forecast.estimateFloorTorchDemand(10, {
    skipContext: lowRedSkip,
    torchItemHrid: "/items/expert_torch",
    beaconCount: 0
  });
  const basicLow = forecast.estimateFloorTorchDemand(10, {
    skipContext: lowRedSkip,
    torchItemHrid: "/items/basic_torch",
    beaconCount: 0
  });
  const expertWithBeacons = forecast.estimateFloorTorchDemand(10, {
    skipContext: lowRedSkip,
    torchItemHrid: "/items/expert_torch",
    beaconCount: 2
  });
  const expertHighRed = forecast.estimateFloorTorchDemand(10, {
    skipContext: highRedSkip,
    torchItemHrid: "/items/expert_torch",
    shroudItemHrid: "/items/expert_shroud",
    beaconCount: 0
  });

  assert.equal(expertLow.minPath.billedRooms, 14);
  assert.ok(basicLow.rush.expectedTorches > expertLow.rush.expectedTorches);
  assert.ok(expertLow.balanced.expectedTorches >= expertLow.rush.expectedTorches);
  assert.ok(expertWithBeacons.rush.meanBilledRooms <= expertLow.rush.meanBilledRooms);
  assert.ok(expertHighRed.rush.expectedShrouds > expertLow.rush.expectedShrouds + 5);
  // Shroud-cleared rooms do not consume torches, so high-red floor cleared via expert shrouds bills fewer torches than white-only floor.
  assert.ok(expertHighRed.rush.expectedTorches < expertLow.rush.expectedTorches);
});

test("evaluateCrossFloorPlan produces Go / Stop / Shroud-Swap verdicts and prep tier comparison", () => {
  const allKeys = [...forecast.SKILL_ROOMS.map((r) => r.key), ...forecast.COMBAT_ROOMS.map((r) => r.key)];
  const skipContext = makeSkipContext(Object.fromEntries(allKeys.map((k) => [k, 230])));

  const abundant = forecast.evaluateCrossFloorPlan({
    currentFloor: 8,
    torchCount: 45,
    torchItemHrid: "/items/expert_torch",
    shroudCount: 8,
    beaconCount: 2,
    currentRouteBilledRooms: 8,
    currentRouteShrouds: 0,
    skipContext
  });
  assert.equal(abundant.crossFloor.verdict, "go");
  assert.ok(abundant.crossFloor.additionalReachableFloors >= 2);

  const stopCase = forecast.evaluateCrossFloorPlan({
    currentFloor: 8,
    torchCount: 12,
    torchItemHrid: "/items/expert_torch",
    shroudCount: 2,
    beaconCount: 0,
    currentRouteBilledRooms: 9,
    currentRouteShrouds: 0,
    currentVisibleUnclaimedTreasures: 2,
    skipContext
  });
  assert.equal(stopCase.crossFloor.verdict, "stop");
  assert.match(stopCase.crossFloor.advice, /本层 2 宝/);

  const crisisSwap = forecast.evaluateCrossFloorPlan({
    currentFloor: 8,
    torchCount: 5,
    torchItemHrid: "/items/expert_torch",
    shroudCount: 4,
    currentRouteBilledRooms: 8,
    currentRouteShrouds: 0,
    swappableWhiteRooms: 3,
    skipContext
  });
  assert.equal(crisisSwap.shroudSwapAdvice.recommended, true);
  assert.ok(crisisSwap.shroudSwapAdvice.afterProb > crisisSwap.shroudSwapAdvice.beforeProb);
  assert.match(crisisSwap.crossFloor.advice, /斗篷替/);

  const prep = forecast.estimatePrepTorches(9, 11, {
    skipContext,
    shroudItemHrid: "/items/expert_shroud",
    beaconCount: 1
  });
  assert.equal(prep.floorCount, 3);
  assert.equal(prep.tiers.length, 3);
  const [tBasic, tAdv, tExp] = prep.tiers;
  assert.ok(tBasic.expectedTorches > tAdv.expectedTorches);
  assert.ok(tAdv.expectedTorches > tExp.expectedTorches);
  assert.ok(tExp.savedVsBasic > tAdv.savedVsBasic && tAdv.savedVsBasic > 0);
});

test("createRunTorchTracker tracks live saves, ignores shrouds, and resets on new run", () => {
  const tracker = forecast.createRunTorchTracker();
  const makeMap = (floor, enteredIds) => ({
    floor,
    cells: Array.from({ length: 16 }, (_, id) => ({
      entered: id === 0 || enteredIds.includes(id),
      visited: id === 0
    }))
  });

  // Baseline attach mid-run: pre-existing entered cell 1 is not counted.
  let snap = tracker.observe(makeMap(5, [1]), {
    characterLabyrinth: { startedAt: "run-1", currentFloor: 5, torchCount: 20, shroudCount: 4 }
  });
  assert.equal(snap.totalBilled, 0);

  // Enter room 2 and preserve torch (20 -> 20).
  snap = tracker.observe(makeMap(5, [1, 2]), {
    characterLabyrinth: { startedAt: "run-1", currentFloor: 5, torchCount: 20, shroudCount: 4 }
  });
  assert.equal(snap.totalBilled, 1);
  assert.equal(snap.totalSaved, 1);
  assert.equal(snap.observedPreserveRate, 1);

  // Enter room 3 and consume torch (20 -> 19).
  snap = tracker.observe(makeMap(5, [1, 2, 3]), {
    characterLabyrinth: { startedAt: "run-1", currentFloor: 5, torchCount: 19, shroudCount: 4 }
  });
  assert.equal(snap.totalBilled, 2);
  assert.equal(snap.totalConsumed, 1);
  assert.equal(snap.totalSaved, 1);

  // Shroud clears room 4 (shroudCount 4 -> 3, torchCount 19 -> 19): should NOT count as a torch save.
  snap = tracker.observe(makeMap(5, [1, 2, 3, 4]), {
    characterLabyrinth: { startedAt: "run-1", currentFloor: 5, torchCount: 19, shroudCount: 3 }
  });
  assert.equal(snap.totalBilled, 2);
  assert.equal(snap.totalSaved, 1);

  // New run resets counters.
  snap = tracker.observe(makeMap(1, []), {
    characterLabyrinth: { startedAt: "run-2", currentFloor: 1, torchCount: 30, shroudCount: 5 }
  });
  assert.equal(snap.totalBilled, 0);
  assert.equal(snap.totalSaved, 0);
});
