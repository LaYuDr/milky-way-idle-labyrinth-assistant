const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const zlib = require("node:zlib");
const { webcrypto } = require("node:crypto");

const ROOT = path.resolve(__dirname, "..");

function createCalcSandbox() {
  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(String(k), String(v)),
    removeItem: (k) => store.delete(k)
  };
  const win = {
    localStorage: storage,
    location: { hostname: "www.milkywayidlecn.com", href: "https://www.milkywayidlecn.com/game" },
    setTimeout,
    clearTimeout,
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  const sandbox = vm.createContext({
    window: win,
    document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
    globalThis: null,
    localStorage: storage,
    console,
    Math,
    Date,
    JSON,
    Map,
    Set,
    Array,
    Object,
    Number,
    String,
    Boolean,
    RegExp,
    Error,
    Float64Array,
    Uint32Array,
    Uint8Array,
    DataView,
    ArrayBuffer,
    structuredClone,
    TextEncoder,
    TextDecoder,
    WebAssembly,
    performance,
    crypto: webcrypto
  });
  sandbox.globalThis = sandbox;
  sandbox.window.globalThis = sandbox;

  const modules = [
    "src/calculator/configuration.js",
    "src/calculator/game-data.js",
    "src/calculator/loadouts.js",
    "src/calculator/combat-experience.js",
    "src/calculator/combat-stats.js",
    "src/calculator/combat-engine.js",
    "src/calculator/combat.js",
    "src/calculator/room-log.js",
    "src/calculator/automation.js",
    "src/calculator/profile-fingerprint.js",
    "src/calculator/experience.js",
    "src/calculator/simulator-bridge.js",
    "src/calculator/integration.js"
  ];
  for (const rel of modules) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, rel), "utf8"), sandbox, { filename: rel });
  }

  const ctx = {
    window: win,
    options: { enableRestartAdvice: true },
    document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
    storageIdentity: () => "char-parity-1",
    getUiLanguage: () => "zh",
    getGameState: () => null,
    getInitClientData: () => null,
    getRoomAtKey: () => null,
    getLabyrinthUpgradeLevels: () => ({}),
    resolveLabyrinthUpgradeLevels: () => ({}),
    loadStoredLabyrinthUpgradeLevels: () => ({}),
    readLabyrinthUpgradeLevelsFromState: () => ({}),
    mergeLabyrinthUpgradeLevels: (a, b) => ({ ...(a || {}), ...(b || {}) }),
    listen: () => {},
    refreshControlPanelPlacement: () => null
  };
  for (const key of [
    "configuration",
    "game-data",
    "loadouts",
    "combat-engine",
    "combat",
    "room-log",
    "automation",
    "profile-fingerprint",
    "experience",
    "simulator-bridge",
    "integration"
  ]) {
    sandbox.MwiLabyrinthCalculatorModules[key](ctx);
  }
  return { ctx, sandbox };
}

async function runEmbeddedWorkerCase(ctx, params) {
  const workerSource = zlib.gunzipSync(Buffer.from(ctx.MWISIM_WORKER_GZ_BASE64, "base64")).toString("utf8");
  const wasmBytes = zlib.gunzipSync(Buffer.from(ctx.MWISIM_WASM_GZ_BASE64, "base64"));
  const dataObj = JSON.parse(zlib.gunzipSync(Buffer.from(ctx.MWISIM_DATA_GZ_BASE64, "base64")).toString("utf8"));

  let pendingResolve = null;
  let pendingReject = null;
  const self = {
    postMessage(msg) {
      if (!pendingResolve) return;
      if (msg.type === "ready" || msg.type === "result") {
        const resolve = pendingResolve;
        pendingResolve = pendingReject = null;
        resolve(msg);
      } else if (msg.type === "error") {
        const reject = pendingReject;
        pendingResolve = pendingReject = null;
        reject(new Error(msg.error || "worker error"));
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
  await call({
    type: "init",
    id: 1,
    wasm: wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength),
    gameData: dataObj.originalMaps,
    fallbackData: dataObj.fallbackData,
    originalMaps: dataObj.originalMaps
  });
  return (await call({ type: "run", id: 2, params })).result;
}

test("战斗房 WASM/Worker 正确计入社区经验加成与 Moo Pass，且胜率与耗时逐位不变", async () => {
  const { ctx } = createCalcSandbox();
  const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "test/fixtures/combat-engine-reference.json"), "utf8"));
  const baseParams = structuredClone(fixture.cases[0].params);
  baseParams.trials = 40;

  const noComm = await runEmbeddedWorkerCase(ctx, baseParams);
  const withCommParams = structuredClone(baseParams);
  withCommParams.playerDto.communityBuffs = { mooPass: true, comExp: 20 };
  const withComm = await runEmbeddedWorkerCase(ctx, withCommParams);

  // 胜负与耗时完全一致，仅经验按智慧乘区提升
  assert.equal(withComm.successes, noComm.successes);
  assert.equal(withComm.failedByDeath, noComm.failedByDeath);
  assert.equal(withComm.failedByTimeout, noComm.failedByTimeout);
  assert.equal(withComm.totalSpentSeconds, noComm.totalSpentSeconds);

  const sumXp = (res) => Object.values(Object.values(res.experienceGained)[0]).reduce((a, b) => a + b, 0);
  const xp0 = sumXp(noComm);
  const xp1 = sumXp(withComm);
  assert.ok(xp0 > 0);
  // 至少提升 +34.5%（相对无额外智慧）且严格高于基线
  assert.ok(xp1 > xp0 * 1.15, `expected community+mooPass XP boost: xp0=${xp0}, xp1=${xp1}`);

  // 单独验证 Lv.1 社区经验 (+20%) 与 Lv.20 (+29.5%) 差值为 0.095 倍基础经验
  const lv1Params = structuredClone(baseParams);
  lv1Params.playerDto.communityBuffs = { mooPass: false, comExp: 1 };
  const lv20Params = structuredClone(baseParams);
  lv20Params.playerDto.communityBuffs = { mooPass: false, comExp: 20 };
  const mpParams = structuredClone(baseParams);
  mpParams.playerDto.communityBuffs = { mooPass: true, comExp: 0 };
  const xpLv1 = sumXp(await runEmbeddedWorkerCase(ctx, lv1Params));
  const xpLv20 = sumXp(await runEmbeddedWorkerCase(ctx, lv20Params));
  const xpMp = sumXp(await runEmbeddedWorkerCase(ctx, mpParams));
  assert.ok(Math.abs((xpLv1 - xp0) / (xpMp - xp0) - 0.2 / 0.05) < 1e-9);
  assert.ok(Math.abs((xpLv20 - xp0) / (xpMp - xp0) - 0.295 / 0.05) < 1e-9);
});

test("社区经验与 Moo Pass 正确透传到 playerDto、指纹、签名、快照与桥接载荷", () => {
  const { ctx } = createCalcSandbox();
  const baseState = {
    character: { id: 1001, guildId: 42 },
    characterInfo: { mooPassExpireTime: new Date(Date.now() + 86400e3).toISOString() },
    characterSetting: { labyrinthLoadoutShadowArcher: 7 },
    characterLoadoutDict: {
      7: {
        id: 7,
        actionTypeHrid: "/action_types/combat",
        wearableMap: { "/item_locations/main_hand": "1001::/item_locations/main_hand::/items/cheese_sword::0" },
        abilityMap: {}
      }
    },
    characterSkillMap: {
      "/skills/stamina": { level: 100 },
      "/skills/intelligence": { level: 100 },
      "/skills/attack": { level: 100 },
      "/skills/defense": { level: 100 },
      "/skills/melee": { level: 100 },
      "/skills/ranged": { level: 100 },
      "/skills/magic": { level: 100 }
    },
    communityBuffs: [
      { hrid: "/community_buff_types/experience", level: 18, expireTime: new Date(Date.now() + 3600e3).toISOString() }
    ],
    mooPassActionTypeBuffsDict: { "/action_types/combat": [{ typeHrid: "/buff_types/wisdom", flatBoost: 0.05 }] },
    characterGuildBuffDict: {
      "/guild_buffs/force_combat": { level: 10 },
      "/guild_buffs/scholar_combat": { level: 12 }
    },
    guildBuildingLevelDict: {
      "/guild_shrines/force": 6,
      "/guild_shrines/scholar": 8
    }
  };
  const plain = (v) => JSON.parse(JSON.stringify(v));
  const comm = ctx.getActiveCombatCommunityBuffs(baseState);
  assert.deepEqual(plain(comm), { mooPass: true, comExp: 18 });

  // 公会战斗神殿按建筑等级封顶；无公会时清零
  const shrines = ctx.getActiveGuildCombatShrineLevels(baseState);
  assert.equal(shrines["/guild_buffs/force_combat"], 6);
  assert.equal(shrines["/guild_buffs/scholar_combat"], 8);
  const noGuildShrines = ctx.getActiveGuildCombatShrineLevels({
    ...baseState,
    character: { id: 1001, guildId: 0 }
  });
  assert.equal(noGuildShrines["/guild_buffs/force_combat"], 0);
  assert.equal(noGuildShrines["/guild_buffs/scholar_combat"], 0);

  // 社区经验与公会建筑等级变化都会改变指纹和计算签名
  const sigA = ctx.calculationSignature(baseState);
  const sigB = ctx.calculationSignature({
    ...baseState,
    communityBuffs: [
      { hrid: "/community_buff_types/experience", level: 20, expireTime: new Date(Date.now() + 3600e3).toISOString() }
    ]
  });
  const sigC = ctx.calculationSignature({
    ...baseState,
    guildBuildingLevelDict: { "/guild_shrines/force": 10, "/guild_shrines/scholar": 8 }
  });
  assert.notEqual(sigA, sigB);
  assert.notEqual(sigA, sigC);

  const snap = ctx.createCalculationRunSnapshot(baseState);
  assert.deepEqual(plain(ctx.getActiveCombatCommunityBuffs(snap.state)), { mooPass: true, comExp: 18 });
  assert.equal(ctx.getActiveGuildCombatShrineLevels(snap.state)["/guild_buffs/force_combat"], 6);

  const initClientData = { itemDetailMap: {}, abilityDetailMap: {}, labyrinthCrateDetailMap: {} };
  const room = {
    roomType: ctx.LABYRINTH_COMBAT_ROOM_TYPE,
    monsterHrid: "/monsters/shadow_archer",
    recommendedLevel: 120
  };
  const dtoA = ctx.buildCombatPlayerDtoForRoom(baseState, initClientData, room, {}).playerDto;
  assert.deepEqual(plain(dtoA.communityBuffs), { mooPass: true, comExp: 18 });
  const fpA = ctx.normalizeCombatProfilePayload(dtoA, []);
  const fpB = ctx.normalizeCombatProfilePayload({ ...dtoA, communityBuffs: { mooPass: false, comExp: 0 } }, []);
  assert.notDeepEqual(plain(fpA.communityBuffs), plain(fpB.communityBuffs));

  const bridge = ctx.buildCombatRoomSimulatorBridgePayload(baseState, initClientData, room, {});
  assert.deepEqual(plain(bridge.communityBuffs), { mooPass: true, comExp: 18 });
});

test("生活房日志经验估算使用茶箱与迷宫经验升级，并排除常规茶饮和个人卷轴", () => {
  const { ctx } = createCalcSandbox();
  ctx.getLabyrinthUpgradeLevels = () => ({ "/labyrinth_upgrades/labyrinth_experience": 10 });
  const state = {
    characterSetting: { labyrinthTeaCrateHrid: "/items/advanced_tea_crate" },
    equipmentActionTypeBuffsDict: {
      "/action_types/milking": [{ typeHrid: "/buff_types/wisdom", flatBoost: 0.1 }]
    },
    consumableActionTypeBuffsDict: {
      "/action_types/milking": [{ typeHrid: "/buff_types/wisdom", flatBoost: 0.5 }]
    },
    personalActionTypeBuffsDict: {
      "/action_types/milking": [{ typeHrid: "/buff_types/wisdom", flatBoost: 0.4 }]
    },
    communityActionTypeBuffsDict: {
      "/action_types/milking": [{ typeHrid: "/buff_types/wisdom", flatBoost: 0.25 }]
    },
    guildActionTypeBuffsDict: {
      "/action_types/milking": [{ typeHrid: "/buff_types/wisdom", flatBoost: 0.05 }]
    }
  };
  const initClientData = {
    labyrinthCrateDetailMap: {
      "/items/advanced_tea_crate": [{ typeHrid: "/buff_types/wisdom", flatBoost: 0.1 }]
    }
  };
  // 预期智慧加成：装备 0.10 + 茶箱 0.10 + 社区 0.25 + 公会(fallback) 0.05 + 迷宫经验升级 0.10 = 0.60
  // 不含常规消耗品 0.50 与个人卷轴 0.40；房间基础经验 100 * 50 = 5000 -> 8000
  const xp = ctx.computeSkillingRoomExperiencePerRoom(state, initClientData, {
    skillHrid: "/skills/milking",
    recommendedLevel: 100,
    roomKey: "0,0"
  });
  assert.ok(Math.abs(xp - 5000 * 1.6) < 1e-6, `expected 8000, got ${xp}`);
});

test("双倍进度不含 gourmet、自动化战斗基础等级忽略临时加成、战斗预览怪物血量按官方公式缩放", () => {
  const { ctx } = createCalcSandbox();

  // 1. 双倍进度仅采集技能吃 gathering，不含 gourmet
  assert.equal(ctx.isDoubleProgressBuffApplicable("milking", "/buff_types/gathering"), true);
  assert.equal(ctx.isDoubleProgressBuffApplicable("cooking", "/buff_types/gourmet"), false);
  assert.equal(ctx.isDoubleProgressBuffApplicable("brewing", "/buff_types/gourmet"), false);

  // 2. 自动化战斗基础等级优先按 characterSkillMap 原始技能算，忽略 combatDetails 里的迷宫外临时加成
  const lv = ctx.getAutomationCombatBaseLevel({
    characterSkillMap: {
      "/skills/stamina": { level: 100 },
      "/skills/intelligence": { level: 100 },
      "/skills/attack": { level: 100 },
      "/skills/defense": { level: 100 },
      "/skills/melee": { level: 100 },
      "/skills/ranged": { level: 100 },
      "/skills/magic": { level: 100 }
    },
    combatUnit: { combatDetails: { combatLevel: 135 } }
  });
  assert.equal(lv, 100);

  // 3. 战斗预览怪物 HP/MP 按官方 getProportionallyScaledCombatDetails 缩放（常数 +10 不缩放）
  const details = ctx.buildMazeMonsterDetailsForRoom(
    {
      combatLevel: 100,
      staminaLevel: 100,
      intelligenceLevel: 100,
      attackLevel: 100,
      meleeLevel: 0,
      defenseLevel: 100,
      rangedLevel: 100,
      magicLevel: 0,
      maxHitpoints: 4400,
      maxManapoints: 4400,
      totalArmor: 160,
      totalWaterResistance: 1220,
      totalNatureResistance: 1220,
      totalFireResistance: 320,
      combatStats: {
        combatStyleHrids: ["/combat_styles/ranged"],
        damageType: "/damage_types/physical",
        attackInterval: 3000000000,
        maxHitpointsRatio: 3,
        maxManapointsRatio: 3,
        armor: 140
      }
    },
    20
  );
  // Lv.20: floor((10 * (10 + 20) + 0) * (1 + 3)) = 1200（原按 4400*0.2 会错算为 880）
  assert.equal(details.maxHitpoints, 1200);
  assert.equal(details.maxManapoints, 1200);
});

test("planner-game-reader 支持官方 *Dict 社区/MooPass 字段并按公会神殿建筑等级封顶", () => {
  const readerSource = fs.readFileSync(path.join(ROOT, "src/ui/planner-game-reader.js"), "utf8");
  const mockState = {
    character: { id: 9, name: "Tester", guildId: 5 },
    characterInfo: { mooPassExpireTime: new Date(Date.now() + 86400e3).toISOString() },
    characterSkillMap: new Map([["/skills/melee", { skillHrid: "/skills/melee", level: 100, experience: 1000 }]]),
    characterItemMap: new Map(),
    characterAbilityMap: new Map(),
    characterHouseRoomDict: {},
    characterGuildBuffDict: {
      "/guild_buffs/force_combat": { guildBuffHrid: "/guild_buffs/force_combat", level: 12 },
      "/guild_buffs/scholar_combat": { guildBuffHrid: "/guild_buffs/scholar_combat", level: 10 }
    },
    guildBuildingLevelDict: {
      "/guild_shrines/force": 5,
      "/guild_shrines/scholar": 20
    },
    communityActionTypeBuffsDict: {
      "/action_types/combat": [{ uniqueHrid: "/buff_uniques/experience_community_buff", flatBoost: 0.295 }]
    },
    mooPassActionTypeBuffsDict: {
      "/action_types/combat": [{ typeHrid: "/buff_types/wisdom", flatBoost: 0.05 }]
    }
  };
  const rootEl = {
    __reactContainer$test: {
      stateNode: { state: mockState },
      child: null,
      sibling: null
    }
  };
  const sandbox = vm.createContext({
    window: { location: { protocol: "https:", hostname: "www.milkywayidlecn.com", pathname: "/game", search: "" } },
    document: { getElementById: () => rootEl, querySelectorAll: () => [] },
    location: { protocol: "https:", hostname: "www.milkywayidlecn.com", pathname: "/game", search: "" },
    URLSearchParams,
    console,
    Date,
    Math,
    Map,
    Set,
    Array,
    Object,
    Number,
    String,
    Boolean,
    RegExp,
    JSON
  });
  sandbox.globalThis = sandbox;
  vm.runInContext(readerSource, sandbox, { filename: "src/ui/planner-game-reader.js" });

  const snap = sandbox.MwiPlannerCaptureSnapshotSync();
  assert.equal(snap.communityBuffs.mooPass, true);
  assert.deepEqual(JSON.parse(JSON.stringify(snap.communityBuffs.buffs.map((b) => [b.hrid, b.level]))), [
    ["/community_buff_types/experience", 20]
  ]);
  const shrineMap = Object.fromEntries(snap.shrines.map((s) => [s.guildBuffHrid, s.level]));
  assert.equal(shrineMap["/guild_buffs/force_combat"], 5);
  assert.equal(shrineMap["/guild_buffs/scholar_combat"], 10);

  // 退会时清零
  mockState.character.guildId = 0;
  const noGuildSnap = sandbox.MwiPlannerCaptureSnapshotSync();
  assert.deepEqual(JSON.parse(JSON.stringify(noGuildSnap.shrines)), []);
});
