const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const zlib = require("node:zlib");
const { webcrypto } = require("node:crypto");

const ROOT = path.resolve(__dirname, "..");

function unpackEmbeddedData() {
  const src = fs.readFileSync(path.join(ROOT, "src/calculator/combat-engine.js"), "utf8");
  const get = (name) => Buffer.from(src.match(new RegExp(`ctx\\.${name}\\s*=\\s*"([^"]+)"`))[1], "base64");
  return {
    workerSource: zlib.gunzipSync(get("MWISIM_WORKER_GZ_BASE64")).toString("utf8"),
    wasmBytes: zlib.gunzipSync(get("MWISIM_WASM_GZ_BASE64")),
    dataObj: JSON.parse(zlib.gunzipSync(get("MWISIM_DATA_GZ_BASE64")).toString("utf8"))
  };
}

async function createCalcFixture({ hostname = "test.milkywayidle.com" } = {}) {
  const sources = (await import("../tools/runtime-sources.mjs")).default;
  const store = new Map();
  const win = {
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    addEventListener: () => {},
    removeEventListener: () => {},
    location: { href: `https://${hostname}/game`, hostname, pathname: "/game" }
  };
  const sandbox = vm.createContext({
    window: win,
    document: {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      removeEventListener: () => {}
    },
    console,
    AbortController,
    structuredClone,
    URL,
    Blob,
    Response,
    DecompressionStream,
    atob,
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(String(k), String(v)),
      removeItem: (k) => store.delete(k)
    }
  });
  for (const file of sources.filter((f) => f.startsWith("src/calculator/") || f.startsWith("src/vendor/"))) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), "utf8"), sandbox, { filename: file });
  }
  win.localStorage = sandbox.localStorage;
  const api = sandbox.MwiLabyrinthCalculator.create({ start: false, identity: "test-server-char" });
  return { ctx: api.context, api, sandbox };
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

test("内置静态数据与游戏测试服数据完全一致（怪物、装备、技能、腰带、符石词条与触发条件）", () => {
  const { dataObj } = unpackEmbeddedData();
  const maps = dataObj.originalMaps;

  // 1. 迷宫怪物：宝箱怪 1.5s / maxHitpointsRatio=3 / 无 -0.2 stabDamage；海妖/火蜥蜴/树精 -50% autoAttackDamage
  const mimic = maps.LAB_META.LAB_MONSTERS["/monsters/mimic"];
  assert.equal(mimic.combatDetails.combatStats.attackInterval, 1500000000);
  assert.equal(mimic.combatDetails.combatStats.maxHitpointsRatio, 3);
  assert.equal(mimic.combatDetails.combatStats.stabDamage, undefined);
  for (const hrid of ["/monsters/siren", "/monsters/salamander", "/monsters/dryad"]) {
    assert.equal(maps.LAB_META.LAB_MONSTERS[hrid].combatDetails.combatStats.autoAttackDamage, -0.5, hrid);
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
    assert.ok(maps.itemDetailMap[hrid]?.equipmentDetail, `missing test-server item ${hrid}`);
  }
  assert.equal(maps.itemDetailMap["/items/orions_belt_refined"].equipmentDetail.combatStats.talismanSlots, 3);
  assert.ok(maps.itemDetailMap["/items/celestial_brush"].equipmentDetail.noncombatStats.milkingChallengeSuccess > 0.1);
  assert.ok(
    maps.itemDetailMap["/items/celestial_enhancer"].equipmentDetail.noncombatStats.enhancingChallengeSuccess > 0.1
  );

  // 3. 新版技能字段（shield_bash overallResistanceDamageRatio & isPerDamageDealt、provoke expose、charged）
  const shieldBash = maps.abilityDetailMap["/abilities/shield_bash"];
  assert.equal(shieldBash.abilityEffects[0].overallResistanceDamageRatio, 1);
  assert.equal(shieldBash.abilityEffects[0].overallResistanceDamageRatioLevelBonus, 0.01);
  assert.ok(shieldBash.abilityEffects[1].buffs.every((b) => b.isPerDamageDealt === true));
  const provoke = maps.abilityDetailMap["/abilities/provoke"];
  assert.ok(provoke.abilityEffects[0].buffs.some((b) => b.typeHrid === "/buff_types/expose"));
  assert.equal(maps.abilityDetailMap["/abilities/dragonbreath"].isCharged, true);
  assert.equal(maps.abilityDetailMap["/abilities/meteor_shower"].isCharged, true);

  // 4. 符石元数据与 118 条词条 + 57 条触发条件
  assert.deepEqual(maps.talismanInfo, { maxGrade: 6, maxModifierCount: 4, maxSlotCount: 3 });
  assert.equal(Object.keys(maps.talismanModifierDetailMap).length, 118);
  assert.equal(Object.keys(maps.triggerConditions).length, 57);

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
      assert.deepEqual(maps.itemDetailMap[hrid]?.equipmentDetail, item.equipmentDetail, `item diff: ${hrid}`);
    }
    assert.deepEqual(maps.abilityDetailMap, tsAbilities);
    assert.deepEqual(maps.talismanModifierDetailMap, tsTalMods);
    assert.deepEqual(maps.triggerConditions, tsTrig);
    assert.deepEqual(maps.enhancementLevelTotalBonusMultiplierTable, tsEnh);
    assert.deepEqual(maps.abilitySlotsLevelRequirementList, tsSlots);
    for (const hrid of Object.keys(maps.LAB_META.LAB_MONSTERS)) {
      assert.deepEqual(maps.LAB_META.LAB_MONSTERS[hrid], tsZoneMeta.monsters[hrid], `monster diff: ${hrid}`);
    }
  }
});

test("战斗 WASM/Worker 正确应用测试服腰带、战斗符石（槽位上限/同槽去重/特殊取高/威力缩放）并兼容正式服", async () => {
  const { workerSource, wasmBytes, dataObj } = unpackEmbeddedData();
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

  const { ready, results } = await runWorker(
    workerSource,
    wasmBytes,
    dataObj.originalMaps,
    dataObj.originalMaps,
    cases
  );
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

  // Live-server compatibility: initClientData without talismanInfo/talismanModifierDetailMap disables testRules
  const liveInit = {
    itemDetailMap: dataObj.originalMaps.itemDetailMap,
    abilityDetailMap: dataObj.originalMaps.abilityDetailMap,
    combatMonsterDetailMap: dataObj.originalMaps.LAB_META.LAB_MONSTERS,
    enhancementLevelTotalBonusMultiplierTable: dataObj.originalMaps.enhancementLevelTotalBonusMultiplierTable,
    abilitySlotsLevelRequirementList: dataObj.originalMaps.abilitySlotsLevelRequirementList
  };
  const liveRun = await runWorker(workerSource, wasmBytes, liveInit, dataObj.originalMaps, [cases[0]]);
  assert.equal(liveRun.ready.capabilities.testRules, false);
});

test("生活与强化房测试服口径：70% 基础成功率、挑战成功率加成、腰带与生活符石、强化等级差加速与毫秒取整", async () => {
  const { dataObj } = unpackEmbeddedData();
  const testInit = dataObj.originalMaps;

  // Live server (hostname www, no talismanInfo) -> 0.8 base rate
  const { ctx: liveCtx } = await createCalcFixture({ hostname: "www.milkywayidle.com" });
  const bareState = {
    character: { id: 42 },
    characterSkillMap: { "/skills/milking": { level: 100 }, "/skills/enhancing": { level: 120 } },
    characterSetting: {},
    characterLoadoutDict: {}
  };
  const milkRoom100 = {
    roomType: liveCtx.LABYRINTH_SKILLING_ROOM_TYPE,
    skillHrid: "/skills/milking",
    recommendedLevel: 100
  };
  const liveRes = liveCtx.computeRoomClearChance(bareState, {}, milkRoom100, {});
  assert.ok(Math.abs(liveRes.skillingPreview.successChance - 0.8) < 1e-12);

  // Test server -> 0.7 base rate
  const { ctx: testCtx } = await createCalcFixture({ hostname: "test.milkywayidle.com" });
  const testBareRes = testCtx.computeRoomClearChance(bareState, testInit, milkRoom100, {});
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
    roomType: testCtx.LABYRINTH_SKILLING_ROOM_TYPE,
    skillHrid: "/skills/milking",
    recommendedLevel: 160
  };
  const gearedRes = testCtx.computeRoomClearChance(gearedState, testInit, milkRoom160, {});
  assert.ok(gearedRes.skillingPreview.challengeSuccess > 0.3, "expected gear + talisman challengeSuccess > 0.3");
  // Verify epiphany grade 6 (0.04) scaled by orions_belt_refined +10 power from test-server enhancement table
  const mult10 = testInit.enhancementLevelTotalBonusMultiplierTable[10];
  const expectedPower = 0.216 + 0.00432 * mult10;
  const expectedEpiphany = 0.04 * (1 + expectedPower);
  const profile = testCtx.extractSkillingProfile(gearedState, testInit, "/skills/milking", {});
  assert.ok(Math.abs(profile.epiphany - expectedEpiphany) < 1e-9);
  assert.ok(Math.abs(profile.experienceBonusDetail.epiphanyBonus - expectedEpiphany) < 1e-9);

  // Verify dragon_belt (2 slots) ignores slot 3 (talisman 104)
  const enhRoom100 = {
    roomType: testCtx.LABYRINTH_SKILLING_ROOM_TYPE,
    skillHrid: "/skills/enhancing",
    recommendedLevel: 100
  };
  const enhProfile = testCtx.extractSkillingProfile(gearedState, testInit, "/skills/enhancing", {});
  // Only celestial_enhancer +10 enhancingChallengeSuccess (0.14 + 0.0028 * mult10); slot 3 ignored
  assert.ok(Math.abs(enhProfile.challengeSuccess - (0.14 + 0.0028 * mult10)) < 1e-9);

  // Verify enhancing +1% speed per positive level difference (Lv.120 vs Room 100 -> +20% speed) & ms truncation
  const enhDirect = testCtx.computeRoomClearChance(gearedState, testInit, enhRoom100, {});
  const expectedActionMs = Math.floor(8000 / (1 + 0.2) + 1e-9); // 6666ms
  const expectedAttempts = Math.floor(120000 / expectedActionMs); // 18
  assert.equal(enhDirect.skillingPreview.actionSeconds, expectedActionMs / 1000);
  assert.equal(enhDirect.skillingPreview.attempts, expectedAttempts);
  // Curve lookup must match direct calculation identically for enhancing room
  const enhCurveStat = testCtx.lookupSkillingCurveStats(enhProfile, 100);
  assert.ok(Math.abs(enhCurveStat.clearChance - enhDirect.clearChance) < 1e-12);

  // Verify signature, combat profile hash, and bridge payloads include belt + talismans
  const sigBefore = testCtx.calculationSignature(gearedState);
  const mutatedState = structuredClone(gearedState);
  mutatedState.characterTalismanMap[101].modifiers[0].grade = 1;
  const sigAfter = testCtx.calculationSignature(mutatedState);
  assert.notEqual(sigBefore, sigAfter);

  const skillingBridge = testCtx.buildSkillingRoomPlannerPayload(gearedState, testInit, milkRoom160, {});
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
    roomType: testCtx.LABYRINTH_COMBAT_ROOM_TYPE,
    monsterHrid: "/monsters/shadow_archer",
    recommendedLevel: 80
  };
  const combatBridge = testCtx.buildCombatRoomSimulatorBridgePayload(gearedState, testInit, combatRoom, {});
  assert.ok(combatBridge.importSet.player.equipment.some((e) => e.itemHrid === "/items/orions_belt_refined"));
  assert.equal(combatBridge.importSet.slottedTalismans.length, 1);
  assert.equal(combatBridge.importSet.slottedTalismans[0].modifiers[0].hrid, "/talisman_modifiers/echo");

  const cProfA = testCtx.extractCombatProfile(gearedState, testInit, "/monsters/shadow_archer", {});
  const combatMut = structuredClone(gearedState);
  combatMut.characterTalismanMap[103].modifiers[0].grade = 3;
  const cProfB = testCtx.extractCombatProfile(combatMut, testInit, "/monsters/shadow_archer", {});
  assert.notEqual(cProfA.profileHash, cProfB.profileHash);
});
