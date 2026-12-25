const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const zlib = require("node:zlib");
const { webcrypto } = require("node:crypto");

const { LABYRINTH_SKILLING_ROOM_TYPE, LABYRINTH_COMBAT_ROOM_TYPE } = require("../src/core/config.js");
const {
  MWISIM_WORKER_GZ_BASE64,
  MWISIM_WASM_GZ_BASE64,
  MWISIM_DATA_GZ_BASE64
} = require("../src/engine/combat-assets.js");
const { evaluateSkillingRoom, lookupSkillingCurveStats } = require("../src/engine/skilling-solver.js");
const { buildMazeMonsterDetailsForRoom } = require("../src/engine/combat-runner.js");
const {
  buildSkillingEquipmentBuffsFromTotals,
  getSkillingBuffMetrics,
  computeSkillingExperienceBonusForRoom,
  buildMaxEnhancementByItem
} = require("../src/game/character-snapshot.js");
const { createFingerprintTracker } = require("../src/game/fingerprint.js");
const { createCalculationRunSnapshot } = require("../src/features/automation-solver.js");
const { buildSkillingRoomBridgePayload, buildCombatRoomBridgePayload } = require("../src/features/external-bridge.js");

const ROOT = path.resolve(__dirname, "..");
const combatGameData = JSON.parse(fs.readFileSync(path.join(ROOT, "test/fixtures/combat-game-data.json"), "utf8"));

function unpackEmbeddedData() {
  return {
    workerSource: zlib.gunzipSync(Buffer.from(MWISIM_WORKER_GZ_BASE64, "base64")).toString("utf8"),
    wasmBytes: zlib.gunzipSync(Buffer.from(MWISIM_WASM_GZ_BASE64, "base64")),
    embeddedData: JSON.parse(zlib.gunzipSync(Buffer.from(MWISIM_DATA_GZ_BASE64, "base64")).toString("utf8"))
  };
}

async function runWorker(workerSource, wasmBytes, gameData, originalMaps, cases) {
  let pendingResolve = null;
  let pendingReject = null;
  const self = {
    postMessage(msg) {
      if (!pendingResolve) return;
      if (msg.type === "ready" || msg.type === "result" || msg.type === "resumeResult") {
        const res = pendingResolve;
        pendingResolve = pendingReject = null;
        res(msg);
      } else if (msg.type === "error") {
        const rej = pendingReject;
        pendingResolve = pendingReject = null;
        rej(new Error(msg.error || "worker error"));
      }
    }
  };
  vm.runInNewContext(workerSource, {
    self,
    WebAssembly,
    TextEncoder,
    TextDecoder,
    structuredClone,
    crypto: webcrypto,
    performance
  });
  const call = (msg) =>
    new Promise((resolve, reject) => {
      pendingResolve = resolve;
      pendingReject = reject;
      Promise.resolve(self.onmessage({ data: msg })).catch(reject);
    });
  const ready = await call({
    type: "init",
    id: 1,
    wasm: wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength),
    gameData,
    fallbackData: {},
    originalMaps
  });
  const results = [];
  for (let i = 0; i < cases.length; i++) {
    const r = await call({ type: "run", id: i * 2 + 2, params: cases[i] });
    const rr = await call({
      type: "runResume",
      id: i * 2 + 3,
      params: { ...cases[i], resumeState: { elapsedSeconds: 0 } }
    });
    results.push({ run: r.result, resume: rr.result });
  }
  return { ready, results };
}

test("内置引擎元表（仅 4 表）与测试服离线目录夹具完全一致（怪物、装备、技能、腰带、符石词条与触发条件）", () => {
  const { embeddedData } = unpackEmbeddedData();
  const engineMaps = embeddedData.originalMaps;

  // 0. combat-assets.js 仅内嵌 4 张引擎专有元表，剥离与游戏 initClientData 重复的大目录
  assert.deepEqual(
    Object.keys(engineMaps).sort(),
    ["ENGINE_STAT_LISTS", "LAB_META", "talismanInfo", "triggerConditions"].sort()
  );

  // 1. 迷宫怪物：宝箱怪 1.5s / maxHitpointsRatio=3 / 无 -0.2 stabDamage；海妖/火蜥蜴/树精 -50% autoAttackDamage
  const mimic = engineMaps.LAB_META.LAB_MONSTERS["/monsters/mimic"];
  assert.equal(mimic.combatDetails.combatStats.attackInterval, 1500000000);
  assert.equal(mimic.combatDetails.combatStats.maxHitpointsRatio, 3);
  assert.equal(mimic.combatDetails.combatStats.stabDamage, undefined);
  for (const hrid of ["/monsters/siren", "/monsters/salamander", "/monsters/dryad"]) {
    assert.equal(engineMaps.LAB_META.LAB_MONSTERS[hrid].combatDetails.combatStats.autoAttackDamage, -0.5, hrid);
    assert.equal(combatGameData.combatMonsterDetailMap[hrid].combatDetails.combatStats.autoAttackDamage, -0.5, hrid);
  }

  // 2. 新装备（腰带 + 星座装备）与生活装备 challengeSuccess 字段
  for (const hrid of [
    "/items/talisman_belt",
    "/items/dragon_belt",
    "/items/orions_belt",
    "/items/orions_belt_refined",
    "/items/taurus_slasher",
    "/items/taurus_slasher_refined",
    "/items/orions_shield",
    "/items/orions_shield_refined",
    "/items/gemini_gloves",
    "/items/gemini_gloves_refined"
  ]) {
    assert.ok(combatGameData.itemDetailMap[hrid]?.equipmentDetail, `missing test-server item ${hrid}`);
  }
  assert.equal(combatGameData.itemDetailMap["/items/orions_belt_refined"].equipmentDetail.combatStats.talismanSlots, 3);
  assert.ok(
    combatGameData.itemDetailMap["/items/celestial_brush"].equipmentDetail.noncombatStats.milkingChallengeSuccess > 0.1
  );
  assert.ok(
    combatGameData.itemDetailMap["/items/celestial_enhancer"].equipmentDetail.noncombatStats.enhancingChallengeSuccess >
      0.1
  );

  // 3. 新版技能字段（shield_bash overallResistanceDamageRatio & isPerDamageDealt、provoke expose、charged）
  const shieldBash = combatGameData.abilityDetailMap["/abilities/shield_bash"];
  assert.equal(shieldBash.abilityEffects[0].overallResistanceDamageRatio, 1);
  assert.equal(shieldBash.abilityEffects[0].overallResistanceDamageRatioLevelBonus, 0.01);
  assert.ok(shieldBash.abilityEffects[1].buffs.every((b) => b.isPerDamageDealt === true));
  const provoke = combatGameData.abilityDetailMap["/abilities/provoke"];
  assert.ok(provoke.abilityEffects[0].buffs.some((b) => b.typeHrid === "/buff_types/expose"));
  assert.equal(combatGameData.abilityDetailMap["/abilities/dragonbreath"].isCharged, true);
  assert.equal(combatGameData.abilityDetailMap["/abilities/meteor_shower"].isCharged, true);

  // 4. 符石元数据与 118 条词条 + 57 条触发条件
  assert.deepEqual(engineMaps.talismanInfo, { maxGrade: 6, maxModifierCount: 4, maxSlotCount: 3 });
  assert.deepEqual(combatGameData.talismanInfo, { maxGrade: 6, maxModifierCount: 4, maxSlotCount: 3 });
  assert.equal(Object.keys(combatGameData.talismanModifierDetailMap).length, 118);
  assert.equal(Object.keys(engineMaps.triggerConditions).length, 57);
  assert.equal(Object.keys(combatGameData.combatTriggerConditionDetailMap).length, 57);

  // 5. 本地若存在同级规划助手 data/test-server/，逐项深度核对 0 差异
  const plannerTestDir = path.resolve(ROOT, "../规划助手/data/test-server");
  if (fs.existsSync(path.join(plannerTestDir, "zone-meta.json"))) {
    const readJson = (name) => JSON.parse(fs.readFileSync(path.join(plannerTestDir, name), "utf8"));
    const tsItems = readJson("items.json");
    const tsAbilities = readJson("abilities.json");
    const tsZoneMeta = readJson("zone-meta.json");
    const tsTalMods = readJson("talisman-modifiers.json");
    const tsTrig = readJson("trigger-conditions.json");
    const tsEnh = readJson("enhancement.json");
    const tsSlots = readJson("slots.json");

    for (const [hrid, item] of Object.entries(tsItems)) {
      if (!item?.equipmentDetail) continue;
      assert.deepEqual(combatGameData.itemDetailMap[hrid]?.equipmentDetail, item.equipmentDetail, `item diff: ${hrid}`);
    }
    assert.deepEqual(combatGameData.abilityDetailMap, tsAbilities);
    assert.deepEqual(combatGameData.talismanModifierDetailMap, tsTalMods);
    assert.deepEqual(engineMaps.triggerConditions, tsTrig);
    assert.deepEqual(combatGameData.combatTriggerConditionDetailMap, tsTrig);
    assert.deepEqual(combatGameData.enhancementLevelTotalBonusMultiplierTable, tsEnh);
    assert.deepEqual(combatGameData.abilitySlotsLevelRequirementList, tsSlots);
    for (const hrid of Object.keys(engineMaps.LAB_META.LAB_MONSTERS)) {
      assert.deepEqual(engineMaps.LAB_META.LAB_MONSTERS[hrid], tsZoneMeta.monsters[hrid], `monster diff: ${hrid}`);
      assert.deepEqual(combatGameData.combatMonsterDetailMap[hrid], tsZoneMeta.monsters[hrid], `fixture diff: ${hrid}`);
    }
  }
});

test("战斗 WASM/Worker 正确应用测试服腰带、战斗符石（槽位上限/同槽去重/特殊取高/威力缩放）并兼容正式服", async () => {
  const { workerSource, wasmBytes, embeddedData } = unpackEmbeddedData();
  const basePlayer = {
    hrid: "player1",
    staminaLevel: 100,
    intelligenceLevel: 100,
    attackLevel: 100,
    meleeLevel: 100,
    defenseLevel: 100,
    rangedLevel: 100,
    magicLevel: 100,
    equipment: {
      "/equipment_types/main_hand": { hrid: "/items/taurus_slasher", enhancementLevel: 10 },
      "/equipment_types/pouch": { hrid: "/items/guzzling_pouch", enhancementLevel: 10 }
    },
    abilities: [
      { hrid: "/abilities/fierce_aura", level: 50 },
      { hrid: "/abilities/cleave", level: 50 },
      { hrid: "/abilities/crippling_slash", level: 50 },
      { hrid: "/abilities/heal", level: 50 },
      { hrid: "/abilities/berserk", level: 50 }
    ],
    houseRooms: {},
    guildBuffs: {},
    achievements: {},
    labyrinthUpgrades: {}
  };
  const talismanPlayer = {
    ...basePlayer,
    equipment: {
      ...basePlayer.equipment,
      "/equipment_types/belt": { hrid: "/items/orions_belt_refined", enhancementLevel: 12 }
    },
    slottedTalismans: [
      {
        slotIndex: 1,
        talismanTypeHrid: "/talisman_types/combat",
        modifiers: [
          { hrid: "/talisman_modifiers/echo", grade: 6 },
          { hrid: "/talisman_modifiers/critical_rate", grade: 6 },
          { hrid: "/talisman_modifiers/critical_rate", grade: 6 },
          { hrid: "/talisman_modifiers/physical_amplify", grade: 6 }
        ]
      },
      {
        slotIndex: 2,
        talismanTypeHrid: "/talisman_types/combat",
        modifiers: [
          { hrid: "/talisman_modifiers/smite", grade: 6 },
          { hrid: "/talisman_modifiers/attack_speed", grade: 6 },
          { hrid: "/talisman_modifiers/melee_damage", grade: 6 },
          { hrid: "/talisman_modifiers/max_hitpoints", grade: 6 }
        ]
      }
    ]
  };
  const cases = [
    {
      monsterHrid: "/monsters/shadow_archer",
      mazeDifficulty: 70,
      trials: 40,
      seed: 88421001,
      mazeCrateItemHrids: ["/items/expert_coffee_crate", "/items/expert_food_crate"],
      playerDto: basePlayer
    },
    {
      monsterHrid: "/monsters/shadow_archer",
      mazeDifficulty: 70,
      trials: 40,
      seed: 88421001,
      mazeCrateItemHrids: ["/items/expert_coffee_crate", "/items/expert_food_crate"],
      playerDto: talismanPlayer
    }
  ];

  const { ready, results } = await runWorker(workerSource, wasmBytes, combatGameData, embeddedData.originalMaps, cases);
  assert.equal(ready.capabilities.testRules, true);
  const [baseRes, talRes] = results;
  assert.ok(
    talRes.run.successes > baseRes.run.successes ||
      (talRes.run.successes === baseRes.run.successes && talRes.run.totalSpentSeconds < baseRes.run.totalSpentSeconds),
    `expected belt+talisman improvement: base=${baseRes.run.successes}/${baseRes.run.totalSpentSeconds} tal=${talRes.run.successes}/${talRes.run.totalSpentSeconds}`
  );
  // t=0 resume 0-diff under testRules
  assert.equal(talRes.resume.successes, talRes.run.successes);
  assert.equal(talRes.resume.totalSpentSeconds, talRes.run.totalSpentSeconds);

  // Live v1.20261223.0 compatibility: initClientData with belt items auto-enables testRules;
  // explicit legacy pre-belt initClientData without talisman/belt disables testRules.
  const legacyItemDetailMap = { ...combatGameData.itemDetailMap };
  delete legacyItemDetailMap["/items/talisman_belt"];
  delete legacyItemDetailMap["/items/dragon_belt"];
  delete legacyItemDetailMap["/items/orions_belt"];
  delete legacyItemDetailMap["/items/orions_belt_refined"];
  const legacyInit = {
    itemDetailMap: legacyItemDetailMap,
    abilityDetailMap: combatGameData.abilityDetailMap,
    combatMonsterDetailMap: embeddedData.originalMaps.LAB_META.LAB_MONSTERS,
    enhancementLevelTotalBonusMultiplierTable: combatGameData.enhancementLevelTotalBonusMultiplierTable,
    abilitySlotsLevelRequirementList: combatGameData.abilitySlotsLevelRequirementList
  };
  const legacyRun = await runWorker(workerSource, wasmBytes, legacyInit, embeddedData.originalMaps, [cases[0]]);
  assert.equal(legacyRun.ready.capabilities.testRules, false);

  const liveBeltInit = {
    ...legacyInit,
    itemDetailMap: combatGameData.itemDetailMap
  };
  const liveRun = await runWorker(workerSource, wasmBytes, liveBeltInit, embeddedData.originalMaps, [cases[0]]);
  assert.equal(liveRun.ready.capabilities.testRules, true);
});

test("生活与强化房测试服口径：70% 基础成功率、挑战成功率加成、腰带与生活符石、强化等级差加速与毫秒取整", () => {
  const tracker = createFingerprintTracker();
  const bareState = {
    character: { id: 42 },
    characterSkillMap: { "/skills/milking": { level: 100 }, "/skills/enhancing": { level: 120 } },
    characterSetting: {},
    characterLoadoutDict: {}
  };
  const milkRoom100 = {
    roomType: LABYRINTH_SKILLING_ROOM_TYPE,
    skillHrid: "/skills/milking",
    recommendedLevel: 100
  };
  // Live v1.20261223.0 (absent initClientData) defaults to 0.7 base rate
  const liveDefaultRes = evaluateSkillingRoom(bareState, {}, milkRoom100, new Map());
  assert.ok(Math.abs(liveDefaultRes.skillingPreview.successChance - 0.7) < 1e-12);

  // Explicit pre-talisman initClientData fixture preserves legacy 0.8 base rate
  const legacyPreTalismanInit = {
    itemDetailMap: { "/items/cheese_brush": { hrid: "/items/cheese_brush", equipmentDetail: {} } }
  };
  const legacyRes = evaluateSkillingRoom(bareState, legacyPreTalismanInit, milkRoom100, new Map());
  assert.ok(Math.abs(legacyRes.skillingPreview.successChance - 0.8) < 1e-12);
  const explicitFalseRes = evaluateSkillingRoom(bareState, { testRules: false }, milkRoom100, new Map());
  assert.ok(Math.abs(explicitFalseRes.skillingPreview.successChance - 0.8) < 1e-12);

  // Test server -> 0.7 base rate
  const testBareRes = evaluateSkillingRoom(bareState, combatGameData, milkRoom100, new Map());
  assert.ok(Math.abs(testBareRes.skillingPreview.successChance - 0.7) < 1e-12);

  // Geared + Belt + Skilling Talismans (slot cap, same-slot dedupe, special highest-grade epiphany)
  const gearedState = {
    character: { id: 42 },
    characterSkillMap: { "/skills/milking": { level: 100 }, "/skills/enhancing": { level: 120 } },
    characterSetting: {
      labyrinthLoadoutMilking: 11,
      labyrinthLoadoutEnhancing: 12
    },
    characterLoadoutDict: {
      11: {
        id: 11,
        actionTypeHrid: "/action_types/milking",
        useExactEnhancement: true,
        wearableMap: {
          "/item_locations/milking_tool": "42::/item_locations/milking_tool::/items/celestial_brush::10",
          "/item_locations/body": "42::/item_locations/body::/items/dairyhands_top::10",
          "/item_locations/legs": "42::/item_locations/legs::/items/dairyhands_bottoms::10",
          "/item_locations/belt": "42::/item_locations/belt::/items/orions_belt_refined::10"
        },
        talismanIdMap: { 1: 101, 2: 102, 3: 103 }
      },
      12: {
        id: 12,
        actionTypeHrid: "/action_types/enhancing",
        useExactEnhancement: true,
        wearableMap: {
          "/item_locations/enhancing_tool": "42::/item_locations/enhancing_tool::/items/celestial_enhancer::10",
          "/item_locations/belt": "42::/item_locations/belt::/items/dragon_belt::10"
        },
        talismanIdMap: { 1: 101, 2: 102, 3: 104 } // slot 3 exceeds dragon_belt cap (2) -> ignored
      }
    },
    characterTalismanMap: {
      101: {
        id: 101,
        talismanTypeHrid: "/talisman_types/skilling",
        modifiers: [
          { hrid: "/talisman_modifiers/milking_challenge_success", grade: 6 },
          { hrid: "/talisman_modifiers/milking_challenge_success", grade: 6 }, // same-slot dup ignored
          { hrid: "/talisman_modifiers/milking_speed", grade: 6 },
          { hrid: "/talisman_modifiers/epiphany", grade: 4 }
        ],
        pendingModifiers: [{ hrid: "/talisman_modifiers/skilling_speed", grade: 6 }] // must never be read
      },
      102: {
        id: 102,
        talismanTypeHrid: "/talisman_types/skilling",
        modifiers: [
          { hrid: "/talisman_modifiers/skilling_efficiency", grade: 6 },
          { hrid: "/talisman_modifiers/epiphany", grade: 6 } // higher special grade wins over slot 1
        ]
      },
      103: {
        id: 103,
        talismanTypeHrid: "/talisman_types/combat", // wrong type for skilling -> ignored
        modifiers: [{ hrid: "/talisman_modifiers/echo", grade: 6 }]
      },
      104: {
        id: 104,
        talismanTypeHrid: "/talisman_types/skilling",
        modifiers: [{ hrid: "/talisman_modifiers/enhancing_challenge_success", grade: 6 }]
      }
    }
  };

  const milkRoom160 = {
    roomType: LABYRINTH_SKILLING_ROOM_TYPE,
    skillHrid: "/skills/milking",
    recommendedLevel: 160
  };
  const gearedRes = evaluateSkillingRoom(gearedState, combatGameData, milkRoom160, new Map());
  assert.ok(gearedRes.skillingPreview.challengeSuccess > 0.3, "expected gear + talisman challengeSuccess > 0.3");

  // Verify epiphany grade 6 (0.04) scaled by orions_belt_refined +10 power from test-server enhancement table
  const mult10 = combatGameData.enhancementLevelTotalBonusMultiplierTable[10];
  const expectedPower = 0.216 + 0.00432 * mult10;
  const expectedEpiphany = 0.04 * (1 + expectedPower);
  const profile = tracker.extractSkillingProfile(gearedState, combatGameData, "/skills/milking", new Map());
  assert.ok(Math.abs(profile.epiphany - expectedEpiphany) < 1e-9);
  assert.ok(Math.abs(profile.experienceBonusDetail.epiphanyBonus - expectedEpiphany) < 1e-9);

  // Verify dragon_belt (2 slots) ignores slot 3 (talisman 104)
  const enhRoom100 = {
    roomType: LABYRINTH_SKILLING_ROOM_TYPE,
    skillHrid: "/skills/enhancing",
    recommendedLevel: 100
  };
  const enhProfile = tracker.extractSkillingProfile(gearedState, combatGameData, "/skills/enhancing", new Map());
  // Only celestial_enhancer +10 enhancingChallengeSuccess (0.14 + 0.0028 * mult10); slot 3 ignored
  assert.ok(Math.abs(enhProfile.challengeSuccess - (0.14 + 0.0028 * mult10)) < 1e-9);

  // Verify enhancing +1% speed per positive level difference (Lv.120 vs Room 100 -> +20% speed) & ms truncation
  const enhDirect = evaluateSkillingRoom(gearedState, combatGameData, enhRoom100, new Map());
  const expectedActionMs = Math.floor(8000 / (1 + 0.2) + 1e-9); // 6666ms
  const expectedAttempts = Math.floor(120000 / expectedActionMs); // 18
  assert.equal(enhDirect.skillingPreview.actionSeconds, expectedActionMs / 1000);
  assert.equal(enhDirect.skillingPreview.attempts, expectedAttempts);
  // Curve lookup must match direct calculation identically for enhancing room
  const enhCurveStat = lookupSkillingCurveStats(enhProfile, 100);
  assert.ok(Math.abs(enhCurveStat.clearChance - enhDirect.clearChance) < 1e-12);

  // Verify skilling profile key, combat profile hash, and bridge payloads include belt + talismans
  const mutatedState = structuredClone(gearedState);
  mutatedState.characterTalismanMap[101].modifiers[0].grade = 1;
  const mutatedProfile = tracker.extractSkillingProfile(mutatedState, combatGameData, "/skills/milking", new Map());
  assert.notEqual(profile.fullProfileKey, mutatedProfile.fullProfileKey);

  const skillingBridge = buildSkillingRoomBridgePayload(
    gearedState,
    combatGameData,
    milkRoom160,
    buildMaxEnhancementByItem(gearedState),
    { hostname: "test.milkywayidle.com" }
  );
  assert.ok(skillingBridge.equipment.some((e) => e.itemHrid === "/items/orions_belt_refined"));
  assert.equal(skillingBridge.slottedTalismans.length, 2);

  // Combat bridge + profile hash with belt + combat talisman
  gearedState.characterSetting.labyrinthLoadoutShadowArcher = 21;
  gearedState.characterLoadoutDict[21] = {
    id: 21,
    actionTypeHrid: "/action_types/combat",
    useExactEnhancement: true,
    wearableMap: {
      "/item_locations/main_hand": "42::/item_locations/main_hand::/items/taurus_slasher::10",
      "/item_locations/belt": "42::/item_locations/belt::/items/orions_belt_refined::10"
    },
    abilityMap: { 1: "/abilities/fierce_aura" },
    talismanIdMap: { 1: 103 }
  };
  const combatRoom = {
    roomType: LABYRINTH_COMBAT_ROOM_TYPE,
    monsterHrid: "/monsters/shadow_archer",
    recommendedLevel: 80
  };
  const combatBridge = buildCombatRoomBridgePayload(
    gearedState,
    combatGameData,
    combatRoom,
    buildMaxEnhancementByItem(gearedState),
    { hostname: "test.milkywayidle.com" }
  );
  assert.ok(combatBridge.importSet.player.equipment.some((e) => e.itemHrid === "/items/orions_belt_refined"));
  assert.equal(combatBridge.importSet.slottedTalismans.length, 1);
  assert.equal(combatBridge.importSet.slottedTalismans[0].modifiers[0].hrid, "/talisman_modifiers/echo");

  const cProfA = tracker.extractCombatProfile(gearedState, combatGameData, "/monsters/shadow_archer", new Map());
  const combatMut = structuredClone(gearedState);
  combatMut.characterTalismanMap[103].modifiers[0].grade = 3;
  const cProfB = tracker.extractCombatProfile(combatMut, combatGameData, "/monsters/shadow_archer", new Map());
  assert.notEqual(cProfA.profileHash, cProfB.profileHash);
});

test("正式服 ActionExperience 独立乘区、快照保留符石与综合抗性传播", () => {
  // 1. buildSkillingEquipmentBuffsFromTotals emits /buff_types/action_experience (ratioBoost)
  // separately from /buff_types/wisdom (flatBoost), and XP multiplier is (1 + Wisdom) * (1 + ActionExperience) * (1 + Epiphany).
  const eqBuffs = buildSkillingEquipmentBuffsFromTotals("milking", {
    wisdom: 0.1,
    skillingExperience: 0.05,
    milkingExperience: 0.2
  });
  const wisdomBuff = eqBuffs.find((b) => b.typeHrid === "/buff_types/wisdom");
  const actionExpBuff = eqBuffs.find((b) => b.typeHrid === "/buff_types/action_experience");
  assert.ok(wisdomBuff && Math.abs(wisdomBuff.flatBoost - 0.15) < 1e-12);
  assert.ok(actionExpBuff && Math.abs(actionExpBuff.ratioBoost - 0.2) < 1e-12);

  const xpState = {
    skillingActionTypeBuffsDict: {
      "/action_types/milking": [
        { typeHrid: "/buff_types/wisdom", flatBoost: 0.55 },
        { typeHrid: "/buff_types/action_experience", ratioBoost: 0.35 }
      ]
    },
    equipmentActionTypeBuffsDict: {
      "/action_types/milking": [
        { typeHrid: "/buff_types/wisdom", flatBoost: 0.25 },
        { typeHrid: "/buff_types/action_experience", ratioBoost: 0.25 }
      ]
    },
    consumableActionTypeBuffsDict: {
      "/action_types/milking": [{ typeHrid: "/buff_types/wisdom", flatBoost: 0.1 }]
    }
  };
  // Global = total - equipment - consumable => wisdom=0.20, actionExperience=0.10
  // Room loadout buffs => wisdom=0.15, actionExperience=0.20
  // Crate => wisdom=0.10, Labyrinth upgrade => wisdom=0.05, Epiphany => 0.04
  // Total Wisdom = 0.50, Total ActionExperience = 0.30, Epiphany = 0.04
  const roomLoadoutMetrics = getSkillingBuffMetrics("milking", eqBuffs);
  const crateMetrics = getSkillingBuffMetrics("milking", [{ typeHrid: "/buff_types/wisdom", flatBoost: 0.1 }]);
  const detail = computeSkillingExperienceBonusForRoom(
    xpState,
    "milking",
    "/action_types/milking",
    roomLoadoutMetrics,
    crateMetrics,
    false,
    0.05,
    0.04
  );
  const expectedMult = 1.5 * 1.3 * 1.04;
  assert.ok(Math.abs(detail.genericBonus - 0.5) < 1e-12);
  assert.ok(Math.abs(detail.actionExperienceBonus - 0.3) < 1e-12);
  assert.ok(Math.abs(detail.epiphanyBonus - 0.04) < 1e-12);
  assert.ok(Math.abs(detail.multiplier - expectedMult) < 1e-12);
  assert.ok(Math.abs(detail.totalBonus - (expectedMult - 1)) < 1e-12);

  // 2. createCalculationRunSnapshot preserves characterTalismanMap & talismanModifierDetailDict
  const snap = createCalculationRunSnapshot({
    characterTalismanMap: {
      1: {
        id: 1,
        slotIndex: 1,
        talismanTypeHrid: "/talisman_types/combat",
        modifiers: [{ hrid: "/talisman_modifiers/echo", grade: 6 }]
      }
    },
    talismanModifierDetailDict: { "/talisman_modifiers/echo": { gradeValues: [0.01, 0.015, 0.02, 0.025, 0.03, 0.04] } },
    talismanInfo: { maxGrade: 6, maxModifierCount: 4, maxSlotCount: 3 }
  });
  assert.equal(snap.state.characterTalismanMap[1].modifiers[0].hrid, "/talisman_modifiers/echo");
  assert.equal(snap.state.talismanModifierDetailDict["/talisman_modifiers/echo"].gradeValues[5], 0.04);
  assert.equal(snap.state.talismanInfo.maxSlotCount, 3);

  // 3. combat-runner.js monster overallResistance propagation = ((water + nature + fire) / 3 + armor) / 2
  const monsterDetails = buildMazeMonsterDetailsForRoom(
    {
      combatLevel: 100,
      staminaLevel: 100,
      intelligenceLevel: 100,
      attackLevel: 100,
      meleeLevel: 100,
      defenseLevel: 100,
      rangedLevel: 0,
      magicLevel: 0,
      totalArmor: 200,
      totalWaterResistance: 80,
      totalNatureResistance: 110,
      totalFireResistance: 170,
      combatStats: { combatStyleHrids: ["/combat_styles/smash"], damageType: "/damage_types/physical" }
    },
    50
  );
  // 50% scale: armor=100, water=40, nature=55, fire=85 -> elemAvg=60 -> overall=(60+100)/2=80
  assert.ok(Math.abs(monsterDetails.totalOverallResistance - 80) < 1e-12);
  assert.ok(Math.abs(monsterDetails.combatStats.overallResistance - 80) < 1e-12);
});
