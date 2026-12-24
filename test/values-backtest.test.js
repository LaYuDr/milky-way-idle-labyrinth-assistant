const test = require("node:test");
const assert = require("node:assert/strict");
const valuesMod = require("../src/planner/values.js");
const rolloutMod = require("../src/planner/rollout.js");
const rules = require("../src/planner/rules.js");

test("价值折算：仅使用代币当量、火把期望消耗（1-保留率）与影子价格兜底标注", () => {
  assert.ok(Math.abs(valuesMod.expectedTorchConsumption("/items/basic_torch") - 1.0) < 1e-12);
  assert.ok(Math.abs(valuesMod.expectedTorchConsumption("/items/advanced_torch") - 0.9) < 1e-12);
  assert.ok(Math.abs(valuesMod.expectedTorchConsumption("/items/expert_torch") - 0.8) < 1e-12);

  // Token-equivalent only, lambdaTime = 0, refundUnusedSupplies = false -> direct supply cost = 0.
  const obs = {
    currentFloor: 11,
    torchItemHrid: "/items/expert_torch",
    torchCount: 40,
    shroudCount: 8,
    beaconCount: 6
  };
  const vpTok = valuesMod.buildPlannerValueParams(obs);
  assert.equal(vpTok.pricingMode, valuesMod.PRICING_MODE.TOKEN_EQUIVALENT);
  assert.equal(vpTok.lambdaTime, 0);
  assert.equal(vpTok.shadowEstimated, true);
  assert.equal(vpTok.shadowSource, "estimated");
  assert.equal(vpTok.shroudDirectCost, 0);
  assert.ok(Math.abs(vpTok.torchUnitCost - 0.8 * vpTok.torchShadowPrice) < 1e-9);
  assert.equal(vpTok.rawRewards.exit.tokens, 160);
  assert.equal(vpTok.rawRewards.exit.refinementChests, 2);
  assert.ok(Math.abs(vpTok.rawRewards.exit.purityRunes - 0.08) < 1e-12);
  assert.equal(vpTok.rawRewards.treasure.tokens, 10);

  // Verify official live v1.20261223.0 floor exit reward formulas and rollout.js alignment across F5/F6/F8/F10/F15.
  for (const [floor, tokens, chests, purityRunes] of [
    [5, 25, 0, 0],
    [6, 35, 1.0, 0],
    [8, 70, 1.4, 0.02],
    [10, 125, 1.8, 0.06],
    [15, 350, 2.8, 0.16]
  ]) {
    const exitVec = valuesMod.expectedRoomRewards(rules.ROOM_TYPE.DESCEND, floor);
    assert.equal(exitVec.tokens, tokens, `F${floor} tokens`);
    assert.ok(Math.abs(exitVec.refinementChests - chests) < 1e-12, `F${floor} refinementChests`);
    assert.ok(Math.abs(exitVec.purityRunes - purityRunes) < 1e-12, `F${floor} purityRunes`);
    const rolloutVp = rolloutMod.resolveValueParams({ currentFloor: floor });
    assert.ok(
      Math.abs(rolloutVp.exitValue - valuesMod.valueOfRewardVector(exitVec)) < 1e-9,
      `F${floor} rollout/values exitValue mismatch`
    );
  }

  // Passing any non-token mode still stays on token_equivalent.
  const vpForced = valuesMod.buildPlannerValueParams(obs, {
    pricing: { mode: "market", refundUnusedSupplies: true, tokenWeights: { shroud: 12, beacon: 4 } }
  });
  assert.equal(vpForced.pricingMode, valuesMod.PRICING_MODE.TOKEN_EQUIVALENT);
  assert.equal(vpForced.shroudDirectCost, 12);
  assert.equal(vpForced.beaconDirectCost, 4);
  assert.ok(vpForced.exitValue > vpForced.treasureValue);
});

test("跨层价值表：3D 保序单调化、JSON 导入导出与精确差分影子价格", () => {
  const nS = 3;
  const nB = 3;
  const buckets = [0, 5, 20];
  const nT = buckets.length;
  // Intentionally noisy non-monotone values.
  const raw = new Float64Array(nS * nB * nT);
  for (let s = 0; s < nS; s++) {
    for (let b = 0; b < nB; b++) {
      for (let t = 0; t < nT; t++) {
        raw[(s * nB + b) * nT + t] = s * 15 + b * 6 + t * 10 + (s === 1 && b === 1 ? -4 : 0);
      }
    }
  }
  const mono = valuesMod.enforceMonotone3D(raw, nS, nB, nT);
  const idx = (s, b, t) => (s * nB + b) * nT + t;
  for (let s = 0; s < nS; s++) {
    for (let b = 0; b < nB; b++) {
      for (let t = 0; t < nT; t++) {
        if (s > 0) assert.ok(mono[idx(s, b, t)] >= mono[idx(s - 1, b, t)] - 1e-12);
        if (b > 0) assert.ok(mono[idx(s, b, t)] >= mono[idx(s, b - 1, t)] - 1e-12);
        if (t > 0) assert.ok(mono[idx(s, b, t)] >= mono[idx(s, b, t - 1)] - 1e-12);
      }
    }
  }

  const exported = valuesMod.exportValueTable({
    characterFingerprint: "test-char",
    pricingMode: valuesMod.PRICING_MODE.TOKEN_EQUIVALENT,
    maxShrouds: nS - 1,
    maxBeacons: nB - 1,
    torchBuckets: buckets,
    variants: rules.DEFAULT_VARIANTS,
    floors: { 12: mono }
  });
  const imported = valuesMod.importValueTable(JSON.stringify(exported));
  const shadow = valuesMod.getShadowPrices(imported, 11, 2, 2, 20);
  assert.equal(shadow.source, "value_table");
  assert.equal(shadow.estimated, false);
  assert.ok(shadow.shroud > 0);
  assert.ok(shadow.beacon > 0);
});

test("沙盒批量回测（固定小种子集）：第 11 层新规划器相对三条基线提升，低层不退步", async () => {
  const cli = await import("../tools/sandbox-cli.mjs");
  const report = await cli.runBacktestMatrix({
    scenarios: [
      { id: "F4-low", floor: 4, preset: "balanced", torchCount: 35, shroudCount: 4, beaconCount: 4 },
      { id: "F11-high", floor: 11, preset: "floor11-rush", torchCount: 45, shroudCount: 8, beaconCount: 6 }
    ],
    seeds: Array.from({ length: 12 }, (_, i) => 5000 + i),
    workers: 2,
    deepOptions: { beaconParticles: 12, maxBeaconScreen: 5 }
  });

  const low = report.scenarios["F4-low"];
  const high = report.scenarios["F11-high"];
  assert.ok(low && high);

  // Low floor: no statistically significant regression vs any baseline (95% CI upper bound >= 0).
  for (const base of ["full_auto", "max_reveal", "binary_a"]) {
    const st = low.pairedVsBaselines[base];
    assert.ok(
      st.ciHigh >= 0,
      `Low floor significantly regressed vs ${base}: diff=${st.meanDiff.toFixed(2)}, CI=[${st.ciLow.toFixed(2)}, ${st.ciHigh.toFixed(2)}]`
    );
  }
  // High floor: positive paired gain vs all three baselines.
  for (const base of ["full_auto", "max_reveal", "binary_a"]) {
    const st = high.pairedVsBaselines[base];
    assert.ok(
      st.meanDiff > 0,
      `F11 failed to beat ${base}: diff=${st.meanDiff.toFixed(2)}, CI=[${st.ciLow.toFixed(2)}, ${st.ciHigh.toFixed(2)}]`
    );
  }
});
